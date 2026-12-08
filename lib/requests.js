import { redis } from '@/lib/db';
import { BINDER_RE, cleanName, norm } from '@/lib/shared';

// Pedidos de cartas (la pestaña "Solicitadas"): una petición que alguien hace a UN administrador concreto.
// Se guardan en un hash aparte del inventario, sin tocar jamás las claves inv:<dueño>:* :
//   reqs:<dueño>       hash: id del pedido -> { requesterName, requesterOwner, name, set, number, foil, qty, createdAt }
//   reqs:counter       contador global de ids (se usa incr, así no hay colisiones)
//   reqs:hist:<dueño>  lista del HISTORIAL de pedidos aceptados por ese administrador; cada entrada es
//                      un JSON mínimo { name, requesterName } (sin copias, fecha, set ni binder, para
//                      gastar lo menos posible). Con tope de HIST_MAX: lo más viejo se descarta.
// Quién pidió: texto libre (invitado, con nombre) o usuario de la sesión (administrador):
// el nombre del administrador SIEMPRE sale de la sesión, nunca del cuerpo de la petición.

const kr = (owner) => `reqs:${owner}`;
const kh = (owner) => `reqs:hist:${owner}`;
const CONTADOR = 'reqs:counter';

export const MAX_QTY = 999;
export const HIST_MAX = 300; // tope de entradas del historial por administrador

/** Clave de identidad de un pedido: nombre + set + número + foil (como una fila del inventario, sin binder). */
function claveIdentidad(p) {
  return [
    norm(p.name),
    String(p.set || '').toLowerCase(),
    String(p.number || '').toLowerCase(),
    String(p.foil || '').toLowerCase(),
  ].join('|');
}

/** Quita TODOS los pedidos de un administrador y su historial (se usa al eliminar al administrador). */
export async function deleteRequests(owner) {
  await redis.del(kr(owner), kh(owner));
}

/**
 * Guarda en el historial una carta entregada (pedido aceptado): SOLO el nombre de la carta
 * y quién la pidió, para gastar el mínimo en la base de datos. La lista queda con lo más
 * nuevo primero y se recorta al tope (lo más viejo se descarta).
 */
export async function recordHistory(owner, ped) {
  const dato = JSON.stringify({ name: String(ped?.name || ''), requesterName: String(ped?.requesterName || '') });
  const p = redis.pipeline();
  p.lpush(kh(owner), dato);
  p.ltrim(kh(owner), 0, HIST_MAX - 1);
  await p.exec();
}

/** Historial de cartas entregadas por un administrador (lo más nuevo primero). */
export async function listHistory(owner) {
  const raw = (await redis.lrange(kh(owner), 0, HIST_MAX - 1)) || [];
  const out = [];
  for (const x of raw) {
    try {
      const d = typeof x === 'string' ? JSON.parse(x) : x;
      if (d && d.name) out.push({ name: String(d.name), requesterName: String(d.requesterName || '') });
    } catch { /* entrada corrupta: se ignora, no rompe el resto */ }
  }
  return out;
}

/**
 * Agrega un pedido a la bandeja de `dest` (dueño validado por la ruta que llama).
 * ped: { requesterName, requesterOwner, name, set?, number?, foil?, qty, createdAt }.
 * Si ya existe el mismo pedido (mismas persona + carta, incluso sin set) se suman las copias.
 * Devuelve el id del pedido.
 */
export async function addRequest(dest, ped) {
  const identidad = claveIdentidad(ped);

  const existentes = (await redis.hgetall(kr(dest))) || {};
  for (const [id, p] of Object.entries(existentes)) {
    if (!p) continue;
    if ((p.requesterOwner || '') !== (ped.requesterOwner || '')) continue;
    // Ambos invitados (sin requesterOwner): además los nombres deben coincidir
    if (!ped.requesterOwner && norm(p.requesterName || '') !== norm(ped.requesterName || '')) continue;
    if (claveIdentidad(p) !== identidad) continue;
    // El máximo de copias también se respeta al sumar un pedido repetido
    const nuevo = { ...p, qty: Math.min(MAX_QTY, (Number(p.qty) || 1) + ped.qty), createdAt: ped.createdAt };
    await redis.hset(kr(dest), { [id]: nuevo });
    return id;
  }

  const id = String(await redis.incr(CONTADOR));
  await redis.hset(kr(dest), { [id]: ped });
  return id;
}

/** Lista los pedidos que le hicieron a un dueño (sin ordenar; el navegador los muestra por fecha). */
export async function listRequests(owner) {
  const all = (await redis.hgetall(kr(owner))) || {};
  return Object.entries(all)
    .map(([id, p]) => ({ ...p, id: String(id) }))
    .sort((a, b) => (String(a.createdAt) || '').localeCompare(String(b.createdAt) || '') || (Number(a.id) - Number(b.id)));
}

/**
 * En qué binders de un inventario dado está la carta pedida (por nombre, con set, número y foil
 * si el pedido los trae). Es una función pura para poder llamarla igual desde findBinders
 * (un pedido) y desde la ruta GET (varios pedidos sobre el mismo inventario, sin repetir lecturas).
 */
export function pedBinders(cards, ped) {
  const identidad = claveIdentidad(ped);
  const binders = new Set();
  for (const row of Object.values(cards)) {
    if (!row || !row.box || !BINDER_RE.test(String(row.box))) continue;
    if (claveIdentidad(row) !== identidad) continue;
    binders.add(String(row.box));
  }
  return [...binders].sort();
}

/** En qué binders del inventario del dueño está la carta pedida. */
export async function findBinders(owner, ped) {
  const cards = (await redis.hgetall(`inv:${owner}:cards`)) || {};
  return pedBinders(cards, ped);
}

/**
 * Acepta un pedido: quita las copias pedidas del inventario del destinatario y borra el pedido
 * (para sincronizar el inventario sin pasos extra). Resta de los binders en orden de código y,
 * si una fila queda en 0 copias, la elimina; los conteos de binders bajan igual que al borrar
 * cartas a mano. Devuelve { deducted, tocados } o null si no existe; si el destinatario no tiene
 * NINGUNA copia de esa carta, devuelve { error } y no toca nada.
 */
export async function acceptRequest(owner, id) {
  const ped = await redis.hget(kr(owner), id);
  if (!ped) return null;
  const identidad = claveIdentidad(ped);
  const cards = (await redis.hgetall(`inv:${owner}:cards`)) || {};
  const filas = Object.entries(cards)
    .filter(([, row]) => row && claveIdentidad(row) === identidad)
    .sort((a, b) => String(a[1].box).localeCompare(String(b[1].box)));
  const disponibles = filas.reduce((a, [, row]) => a + (Number(row.qty) || 0), 0);
  if (!disponibles) return { error: 'No tienes ninguna copia de esa carta en tu inventario' };

  let porQuitar = Math.min(Number(ped.qty) || 1, disponibles);
  const p = redis.pipeline();
  const tocados = [];
  for (const [rid, row] of filas) {
    if (porQuitar <= 0) break;
    const restar = Math.min(porQuitar, Number(row.qty) || 0);
    const nuevo = (Number(row.qty) || 0) - restar;
    porQuitar -= restar;
    if (nuevo > 0) p.hset(`inv:${owner}:cards`, { [rid]: { ...row, qty: nuevo } });
    else p.hdel(`inv:${owner}:cards`, rid); // fila en 0 copias: fuera del inventario
    p.hincrby(`inv:${owner}:boxes`, row.box, -restar);
    tocados.push({ box: String(row.box), removed: restar });
  }
  p.hdel(kr(owner), id); // el pedido resuelto se quita definitivamente
  p.incr(`inv:${owner}:ver`); // invalida el ETag del inventario que cambió
  await p.exec();

  // Queda en el historial como carta entregada (solo carta + quien pidió). Si fallara el
  // guardado del historial no se deshace la entrega: el pedido ya se resolvió.
  try { await recordHistory(owner, ped); } catch { /* el historial no bloquea la entrega */ }

  return { deducted: tocados.reduce((a, t) => a + t.removed, 0), tocados };
}

/**
 * Quita un pedido. Lo puede quitar su destinatario (le lo pidieron a él) o quien lo pidió
 * (administrador; el nombre del pedido se guardó desde su sesión). Devuelve true si lo encontró.
 */
export async function deleteRequest(id, meOwner, otherOwners) {
  const propio = await redis.hget(kr(meOwner), id);
  if (propio) {
    await redis.hdel(kr(meOwner), id);
    return true;
  }
  // No es mío como destinatario: ¿lo pedí yo a otro administrador?
  for (const other of otherOwners) {
    if (other === meOwner) continue;
    const p = await redis.hget(kr(other), id);
    if (p && (p.requesterOwner || '') === meOwner) {
      await redis.hdel(kr(other), id);
      return true;
    }
  }
  return false;
}

/** Nombre limpio para identificar a un invitado (invitados no llevan sesión). */
export function cleanRequesterName(s) {
  const name = cleanName(s).slice(0, 40);
  return name && !/[<>\n\r]/.test(name) ? name : '';
}
