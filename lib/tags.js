// Resuelve tags de Scryfall/Tagger para la búsqueda del inventario.
// Los tags no se guardan en cada carta: se consultan a Scryfall cuando la búsqueda
// los pide y se cachean en Redis. La búsqueda local cruza los IDs devueltos
// (oracle_id para tags de Oracle, illustration_id para tags de arte) con las cartas.
//
// - Oracle: GET /cards/search?q=otag:<slug>&unique=cards (hasta 30 páginas)
// - Arte:   GET /cards/search?q=art:<slug>&unique=art  (hasta 15 páginas)
// Scryfall limita /cards/search a 2 peticiones por segundo: las consultas se
// encadenan con una pausa de 550 ms. El resultado se guarda 24 h en Redis.
import { redis } from '@/lib/db';
import { norm } from '@/lib/shared';

const SEARCH = 'https://api.scryfall.com/cards/search';
const HEADERS = { 'User-Agent': 'CaosSorter/1.0', Accept: 'application/json' };
const TTL_S = 24 * 60 * 60; // los tags de Tagger se actualizan a diario
const CACHE_PREFIX = 'tagq:v1:';
const MAX_PAGES = { oracle: 30, art: 15 };
const GAP_MS = 550; // 2 peticiones/segundo como máximo
const MAX_MS = 45000; // tope total de una resolución (maxDuration de la ruta: 60 s)
const TIMEOUT_MS = 8000; // tope por página

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Cola global del proceso para no pasarnos del límite de Scryfall.
let cola = Promise.resolve();
let ultimaPeticion = 0;

function pedirScryfall(url) {
  const tarea = async () => {
    const espera = Math.max(0, GAP_MS - (Date.now() - ultimaPeticion));
    if (espera) await sleep(espera);
    ultimaPeticion = Date.now();
    return fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
  };
  const promesa = cola.then(tarea, tarea);
  cola = promesa.then(() => {}, () => {});
  return promesa;
}

/** IDs de ilustración de una carta de Scryfall (la propia y las de sus caras). */
function idsIlustracion(c) {
  const out = [];
  const add = (v) => {
    if (!v) return;
    const id = String(v).toLowerCase();
    if (!out.includes(id)) out.push(id);
  };
  add(c?.illustration_id);
  for (const f of c?.card_faces || []) add(f?.illustration_id);
  return out;
}

function normalizarCache(datos) {
  if (!datos || !Array.isArray(datos.ids)) return null;
  return {
    kind: datos.kind,
    slug: datos.slug,
    ids: datos.ids.map((x) => String(x).toLowerCase()),
    names: Array.isArray(datos.names) ? datos.names : [],
    total: Number(datos.total) || 0,
    truncated: !!datos.truncated,
  };
}

/**
 * Devuelve { kind, slug, ids, names, total, truncated, cached } o { error, status, notFound? }.
 * `kind` es 'oracle' o 'art'; `slug` es el tag (ej. 'ramp', 'add-counters', 'squirrel').
 */
export async function buscarTag(kind, slug) {
  const k = String(kind || '').trim().toLowerCase();
  const s = String(slug || '').trim().toLowerCase();
  if (k !== 'oracle' && k !== 'art') return { error: 'Tipo de tag inválido.', status: 400 };
  if (!/^[a-z0-9][a-z0-9_.-]{0,60}$/.test(s)) return { error: 'El tag no es válido.', status: 400 };

  const clave = `${CACHE_PREFIX}${k}:${s}`;
  try {
    const hit = await redis.get(clave);
    if (hit) {
      const datos = normalizarCache(typeof hit === 'string' ? JSON.parse(hit) : hit);
      if (datos) return { ...datos, cached: true };
    }
  } catch {
    // Si Redis falla, se consulta Scryfall igual.
  }

  const inicio = Date.now();
  let url =
    `${SEARCH}?q=${encodeURIComponent(`${k === 'oracle' ? 'otag' : 'art'}:${s}`)}` +
    `&unique=${k === 'oracle' ? 'cards' : 'art'}&order=name`;

  const ids = new Set();
  const names = new Set();
  let total = 0;
  let truncated = false;
  let paginas = 0;

  for (;;) {
    if (paginas >= MAX_PAGES[k] || Date.now() - inicio > MAX_MS) {
      truncated = true;
      break;
    }
    let res;
    try {
      res = await pedirScryfall(url);
    } catch {
      return { error: 'Scryfall no respondió a tiempo.', status: 504 };
    }
    if (res.status === 429) return { error: 'Scryfall limitó las consultas; prueba en unos segundos.', status: 429 };
    if (res.status === 404) {
      if (paginas === 0) return { error: 'Tag no encontrado en Scryfall.', status: 404, notFound: true };
      break;
    }
    if (!res.ok) return { error: 'Scryfall no respondió a la búsqueda del tag.', status: 502 };
    const data = await res.json().catch(() => null);
    if (!data || !Array.isArray(data.data)) return { error: 'Scryfall no devolvió resultados.', status: 502 };

    if (paginas === 0) total = Number(data.total_cards) || data.data.length;
    for (const c of data.data) {
      if (k === 'oracle') {
        if (c.oracle_id) ids.add(String(c.oracle_id).toLowerCase());
        if (c.name) {
          const n = norm(c.name);
          names.add(n);
          const cara = n.split(' // ')[0];
          if (cara !== n) names.add(cara);
        }
      } else {
        for (const id of idsIlustracion(c)) ids.add(id);
      }
    }
    paginas++;
    if (!data.has_more || !data.next_page) break;
    url = data.next_page;
  }

  // Si se agotó el tiempo antes de la primera página no hay nada útil que devolver.
  if (paginas === 0 && truncated) {
    return { error: 'Scryfall tardó demasiado en responder; prueba de nuevo.', status: 504 };
  }

  const datos = {
    kind: k,
    slug: s,
    ids: [...ids],
    names: k === 'oracle' ? [...names] : [],
    total,
    truncated,
  };
  // Un resultado incompleto (por tiempo o por tope de páginas) no se cachea:
  // así el siguiente intento vuelve a pedirlo en vez de quedar incompleto 24 h.
  if (!truncated && paginas > 0) {
    try {
      await redis.set(clave, JSON.stringify(datos), { ex: TTL_S });
    } catch {
      // La caché es una ayuda: si falla, la respuesta igual sirve.
    }
  }
  return { ...datos, cached: false };
}
