// Sugerencias de impresiones para "Agregar carta": mientras se escribe un nombre, el servidor
// pregunta a Scryfall qué cartas existen y, para la más probable, todas sus impresiones (sets).
//  - GET /cards/autocomplete        → nombres que empiezan con lo escrito (máx. 20)
//  - GET /cards/search?q=!"Nombre"  → impresiones de ese nombre exacto (unique=prints)
// Lo usa SOLO la ruta /api/lookup (administradores). Los resultados se cachean en memoria unos
// minutos para no repetir consultas mientras se escribe.

const AUTOCOMPLETE = 'https://api.scryfall.com/cards/autocomplete';
const SEARCH = 'https://api.scryfall.com/cards/search';
const NAMED = 'https://api.scryfall.com/cards/named';
const HEADERS = { 'User-Agent': 'CaosSorter/1.0', Accept: 'application/json' };
const TIMEOUT_MS = 6000; // tope por consulta a Scryfall (la función de Vercel no debe quedarse colgada)
const TTL_MS = 10 * 60 * 1000; // cuánto vale una respuesta en la caché
const MAX_CACHE = 100; // consultas distintas que se recuerdan
const MAX_NOMBRES = 8; // nombres alternativos que se devuelven al navegador
const MAX_PRINTS = 175; // impresiones que se devuelven (es el máximo de una página de Scryfall)

const cache = new Map(); // consulta normalizada -> { expira, datos }
const enCurso = new Map(); // consulta -> promesa (une peticiones simultáneas de lo mismo)

const limpia = (s) => String(s || '').trim().replace(/\s+/g, ' ');

/** Consulta a Scryfall con un tope de tiempo; devuelve null si no responde (red o timeout). */
async function pedirScryfall(url) {
  try {
    return await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return null;
  }
}

/** Guarda una respuesta en la caché, descartando lo vencido y lo más antiguo si está llena. */
function guardar(clave, datos) {
  if (cache.size >= MAX_CACHE) {
    const ahora = Date.now();
    for (const [k, v] of cache) if (v.expira <= ahora) cache.delete(k);
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  }
  cache.set(clave, { expira: Date.now() + TTL_MS, datos });
}

/** Datos mínimos de una impresión que necesita la lista de sugerencias. */
function proyectar(c) {
  return {
    id: c?.id || '',
    name: c?.name || '',
    set: String(c?.set || '').toUpperCase(),
    setName: String(c?.set_name || ''),
    number: String(c?.collector_number || ''),
    rarity: String(c?.rarity || ''),
    released: c?.released_at ? String(c.released_at).slice(0, 4) : '',
    // Las cartas de doble cara traen la imagen en cada cara, no en la carta
    img: c?.image_uris?.small || c?.card_faces?.[0]?.image_uris?.small || '',
  };
}

/** Consulta a Scryfall: nombres que empiezan con el texto y, del más probable, sus impresiones. */
async function consultar(q) {
  const auto = await pedirScryfall(`${AUTOCOMPLETE}?q=${encodeURIComponent(q)}`);
  if (!auto) return { error: 'Scryfall no respondió a tiempo.', status: 504 };
  if (auto.status === 429) return { error: 'Scryfall limitó las consultas; prueba en unos segundos.', status: 429 };
  if (!auto.ok) return { error: 'Scryfall no respondió a la búsqueda de nombres.', status: 502 };
  const ad = await auto.json().catch(() => null);
  const nombres = (Array.isArray(ad?.data) ? ad.data : []).map((n) => limpia(n)).filter(Boolean);
  if (!nombres.length) return { name: '', names: [], prints: [], total: 0 };

  // Si lo escrito coincide exactamente con un nombre, se elige ese; si no, el primero (el más relevante).
  const objetivo = nombres.find((n) => n.toLowerCase() === q.toLowerCase()) || nombres[0];
  const url =
    `${SEARCH}?q=${encodeURIComponent('!"' + objetivo + '"')}` +
    '&unique=prints&order=released&dir=desc';
  const bus = await pedirScryfall(url);
  // 404 = Scryfall no encontró impresiones de ese nombre (no es un error de la app)
  if (!bus) return { error: 'Scryfall no respondió a tiempo.', status: 504 };
  if (bus.status === 404) return { name: objetivo, names: nombres.slice(0, MAX_NOMBRES), prints: [], total: 0 };
  if (bus.status === 429) return { error: 'Scryfall limitó las consultas; prueba en unos segundos.', status: 429 };
  if (!bus.ok) return { error: 'Scryfall no devolvió las impresiones de la carta.', status: 502 };
  const bd = await bus.json().catch(() => null);
  const prints = (Array.isArray(bd?.data) ? bd.data : [])
    .map(proyectar)
    .filter((p) => p.id && p.name);

  // Sin duplicados por id y con un tope (una carta puede tener muchísimas impresiones)
  const vistos = new Set();
  const lista = [];
  for (const p of prints) {
    if (vistos.has(p.id)) continue;
    vistos.add(p.id);
    lista.push(p);
    if (lista.length >= MAX_PRINTS) break;
  }
  const total = Math.max(Number(bd?.total_cards) || 0, lista.length);
  return { name: objetivo, names: nombres.slice(0, MAX_NOMBRES), prints: lista, total };
}

/**
 * Devuelve { name, names, prints, total } para el texto escrito en "Agregar carta".
 * - name: la carta que se muestra (la coincidencia exacta o la primera sugerencia)
 * - names: nombres alternativos (para cambiar de carta sin seguir escribiendo)
 * - prints: impresiones de `name`, de la más nueva a la más vieja
 * - total: todas las impresiones que informó Scryfall (puede ser mayor que prints si hay tope)
 * Si Scryfall falla devuelve { error, status }.
 */
export async function suggestPrintings(consulta) {
  const q = limpia(consulta);
  const clave = q.toLowerCase();
  const hit = cache.get(clave);
  if (hit && hit.expira > Date.now()) return hit.datos;
  if (enCurso.has(clave)) return enCurso.get(clave);

  const promesa = consultar(q)
    .catch(() => ({ error: 'No se pudo consultar Scryfall.', status: 502 }))
    .then((datos) => {
      if (!datos.error) guardar(clave, datos);
      return datos;
    })
    .finally(() => enCurso.delete(clave));

  enCurso.set(clave, promesa);
  return promesa;
}

/** Consulta difusa por nombre: Scryfall corrige errores chicos del OCR. */
async function consultarCarta(q) {
  const res = await pedirScryfall(`${NAMED}?fuzzy=${encodeURIComponent(q)}`);
  if (!res) return { error: 'Scryfall no respondió a tiempo.', status: 504 };
  if (res.status === 404) return { error: 'No se encontró una carta con ese nombre.', status: 404 };
  if (res.status === 429) return { error: 'Scryfall limitó las consultas; prueba en unos segundos.', status: 429 };
  if (!res.ok) return { error: 'Scryfall no respondió a la búsqueda de la carta.', status: 502 };
  const c = await res.json().catch(() => null);
  if (!c?.name) return { error: 'Scryfall no devolvió una carta.', status: 502 };
  return proyectar(c);
}

/**
 * Busca UNA carta por nombre aproximado (lo que leyó el escáner).
 * Devuelve { id, name, set, setName, number, rarity, released, img } o { error, status }.
 * Usa una clave de caché distinta a la de las sugerencias para no mezclar respuestas.
 */
export async function suggestCard(consulta) {
  const q = limpia(consulta);
  const clave = 'scan:' + q.toLowerCase();
  const hit = cache.get(clave);
  if (hit && hit.expira > Date.now()) return hit.datos;
  if (enCurso.has(clave)) return enCurso.get(clave);

  const promesa = consultarCarta(q)
    .catch(() => ({ error: 'No se pudo consultar Scryfall.', status: 502 }))
    .then((datos) => {
      if (!datos.error) guardar(clave, datos);
      return datos;
    })
    .finally(() => enCurso.delete(clave));

  enCurso.set(clave, promesa);
  return promesa;
}
