import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { parseImport } from '@/lib/parse';
import { listAll, addMany, removeCard, removeMany, ensureMigrated, norm, normBinder, isBinderCode } from '@/lib/db';
import { listUsers, principal } from '@/lib/users';
import { enrichItems } from '@/lib/scryfall';

const deny = (status, error) => NextResponse.json({ error }, { status });

// Devuelve los inventarios de TODOS los administradores (cada carta con su propietario).
// Cualquier sesión puede verlos; solo se puede modificar el propio (ver POST y DELETE).
export async function GET() {
  const s = await getSession();
  if (!s) return deny(401, 'No autenticado');
  try {
    await ensureMigrated(principal().owner);
    const users = await listUsers();
    const lists = await Promise.all(users.map((u) => listAll(u.owner)));
    const rank = {};
    const cards = [];
    const boxes = [];
    const autos = {};
    users.forEach((u, i) => {
      rank[u.owner] = i;
      for (const c of lists[i].cards) cards.push({ ...c, owner: u.owner, uid: `${u.owner}::${c.id}` });
      for (const b of lists[i].boxes) boxes.push({ ...b, owner: u.owner });
      autos[u.owner] = lists[i].auto;
    });
    cards.sort(
      (a, b) =>
        a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }) ||
        String(a.set || '').localeCompare(String(b.set || '')) ||
        String(a.number || '').localeCompare(String(b.number || ''), undefined, { numeric: true }) ||
        rank[a.owner] - rank[b.owner] ||
        String(a.box || '').localeCompare(String(b.box || ''))
    );
    return NextResponse.json({ cards, boxes, autos, users, me: s.owner || null });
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
  let items = [];
  if (typeof body.text === 'string') {
    // Mismo formato del texto plano: "2 Nombre (SET) 123 *F*"
    items = parseImport(body.text, 'txt').items;
  } else if (body.name && String(body.name).trim()) {
    items = [{ name: body.name, qty: body.qty }];
  }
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
  const { id, ids, name, all } = await req.json().catch(() => ({}));
  if (Array.isArray(ids)) {
    if (!ids.length) return deny(400, 'No hay cartas seleccionadas');
    if (ids.length > 5000) return deny(400, 'Máximo 5000 cartas por eliminación');
    try {
      return NextResponse.json({ result: await removeMany(s.owner, ids) });
    } catch (e) {
      return deny(500, 'Error de base de datos: ' + e.message);
    }
  }
  const key = id || (name ? norm(name) : '');
  if (!key) return deny(400, 'Falta la carta a eliminar');
  try {
    const r = await removeCard(s.owner, key, !!all);
    if (!r) return deny(404, 'La carta no existe');
    return NextResponse.json({ result: r });
  } catch (e) {
    return deny(500, 'Error de base de datos: ' + e.message);
  }
}
