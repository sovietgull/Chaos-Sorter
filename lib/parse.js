const NAME_KEYS = ['name', 'nombre', 'carta', 'card'];
const QTY_KEYS = ['quantity', 'cantidad', 'qty', 'copias', 'count'];

export function detectFormat(content, filename = '') {
  const f = filename.toLowerCase();
  if (f.endsWith('.json')) return 'json';
  if (f.endsWith('.csv')) return 'csv';
  if (f.endsWith('.txt')) return 'txt';
  const t = content.trim();
  return t.startsWith('[') || t.startsWith('{') ? 'json' : 'txt';
}

function parseTxt(content) {
  const items = [];
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(\d+)\s*[xX]\s+(.+)$/); // "3x Nombre"
    items.push(m ? { name: m[2], qty: parseInt(m[1], 10) } : { name: line, qty: 1 });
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
  return data.map((it) => {
    if (typeof it === 'string') return { name: it, qty: 1 };
    const pick = (keys) => keys.map((k) => it?.[k]).find((v) => v !== undefined);
    return { name: pick(NAME_KEYS), qty: pick(QTY_KEYS) ?? 1 };
  });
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
  const rows = csvRows(content);
  if (!rows.length) return [];
  const head = rows[0].map((c) => c.trim().toLowerCase());
  const nameIdx = head.findIndex((h) => NAME_KEYS.includes(h));
  const hasHeader = nameIdx >= 0;
  const qtyIdx = hasHeader ? head.findIndex((h) => QTY_KEYS.includes(h)) : 1;
  const body = hasHeader ? rows.slice(1) : rows;
  return body.map((r) => {
    const name = r[hasHeader ? nameIdx : 0];
    const q = qtyIdx >= 0 ? (r[qtyIdx] || '').trim() : '';
    return { name, qty: /^\d+$/.test(q) ? parseInt(q, 10) : 1 };
  });
}

export function parseImport(content, format, filename) {
  const fmt = !format || format === 'auto' ? detectFormat(content, filename) : format;
  const items =
    fmt === 'json' ? parseJson(content) : fmt === 'csv' ? parseCsv(content) : parseTxt(content);
  return { format: fmt, items: items.filter((i) => i.name && String(i.name).trim()) };
}
