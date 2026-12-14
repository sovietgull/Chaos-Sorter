// Búsqueda del inventario con la sintaxis de Scryfall (subconjunto), sobre los datos
// guardados en Redis. Referencia oficial: https://scryfall.com/docs/syntax
//
// Sintaxis soportada:
//   - Texto suelto y "frases entre comillas": se buscan en nombre, código de set y nombre de set
//     (igual que la búsqueda de texto anterior; varias palabras se exigen TODAS).
//   - Claves: c:/color:, id:/identity:, cmc:/mv:, mana:, t:/type:, s:/set:, r:/rarity:,
//     f:/foil:, is:, number:, price: (con los alias en inglés que se listan abajo).
//   - Tags de Scryfall/Tagger: otag:/oracletag:/function:/tag: (Oracle) y art:/atag:/arttag:
//     (arte). No están guardados en la carta: se resuelven aparte con /api/tags y se pasan
//     en `tagData` a parseSearch.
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
//   { ok: true, test(carta), unknown: [claves no reconocidas] } — test es la función que dice
//   si una fila del inventario cumple la consulta; las claves desconocidas se listan en
//   `unknown` y su término NO coincide con nada (aviso visible en la interfaz).
//   { ok: false, error } — consulta mal formada (comillas o paréntesis sin cerrar, número
//   inválido…); la interfaz avisa y usa la búsqueda de texto de siempre.

import { norm } from '@/lib/shared';

const COLORS_LETTER = { w: 'W', u: 'U', b: 'B', r: 'R', g: 'G', c: 'C' };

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

function coincideTag(carta, kind, slug, tagData) {
  const datos = tagData && tagData[`${kind}:${slug}`];
  if (!datos || datos.error) return false;
  if (kind === 'oracle') {
    const oid = String(carta.oracleId || '').toLowerCase();
    if (oid && enConjunto(datos.ids, oid)) return true;
    // Respaldo por nombre para cartas guardadas antes de tener oracleId.
    if (datos.names && datos.names.size) {
      const n = norm(carta.name);
      if (enConjunto(datos.names, n)) return true;
      const cara = n.split(' // ')[0];
      if (cara !== n && enConjunto(datos.names, cara)) return true;
    }
    return false;
  }
  const ids = Array.isArray(carta.illustrationIds) ? carta.illustrationIds : [];
  if (!ids.length) return false;
  return ids.some((id) => enConjunto(datos.ids, String(id).toLowerCase()));
}

// Crea el nodo evaluador de un filtro "clave valor". Las claves desconocidas se
// acumulan en `unknown` y no coinciden con ninguna carta.
function keyNode(tok, unknown, ctx) {
  const key = tok.key;
  const value = tok.value;

  const tagKind = TAG_KEYS[key];
  if (tagKind) {
    const slug = norm(value).trim();
    if (!slug) throw new Error(`El filtro "${key}" necesita un tag (por ejemplo ${key}:ramp)`);
    if (!/^[a-z0-9][a-z0-9_.-]*$/.test(slug) || slug.length > 60) {
      throw new Error(`El tag "${value}" no es válido`);
    }
    const clave = `${tagKind}:${slug}`;
    if (!ctx.tagTerms.some((t) => `${t.kind}:${t.slug}` === clave)) ctx.tagTerms.push({ kind: tagKind, slug });
    const nodo = { t: 'key', fn: (c) => coincideTag(c, tagKind, slug, ctx.tagData) };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }

  const alias = {
    c: 'colors', color: 'colors',
    id: 'identity', identity: 'identity',
    cmc: 'cmc', mv: 'cmc',
    mana: 'mana',
    t: 'type', type: 'type',
    s: 'set', set: 'set', ed: 'set', edition: 'set',
    r: 'rarity', rarity: 'rarity',
    f: 'foil', foil: 'foil',
    is: 'is',
    number: 'number', n: 'number',
    price: 'price',
  };
  const what = alias[key];
  if (!what) {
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
    const v = norm(value);
    const nodo = { t: 'key', fn: (c) => !!c.manaCost && norm(c.manaCost).includes(v) };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'type') {
    // Las palabras del tipo se buscan completas ("t:instant" no casa con "instants");
    // las regex se compilan una vez por nodo, no en cada carta
    const palabras = norm(value).split(/[ /\-]+/).filter(Boolean);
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
    const v = norm(value);
    const nodo = { t: 'key', fn: (c) => norm(c.set) === v || (!!c.setName && norm(c.setName).includes(v)) };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'rarity') {
    const valores = value.split(',').map((x) => RARITY_ALIAS[norm(x)]).filter(Boolean);
    if (!valores.length) throw new Error(`El filtro "${key}" necesita una rareza (c, u, r, m o s)`);
    const nodo = { t: 'key', fn: (c) => valores.includes(norm(c.rarity)) };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'foil') {
    const v = norm(value);
    const quiero = ['true', 'foil', 'yes', 'si', '1'].includes(v)
      ? 'foil'
      : ['etched', 'e'].includes(v)
        ? 'etched'
        : ['false', 'nonfoil', 'no', '0'].includes(v)
          ? 'none'
          : null;
    if (!quiero) throw new Error(`El filtro "${key}" acepta foil, etched o false (por ejemplo ${key}:foil)`);
    const nodo = {
      t: 'key',
      fn: (c) =>
        quiero === 'foil' ? (c.foil === 'foil' || c.foil === 'etched') : quiero === 'etched' ? c.foil === 'etched' : !c.foil,
    };
    return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
  }
  if (what === 'is') {
    const v = norm(value);
    if (v === 'foil') {
      const nodo = { t: 'key', fn: (c) => c.foil === 'foil' || c.foil === 'etched' };
      return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
    }
    if (v === 'nonfoil') {
      const nodo = { t: 'key', fn: (c) => !c.foil };
      return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
    }
    if (v === 'etched') {
      const nodo = { t: 'key', fn: (c) => c.foil === 'etched' };
      return tok.op === '!=' ? { t: 'not', a: nodo } : nodo;
    }
    unknown.push(`is:${v}`);
    return { t: 'none' };
  }
  if (what === 'number') {
    const v = norm(value);
    const nodo = { t: 'key', fn: (c) => norm(c.number) === v };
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
 * `tagData` trae los tags ya resueltos: { 'oracle:ramp': { ids, names }, 'art:squirrel': { ids } }.
 * Devuelve también `tagTerms`: los tags que hay que resolver antes de filtrar.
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
