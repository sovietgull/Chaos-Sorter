// Sugerencias de impresiones para "Agregar carta": mientras se escribe un nombre, el servidor
// pregunta a Scryfall qué cartas existen y, para la más probable, todas sus impresiones (sets).
//  - GET /cards/autocomplete        → nombres que empiezan con lo escrito (máx. 20)
//  - GET /cards/search?q=!"Nombre"  → impresiones de ese nombre exacto (unique=prints)
//  - GET /cards/:set/:número        → impresión exacta por código de colección (escáner)
//  - GET /sets                      → lista de sets para validar/corregir el código leído
// Lo usa SOLO la ruta /api/lookup (administradores). Los resultados se cachean en memoria unos
// minutos para no repetir consultas mientras se escribe.

import { parseCodigo } from '@/lib/scanText';

const AUTOCOMPLETE = 'https://api.scryfall.com/cards/autocomplete';
const SEARCH = 'https://api.scryfall.com/cards/search';
const NAMED = 'https://api.scryfall.com/cards/named';
const CARDS = 'https://api.scryfall.com/cards';
const SETS = 'https://api.scryfall.com/sets';
const HEADERS = { 'User-Agent': 'CaosSorter/1.0', Accept: 'application/json' };
const TIMEOUT_MS = 6000; // tope por consulta a Scryfall (la función de Vercel no debe quedarse colgada)
const PRESUPUESTO_MS = 8000; // tope total del escáner por petición (Vercel corta cerca de 10 s)
const TTL_MS = 10 * 60 * 1000; // cuánto vale una respuesta en la caché
const MAX_CACHE = 100; // consultas distintas que se recuerdan
const MAX_NOMBRES = 8; // nombres alternativos que se devuelven al navegador
const MAX_PRINTS = 175; // impresiones que se devuelven (es el máximo de una página de Scryfall)

const cache = new Map(); // consulta normalizada -> { expira, datos }
const enCurso = new Map(); // consulta -> promesa (une peticiones simultáneas de lo mismo)

const limpia = (s) => String(s || '').trim().replace(/\s+/g, ' ');

/** Consulta a Scryfall con un tope de tiempo; devuelve null si no responde (red o timeout). */
async function pedirScryfall(url, limiteMs = TIMEOUT_MS) {
  const tope = Math.max(1, Math.min(TIMEOUT_MS, Number(limiteMs) || TIMEOUT_MS));
  try {
    return await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(tope) });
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
async function consultarCarta(q, limiteMs = TIMEOUT_MS) {
  const res = await pedirScryfall(`${NAMED}?fuzzy=${encodeURIComponent(q)}`, limiteMs);
  if (!res) return { error: 'Scryfall no respondió a tiempo.', status: 504 };
  if (res.status === 404) return { error: 'No se encontró una carta con ese nombre.', status: 404 };
  if (res.status === 429) return { error: 'Scryfall limitó las consultas; prueba en unos segundos.', status: 429 };
  if (!res.ok) return { error: 'Scryfall no respondió a la búsqueda de la carta.', status: 502 };
  const c = await res.json().catch(() => null);
  if (!c?.name) return { error: 'Scryfall no devolvió una carta.', status: 502 };
  return proyectar(c);
}

/* ------------------------------------------------------------------ */
/* Búsqueda por código de colección (escáner)                          */
/* ------------------------------------------------------------------ */

let setsCache = null; // { expira, datos: [{ code, name, released, icon }] }

/** Lista de sets de Scryfall, cacheada 24 h. La usan el escáner y /api/sets. */
export async function obtenerSets() {
  if (setsCache && setsCache.expira > Date.now()) return setsCache.datos;
  const res = await pedirScryfall(SETS);
  if (!res || !res.ok) return [];
  const data = await res.json().catch(() => null);
  const lista = (Array.isArray(data?.data) ? data.data : [])
    .map((s) => ({
      code: String(s.code || '').toUpperCase(),
      name: String(s.name || ''),
      released: String(s.released_at || ''),
      icon: String(s.icon_svg_uri || ''),
    }))
    .filter((s) => s.code);
  if (lista.length) setsCache = { expira: Date.now() + 24 * 60 * 60 * 1000, datos: lista };
  return lista;
}

function distancia(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const fila = [i];
    for (let j = 1; j <= n; j++) {
      const costo = a[i - 1] === b[j - 1] ? 0 : 1;
      fila[j] = Math.min(prev[j] + 1, fila[j - 1] + 1, prev[j - 1] + costo);
    }
    prev = fila;
  }
  return prev[n];
}

/** Corrige un código de set leído por OCR contra los códigos reales de Scryfall. */
function corregirCodigo(token, sets) {
  const t = String(token || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (t.length < 2) return [];
  if (!sets.length) return [t];
  const codigos = sets.map((s) => s.code);
  if (codigos.includes(t)) return [t];
  const candidatos = [];
  for (const code of codigos) {
    if (Math.abs(code.length - t.length) > 1) continue;
    const d = distancia(t, code);
    if (d <= 2) candidatos.push({ code, d });
  }
  candidatos.sort((a, b) => a.d - b.d);
  return candidatos.slice(0, 3).map((c) => c.code);
}

/**
 * Variantes razonables del número leído. Scryfall no usa ceros a la
 * izquierda ("0395" en la carta es "395" en la API) y los sufijos de letra
 * van en minúscula ("150a"), así que esas variantes se prueban primero.
 */
function variantesNumero(numero) {
  const base = String(numero || '').trim().toUpperCase().replace(/[★*]+$/, '');
  if (!base) return [];
  const sinCeros = base.replace(/^0+(?=\d)/, '');
  const vars = [];
  const agregar = (v) => { if (v && !vars.includes(v)) vars.push(v); };
  agregar(sinCeros.toLowerCase());
  agregar(sinCeros);
  agregar(base.toLowerCase());
  agregar(base);
  return vars.slice(0, 4);
}

/** Busca una impresión exacta en Scryfall: /cards/{set}/{número}. */
async function buscarExacto(set, numero, limiteMs = TIMEOUT_MS) {
  const url = `${CARDS}/${encodeURIComponent(String(set).toLowerCase())}/${encodeURIComponent(String(numero))}`;
  const res = await pedirScryfall(url, limiteMs);
  if (!res) return { error: 'Scryfall no respondió a tiempo.', status: 504 };
  if (res.status === 404) return { missing: true };
  if (res.status === 429) return { error: 'Scryfall limitó las consultas; prueba en unos segundos.', status: 429 };
  if (!res.ok) return { error: 'Scryfall no respondió a la búsqueda por código.', status: 502 };
  const c = await res.json().catch(() => null);
  if (!c?.name) return { missing: true };
  return { carta: proyectar(c) };
}

/**
 * Busca una carta por el código de colección leído en la parte inferior.
 * Corrige el set contra la lista real y prueba pocas variantes del número.
 * Devuelve la carta con { source: 'code' } o { error, status, parsed }.
 */
export async function suggestCardByCode({ codeText = '', set = '', number = '', inicio = Date.now() } = {}) {
  const sets = await obtenerSets();
  const parsed = codeText ? parseCodigo(codeText, sets.map((s) => s.code)) : null;

  const pedidosSet = [];
  if (set) pedidosSet.push(set);
  if (parsed?.set) pedidosSet.push(parsed.set);
  if (parsed?.setHints) pedidosSet.push(...parsed.setHints);

  const candidatosSet = [];
  for (const t of pedidosSet) {
    for (const c of corregirCodigo(t, sets)) {
      if (!candidatosSet.includes(c)) candidatosSet.push(c);
    }
  }

  const pedidosNum = [];
  if (number) pedidosNum.push(number);
  if (parsed?.number) pedidosNum.push(parsed.number);
  if (parsed?.numbers) pedidosNum.push(...parsed.numbers);

  const candidatosNum = [];
  for (const n of pedidosNum) {
    for (const v of variantesNumero(n)) {
      if (!candidatosNum.includes(v)) candidatosNum.push(v);
    }
  }

  if (!candidatosSet.length || !candidatosNum.length) {
    return { error: 'No se leyó un código de colección completo.', status: 404, parsed };
  }

  // Confianza alta solo si el set se leyó exacto (no corregido) y el número
  // coincide con el leído. Si no, el cliente verifica el nombre antes de
  // agregar la carta, para no confiar en un código dudoso.
  const normalNum = (v) =>
    String(v || '').toUpperCase().replace(/[★*]+$/, '').replace(/^0+(?=\d)/, '').toLowerCase();
  const confianzaDe = (setFinal, numFinal) => {
    const setLeido = String(parsed?.set || '').toUpperCase();
    const numLeido = String(parsed?.number || number || '');
    // El código de idioma es la señal de que se leyó la línea de colección
    // completa y no un número suelto del arte ("BRB 4", por ejemplo).
    return !!parsed?.language &&
      !!setLeido &&
      setLeido === String(setFinal).toUpperCase() &&
      normalNum(numLeido) === normalNum(numFinal)
      ? 'alta'
      : 'media';
  };

  const pares = [];
  for (const s of candidatosSet.slice(0, 4)) {
    for (const n of candidatosNum.slice(0, 2)) pares.push({ set: s, number: n });
  }

  for (let i = 0; i < Math.min(pares.length, 6); i++) {
    const { set: s, number: n } = pares[i];
    const clave = `code:${s}:${n}`;
    const hit = cache.get(clave);
    if (hit && hit.expira > Date.now()) {
      return {
        ...hit.datos,
        source: 'code',
        confianza: confianzaDe(hit.datos.set || s, hit.datos.number || n),
        parsed,
      };
    }
    // Presupuesto total: no se encadenan consultas si Vercel va a cortar.
    const restante = PRESUPUESTO_MS - (Date.now() - inicio);
    if (restante < 250) break;
    if (i > 0) await new Promise((r) => setTimeout(r, 90));
    const res = await buscarExacto(s, n, restante);
    if (res.carta) {
      const datos = { ...res.carta, source: 'code', set: s, number: n };
      guardar(clave, datos);
      return { ...datos, confianza: confianzaDe(s, n), parsed };
    }
    if (res.error) return { error: res.error, status: res.status, parsed };
  }

  return { error: 'No se encontró la carta por el código de colección.', status: 404, parsed };
}

/** Corrige un nombre mal leído usando el autocompletado de Scryfall (prefijo). */
async function corregirNombre(nombre, limiteMs = TIMEOUT_MS) {
  const q = limpia(nombre);
  if (q.length < 3) return '';
  const primera = q.split(' ')[0];
  if (primera.length < 3) return '';
  const res = await pedirScryfall(`${AUTOCOMPLETE}?q=${encodeURIComponent(primera)}`, limiteMs);
  if (!res || !res.ok) return '';
  const data = await res.json().catch(() => null);
  const nombres = (Array.isArray(data?.data) ? data.data : []).map(limpia).filter(Boolean);
  if (!nombres.length) return '';
  let mejor = '';
  let mejorD = Infinity;
  for (const n of nombres) {
    const d = distancia(q.toLowerCase(), n.toLowerCase());
    if (d < mejorD) { mejor = n; mejorD = d; }
  }
  return mejorD <= 3 ? mejor : '';
}

/**
 * Cuando el número leído no coincide exacto, busca entre las impresiones de
 * la misma carta la que está a un solo dígito de distancia ("209" → "289").
 * Es el error típico del OCR en la línea pequeña. Solo se acepta si hay un
 * único candidato: si hay empate, se prefiere no adivinar.
 */
async function buscarImpresionAproximada(nombre, numero, set, inicio) {
  const normal = (v) => String(v || '').toUpperCase().replace(/[★*]+$/, '').replace(/^0+(?=\d)/, '').toLowerCase();
  const leido = normal(numero);
  // Un número de 1-2 dígitos se parece a demasiadas cosas.
  if (leido.replace(/\D/g, '').length < 3) return null;
  const restante = PRESUPUESTO_MS - (Date.now() - inicio);
  if (restante < 250) return null;

  const q = `!"${nombre}"`;
  const url = `${SEARCH}?q=${encodeURIComponent(q)}&unique=prints&order=released&dir=asc`;
  const res = await pedirScryfall(url, restante);
  if (!res || !res.ok) return null;
  const data = await res.json().catch(() => null);
  let lista = (Array.isArray(data?.data) ? data.data : []).filter((c) => c?.name);
  if (!lista.length) return null;

  if (set) {
    const filtrada = lista.filter((c) => String(c.set || '').toUpperCase() === String(set).toUpperCase());
    if (filtrada.length) lista = filtrada;
  } else if (lista.length > 12) {
    // Sin set, solo se intenta con cartas de pocas impresiones.
    return null;
  }

  let mejor = null;
  let segundo = null;
  for (const c of lista) {
    const d = distancia(leido, normal(c.collector_number));
    if (!mejor || d < mejor.d) {
      segundo = mejor;
      mejor = { carta: c, d };
    } else if (!segundo || d < segundo.d) {
      segundo = { carta: c, d };
    }
  }
  if (!mejor || mejor.d !== 1) return null;
  if (segundo && segundo.d <= mejor.d) return null;
  return proyectar(mejor.carta);
}

/** Busca una impresión por nombre exacto + número de colección (cartas viejas). */
async function consultarNombreNumero(nombre, numero, inicio = Date.now(), set = '') {
  let ultimoError = null;
  // Se prueban las variantes del número ("0395" → "395") porque Scryfall
  // guarda los números sin ceros a la izquierda.
  for (const variante of variantesNumero(numero)) {
    const restante = PRESUPUESTO_MS - (Date.now() - inicio);
    if (restante < 250) break;
    const q = `!"${nombre}" number:${variante}`;
    const url = `${SEARCH}?q=${encodeURIComponent(q)}&order=released&dir=asc`;
    const res = await pedirScryfall(url, restante);
    if (!res) return { error: 'Scryfall no respondió a tiempo.', status: 504 };
    if (res.status === 429) return { error: 'Scryfall limitó las consultas; prueba en unos segundos.', status: 429 };
    if (res.status === 404) { ultimoError = { error: 'No se encontró esa impresión.', status: 404 }; continue; }
    if (!res.ok) return { error: 'Scryfall no respondió a la búsqueda por nombre y número.', status: 502 };
    const data = await res.json().catch(() => null);
    const lista = (Array.isArray(data?.data) ? data.data : []).filter((c) => c?.name);
    if (!lista.length) { ultimoError = { error: 'No se encontró esa impresión.', status: 404 }; continue; }
    lista.sort((a, b) => String(a.released_at || '').localeCompare(String(b.released_at || '')));
    return proyectar(lista[0]);
  }
  const aproximada = await buscarImpresionAproximada(nombre, numero, set, inicio);
  if (aproximada) return aproximada;
  return ultimoError || { error: 'No se encontró esa impresión.', status: 404 };
}

/**
 * Busca UNA carta para el escáner.
 * Primero intenta por código inferior; si no alcanza, por nombre aproximado.
 * Si hay número de colección, cruza nombre corregido + número para las cartas
 * viejas que no imprimen el set. Devuelve { source: 'code' | 'name+number' | 'name' }.
 */
export async function suggestCard({ name = '', set = '', number = '', codeText = '', setFiltro = '' } = {}) {
  const inicio = Date.now();
  const restante = () => Math.max(1, PRESUPUESTO_MS - (Date.now() - inicio));
  let parsed = null;

  // El camino por código solo tiene sentido si hay un texto inferior o un set.
  // Un número suelto se resuelve mejor cruzado con el nombre (cartas viejas).
  if (codeText || set) {
    const porCodigo = await suggestCardByCode({ codeText, set, number, inicio });
    if (porCodigo.name) return porCodigo;
    parsed = porCodigo.parsed || null;
    if (porCodigo.status === 429) return porCodigo;
  }

  const q = limpia(name);
  if (q.length < 3) {
    return { error: 'No se pudo identificar la carta.', status: 404, parsed };
  }

  const clave = `scan:${q.toLowerCase()}${number ? ':' + number : ''}`;
  const hit = cache.get(clave);
  if (hit && hit.expira > Date.now()) return { ...hit.datos };
  if (enCurso.has(clave)) return enCurso.get(clave);

  const promesa = (async () => {
    const directo = await consultarCarta(q, restante());
    if (directo.status === 429) return { ...directo, parsed };

    let nombreCorregido = '';
    if (!directo.error) nombreCorregido = directo.name;
    else if (directo.status === 404) nombreCorregido = await corregirNombre(q, restante());

    if (number && nombreCorregido) {
      const porNumero = await consultarNombreNumero(nombreCorregido, number, inicio, parsed?.set || setFiltro);
      if (!porNumero.error) {
        const salida = { ...porNumero, source: 'name+number' };
        guardar(clave, salida);
        return salida;
      }
      if (porNumero.status === 429) return { ...porNumero, parsed };
      // Se leyó un número: no se acepta una impresión distinta solo por el
      // nombre. Antes, "Thespian's Stage 395" podía terminar como 2XM 327.
      return { error: 'No se encontró la impresión con ese número.', status: 404, parsed };
    }

    if (!directo.error) {
      const salida = { ...directo, source: 'name' };
      guardar(clave, salida);
      return salida;
    }

    if (nombreCorregido) {
      const porNombre = await consultarCarta(nombreCorregido, restante());
      if (!porNombre.error) {
        const salida = { ...porNombre, source: 'name' };
        guardar(clave, salida);
        return salida;
      }
    }

    return { ...directo, parsed };
  })()
    .catch(() => ({ error: 'No se pudo consultar Scryfall.', status: 502, parsed }))
    .finally(() => enCurso.delete(clave));

  enCurso.set(clave, promesa);
  return promesa;
}

