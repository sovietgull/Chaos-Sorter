// Funciones puras del escáner de cartas (sin cámara, sin red y sin React).
// Se usan en components/CardScanner.js y se prueban aparte:
//  - limpiarNombre()  → saca el nombre de la carta del texto que devuelve el OCR
//  - formatearLinea() → arma la línea "1 Nombre (SET) 123" que ya entiende el importador
//  - unirLineas()     → suma las cartas escaneadas al texto que ya hubiera en Importar

// Caracteres que Tesseract suele devolver de más (maná, bordes, decoración).
// Se conservan letras con acentos, números y la puntuación normal de un nombre.
const RUIDO = /[^A-Za-zÀ-ÖØ-öø-ÿ0-9'’,.\-:!?/ ]/g;

// Palabras que aparecen en la línea de tipo y no en el nombre de la carta.
const PALABRAS_TIPO =
  /\b(creature|instant|sorcery|enchantment|artifact|land|planeswalker|battle|legendary|basic|snow|world|kindred|tribal|token)\b/i;

const contarLetras = (texto) =>
  (String(texto || '').match(/[A-Za-zÀ-ÖØ-öø-ÿ]/g) || []).length;

/** Limpia una línea suelta del OCR: quita ruido, colapsa espacios y recorta puntuación. */
function limpiarLinea(linea) {
  return String(linea || '')
    .replace(RUIDO, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s'’,.\-:!?/]+|[\s'’,.\-:!?/]+$/g, '')
    .trim();
}

/** Descarta líneas que no pueden ser un nombre (coste de maná, números, adornos). */
function pareceNombre(linea) {
  // Una línea de solo símbolos de maná ("3 W U", "{2}{W}") no es un nombre.
  if (/^(?:[0-9WUBRGCSX]\s*)+$/i.test(linea)) return false;
  const letras = contarLetras(linea);
  if (letras < 3) return false;
  // Al menos el 60% de los caracteres útiles deben ser letras: así se descarta "3 W U".
  const utiles = linea.replace(/[^A-Za-zÀ-ÖØ-öø-ÿ0-9]/g, '').length;
  return utiles > 0 && letras / utiles >= 0.6;
}

/** Corta la línea en el primer número o letra suelta: saca el ruido del arte. */
function recortarNombreLinea(linea) {
  const tokens = linea.split(' ').filter(Boolean);
  const partes = [];
  for (const t of tokens) {
    if (/^\d+[A-Za-z]?$/.test(t)) break;
    if (/^[A-Za-z]$/.test(t) && partes.length) break;
    partes.push(t);
  }
  return partes.join(' ').trim();
}

/** Una segunda línea solo se une si parece una continuación limpia del nombre. */
function esContinuacion(linea) {
  const tokens = linea.split(' ').filter(Boolean);
  if (!tokens.length || tokens.length > 3) return false;
  if (PALABRAS_TIPO.test(linea)) return false;
  return tokens.filter((t) => t.length <= 2).length <= 1;
}

/**
 * Convierte el texto crudo del OCR en el nombre más probable de la carta.
 * Corta el ruido del arte, descarta líneas de tipo y une una continuación corta
 * (nombres largos partidos en dos líneas).
 */
export function limpiarNombre(texto) {
  const lineas = String(texto || '')
    .split(/\r?\n/)
    .map(limpiarLinea)
    .map(recortarNombreLinea)
    .filter((linea) => pareceNombre(linea));
  if (!lineas.length) return '';

  let nombre = lineas[0];
  if (lineas[1] && esContinuacion(lineas[1]) && (nombre + ' ' + lineas[1]).length <= 48) {
    nombre = `${nombre} ${lineas[1]}`;
  }

  nombre = nombre.replace(/\s+/g, ' ').trim();
  // Si el OCR pegó el coste de maná al final ("Cyclonic Rift 3 U"), se quita.
  nombre = nombre.replace(/\s+(?:[0-9WUBRGCSX]+\s*)+$/i, '').trim();
  return nombre.slice(0, 70).trim();
}

const IDIOMAS = new Set([
  'EN', 'ES', 'FR', 'DE', 'IT', 'PT', 'JA', 'KO', 'RU', 'ZH', 'ZHS', 'ZHT',
  'PH', 'HE', 'LA', 'GR', 'AR', 'SA', 'CS', 'PL', 'TR', 'CT', 'KR', 'TW',
]);

/**
 * Extrae los datos de la línea inferior de la carta: número de colección,
 * total, código de set, idioma y rareza. Devuelve también los tokens cercanos
 * al idioma o al número para que el servidor pueda corregir el set.
 *
 * Formatos reales que debe tolerar:
 *   123/300 R SPM EN
 *   0123 • SPM • EN
 *   123 SPM EN
 *   0010 ONE PH
 *   123a SLD EN
 */
export function parseCodigo(texto, setCodes = []) {
  const lineas = String(texto || '')
    .toUpperCase()
    .replace(/[•·|]/g, ' ')
    .replace(/[“”"'`]/g, ' ')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (!lineas.length) return null;

  const codigos = new Set((setCodes || []).map((c) => String(c).toUpperCase()));
  const todos = lineas.join(' ');
  const numeros = [...new Set([...todos.matchAll(/\b(\d{1,4}[A-Z]?)\b/g)].map((m) => m[1]))];

  // Número y total: primero el patrón "123/300".
  let number = '';
  let total = '';
  let lineaNumero = -1;
  for (let i = 0; i < lineas.length; i++) {
    const m = lineas[i].match(/\b(\d{1,4}[A-Z]?)\s*\/\s*(\d{1,4})\b/);
    if (m) {
      number = m[1];
      total = m[2];
      lineaNumero = i;
      break;
    }
  }

  // El set se busca SOLO en las líneas con código de idioma (o al lado).
  // Así no se confunde el nombre del artista ("TOM" → "TDM") con un set.
  const lineasIdioma = [];
  lineas.forEach((linea, i) => {
    const tokens = linea.match(/\b[A-Z]{2,3}\b/g) || [];
    if (tokens.some((t) => IDIOMAS.has(t))) lineasIdioma.push(i);
  });

  const indices = new Set();
  for (const i of lineasIdioma) {
    indices.add(i);
    if (i > 0) indices.add(i - 1);
    if (i + 1 < lineas.length) indices.add(i + 1);
  }

  const setHints = [];
  for (const i of indices) {
    const tokens = lineas[i].match(/\b[A-Z0-9]{2,5}\b/g) || [];
    for (const t of tokens) {
      if (IDIOMAS.has(t)) continue;
      if (/^\d+$/.test(t)) {
        if (!number) { number = t; lineaNumero = i; }
        continue;
      }
      if (/^\d{3,}/.test(t)) continue; // "123A" es un número, no un set
      setHints.push(t);
    }
  }

  // Sin idioma (cartas viejas): solo aceptar códigos de set EXACTOS que estén
  // en la misma línea que el número. Nunca palabras sueltas del texto legal.
  if (!setHints.length && codigos.size) {
    const i = lineaNumero >= 0 ? lineaNumero : -1;
    if (i >= 0) {
      const tokens = lineas[i].match(/\b[A-Z0-9]{2,5}\b/g) || [];
      for (const t of tokens) if (codigos.has(t)) setHints.push(t);
    }
  }

  // Si no hubo "123/300", elegir el primer número que no sea un año.
  if (!number) {
    const anio = /^(?:19|20)\d\d$/;
    const utiles = numeros.filter((n) => !anio.test(n));
    number = utiles[0] || '';
  }

  if (!number) return null;

  const setCandidates = [...new Set(setHints.filter((t) => (codigos.size ? codigos.has(t) : true)))];
  return {
    set: setCandidates[0] || '',
    number,
    total,
    tokens: [...new Set(todos.match(/\b[A-Z0-9]{2,5}\b/g) || [])],
    numbers: numeros,
    setCandidates,
    setHints: [...new Set(setHints)],
  };
}

/**
 * Línea de importación para una carta encontrada en Scryfall.
 * Devuelve "" si no hay nombre. Sin set queda solo "1 Nombre".
 */
export function formatearLinea(carta) {
  const nombre = String(carta?.name || '').replace(/\s+/g, ' ').trim();
  if (!nombre) return '';
  const set = String(carta?.set || '').trim().toUpperCase();
  const numero = String(carta?.number || '').trim();
  let linea = `1 ${nombre}`;
  if (set) linea += ` (${set})${numero ? ` ${numero}` : ''}`;
  return linea;
}

/** Agrega las líneas nuevas debajo de lo que ya hubiera escrito, sin tocar ese texto. */
export function unirLineas(nuevas, actual = '') {
  const base = String(actual || '').replace(/\s+$/, '');
  const lista = (Array.isArray(nuevas) ? nuevas : [])
    .map((linea) => String(linea || '').trim())
    .filter(Boolean);
  return [base, ...lista].filter(Boolean).join('\n');
}
