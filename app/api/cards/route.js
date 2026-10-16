import { NextResponse } from 'next/server';
import { readRole } from '@/lib/auth';
import { listAll, addMany, removeCard } from '@/lib/db';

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
  const { name, all } = await req.json().catch(() => ({}));
  if (!name) return deny(400, 'Falta el nombre');
  try {
    const r = await removeCard(name, !!all);
    if (!r) return deny(404, 'La carta no existe');
    return NextResponse.json({ result: r });
  } catch (e) {
    return deny(500, 'Error de base de datos: ' + e.message);
  }
}
