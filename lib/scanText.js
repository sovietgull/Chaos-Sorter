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

/**
 * Convierte el texto crudo del OCR en el nombre más probable de la carta.
 * La banda del nombre puede venir partida en dos líneas (nombres largos); se unen.
 * Si aparece la línea de tipo ("Creature — Human"), se corta ahí.
 */
export function limpiarNombre(texto) {
  const lineas = String(texto || '')
    .split(/\r?\n/)
    .map(limpiarLinea)
    .filter((linea) => pareceNombre(linea));
  if (!lineas.length) return '';

  const partes = [];
  for (const linea of lineas) {
    // Una línea de tipo solo corta si ya se leyó algo del nombre.
    if (partes.length && PALABRAS_TIPO.test(linea)) break;
    partes.push(linea);
    if (partes.length >= 2 || partes.join(' ').length >= 48) break;
  }

  let nombre = partes.join(' ').replace(/\s+/g, ' ').trim();
  // Si el OCR pegó el coste de maná al final ("Cyclonic Rift 3 U"), se quita.
  nombre = nombre.replace(/\s+(?:[0-9WUBRGCSX]+\s*)+$/i, '').trim();
  return nombre.slice(0, 70).trim();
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
