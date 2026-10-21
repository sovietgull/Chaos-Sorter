// Utilidades compartidas entre el servidor y el navegador (sin dependencias).
// Están aquí para no repetir la misma lógica en varios archivos.

/** Código de binder válido: dos letras, guion y tres dígitos (AA-001, AA-002… tras AA-999 sigue AB-001). */
export const BINDER_RE = /^[A-Z]{2}-\d{3}$/;
export const normBinder = (s) => String(s ?? '').trim().toUpperCase();
export const isBinderCode = (s) => BINDER_RE.test(normBinder(s));

/** Scryfall ID (UUID). */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Nombre limpio: Unicode NFC, sin espacios de más. */
export const cleanName = (s) => String(s ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');
/** Clave para comparar nombres: limpio y en minúsculas. */
export const norm = (s) => cleanName(s).toLowerCase();

/**
 * Orden por defecto del inventario: nombre → set → número → propietario → binder.
 * rank = { dueño: posición } fija el orden de los propietarios (el principal primero).
 */
export function compareCards(a, b, rank = {}) {
  return (
    a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }) ||
    String(a.set || '').localeCompare(String(b.set || '')) ||
    String(a.number || '').localeCompare(String(b.number || ''), undefined, { numeric: true }) ||
    (rank[a.owner] ?? 0) - (rank[b.owner] ?? 0) ||
    String(a.box || '').localeCompare(String(b.box || ''))
  );
}
