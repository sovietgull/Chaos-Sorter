// Búsqueda del inventario con la sintaxis de Scryfall (subconjunto amplio), sobre los datos
// guardados en Redis. Referencia oficial: https://scryfall.com/docs/syntax
//
// Sintaxis soportada:
//   - Texto suelto y "frases entre comillas": se buscan en nombre, código de set y nombre de set
//     (igual que la búsqueda de texto anterior; varias palabras se exigen TODAS).
//   - Claves locales (instantáneas, con los datos guardados de cada carta):
//     c:/color:, id:/identity:, cmc:/mv:, mana:/m:, t:/type:, s:/set:/e:/ed:/edition:,
//     r:/rarity:, f:/foil:, is: (ver abajo), number:/n:/cn:, price:,
//     format:/legal:/banned:/restricted: y el alias amigable <formato>:legal|banned|restricted
//     (por ejemplo commander:legal equivale a f:commander; f:commander también es formato y
//     f:foil/f:etched/f:false sigue siendo acabado).
//     is: locales: foil, nonfoil, etched, glossy, reprint, reserved, digital, promo, full,
//     spotlight, gamechanger, oversized, booster, hires, old, new, masterpiece, alchemy,
//     scryfallpreview, los tipos de promo (prerelease, datestamped, league, buyabox, fnm…),
//     permanent, spell, historic y las disposiciones split, flip, transform/tdfc, meld,
//     leveler, mdfc, dfc, adventure, prototype, reversible.
//     o:/oracle:/fo:/fulloracle:, ft:/flavor:, a:/artist:, kw:/keyword:, pow:/power:,
//     tou:/toughness:, loy:/loyalty:, year:, border:, frame:, game:, wm:/watermark:,
//     stamp:, lang:/language:, not: (niega is:).
//   - Tags de Scryfall/Tagger: otag:/oracletag:/function:/tag: (Oracle) y art:/atag:/arttag:
//     (arte). No están guardados en la carta: se resuelven aparte con /api/tags y se pasan
//     en `tagData` a parseSearch.
//   - Valores de is: que no se pueden calcular con los datos guardados (is:commander,
//     is:partner, is:funny, is:vanilla…) y claves válidas de Scryfall no locales (cube:, usd:,
//     prints:…) se resuelven también con /api/tags consultando a Scryfall; se cruzan por
//     oracleId/nombre (propiedades de la carta) o por scryfallId (propiedades de la impresión).
//   - Comparadores: > >= < <= = != y ':' (equivale a =). También "cmc:>=3". El "!=" niega
//     el filtro (c!=red es "que no sea roja"; en las claves numéricas compara el número).
//   - Negación con "-" delante de un término o grupo: -c:red, -(cmc>3).
//   - Paréntesis para agrupar y "or"/"and" (el "and" es implícito entre términos vecinos).
//   - Colores: letras wubrgc o nombres completos (white, blue…); letras juntas = TODAS,
//     comas = O (c:wu es blanca Y azul; c:w,u es blanca O azul); "!" exige exactitud (c!w).
//
// Las claves solo usan datos guardados: una carta que no tiene el dato (color, cmc, tipo,
// rareza…) no aparece con ese filtro, igual que acordamos para las cartas viejas sin datos.
// Con la negación la carta sin dato cuenta como "no cumple" y sí aparece (es "no es roja").
//
// parseSearch(texto) devuelve:
//   { ok: true, test(carta), unknown: [claves no reconocidas], tagTerms: [términos a resolver] }
//   — test es la función que dice si una fila del inventario cumple la consulta; las claves
//   desconocidas se listan en `unknown` y su término NO coincide con nada (aviso visible en
//   la interfaz). tagTerms trae { kind: 'oracle'|'art'|'is'|'scry', slug } que la página
//   pide a /api/tags antes de filtrar.
//   { ok: false, error } — consulta mal formada (comillas o paréntesis sin cerrar, número
//   inválido…); la interfaz avisa y usa la búsqueda de texto de siempre.

import { norm } from '@/lib/shared';

const COLORS_LETTER = { w: 'W', u: 'U', b: 'B', r: 'R', g: 'G', c: 'C' };

// Formatos que entiende Scryfall en f:/format:/legal:/banned:/restricted: y como alias
// <formato>:legal (p. ej. commander:legal).
const FORMAT_SET = new Set([
  'standard', 'future', 'historic', 'timeless', 'gladiator', 'pioneer', 'explorer', 'modern',
  'legacy', 'pauper', 'vintage', 'penny', 'commander', 'oathbreaker', 'standardbrawl', 'brawl',
  'competitivebrawl', 'alchemy', 'paupercommander', 'duel', 'oldschool', 'premodern', 'predh', 'tlr',
]);

// Tipos de promo que Scryfall acepta como is:<tipo> (se cruzan con promoTypes de la carta).
const PROMO_IS = new Set([
  'league', 'buyabox', 'giftbox', 'intro_pack', 'gameday', 'prerelease', 'release', 'fnm',
  'judge_gift', 'arena_league', 'player_rewards', 'media_insert', 'mediainsert', 'instore',
  'convention', 'set_promo', 'planeswalker_deck', 'datestamped', 'boosterfun', 'promopack',
  'starterdeck', 'event', 'bundle', 'openhouse', 'playpromo', 'rewards', 'themepack', 'tourney',
  'confetti', 'album', 'playtest', 'scholarship', 'draft',
]);

// is:<valor> que se calculan con los datos guardados de la carta. Devuelve la función de
// prueba o null si el valor no es local (se resolverá contra Scryfall).
const IS_LAYOUT = {
  split: ['split'],
  flip: ['flip'],
  transform: ['transform'],
  tdfc: ['transform'],
  meld: ['meld'],
  leveler: ['leveler'],
  mdfc: ['modal_dfc'],
  dfc: ['transform', 'modal_dfc', 'meld', 'art_series', 'reversible_card', 'double_faced_token'],
  adventure: ['adventure'],
  prototype: ['prototype'],
  reversible: ['reversible_card'],
};

const IS_BOOL_FIELD = {
  reprint: 'reprint',
  reserved: 'reserved',
  digital: 'digital',
  promo: 'promo',
  full: 'fullArt',
  spotlight: 'spotlight',
  gamechanger: 'gameChanger',
  oversized: 'oversized',
  booster: 'booster',
  hires: 'highresImage',
  scryfallpreview: 'scryfallPreview',
};

function typeHas(c, re) {
  return re.test(norm(c.type));
}

const RE_PERMANENT = /(^|[^a-z])(artifact|creature|enchantment|land|planeswalker|battle)([^a-z]|$)/;
const RE_LAND = /(^|[^a-z])land([^a-z]|$)/;
const RE_ARTIFACT = /(^|[^a-z])artifact([^a-z]|$)/;
const RE_LEGENDARY = /(^|[^a-z])legendary([^a-z]|$)/;
const RE_SAGA = /(^|[^a-z])saga([^a-z]|$)/;

function localIsTest(v) {
  if (IS_BOOL_FIELD[v]) {
    const campo = IS_BOOL_FIELD[v];
    return (c) => c[campo] === true;
  }
  if (IS_LAYOUT[v]) {
    const layouts = IS_LAYOUT[v];
    return (c) => layouts.includes(norm(c.layout));
  }
  if (PROMO_IS.has(v)) {
    return (c) => Array.isArray(c.promoTypes) && c.promoTypes.map(norm).includes(v);
  }
  switch (v) {
    case 'glossy':
      return (c) => Array.isArray(c.finishes) && c.finishes.map(norm).includes('glossy');
    case 'old':
      return (c) => c.frame === '1993' || c.frame === '1997';
    case 'new':
      return (c) => c.frame === '2003' || c.frame === '2015' || c.frame === 'future';
    case 'masterpiece':
      return (c) => norm(c.setType) === 'masterpiece';
    case 'alchemy':
      return (c) => norm(c.setType) === 'alchemy';
    case 'permanent':
      return (c) => typeHas(c, RE_PERMANENT);
    case 'spell':
      return (c) => !!norm(c.type) && !typeHas(c, RE_LAND);
    case 'historic':
      return (c) => typeHas(c, RE_ARTIFACT) || typeHas(c, RE_LEGENDARY) || typeHas(c, RE_SAGA);
    default:
      return null;
  }
}

// Claves válidas de Scryfall que no se calculan localmente: se resuelven contra Scryfall
// con la expresión original (kind 'scry') en vez de marcarlas como "no reconocidas".
const SCRYFALL_KEYS = new Set([
  'c', 'color', 'id', 'identity', 't', 'type', 'o', 'oracle', 'fo', 'fulloracle', 'kw', 'keyword',
  'm', 'mana', 'mv', 'manavalue', 'cmc', 'pow', 'power', 'tou', 'toughness', 'loy', 'loyalty',
  'pt', 'powtou', 'is', 'not', 'f', 'format', 'banned', 'restricted', 'legal', 'a', 'artist',
  'ft', 'flavor', 'wm', 'watermark', 'has', 'new', 'in', 'st', 'b', 'block', 'g', 'group',
  'e', 'ed', 'set', 'edition', 'cn', 'number', 'r', 'rarity', 'cube', 'year', 'date', 'usd', 'eur',
  'tix', 'cheapest', 'edhrec', 'edhrecrank', 'border', 'frame', 'stamp', 'game', 'lang', 'language',
  'prints', 'sets', 'paperprints', 'papersets', 'produces', 'devotion', 'artists', 'illustrations',
  'include', 'sort', 'unique', 'order', 'dir', 'prefer', 'otag', 'oracletag', 'function', 'tag',
  'art', 'atag', 'arttag',
]);

/* ------------------------------------------------------------------ */
/* 1. Lector de tokens                                                 */
/* ------------------------------------------------------------------ */

// Separa la consulta en tokens: palabras, frases, claves, paréntesis y conectores.
// Un "-" solo niega cuando está al principio de un término; dentro de una palabra
// (mana-drain) es parte del texto.
function tokenize(input) {
  const tokens = [];
  let neg = false;
  let i = 0;
  const terminado = () => i >= input.length;
  while (!terminado()) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i++; continue; }
    if (ch === '(') { tokens.push({ k: '(', neg }); neg = false; i++; continue; }
    if (ch === ')') { tokens.push({ k: ')' }); i++; continue; }
    if (ch === '-') { neg = true; i++; continue; }
    if (ch === '"') {
      const end = input.indexOf('"', i + 1);
      if (end === -1) throw new Error('Falta la comilla de cierre');
      const text = input.slice(i + 1, end);
      i = end + 1;
      if (!text.trim()) throw new Error('Hay una frase vacía entre comillas');
      tokens.push(wordOrKeyword(text, neg));
      neg = false;
      continue;
    }
    // ¿clave con comparador? (letras seguidas de :, =, !=, >=, <=, >, <, !:)
    const keyMatch = /^[a-zA-Z]+/.exec(input.slice(i));
    if (keyMatch) {
      let j = i + keyMatch[0].length;
      let op = null;
      let exact = false;
      const rest = input.slice(j);
      if (rest.startsWith('!=')) op = '!=', j += 2;
      else if (rest.startsWith('>=')) op = '>=', j += 2;
      else if (rest.startsWith('<=')) op = '<=', j += 2;
      else if (rest.startsWith('>')) op = '>', j += 1;
      else if (rest.startsWith('<')) op = '<', j += 1;
      else if (rest.startsWith('=')) op = '=', j += 1;
      else if (rest.startsWith('!:')) op = '=', j += 2, exact = true;
      else if (rest.startsWith('!')) op = '=', j += 1, exact = true;
      else if (rest.startsWith(':')) op = '=', j += 1;
      if (op !== null) {
        // El valor puede empezar por otro comparador ("cmc:>=3") o por comillas
        let value = '';
        let vop = op;
        const after = input.slice(j);
        if (after.startsWith('!=')) vop = '!=', j += 2;
        else if (after.startsWith('>=')) vop = '>=', j += 2;
        else if (after.startsWith('<=')) vop = '<=', j += 2;
        else if (after.startsWith('>')) vop = '>', j += 1;
        else if (after.startsWith('<')) vop = '<', j += 1;
        if (input[j] === '"') {
          const end = input.indexOf('"', j + 1);
          if (end === -1) throw new Error('Falta la comilla de cierre');
          value = input.slice(j + 1, end);
          j = end + 1;
        } else {
          let end = j;
          while (end < input.length && !' \t\n\r()'.includes(input[end])) end++;
          value = input.slice(j, end);
          j = end;
        }
        if (!value.trim()) throw new Error(`Falta el valor del filtro "${keyMatch[0].toLowerCase()}"`);
        tokens.push({ k: 'key', key: keyMatch[0].toLowerCase(), op: vop, value: value.trim(), neg, exact });
        neg = false;
        i = j;
        continue;
      }
    }
    // Palabra o frase suelta: hasta un espacio o paréntesis
    let end = i;
    while (end < input.length && !' \t\n\r()"'.includes(input[end])) end++;
    const text = input.slice(i, end);
    i = end;
    tokens.push(wordOrKeyword(text, neg));
    neg = false;
  }
  return tokens;
}

// "or" y "and" sueltos son conectores; cualquier otra cosa es texto a buscar
function wordOrKeyword(text, neg) {
  const low = norm(text);
  if (!neg && low === 'or') return { k: 'or' };
  if (!neg && low === 'and') return { k: 'and' };
  return { k: 'word', text, neg };
}

/* ------------------------------------------------------------------ */
/* 2. Lectores de valor por clave                                      */
/* ------------------------------------------------------------------ */

// Colores de una consulta: letras wubrgc (o nombres completos); comas = O, letras juntas = Y.
// Devuelve { grupos: [['W','U'], ['B']], exact } o null si el valor no trae colores válidos.
function parseColorValue(value, exact) {
  const v = norm(value)
    .replaceAll('colorless', 'c')
    .replaceAll('white', 'w')
    .replaceAll('blue', 'u')
    .replaceAll('black', 'b')
    .replaceAll('green', 'g')
    .replaceAll('red', 'r');
  const grupos = [];
  for (const parte of v.split(',')) {
    const letras = [...parte].map((ch) => COLORS_LETTER[ch]).filter(Boolean);
    if (letras.length) grupos.push(letras);
  }
  if (!grupos.length) return null;
  return { grupos, exact: !!exact };
}

function matchColors(colors, spec) {
  if (!Array.isArray(colors)) return false; // carta sin datos de Scryfall: no aparece
  const tiene = new Set(colors.map((x) => String(x).toUpperCase()));
  if (spec.exact) {
    const pedir = new Set(spec.grupos.flat());
    const sinColor = pedir.has('C'); // "c" = sin colores (colorless)
    pedir.delete('C');
    return (
      tiene.size === pedir.size &&
      [...pedir].every((x) => tiene.has(x)) &&
      (!sinColor || tiene.size === 0)
    );
  }
  // "c" (colorless) coincide con cartas SIN ningún color; el resto exige que esté presente
  return spec.grupos.some((g) => g.every((x) => (x === 'C' ? tiene.size === 0 : tiene.has(x))));
}

const RARITY_ALIAS = {
  m: 'mythic', mythic: 'mythic',
  r: 'rare', rare: 'rare',
  u: 'uncommon', uncommon: 'uncommon',
  c: 'common', common: 'common',
  s: 'special', special: 'special',
  b: 'bonus', bonus: 'bonus',
};

// Lee un valor numérico; null si no es número válido
function num(value) {
  const n = parseFloat(String(value).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function cmp(actual, op, expected) {
  switch (op) {
    case '>': return actual > expected;
    case '>=': return actual >= expected;
    case '<': return actual < expected;
    case '<=': return actual <= expected;
    case '!=': return Math.abs(actual - expected) > 1e-9;
    default: return Math.abs(actual - expected) <= 1e-9; // = y :
  }
}

// Valor entre comillas para mandar la expresión original a Scryfall (kind 'scry').
function quoteScryValue(v) {
  if (!v) return '""';
  if (v.startsWith('/') && v.endsWith('/') && v.length > 1) return v; // regex de Scryfall
  if (/[\s()"{}\[\],]/.test(v)) return '"' + v.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
  return v;
}

function scryExpression(tok) {
  const op = tok.op === '=' || tok.op === '!=' ? ':' : tok.op;
  return `${tok.key}${op}${quoteScryValue(tok.value)}`;
}

/* ------------------------------------------------------------------ */
/* 3. Nodos de evaluación                                              */
/* ------------------------------------------------------------------ */

// Tags de Scryfall/Tagger. Los de Oracle se resuelven por `oracle_id` (con el
// nombre como respaldo); los de arte, por `illustration_id` de cada cara.
const TAG_KEYS = {
  otag: 'oracle', oracletag: 'oracle', function: 'oracle', tag: 'oracle',
  art: 'art', atag: 'art', arttag: 'art',
};

function enConjunto(conjunto, valor) {
  if (!conjunto) return false;
  return conjunto instanceof Set ? conjunto.has(valor) : Array.isArray(conjunto) && conjunto.includes(valor);
}

function addTerm(ctx, kind, slug) {
  if (!ctx.tagTerms.some((t) => t.kind === kind && t.slug === slug)) ctx.tagTerms.push({ kind, slug });
}

function coincideTag(carta, kind, slug, tagData) {
  const datos = tagData && tagData[`${kind}:${slug}`];
  if (!datos || datos.error) return false;
  if (kind === 'oracle') return coincideOracle(carta, datos);
  const ids = Array.isArray(carta.illustrationIds) ? carta.illustrationIds : [];
  if (!ids.length) return false;
  return ids.some((id) => enConjunto(datos.ids, String(id).toLowerCase()));
}

// Cruce por oracle_id con respaldo por nombre (para cartas guardadas sin oracleId).
function coincideOracle(carta, datos) {
  const oid = String(carta.oracleId || '').toLowerCase();
  if (oid && enConjunto(datos.ids, oid)) return true;
  if (datos.names && datos.names.size) {
    const n = norm(carta.name);
    if (enConjunto(datos.names, n)) return true;
    const cara = n.split(' // ')[0];
    if (cara !== n && enConjunto(datos.names, cara)) return true;
  }
  return false;
}

// is:<valor> resuelto contra Scryfall: por oracleId/nombre si es propiedad de la carta
// (mode 'oracle') o por scryfallId si es propiedad de la impresión (mode 'prints').
function coincideIsRemoto(carta, slug, tagData) {
  const datos = tagData && tagData[`is:${slug}`];
  if (!datos || datos.error) return false;
  if (datos.mode === 'prints') {
    const sid = String(carta.scryfallId || '').toLowerCase();
    return !!sid && enConjunto(datos.ids, sid);
  }
  return coincideOracle(carta, datos);
}

// Clave válida de Scryfall resuelta remotos (cube:, usd:, prints:…): se cruza por scryfallId.
function coincideScry(carta, expr, tagData) {
  const datos = tagData && tagData[`scry:${expr}`];
  if (!datos || datos.error) return false;
  const sid = String(carta.scryfallId || '').toLowerCase();
  return !!sid && enConjunto(datos.ids, sid);
}

// Crea el nodo evaluador de un filtro "clave valor". Las claves desconocidas se
// acumulan en `unknown` y no coinciden con ninguna carta.
function keyNode(tok, unknown, ctx) {
  const key = tok.key;
  const value = tok.value;
  const v = norm(value);

  const tagKind = TAG_KEYS[key];
  if (tagKind) {
    const slug = v.trim();
    if (!slug) throw new Error(`El filtro "${key}" necesita un tag (por ejemplo ${key}:ramp)`);
    if (!/^[a-z0-9][a-z0-9_.-]*$/.test(slug) || slug.length > 60) {
      throw new Error(`El tag "${value}" no es válido`);
    }
    addTerm(ctx, tagKind, slug);
    const nodo = { t: 'key', fn: (c) => coincideTag(c, tagKind, slug, ctx.tagData) };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }

  // Alias amigable <formato>:legal|banned|restricted (commander:legal = f:commander).
  const esClaveFormato = FORMAT_SET.has(key);
  if (esClaveFormato) {
    if (!['legal', 'banned', 'restricted'].includes(v)) {
      throw new Error(`El filtro "${key}" acepta legal, banned o restricted (por ejemplo ${key}:legal)`);
    }
    const campo = v === 'legal' ? 'legalFormats' : v === 'banned' ? 'bannedFormats' : 'restrictedFormats';
    const nodo = { t: 'key', fn: (c) => Array.isArray(c[campo]) && c[campo].includes(key) };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }

  const alias = {
    c: 'colors', color: 'colors',
    id: 'identity', identity: 'identity',
    cmc: 'cmc', mv: 'cmc',
    mana: 'mana', m: 'mana',
    t: 'type', type: 'type',
    s: 'set', set: 'set', e: 'set', ed: 'set', edition: 'set',
    r: 'rarity', rarity: 'rarity',
    f: 'foil', foil: 'foil',
    is: 'is', not: 'is',
    number: 'number', n: 'number', cn: 'number',
    price: 'price',
    format: 'formatLegal', legal: 'formatLegal',
    banned: 'formatBanned', restricted: 'formatRestricted',
    o: 'oracle', oracle: 'oracle', fo: 'oracle', fulloracle: 'oracle',
    ft: 'flavor', flavor: 'flavor',
    a: 'artist', artist: 'artist',
    kw: 'keyword', keyword: 'keyword',
    pow: 'power', power: 'power',
    tou: 'toughness', toughness: 'toughness',
    loy: 'loyalty', loyalty: 'loyalty',
    year: 'year',
    border: 'border',
    frame: 'frame',
    game: 'game',
    wm: 'watermark', watermark: 'watermark',
    stamp: 'stamp',
    lang: 'language', language: 'language',
  };
  let what = alias[key];
  // f: es formato (f:commander) y también el alias de siempre para foil (f:foil).
  if (what === 'foil' && FORMAT_SET.has(v)) what = 'formatLegal';
  if (!what) {
    if (SCRYFALL_KEYS.has(key)) {
      const expr = scryExpression(tok);
      addTerm(ctx, 'scry', expr);
      const nodo = { t: 'key', fn: (c) => coincideScry(c, expr, ctx.tagData) };
      return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
    }
    unknown.push(key);
    return { t: 'none' };
  }
  // El "!" de exactitud (c!w = EXACTAMENTE blanca) solo tiene sentido en colores
  if (tok.exact && what !== 'colors' && what !== 'identity') {
    throw new Error(`El "!" de exactitud solo vale para colores (por ejemplo c!w)`);
  }

  if (what === 'colors' || what === 'identity') {
    const spec = parseColorValue(value, tok.exact);
    if (!spec) throw new Error(`El filtro "${key}" necesita colores (por ejemplo ${key}:wu)`);
    const campo = what === 'colors' ? 'colors' : 'colorIdentity';
    const nodo = { t: 'key', fn: (c) => matchColors(c[campo], spec) };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'formatLegal' || what === 'formatBanned' || what === 'formatRestricted') {
    if (!FORMAT_SET.has(v)) {
      throw new Error(`El formato "${value}" no es válido (por ejemplo commander, modern, legacy)`);
    }
    const campo = what === 'formatLegal' ? 'legalFormats' : what === 'formatBanned' ? 'bannedFormats' : 'restrictedFormats';
    const nodo = { t: 'key', fn: (c) => Array.isArray(c[campo]) && c[campo].includes(v) };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'cmc') {
    const n = num(value);
    if (n === null) throw new Error(`El filtro "${key}" necesita un número (por ejemplo ${key}>=3)`);
    return { t: 'key', fn: (c) => typeof c.cmc === 'number' && cmp(c.cmc, tok.op, n) };
  }
  if (what === 'price') {
    const n = num(value);
    if (n === null) throw new Error(`El filtro "${key}" necesita un número (por ejemplo ${key}<=10)`);
    return { t: 'key', fn: (c) => { const p = parseFloat(c.price); return Number.isFinite(p) && cmp(p, tok.op, n); } };
  }
  if (what === 'mana') {
    const nodo = { t: 'key', fn: (c) => !!c.manaCost && norm(c.manaCost).includes(v) };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'type') {
    // Las palabras del tipo se buscan completas ("t:instant" no casa con "instants");
    // las regex se compilan una vez por nodo, no en cada carta
    const palabras = v.split(/[ /\-]+/).filter(Boolean);
    if (!palabras.length) throw new Error(`El filtro "${key}" necesita un tipo (por ejemplo ${key}:instant)`);
    const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regexes = palabras.map((w) => new RegExp(`(^|[^a-z])${escape(w)}([^a-z]|$)`));
    const nodo = {
      t: 'key',
      fn: (c) => {
        const t = norm(c.type);
        return !!t && regexes.every((r) => r.test(t));
      },
    };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'set') {
    const nodo = { t: 'key', fn: (c) => norm(c.set) === v || (!!c.setName && norm(c.setName).includes(v)) };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'rarity') {
    const valores = value.split(',').map((x) => RARITY_ALIAS[norm(x)]).filter(Boolean);
    if (!valores.length) throw new Error(`El filtro "${key}" necesita una rareza (c, u, r, m, s o b)`);
    const nodo = { t: 'key', fn: (c) => valores.includes(norm(c.rarity)) };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'foil') {
    const quiero = ['true', 'foil', 'yes', 'si', '1'].includes(v)
      ? 'foil'
      : ['etched', 'e'].includes(v)
        ? 'etched'
        : ['false', 'nonfoil', 'no', '0'].includes(v)
          ? 'none'
          : null;
    if (!quiero) {
      throw new Error(`El filtro "${key}" acepta foil, etched o false, o un formato (por ejemplo f:commander)`);
    }
    const nodo = {
      t: 'key',
      fn: (c) =>
        quiero === 'foil' ? (c.foil === 'foil' || c.foil === 'etched') : quiero === 'etched' ? c.foil === 'etched' : !c.foil,
    };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'is') {
    let nodo;
    if (v === 'foil') {
      nodo = { t: 'key', fn: (c) => c.foil === 'foil' || c.foil === 'etched' };
    } else if (v === 'nonfoil') {
      nodo = { t: 'key', fn: (c) => !c.foil };
    } else if (v === 'etched') {
      nodo = { t: 'key', fn: (c) => c.foil === 'etched' };
    } else {
      const local = localIsTest(v);
      if (local) {
        nodo = { t: 'key', fn: local };
      } else {
        if (!/^[a-z0-9][a-z0-9_.-]*$/.test(v) || v.length > 60) {
          throw new Error(`El valor "${value}" no es válido para is:`);
        }
        addTerm(ctx, 'is', v);
        nodo = { t: 'key', fn: (c) => coincideIsRemoto(c, v, ctx.tagData) };
      }
    }
    // not:<valor> equivale a -is:<valor>; '!=' también niega (y not!= sería doble negación).
    const esNot = key === 'not';
    const negar = (tok.op === '!=') !== esNot;
    return negar ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'number') {
    const nodo = { t: 'key', fn: (c) => norm(c.number) === v };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'oracle' || what === 'flavor' || what === 'artist') {
    const campo = what === 'oracle' ? 'oracleText' : what === 'flavor' ? 'flavorText' : 'artist';
    const nodo = { t: 'key', fn: (c) => !!c[campo] && norm(c[campo]).includes(v) };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'keyword') {
    const nodo = {
      t: 'key',
      fn: (c) => Array.isArray(c.keywords) && c.keywords.some((k) => {
        const n = norm(k);
        return n === v || n.startsWith(v + ' ');
      }),
    };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'power' || what === 'toughness' || what === 'loyalty') {
    const n = num(value);
    if (n === null) throw new Error(`El filtro "${key}" necesita un número (por ejemplo ${key}>=3)`);
    const campo = what;
    const nodo = {
      t: 'key',
      fn: (c) => {
        const actual = parseFloat(c[campo]);
        return Number.isFinite(actual) && cmp(actual, tok.op, n);
      },
    };
    return nodo;
  }
  if (what === 'year') {
    const n = num(value);
    if (n === null) throw new Error(`El filtro "${key}" necesita un año (por ejemplo ${key}>=2020)`);
    const nodo = {
      t: 'key',
      fn: (c) => {
        const anio = parseInt(String(c.releasedAt || '').slice(0, 4), 10);
        return Number.isFinite(anio) && cmp(anio, tok.op, n);
      },
    };
    return nodo;
  }
  if (what === 'border') {
    const nodo = { t: 'key', fn: (c) => norm(c.borderColor) === v };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'frame') {
    const nodo = {
      t: 'key',
      fn: (c) =>
        norm(c.frame) === v ||
        (Array.isArray(c.frameEffects) && c.frameEffects.map(norm).includes(v)),
    };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'game') {
    const nodo = { t: 'key', fn: (c) => Array.isArray(c.games) && c.games.map(norm).includes(v) };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'watermark') {
    const nodo = { t: 'key', fn: (c) => !!c.watermark && norm(c.watermark) === v };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'stamp') {
    const nodo = { t: 'key', fn: (c) => norm(c.securityStamp) === v };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'language') {
    const nodo = { t: 'key', fn: (c) => (v === 'any' ? !!c.lang : norm(c.lang) === v) };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  return { t: 'none' };
}

// Texto suelto: como la búsqueda de siempre (nombre, set o nombre del set)
function textNode(text) {
  const v = norm(text);
  return {
    t: 'key',
    fn: (c) => [c.name, c.set, c.setName].some((x) => x && norm(x).includes(v)),
  };
}

function evalNode(node, c) {
  switch (node.t) {
    case 'key': return !!node.fn(c);
    case 'none': return false;
    case 'not': return !evalNode(node.a, c);
    case 'and': return evalNode(node.a, c) && evalNode(node.b, c);
    case 'or': return evalNode(node.a, c) || evalNode(node.b, c);
    default: return false;
  }
}

function buildTree(tokens, unknown, ctx) {
  let i = 0;
  const peek = () => tokens[i];

  function parseOr() {
    let left = parseAnd();
    while (peek()?.k === 'or') { i++; left = { t: 'or', a: left, b: parseAnd() }; }
    return left;
  }

  function parseAnd() {
    let node = parseTerm();
    for (;;) {
      const p = peek();
      if (!p || p.k === ')' || p.k === 'or') break;
      if (p.k === 'and') { i++; continue; }
      node = { t: 'and', a: node, b: parseTerm() };
    }
    return node;
  }

  function parseTerm() {
    const p = peek();
    if (!p) throw new Error('La consulta termina en un filtro sin valor');
    if (p.k === '(') {
      i++;
      const inner = parseOr();
      if (peek()?.k !== ')') throw new Error('Falta un paréntesis de cierre');
      i++;
      return p.neg ? { t: 'not', a: inner } : inner;
    }
    if (p.k === ')') throw new Error('Hay un paréntesis de cierre de más');
    i++;
    let node;
    if (p.k === 'key') node = keyNode(p, unknown, ctx);
    else node = textNode(p.text);
    return p.neg ? { t: 'not', a: node } : node;
  }

  const node = parseOr();
  if (i < tokens.length) throw new Error('Hay un paréntesis de cierre de más');
  return node;
}

/**
 * Interpreta una consulta con sintaxis de Scryfall. Ver el encabezado del archivo.
 * `tagData` trae los términos ya resueltos: { 'oracle:ramp': { ids, names },
 * 'art:squirrel': { ids }, 'is:commander': { mode, ids, names }, 'scry:cube:vintage': { ids } }.
 * Devuelve también `tagTerms`: los términos que hay que resolver antes de filtrar.
 */
export function parseSearch(query, tagData = {}) {
  const q = String(query ?? '');
  if (!q.trim()) return { ok: true, test: () => true, unknown: [], tagTerms: [] };
  try {
    const tokens = tokenize(q);
    if (!tokens.length) return { ok: true, test: () => true, unknown: [], tagTerms: [] };
    const unknown = [];
    const ctx = { tagTerms: [], tagData: tagData || {} };
    const node = buildTree(tokens, unknown, ctx);
    return {
      ok: true,
      test: (c) => evalNode(node, c),
      unknown: [...new Set(unknown)],
      tagTerms: ctx.tagTerms,
    };
  } catch (e) {
    return { ok: false, error: e?.message || 'Consulta inválida', tagTerms: [] };
  }
}
