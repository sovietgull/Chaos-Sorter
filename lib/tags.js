// Resuelve términos de Scryfall que no están guardados en cada carta para la búsqueda
// del inventario. Se consultan a Scryfall cuando la búsqueda los pide y se cachean en Redis.
// La búsqueda local cruza los IDs devueltos con las cartas.
//
// - Oracle (otag:/function:/tag:): GET /cards/search?q=otag:<slug>&unique=cards
//   → oracle_id (cruce por oracleId, con el nombre como respaldo); hasta 30 páginas.
// - Arte (art:/atag:/arttag:): GET /cards/search?q=art:<slug>&unique=art
//   → illustration_id de cada cara; hasta 15 páginas.
// - is:<valor> no local (is:commander, is:partner, is:funny…):
//   GET /cards/search?q=is:<valor> con unique=cards (propiedades de la carta: oracle_id y
//   nombres) o unique=prints (propiedades de la impresión: id de Scryfall).
// - Clave válida de Scryfall no local (cube:, usd:, prints:…): kind 'scry', se manda la
//   expresión original con unique=prints y se cruza por scryfallId.
// Scryfall limita /cards/search a 2 peticiones por segundo: las consultas se encadenan con
// una pausa de 550 ms. El resultado se guarda 24 h en Redis.
import { redis } from '@/lib/db';
import { norm } from '@/lib/shared';

const SEARCH = 'https://api.scryfall.com/cards/search';
const HEADERS = { 'User-Agent': 'CaosSorter/1.0', Accept: 'application/json' };
const TTL_S = 24 * 60 * 60; // los tags de Tagger y los datos de Scryfall se actualizan a diario
const CACHE_PREFIX = 'tagq:v1:';
const GAP_MS = 550; // 2 peticiones/segundo como máximo
const MAX_MS = 45000; // tope total de una resolución (maxDuration de la ruta: 60 s)
const TIMEOUT_MS = 8000; // tope por página

// is:<valor> que dependen de la impresión concreta (se cruzan por scryfallId).
const IS_PRINTS = new Set(['funny', 'universesbeyond', 'default', 'atypical', 'borderless']);

const MAX_PAGES = { oracle: 30, art: 15, 'is:oracle': 30, 'is:prints': 40, scry: 25 };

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
    mode: typeof datos.mode === 'string' ? datos.mode : undefined,
    ids: datos.ids.map((x) => String(x).toLowerCase()),
    names: Array.isArray(datos.names) ? datos.names : [],
    total: Number(datos.total) || 0,
    truncated: !!datos.truncated,
  };
}

/**
 * Devuelve { kind, slug, mode?, ids, names, total, truncated, cached } o { error, status, notFound? }.
 * `kind` es 'oracle', 'art', 'is' (slug = valor de is:) o 'scry' (slug = expresión de Scryfall).
 */
export async function buscarTag(kind, slug) {
  const k = String(kind || '').trim().toLowerCase();
  const original = String(slug || '').trim();
  if (!['oracle', 'art', 'is', 'scry'].includes(k)) {
    return { error: 'Tipo de término inválido.', status: 400 };
  }

  let s;
  if (k === 'scry') {
    if (!original || original.length > 200 || /[\u0000-\u001f]/.test(original)) {
      return { error: 'El filtro no es válido.', status: 400 };
    }
    s = original;
  } else {
    s = original.toLowerCase();
    if (!/^[a-z0-9][a-z0-9_.-]{0,60}$/.test(s)) {
      return { error: k === 'is' ? 'El valor de is: no es válido.' : 'El tag no es válido.', status: 400 };
    }
  }

  const mode = k === 'is' ? (IS_PRINTS.has(s) ? 'prints' : 'oracle') : k === 'scry' ? 'prints' : undefined;
  const claveCache = `${CACHE_PREFIX}${k}:${k === 'scry' ? encodeURIComponent(s) : s}`;
  try {
    const hit = await redis.get(claveCache);
    if (hit) {
      const datos = normalizarCache(typeof hit === 'string' ? JSON.parse(hit) : hit);
      if (datos) return { ...datos, cached: true };
    }
  } catch {
    // Si Redis falla, se consulta Scryfall igual.
  }

  const inicio = Date.now();
  let q;
  let unique;
  let maxPaginas;
  if (k === 'oracle') {
    q = `otag:${s}`;
    unique = 'cards';
    maxPaginas = MAX_PAGES.oracle;
  } else if (k === 'art') {
    q = `art:${s}`;
    unique = 'art';
    maxPaginas = MAX_PAGES.art;
  } else if (k === 'is') {
    q = `is:${s}`;
    unique = mode === 'prints' ? 'prints' : 'cards';
    maxPaginas = mode === 'prints' ? MAX_PAGES['is:prints'] : MAX_PAGES['is:oracle'];
  } else {
    q = s;
    unique = 'prints';
    maxPaginas = MAX_PAGES.scry;
  }
  let url = `${SEARCH}?q=${encodeURIComponent(q)}&unique=${unique}&order=name`;

  const ids = new Set();
  const names = new Set();
  let total = 0;
  let truncated = false;
  let paginas = 0;

  for (;;) {
    if (paginas >= maxPaginas || Date.now() - inicio > MAX_MS) {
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
    if (res.status === 400) {
      const error = k === 'is'
        ? `Scryfall no reconoce «is:${s}».`
        : k === 'scry'
          ? 'Scryfall no reconoce ese filtro.'
          : 'Scryfall rechazó la búsqueda del tag.';
      return { error, status: 400, notFound: true };
    }
    if (res.status === 404) {
      if (paginas === 0) {
        // Una consulta válida sin resultados no es un error (kind 'scry').
        if (k === 'scry') {
          return { kind: k, slug: s, mode, ids: [], names: [], total: 0, truncated: false, cached: false };
        }
        const error = k === 'is' ? `No hay cartas para «is:${s}» en Scryfall.` : 'Tag no encontrado en Scryfall.';
        return { error, status: 404, notFound: true };
      }
      break;
    }
    if (!res.ok) {
      return { error: k === 'oracle' || k === 'art' ? 'Scryfall no respondió a la búsqueda del tag.' : 'Scryfall no respondió a la búsqueda.', status: 502 };
    }
    const data = await res.json().catch(() => null);
    if (!data || !Array.isArray(data.data)) return { error: 'Scryfall no devolvió resultados.', status: 502 };

    if (paginas === 0) total = Number(data.total_cards) || data.data.length;
    for (const c of data.data) {
      if (k === 'art') {
        for (const id of idsIlustracion(c)) ids.add(id);
      } else if (k === 'oracle' || (k === 'is' && mode === 'oracle')) {
        if (c.oracle_id) ids.add(String(c.oracle_id).toLowerCase());
        if (c.name) {
          const n = norm(c.name);
          names.add(n);
          const cara = n.split(' // ')[0];
          if (cara !== n) names.add(cara);
        }
      } else {
        // is: con mode 'prints' y scry: el ID de la impresión de Scryfall
        if (c.id) ids.add(String(c.id).toLowerCase());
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
    mode,
    ids: [...ids],
    names: k === 'oracle' || (k === 'is' && mode === 'oracle') ? [...names] : [],
    total,
    truncated,
  };
  // Un resultado incompleto (por tiempo o por tope de páginas) no se cachea:
  // así el siguiente intento vuelve a pedirlo en vez de quedar incompleto 24 h.
  if (!truncated && paginas > 0) {
    try {
      await redis.set(claveCache, JSON.stringify(datos), { ex: TTL_S });
    } catch {
      // La caché es una ayuda: si falla, la respuesta igual sirve.
    }
  }
  return { ...datos, cached: false };
}
