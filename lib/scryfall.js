// Consultas a Scryfall DESDE EL SERVIDOR para completar datos de cada carta: tiene reverso
// (hasBack), tipo (type), colores (colors), identidad de color (colorIdentity), coste de
// maná convertido (cmc) y coste impreso (manaCost). Estos últimos alimentan la búsqueda
// con sintaxis de Scryfall (lib/search.js). La carta que Scryfall no reconoce queda
// "sin colores conocidos" (colors: []) y no aparece en los filtros que usan esos datos.
// Solo se usa POST /cards/collection, en lotes de 75, con una pausa de ~100 ms entre lotes.
import { listAll } from '@/lib/db';
import { UUID_RE } from '@/lib/shared';

const API = 'https://api.scryfall.com/cards/collection';
const HEADERS = {
  'Content-Type': 'application/json',
  'User-Agent': 'CaosSorter/1.0',
  Accept: 'application/json',
};
const BATCH = 75; // máximo de identificadores por consulta
const GAP_MS = 100; // pausa entre lotes
// Tiempo máximo de consultas por petición (deja margen bajo el límite de las funciones de Vercel)
export const BUDGET_MS = 7000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Campos que se copian de Scryfall a la fila (además de scryfallId).
export const CAMPOS_SCRYFALL = [
  'hasBack', 'type', 'colors', 'colorIdentity', 'cmc', 'manaCost',
  'oracleId', 'illustrationIds',
  'legalFormats', 'bannedFormats', 'restrictedFormats',
  'layout', 'reprint', 'reserved', 'digital', 'promo', 'fullArt', 'spotlight',
  'gameChanger', 'oversized', 'booster', 'setType', 'promoTypes',
  'finishes', 'frame', 'frameEffects', 'borderColor', 'highresImage', 'securityStamp',
  'scryfallPreview', 'oracleText', 'flavorText', 'artist', 'watermark', 'keywords',
  'power', 'toughness', 'loyalty', 'releasedAt', 'games', 'lang',
];

// addMany no guarda cadenas vacías ni booleanos false (salvo hasBack): un texto ausente
// equivale a "" y un booleano ausente a false. Los arreglos sí se guardan aunque estén vacíos.
const textoOk = (v) => v === undefined || typeof v === 'string';

/** true si la fila ya tiene todos los datos de Scryfall que usa la búsqueda. */
export function tieneDatosScryfall(c) {
  return (
    typeof c?.hasBack === 'boolean' &&
    textoOk(c?.type) &&
    Array.isArray(c?.colors) &&
    textoOk(c?.oracleId) &&
    Array.isArray(c?.illustrationIds) &&
    Array.isArray(c?.legalFormats) &&
    Array.isArray(c?.bannedFormats) &&
    Array.isArray(c?.restrictedFormats) &&
    textoOk(c?.layout) &&
    textoOk(c?.setType) &&
    Array.isArray(c?.promoTypes) &&
    Array.isArray(c?.finishes) &&
    textoOk(c?.frame) &&
    Array.isArray(c?.frameEffects) &&
    textoOk(c?.oracleText) &&
    Array.isArray(c?.keywords) &&
    textoOk(c?.releasedAt) &&
    Array.isArray(c?.games)
  );
}

/** hasBack = true solo si Scryfall trae card_faces y AMBAS caras tienen image_uris (transform, modal_dfc, etc.). */
function hasBackFace(card) {
  const f = card?.card_faces;
  return Array.isArray(f) && f.length >= 2 && !!f[0]?.image_uris && !!f[1]?.image_uris;
}

/** Colores de la carta: el de arriba, o la unión de los de las caras (cartas de doble cara). */
function colorsOf(card) {
  if (Array.isArray(card?.colors)) return card.colors.map(String);
  const out = [];
  for (const f of card?.card_faces || []) {
    if (!Array.isArray(f.colors)) continue;
    for (const c of f.colors) if (!out.includes(String(c))) out.push(String(c));
  }
  return out;
}

/** Coste de maná impreso: el de la carta, o el de la primera cara si es de doble cara. */
function manaCostOf(card) {
  if (card?.mana_cost) return String(card.mana_cost);
  const f = card?.card_faces;
  return Array.isArray(f) && f[0]?.mana_cost ? String(f[0].mana_cost) : '';
}

/** IDs de ilustración (la propia y las de cada cara) para los tags de arte de Tagger. */
function illustrationIdsOf(card) {
  const out = [];
  const add = (v) => {
    if (!v) return;
    const id = String(v);
    if (!out.includes(id)) out.push(id);
  };
  add(card?.illustration_id);
  for (const f of card?.card_faces || []) add(f?.illustration_id);
  return out;
}

/** Formatos legales, prohibidos y restringidos de Scryfall (códigos como "commander"). */
function formatosOf(card) {
  const l = card?.legalities || {};
  const legalFormats = [];
  const bannedFormats = [];
  const restrictedFormats = [];
  for (const [k, v] of Object.entries(l)) {
    if (v === 'legal') legalFormats.push(k);
    else if (v === 'banned') bannedFormats.push(k);
    else if (v === 'restricted') restrictedFormats.push(k);
  }
  return { legalFormats, bannedFormats, restrictedFormats };
}

/** Texto de una cara o de todas las caras (para o:/ft:). */
function textOf(card, field, sep = '\n') {
  if (typeof card?.[field] === 'string' && card[field]) return card[field];
  const faces = Array.isArray(card?.card_faces) ? card.card_faces : [];
  return faces.map((f) => f?.[field]).filter((v) => typeof v === 'string' && v).join(sep);
}

/** Valor de una cara o de la primera cara (power, toughness, loyalty). */
function faceValue(card, field) {
  if (card?.[field] !== undefined && card?.[field] !== null) return String(card[field]);
  const f = card?.card_faces;
  return Array.isArray(f) && f[0]?.[field] !== undefined && f[0]?.[field] !== null ? String(f[0][field]) : '';
}

function listOf(v) {
  return Array.isArray(v) ? v.map(String) : [];
}

/** Datos que se copian de una carta de Scryfall (undefined = no disponible). */
function extraData(card) {
  return {
    hasBack: hasBackFace(card),
    type: String(card?.type_line || ''),
    scryfallId: card?.id,
    oracleId: String(card?.oracle_id || ''),
    illustrationIds: illustrationIdsOf(card),
    colors: colorsOf(card),
    colorIdentity: Array.isArray(card?.color_identity) ? card.color_identity.map(String) : [],
    cmc: Number.isFinite(card?.cmc) ? Number(card.cmc) : undefined,
    manaCost: manaCostOf(card),
    // Datos para f:/legal: (formatos) e is: (reprint, reserved, layout, etc.)
    ...formatosOf(card),
    layout: String(card?.layout || ''),
    reprint: !!card?.reprint,
    reserved: !!card?.reserved,
    digital: !!card?.digital,
    promo: !!card?.promo,
    fullArt: !!card?.full_art,
    spotlight: !!card?.story_spotlight,
    gameChanger: !!card?.game_changer,
    oversized: !!card?.oversized,
    booster: !!card?.booster,
    setType: String(card?.set_type || ''),
    promoTypes: listOf(card?.promo_types),
    // Datos para is: (acabados, marco, set, idioma…), o:/ft:/a:/kw:, pow/tou/loy, year, border, game, wm, stamp
    finishes: listOf(card?.finishes),
    frame: String(card?.frame || ''),
    frameEffects: listOf(card?.frame_effects),
    borderColor: String(card?.border_color || ''),
    highresImage: !!card?.highres_image,
    securityStamp: String(card?.security_stamp || ''),
    scryfallPreview: !!card?.preview,
    oracleText: textOf(card, 'oracle_text'),
    flavorText: textOf(card, 'flavor_text'),
    artist: String(card?.artist || ''),
    watermark: String(card?.watermark || ''),
    keywords: listOf(card?.keywords),
    power: faceValue(card, 'power'),
    toughness: faceValue(card, 'toughness'),
    loyalty: faceValue(card, 'loyalty'),
    releasedAt: String(card?.released_at || ''),
    games: listOf(card?.games),
    lang: String(card?.lang || ''),
  };
}

// Identificador de Scryfall para una carta: id → set + número → nombre
function identifierFor(it) {
  const id = String(it.scryfallId || '').toLowerCase();
  if (UUID_RE.test(id)) return { key: 'id:' + id, ident: { id } };
  if (it.set && it.number) {
    const set = String(it.set).toLowerCase();
    const cn = String(it.number);
    return { key: `sn:${set}/${cn}`, ident: { set, collector_number: cn } };
  }
  const name = String(it.name || '').trim();
  if (name) return { key: 'n:' + name.toLowerCase(), ident: { name } };
  return null;
}

/**
 * Averigua los datos de Scryfall de una lista de cartas: hasBack, tipo, colores, identidad
 * de color, cmc y coste de maná (y el Scryfall ID si faltaba).
 * items: [{ scryfallId?, set?, number?, name }]
 * Devuelve { results: Map(índice -> datos), stopped }.
 * Una carta SIN entrada en results no se pudo consultar (tiempo, red o límite): queda pendiente.
 * Una carta que Scryfall no encuentra queda con hasBack = false, type = '' y colors = [] (ya revisada).
 */
export async function lookupBackFlags(items, { budgetMs = BUDGET_MS } = {}) {
  const deadline = Date.now() + budgetMs;
  const keyed = items.map(identifierFor);
  const idents = new Map();
  for (const k of keyed) if (k && !idents.has(k.key)) idents.set(k.key, k.ident);
  const keys = [...idents.keys()];

  const found = [];
  const attempted = new Set();
  let stopped = '';
  for (let i = 0; i < keys.length; i += BATCH) {
    if (Date.now() > deadline) { stopped = 'tiempo'; break; }
    const part = keys.slice(i, i + BATCH);
    let res;
    try {
      res = await fetch(API, {
        method: 'POST',
        headers: HEADERS,
        body: JSON.stringify({ identifiers: part.map((k) => idents.get(k)) }),
      });
    } catch {
      stopped = 'red'; break;
    }
    if (res.status === 429) { stopped = 'límite de Scryfall'; break; }
    if (!res.ok) { stopped = 'error de Scryfall'; break; }
    const d = await res.json().catch(() => null);
    if (!d) { stopped = 'error de Scryfall'; break; }
    found.push(...(d.data || []));
    for (const k of part) attempted.add(k);
    if (i + BATCH < keys.length) await sleep(GAP_MS);
  }

  // Índices para relacionar cada resultado con su carta (la respuesta no conserva el orden)
  const byId = new Map();
  const bySn = new Map();
  const byName = new Map();
  for (const c of found) {
    byId.set(c.id, c);
    bySn.set(`${c.set}/${c.collector_number}`, c);
    const n = String(c.name || '').toLowerCase();
    byName.set(n, c);
    byName.set(n.split(' // ')[0], c);
  }

  const results = new Map();
  items.forEach((it, i) => {
    const k = keyed[i];
    if (!k || !attempted.has(k.key)) return;
    let card;
    if (k.key.startsWith('id:')) card = byId.get(k.key.slice(3));
    else if (k.key.startsWith('sn:')) card = bySn.get(k.key.slice(3));
    else {
      const n = k.key.slice(2);
      card = byName.get(n) || byName.get(n.split(' // ')[0]);
    }
    // No encontrada en Scryfall: revisada pero sin datos de color (no aparece en esos filtros)
    results.set(i, card ? extraData(card) : {
      hasBack: false, type: '', colors: [], colorIdentity: [], oracleId: '', illustrationIds: [],
      legalFormats: [], bannedFormats: [], restrictedFormats: [],
      layout: '', reprint: false, reserved: false, digital: false, promo: false,
      fullArt: false, spotlight: false, gameChanger: false, oversized: false, booster: false,
      setType: '', promoTypes: [], finishes: [], frame: '', frameEffects: [], borderColor: '',
      highresImage: false, securityStamp: '', scryfallPreview: false, oracleText: '', flavorText: '',
      artist: '', watermark: '', keywords: [], power: '', toughness: '', loyalty: '',
      releasedAt: '', games: [], lang: '',
    });
  });
  return { results, stopped };
}

/**
 * Completa hasBack, type, colors, colorIdentity, cmc y manaCost (y el scryfallId si faltaba)
 * en las cartas que se van a guardar. Reutiliza el dato de cartas ya guardadas con el mismo
 * Scryfall ID para no consultar de más.
 * Nunca lanza error: lo que no se pueda consultar queda pendiente para "Actualizar datos de cartas".
 * Devuelve { pending, stopped }: pending cuenta las cartas que siguen sin reverso o sin colores.
 */
export async function enrichItems(items, { owner, budgetMs = BUDGET_MS, useKnown = true } = {}) {
  try {
    const known = new Map();
    if (useKnown && owner) {
      const { cards } = await listAll(owner);
      for (const c of cards) {
        if (!c.scryfallId || !tieneDatosScryfall(c)) continue;
        const datos = {};
        for (const f of CAMPOS_SCRYFALL) datos[f] = c[f];
        known.set(String(c.scryfallId).toLowerCase(), datos);
      }
    }
    const sinDato = (it) => !tieneDatosScryfall(it);
    const need = [];
    for (const it of items) {
      if (!sinDato(it)) continue;
      const id = String(it.scryfallId || '').toLowerCase();
      if (known.has(id)) {
        Object.assign(it, known.get(id));
        // Si la fila guardada era vieja y le faltaba algún dato (por ejemplo
        // legalFormats o illustrationIds), sigue faltando: se consulta a Scryfall.
        if (sinDato(it)) need.push(it);
      } else {
        need.push(it);
      }
    }
    if (!need.length) return { pending: 0, stopped: '' };

    const { results, stopped } = await lookupBackFlags(need, { budgetMs });
    need.forEach((it, i) => {
      const r = results.get(i);
      if (!r) return;
      for (const f of CAMPOS_SCRYFALL) {
        if (r[f] !== undefined) it[f] = r[f];
      }
      if (!it.scryfallId && r.scryfallId) it.scryfallId = r.scryfallId;
    });
    return { pending: need.filter(sinDato).length, stopped };
  } catch {
    return { pending: items.length, stopped: 'error' };
  }
}
