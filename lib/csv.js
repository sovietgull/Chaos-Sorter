// Exportación del inventario a CSV. El archivo generado se puede volver a importar en la app:
// las cabeceras usan los mismos nombres que acepta lib/parse.js (Binder Name, Set code, Quantity…).
// No guarda nada ni consulta al servidor: trabaja con las cartas que el navegador ya tiene cargadas.

// Una columna por dato: [título para la cabecera, cómo se obtiene el valor de la carta]
const COLUMNAS = [
  ['Binder Name', (c) => c.box || ''],
  ['Binder Type', () => 'binder'],
  ['Name', (c) => c.name || ''],
  ['Set code', (c) => c.set || ''],
  ['Set name', (c) => c.setName || ''],
  ['Collector number', (c) => c.number || ''],
  ['Foil', (c) => c.foil || ''],
  ['Rarity', (c) => c.rarity || ''],
  ['Quantity', (c) => (c.qty === undefined || c.qty === null ? 1 : c.qty)],
  ['Condition', (c) => c.condition || ''],
  ['Language', (c) => c.language || ''],
  ['Price', (c) => (c.price === undefined || c.price === null ? '' : c.price)],
  ['Currency', (c) => c.currency || ''],
  ['Misprint', (c) => (c.misprint ? 'true' : '')],
  ['Altered', (c) => (c.altered ? 'true' : '')],
  ['Signed', (c) => (c.signed ? 'true' : '')],
  ['Proxy', (c) => (c.proxy ? 'true' : '')],
  ['Scryfall ID', (c) => c.scryfallId || ''],
  ['ManaBox ID', (c) => c.manaboxId || ''],
  ['Added', (c) => c.added || ''],
];

// Escapa una celda: comillas dobles alrededor si trae coma, comilla o salto de línea.
function celda(valor) {
  const s = valor === undefined || valor === null ? '' : String(valor);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const texto = (v) => String(v ?? '');
const comparar = (a, b) => a.localeCompare(b, 'es', { sensitivity: 'base', numeric: true });

/**
 * Devuelve las cartas que pertenecen a alguno de los administradores y binders elegidos.
 * `owners` son ids de administrador y `boxes` claves "dueño|AA-001" (los códigos se repiten
 * entre administradores, así que el binder siempre se identifica junto con su dueño).
 */
export function seleccionarCartas(cards, owners, boxes) {
  const duenos = new Set(owners || []);
  const binders = new Set(boxes || []);
  return (cards || []).filter((c) => duenos.has(c.owner) && binders.has(`${c.owner}|${c.box}`));
}

/** Genera el texto CSV completo (cabecera + una fila por carta), ordenado para que sea estable. */
export function construirCsv(cards) {
  const filas = [...(cards || [])].sort(
    (a, b) =>
      comparar(texto(a.owner), texto(b.owner)) ||
      comparar(texto(a.box), texto(b.box)) ||
      comparar(texto(a.name), texto(b.name)) ||
      comparar(texto(a.set), texto(b.set)) ||
      comparar(texto(a.number), texto(b.number))
  );
  const lineas = [COLUMNAS.map(([titulo]) => celda(titulo)).join(',')];
  for (const carta of filas) lineas.push(COLUMNAS.map(([, valor]) => celda(valor(carta))).join(','));
  return `${lineas.join('\r\n')}\r\n`;
}
