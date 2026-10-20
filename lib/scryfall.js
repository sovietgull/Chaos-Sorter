// Consultas a Scryfall DESDE EL SERVIDOR para saber si una carta tiene reverso (hasBack) y cuál es su tipo (type).
// Solo se usa POST /cards/collection, en lotes de 75, con una pausa de ~100 ms entre lotes.
import { listAll } from '@/lib/db';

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
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** hasBack = true solo si Scryfall trae card_faces y AMBAS caras tienen image_uris (transform, modal_dfc, etc.). */
export function hasBackFace(card) {
  const f = card?.card_faces;
  return Array.isArray(f) && f.length >= 2 && !!f[0]?.image_uris && !!f[1]?.image_uris;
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
 * Averigua hasBack y el tipo de carta (y el Scryfall ID si faltaba) para una lista de cartas.
 * items: [{ scryfallId?, set?, number?, name }]
 * Devuelve { results: Map(índice -> { hasBack, type, scryfallId? }), stopped }.
 * Una carta SIN entrada en results no se pudo consultar (tiempo, red o límite): queda pendiente.
 * Una carta que Scryfall no encuentra queda con hasBack = false y type = '' (ya revisada).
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
    results.set(i, card ? { hasBack: hasBackFace(card), type: String(card.type_line || ''), scryfallId: card.id } : { hasBack: false, type: '' });
  });
  return { results, stopped };
}

/**
 * Completa hasBack y type (y scryfallId si faltaba) en las cartas que se van a guardar.
 * Reutiliza el dato de cartas ya guardadas con el mismo Scryfall ID para no consultar de más.
 * Nunca lanza error: lo que no se pueda consultar queda pendiente para "Actualizar reversos".
 * Devuelve { pending, stopped }.
 */
export async function enrichItems(items, { owner, budgetMs = BUDGET_MS, useKnown = true } = {}) {
  try {
    const known = new Map();
    if (useKnown && owner) {
      const { cards } = await listAll(owner);
      for (const c of cards) {
        if (c.scryfallId && typeof c.hasBack === 'boolean' && typeof c.type === 'string') {
          known.set(String(c.scryfallId).toLowerCase(), { hasBack: c.hasBack, type: c.type });
        }
      }
    }
    const need = [];
    for (const it of items) {
      if (typeof it.hasBack === 'boolean' && typeof it.type === 'string') continue;
      const id = String(it.scryfallId || '').toLowerCase();
      if (known.has(id)) {
        it.hasBack = known.get(id).hasBack;
        it.type = known.get(id).type;
      } else need.push(it);
    }
    if (!need.length) return { pending: 0, stopped: '' };

    const { results, stopped } = await lookupBackFlags(need, { budgetMs });
    need.forEach((it, i) => {
      const r = results.get(i);
      if (!r) return;
      it.hasBack = r.hasBack;
      it.type = r.type;
      if (!it.scryfallId && r.scryfallId) it.scryfallId = r.scryfallId;
    });
    return { pending: need.filter((it) => typeof it.hasBack !== 'boolean').length, stopped };
  } catch {
    return { pending: items.length, stopped: 'error' };
  }
}
