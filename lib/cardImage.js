// Resolución de imágenes de cartas (solo en el navegador). No se guardan imágenes, solo URLs.
//
// Orden de preferencia:
//  1) Scryfall ID  -> URL directa del CDN (cards.scryfall.io). Cero llamadas a la API.
//  2) Set + número -> api.scryfall.com/cards/{set}/{n}?format=image (redirección a la imagen, sin JSON).
//  3) Solo nombre  -> api.scryfall.com/cards/named?exact=... (JSON) con caché.
// La imagen es siempre la versión en inglés (el Scryfall ID de ManaBox es el mismo para todos los idiomas).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LS_KEY = 'cs_img_urls_v1'; // solo URLs obtenidas por nombre (texto liviano)
const LS_MAX = 3000;
const MIN_GAP_MS = 100; // máximo una petición a la API cada 100 ms
const COOLDOWN_MS = 60000; // pausa ante HTTP 429

const mem = new Map(); // clave -> { front, back } | null (null = sin imagen)
const inflight = new Map();
let blockedUntil = 0;
let nextSlot = 0;
let persisted = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Espera su turno para respetar el tope de peticiones a la API
async function slot(n = 1) {
  const now = Date.now();
  const t = Math.max(now, nextSlot);
  nextSlot = t + MIN_GAP_MS * n;
  if (t > now) await sleep(t - now);
}

function loadPersisted() {
  if (persisted) return persisted;
  persisted = {};
  try {
    const raw = window.localStorage.getItem(LS_KEY);
    if (raw) persisted = JSON.parse(raw) || {};
  } catch {}
  return persisted;
}

function savePersisted(key, value) {
  const p = loadPersisted();
  p[key] = value;
  const keys = Object.keys(p);
  if (keys.length > LS_MAX) for (const k of keys.slice(0, keys.length - LS_MAX)) delete p[k];
  try {
    window.localStorage.setItem(LS_KEY, JSON.stringify(p));
  } catch {}
}

// Versión pequeña (≈13 KB) de una imagen: se muestra al instante mientras carga la normal
export function smallUrl(u) {
  return u ? String(u).replace('/normal/', '/small/').replace('version=normal', 'version=small') : null;
}
const withSmall = (r) => ({ ...r, frontSmall: smallUrl(r.front), backSmall: smallUrl(r.back) });

function cacheKey(card) {
  const id = String(card.scryfallId || '').toLowerCase();
  if (UUID_RE.test(id)) return 'id:' + id;
  if (card.set && card.number) return `sn:${String(card.set).toLowerCase()}/${card.number}`;
  return 'n:' + String(card.name || '').toLowerCase();
}

async function resolve(card) {
  // Reverso: solo si la carta lo tiene de verdad (hasBack lo calcula el servidor con Scryfall).
  // Las aventuras, omens y cartas partidas llevan " // " en el nombre pero NO tienen reverso.
  const dfc = card.hasBack === true;

  // 1) CDN estático por Scryfall ID (sin API)
  const id = String(card.scryfallId || '').toLowerCase();
  if (UUID_RE.test(id)) {
    const path = `${id[0]}/${id[1]}/${id}.jpg`;
    return {
      r: {
        front: `https://cards.scryfall.io/normal/front/${path}`,
        back: dfc ? `https://cards.scryfall.io/normal/back/${path}` : null,
      },
      store: true,
    };
  }

  // 2) Set + número (redirección a la imagen, sin JSON)
  if (card.set && card.number) {
    if (Date.now() < blockedUntil) return { r: null, store: false };
    await slot(dfc ? 2 : 1);
    const u =
      `https://api.scryfall.com/cards/${encodeURIComponent(String(card.set).toLowerCase())}` +
      `/${encodeURIComponent(card.number)}?format=image&version=normal`;
    return { r: { front: u, back: dfc ? u + '&face=back' : null }, store: true };
  }

  // 3) Solo nombre: una consulta JSON, luego caché
  const p = loadPersisted();
  const key = cacheKey(card);
  if (p[key]) return { r: p[key], store: true, persisted: true };
  if (Date.now() < blockedUntil) return { r: null, store: false };
  await slot();
  try {
    const res = await fetch(
      `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(card.name)}`
    );
    if (res.status === 429) {
      blockedUntil = Date.now() + COOLDOWN_MS;
      return { r: null, store: false };
    }
    if (res.status === 404) return { r: null, store: true }; // solo en memoria
    if (!res.ok) return { r: null, store: false };
    const d = await res.json();
    // Cartas de doble cara: las imágenes están en card_faces
    const front = d.image_uris?.normal || d.card_faces?.[0]?.image_uris?.normal;
    const back = d.card_faces?.[1]?.image_uris?.normal || null;
    if (!front) return { r: null, store: true };
    return { r: { front, back }, store: true, save: true };
  } catch {
    return { r: null, store: false };
  }
}

/** Devuelve { front, back|null, frontSmall, backSmall|null } o null si no hay imagen. */
export function getCardImages(card) {
  const key = cacheKey(card);
  if (mem.has(key)) return Promise.resolve(mem.get(key));
  if (inflight.has(key)) return inflight.get(key);
  const p = resolve(card)
    .then((o) => {
      const r = o.r ? withSmall(o.r) : null;
      if (o.store) mem.set(key, r);
      if (o.save && o.r) savePersisted(key, o.r);
      return r;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
