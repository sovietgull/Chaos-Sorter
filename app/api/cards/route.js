// /api/cards — GET: inventarios y sesión · POST: agrega UNA carta al inventario propio · DELETE: elimina cartas propias.

import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { parseImport } from '@/lib/parse';
import { listAll, addMany, removeCard, removeMany, ensureMigrated, inventoryVersion } from '@/lib/db';
import { normBinder, isBinderCode, compareCards } from '@/lib/shared';
import { listUsers, principal, userExists } from '@/lib/users';
import { enrichItems } from '@/lib/scryfall';

const deny = (status, error) => NextResponse.json({ error }, { status });

// Devuelve los inventarios de TODOS los administradores (cada carta con su propietario) y los datos de la sesión.
// Con ?owner=<dueño> devuelve solo el inventario de ese dueño (el navegador lo usa para refrescar el propio).
// Cualquier sesión puede verlos; solo se puede modificar el propio (ver POST y DELETE).
export async function GET(req) {
  const s = await getSession();
  if (!s) return deny(401, 'No autenticado');
  const session = { role: s.role, user: s.user || null, owner: s.owner || null, principal: !!s.principal };
  try {
    const params = new URL(req.url).searchParams;

    // Datos mínimos para arrancar: sesión y administradores, sin inventarios.
    // El navegador después pide cada inventario por separado (?owner=), así
    // ninguna respuesta junta las cartas de todos y no se pasa de 4,5 MB.
    if (params.get('meta') === '1') {
      return NextResponse.json(
        { users: await listUsers(), session },
        { headers: { 'Cache-Control': 'private, no-cache' } },
      );
    }

    await ensureMigrated(principal().owner);
    const only = params.get('owner');
    if (only) {
      if (only !== principal().owner && !(await userExists(only))) return deny(404, 'El administrador no existe');
      // ETag por versión: si el inventario no cambió, 304 sin leer el hash.
      const etag = `"${only}-${await inventoryVersion(only)}"`;
      const inm = req.headers.get('if-none-match') || '';
      const coincide = inm.split(',').map((v) => v.trim()).includes(etag);
      const headers = { ETag: etag, 'Cache-Control': 'private, no-cache' };
      if (coincide) return new NextResponse(null, { status: 304, headers });
      const l = await listAll(only);
      return NextResponse.json(
        {
          // Sin owner/uid repetidos: el navegador los deriva del dueño pedido.
          // Así la respuesta de cada administrador es más chica.
          cards: l.cards,
          boxes: l.boxes,
          autos: { [only]: l.auto },
          session,
        },
        { headers },
      );
    }

    const users = await listUsers();
    const lists = await Promise.all(users.map((u) => listAll(u.owner)));
    const rank = {}; // posición de cada propietario (el principal primero)
    const cards = [];
    const boxes = [];
    const autos = {};
    users.forEach((u, i) => {
      rank[u.owner] = i;
      // uid = dueño + id: los ids se repiten entre administradores, el uid no
      for (const c of lists[i].cards) cards.push({ ...c, owner: u.owner, uid: `${u.owner}::${c.id}` });
      for (const b of lists[i].boxes) boxes.push({ ...b, owner: u.owner });
      autos[u.owner] = lists[i].auto;
    });
    cards.sort((a, b) => compareCards(a, b, rank));
    return NextResponse.json({ cards, boxes, autos, users, session });
  } catch (e) {
    return deny(500, 'Error de base de datos: ' + e.message);
  }
}

export async function POST(req) {
  // Escribir solo es posible en el inventario propio (el dueño sale de la sesión, nunca de la petición)
  const s = await getSession();
  if (s?.role !== 'admin') return deny(403, 'Solo administradores');
  const body = await req.json().catch(() => ({}));
  const binder = normBinder(body.binder);
  if (binder && !isBinderCode(binder)) return deny(400, 'El binder debe tener el formato AA-001');
  // Mismo formato del texto plano: "2 Nombre (SET) 123 *F*"
  const items = typeof body.text === 'string' ? parseImport(body.text, 'txt').items : [];
  if (!items.length) return deny(400, 'Escribe el nombre de la carta');
  if (items.length > 1) return deny(400, 'Escribe una sola carta por vez (para varias usa Importar)');
  try {
    // Una sola consulta a Scryfall para saber si tiene reverso (si falla, se completa después)
    await enrichItems(items, { owner: s.owner, budgetMs: 4000, useKnown: false });
    const { results, autoBinder } = await addMany(items, { binder, owner: s.owner });
    return NextResponse.json({ result: results[0], autoBinder });
  } catch (e) {
    return deny(500, 'Error de base de datos: ' + e.message);
  }
}

export async function DELETE(req) {
  const s = await getSession();
  if (s?.role !== 'admin') return deny(403, 'Solo administradores');
  const { id, ids, all } = await req.json().catch(() => ({}));
  if (Array.isArray(ids)) {
    if (!ids.length) return deny(400, 'No hay cartas seleccionadas');
    if (ids.length > 5000) return deny(400, 'Máximo 5000 cartas por eliminación');
    try {
      return NextResponse.json({ result: await removeMany(s.owner, ids) });
    } catch (e) {
      return deny(500, 'Error de base de datos: ' + e.message);
    }
  }
  if (!id) return deny(400, 'Falta la carta a eliminar');
  try {
    const r = await removeCard(s.owner, id, !!all);
    if (!r) return deny(404, 'La carta no existe');
    return NextResponse.json({ result: r });
  } catch (e) {
    return deny(500, 'Error de base de datos: ' + e.message);
  }
}
