import { NextResponse } from 'next/server';
import { readRole } from '@/lib/auth';
import { listAll, addMany, removeCard, removeMany, norm } from '@/lib/db';

const deny = (status, error) => NextResponse.json({ error }, { status });

export async function GET() {
  if (!readRole()) return deny(401, 'No autenticado');
  try {
    return NextResponse.json(await listAll());
  } catch (e) {
    return deny(500, 'Error de base de datos: ' + e.message);
  }
}

export async function POST(req) {
  if (readRole() !== 'admin') return deny(403, 'Solo administradores');
  const { name, qty } = await req.json().catch(() => ({}));
  if (!name || !String(name).trim()) return deny(400, 'Escribe el nombre de la carta');
  try {
    const { results } = await addMany([{ name, qty }]);
    return NextResponse.json({ result: results[0] });
  } catch (e) {
    return deny(500, 'Error de base de datos: ' + e.message);
  }
}

export async function DELETE(req) {
  if (readRole() !== 'admin') return deny(403, 'Solo administradores');
  const { id, ids, name, all } = await req.json().catch(() => ({}));
  if (Array.isArray(ids)) {
    if (!ids.length) return deny(400, 'No hay cartas seleccionadas');
    if (ids.length > 5000) return deny(400, 'Máximo 5000 cartas por eliminación');
    try {
      return NextResponse.json({ result: await removeMany(ids) });
    } catch (e) {
      return deny(500, 'Error de base de datos: ' + e.message);
    }
  }
  const key = id || (name ? norm(name) : '');
  if (!key) return deny(400, 'Falta la carta a eliminar');
  try {
    const r = await removeCard(key, !!all);
    if (!r) return deny(404, 'La carta no existe');
    return NextResponse.json({ result: r });
  } catch (e) {
    return deny(500, 'Error de base de datos: ' + e.message);
  }
}
