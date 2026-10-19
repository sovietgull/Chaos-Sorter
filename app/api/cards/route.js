import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { parseImport } from '@/lib/parse';
import { listAll, addMany, removeCard, removeMany, ensureMigrated, norm, normBinder, isBinderCode } from '@/lib/db';
import { listUsers, principal } from '@/lib/users';

const deny = (status, error) => NextResponse.json({ error }, { status });

export async function GET(req) {
  const s = await getSession();
  if (!s) return deny(401, 'No autenticado');
  try {
    await ensureMigrated(principal().owner);
    const users = await listUsers();
    // Cualquiera puede VER cualquier inventario (?owner=). Por defecto: el propio; el invitado ve el del principal.
    const wanted = new URL(req.url).searchParams.get('owner');
    const owner = users.some((u) => u.owner === wanted)
      ? wanted
      : s.role === 'admin' ? s.owner : principal().owner;
    return NextResponse.json({ ...(await listAll(owner)), owner, users, me: s.owner || null });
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
