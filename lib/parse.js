// Lectura de los archivos de importación: JSON, CSV (exportación de ManaBox u otro con cabecera) y texto plano.
// parseImport() devuelve { format, items }; cada item trae nombre, cantidad y los datos extra que vengan informados
// (set, número, foil, Scryfall ID, binder del archivo, etc.). No guarda nada: eso lo hace lib/db.js.

import { BINDER_RE } from '@/lib/shared';

// Alias de columnas/claves aceptadas (se comparan sin mayúsculas, espacios ni símbolos)
const ALIASES = {
  name: ['name', 'nombre', 'carta', 'card', 'cardname'],
  qty: ['quantity', 'cantidad', 'qty', 'copias', 'count'],
  set: ['setcode', 'set', 'codigoset', 'codigodeset', 'edicion'],
  setName: ['setname', 'nombreset', 'nombredeset', 'nombreedicion'],
  number: ['collectornumber', 'number', 'numero', 'nro', 'numerocoleccion', 'collector'],
  foil: ['foil'],
  rarity: ['rarity', 'rareza'],
  manaboxId: ['manaboxid'],
  scryfallId: ['scryfallid'],
  price: ['purchaseprice', 'price', 'precio'],
  currency: ['purchasepricecurrency', 'currency', 'moneda'],
  misprint: ['misprint'],
  altered: ['altered'],
  signed: ['signed'],
  proxy: ['proxy'],
  condition: ['condition', 'condicion', 'estado'],
  language: ['language', 'idioma', 'lang'],
  added: ['added', 'agregada', 'fecha'],
  binder: ['bindername', 'binder', 'caja'], // 'caja' se acepta por compatibilidad con archivos antiguos
  binderType: ['bindertype'],
};

const slug = (s) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');

const LOOKUP = {};
for (const [field, names] of Object.entries(ALIASES)) for (const n of names) LOOKUP[n] = field;

const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const isTrue = (v) => v === true || ['true', 'yes', 'si', '1', 'x'].includes(slug(v));

/** Limpia un registro: deja solo los datos que realmente vienen informados. */
function cleanRecord(r) {
  const out = { name: str(r.name) };
  const q = parseInt(r.qty, 10);
  out.qty = q > 0 ? q : 1;

  const set = str(r.set).toUpperCase();
  if (set) out.set = set;
  const setName = str(r.setName);
  if (setName) out.setName = setName;
  const number = str(r.number);
  if (number) out.number = number;

  const f = slug(r.foil);
  if (f.includes('etched')) out.foil = 'etched';
  else if (f === 'foil' || isTrue(r.foil)) out.foil = 'foil';

  const rarity = str(r.rarity).toLowerCase();
  if (rarity) out.rarity = rarity;
  const condition = str(r.condition).toLowerCase().replace(/\s+/g, '_');
  if (condition) out.condition = condition;
  const language = str(r.language).toLowerCase();
  if (language) out.language = language;

  const manaboxId = str(r.manaboxId);
  if (manaboxId) out.manaboxId = manaboxId;
  const scryfallId = str(r.scryfallId);
  if (scryfallId) out.scryfallId = scryfallId;
  const added = str(r.added);
  if (added) out.added = added;

  const price = parseFloat(str(r.price).replace(',', '.'));
  if (Number.isFinite(price) && price > 0) {
    out.price = price;
    const cur = str(r.currency).toUpperCase();
    if (cur) out.currency = cur;
  }

  for (const flag of ['misprint', 'altered', 'signed', 'proxy']) {
    if (isTrue(r[flag])) out[flag] = true;
  }

  // Binder indicado en el archivo: solo si sigue el formato AA-001 y (si hay tipo) es de tipo binder
  const binder = str(r.binder).toUpperCase();
  const binderType = slug(r.binderType);
  if (BINDER_RE.test(binder) && (!binderType || binderType === 'binder')) out.box = binder;
  return out;
}

/** Convierte un objeto con claves variadas (name, Set code, etc.) en un registro limpio. */
function mapRecord(obj) {
  const raw = {};
  for (const [k, v] of Object.entries(obj || {})) {
    const field = LOOKUP[slug(k)];
    if (field && raw[field] === undefined) raw[field] = v;
  }
  return cleanRecord(raw);
}

function detectFormat(content, filename = '') {
  const f = filename.toLowerCase();
  if (f.endsWith('.json')) return 'json';
  if (f.endsWith('.csv')) return 'csv';
  if (f.endsWith('.txt')) return 'txt';
  const t = content.trim();
  return t.startsWith('[') || t.startsWith('{') ? 'json' : 'txt';
}

/**
 * Texto plano. Formatos aceptados por línea:
 *   1 Dark Ritual (A25) 82        (escáner ManaBox: cantidad, nombre, (set) número)
 *   1 The One Ring (LTR) 246 *F*  (opcional *F* foil / *E* etched)
 *   3x Nombre  |  3 Nombre  |  Nombre
 *   Nombre (SET) 123
 */
function parseTxt(content) {
  const items = [];
  const withSet =
    /^(?:(\d{1,3})\s*[xX]?\s+)?(.+?)\s+\(([A-Za-z0-9]{2,6})\)(?:\s+([^\s*]+))?(?:\s+\*([FEfe])\*)?$/;
  const withQty = /^(\d{1,3})\s*[xX]?\s+(.+)$/;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    let m = line.match(withSet);
    if (m) {
      items.push(
        cleanRecord({
          name: m[2],
          qty: m[1],
          set: m[3],
          number: m[4],
          foil: m[5] ? (m[5].toLowerCase() === 'e' ? 'etched' : 'foil') : '',
        })
      );
      continue;
    }
    m = line.match(withQty);
    items.push(cleanRecord(m ? { name: m[2], qty: m[1] } : { name: line }));
  }
  return items;
}

function parseJson(content) {
  let data = JSON.parse(content);
  if (!Array.isArray(data)) {
    if (data && Array.isArray(data.cards)) data = data.cards;
    else if (data && typeof data === 'object')
      data = Object.entries(data).map(([name, qty]) => ({ name, qty }));
    else throw new Error('El JSON debe ser una lista de cartas');
  }
  return data.map((it) =>
    typeof it === 'string' ? cleanRecord({ name: it }) : mapRecord(it)
  );
}

function csvRows(text) {
  const first = text.split(/\r?\n/, 1)[0] || '';
  const delim = [',', ';', '\t'].sort(
    (a, b) => first.split(b).length - first.split(a).length
  )[0];
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

function parseCsv(content) {
  const rows = csvRows(content.replace(/^\uFEFF/, ''));
  if (!rows.length) return [];
  const fields = rows[0].map((h) => LOOKUP[slug(h)]);
  if (fields.includes('name')) {
    // Con cabecera (ej. exportación de ManaBox): cada columna conocida se guarda, las demás se ignoran
    return rows.slice(1).map((r) => {
      const raw = {};
      fields.forEach((f, i) => {
        if (f && raw[f] === undefined) raw[f] = r[i];
      });
      return cleanRecord(raw);
    });
  }
  // Sin cabecera: columna 1 = nombre, columna 2 = cantidad (opcional)
  return rows.map((r) => {
    const qty = (r[1] || '').trim();
    return cleanRecord({ name: r[0], qty: /^\d+$/.test(qty) ? qty : 1 });
  });
}

export function parseImport(content, format, filename) {
  const fmt = !format || format === 'auto' ? detectFormat(content, filename) : format;
  const items =
    fmt === 'json' ? parseJson(content) : fmt === 'csv' ? parseCsv(content) : parseTxt(content);
  return { format: fmt, items: items.filter((i) => i.name) };
}
