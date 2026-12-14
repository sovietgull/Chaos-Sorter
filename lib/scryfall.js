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
        if (
          c.scryfallId &&
          typeof c.hasBack === 'boolean' &&
          typeof c.type === 'string' &&
          Array.isArray(c.colors) &&
          typeof c.oracleId === 'string' &&
          Array.isArray(c.illustrationIds)
        ) {
          known.set(String(c.scryfallId).toLowerCase(), {
            hasBack: c.hasBack,
            type: c.type,
            colors: c.colors,
            colorIdentity: Array.isArray(c.colorIdentity) ? c.colorIdentity : [],
            cmc: typeof c.cmc === 'number' ? c.cmc : undefined,
            manaCost: typeof c.manaCost === 'string' ? c.manaCost : '',
            oracleId: c.oracleId,
            illustrationIds: c.illustrationIds,
          });
        }
      }
    }
    const sinDato = (it) =>
      typeof it.hasBack !== 'boolean' ||
      typeof it.type !== 'string' ||
      !Array.isArray(it.colors) ||
      typeof it.oracleId !== 'string' ||
      !Array.isArray(it.illustrationIds);
    const need = [];
    for (const it of items) {
      if (!sinDato(it)) continue;
      const id = String(it.scryfallId || '').toLowerCase();
      if (known.has(id)) {
        Object.assign(it, known.get(id));
        // Si la fila guardada era vieja y no traía oracleId/illustrationIds,
        // sigue faltando el dato: se consulta a Scryfall en vez de dejarla así.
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
      if (r.hasBack !== undefined) it.hasBack = r.hasBack;
      if (r.type !== undefined) it.type = r.type;
      if (r.colors !== undefined) it.colors = r.colors;
      if (r.colorIdentity !== undefined) it.colorIdentity = r.colorIdentity;
      if (r.cmc !== undefined) it.cmc = r.cmc;
      if (r.manaCost !== undefined) it.manaCost = r.manaCost;
      if (r.oracleId !== undefined) it.oracleId = r.oracleId;
      if (r.illustrationIds !== undefined) it.illustrationIds = r.illustrationIds;
      if (!it.scryfallId && r.scryfallId) it.scryfallId = r.scryfallId;
    });
    return { pending: need.filter(sinDato).length, stopped };
  } catch {
    return { pending: items.length, stopped: 'error' };
  }
}
