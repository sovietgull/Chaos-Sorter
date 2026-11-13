// /api/requests — Pedidos de cartas (la pestaña "Solicitadas").
// GET: los pedidos que te hicieron (con el/los binder(s) donde está la carta en TU inventario),
//      los que pediste a otros administradores y el historial de los que aceptaste (solo
//      carta + quién la pidió). Solo para administradores.
// POST: pide una carta a un administrador. Invitados (con su nombre) y administradores (el
//       nombre sale de la sesión; el destinatario se valida en el servidor, nunca se confía en el).
// PATCH: acepta un pedido que te hicieron — quita las copias pedidas de TU inventario
//        (las filas que quedan en 0 se eliminan) y borra el pedido. Solo el destinatario.
// DELETE: rechaza/cancela un pedido (el destinatario, o quien lo pidió si es administrador). El invitado no puede.

import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { redis } from '@/lib/db';
import { addRequest, listRequests, listHistory, deleteRequest, acceptRequest, pedBinders, MAX_QTY, cleanRequesterName } from '@/lib/requests';
import { cleanName } from '@/lib/shared';
import { listUsers, principal, userExists } from '@/lib/users';

const deny = (status, error) => NextResponse.json({ error }, { status });

/** El destinatario de un pedido debe ser un administrador que exista. */
async function destinoValido(owner) {
  return !!owner && (owner === principal().owner || (await userExists(owner)));
}

export async function GET() {
  const s = await getSession();
  if (!s) return deny(401, 'No autenticado');
  if (s.role !== 'admin') return deny(403, 'Solo administradores');
  try {
    const users = await listUsers();
    // Recibidos: los pedidos de mi bandeja. El inventario propio se lee UNA sola vez y los
    // binders de cada pedido se calculan en memoria (evita repetir hgetall por pedido).
    const pedidos = await listRequests(s.owner);
    const inventario = (await redis.hgetall(`inv:${s.owner}:cards`)) || {};
    const received = [];
    for (const p of pedidos) received.push({ ...p, binders: pedBinders(inventario, p) });
    // Enviados: pedidos que YO con mi sesión hice a bandejas de otros administradores
    const sent = [];
    for (const u of users) {
      if (u.owner === s.owner) continue;
      for (const p of await listRequests(u.owner)) {
        if ((p.requesterOwner || '') === s.owner) sent.push({ ...p, owner: u.owner, ownerName: u.name });
      }
    }
    // Historial: las cartas que YO acepté y entregué (solo carta + quién la pidió)
    const history = await listHistory(s.owner);
    return NextResponse.json({ received, sent, history });
  } catch (e) {
    return deny(500, 'Error de base de datos: ' + e.message);
  }
}

export async function POST(req) {
  const s = await getSession();
  if (!s) return deny(401, 'No autenticado');
  const body = await req.json().catch(() => ({}));
  const dest = body.dest ? String(body.dest).toLowerCase() : '';
  if (!(await destinoValido(dest))) return deny(400, 'Elige a qué administrador se la pides');
  if (s.role === 'admin' && dest === s.owner) return deny(400, 'No puedes pedirla a ti mismo');
  const card = body.card && typeof body.card === 'object' ? body.card : null;
  const name = cleanName(card?.name);
  if (!name) return deny(400, 'Falta la carta a pedir');
  if (name.length > 100) return deny(400, 'Nombre de carta demasiado largo');
  const qty = Math.min(MAX_QTY, Math.max(1, parseInt(body.qty, 10) || 1));
  try {
    let requesterName;
    let requesterOwner = null; // las sesiones de invitado no llevan dueño
    if (s.role === 'admin') {
      // El nombre y el dueño de quien pide salen SIEMPRE de la sesión (es el usuario identificado)
      requesterName = s.user || s.owner;
      requesterOwner = s.owner;
    } else {
      requesterName = cleanRequesterName(body.name);
      if (!requesterName) return deny(400, 'Escribe tu nombre para saber a quién entregarle las cartas');
    }
    const ped = {
      requesterName,
      requesterOwner,
      name,
      qty,
      createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
    };
    // Datos que se guardan solo si vienen informados (como en el inventario)
    for (const [k, v] of Object.entries({ set: card?.set, number: card?.number })) {
      const limpio = String(v ?? '').trim();
      if (limpio) ped[k] = limpio.slice(0, 20);
    }
    if (card?.foil && card.foil !== 'normal' && card.foil !== false) ped.foil = card.foil === true ? 'foil' : String(card.foil).trim().slice(0, 20);
    const id = await addRequest(dest, ped);
    return NextResponse.json({ result: { id, dest } });
  } catch (e) {
    return deny(500, 'Error de base de datos: ' + e.message);
  }
}

export async function PATCH(req) {
  const s = await getSession();
  if (!s) return deny(401, 'No autenticado');
  if (s.role !== 'admin') return deny(403, 'Solo administradores');
  const { id } = await req.json().catch(() => ({}));
  if (!id) return deny(400, 'Falta el pedido a aceptar');
  try {
    // Aceptar SIEMPRE opera sobre el inventario de la sesión (como DELETE en /api/cards)
    const r = await acceptRequest(s.owner, String(id));
    if (!r) return deny(404, 'El pedido no existe');
    if (r.error) return deny(400, r.error);
    return NextResponse.json({ result: r });
  } catch (e) {
    return deny(500, 'Error de base de datos: ' + e.message);
  }
}

export async function DELETE(req) {
  const s = await getSession();
  if (!s) return deny(401, 'No autenticado');
  if (s.role !== 'admin') return deny(403, 'Solo administradores');
  const { id } = await req.json().catch(() => ({}));
  if (!id) return deny(400, 'Falta el pedido a quitar');
  try {
    const users = await listUsers();
    const ok = await deleteRequest(String(id), s.owner, users.map((u) => u.owner));
    if (!ok) return deny(404, 'El pedido no existe');
    return NextResponse.json({ result: true });
  } catch (e) {
    return deny(500, 'Error de base de datos: ' + e.message);
  }
}
