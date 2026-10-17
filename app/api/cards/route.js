import { NextResponse } from 'next/server';
import { readRole } from '@/lib/auth';
import { parseImport } from '@/lib/parse';
import { listAll, addMany, removeCard, removeMany, norm, normBinder, isBinderCode } from '@/lib/db';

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
    const { results, autoBinder } = await addMany(items, { binder });
    return NextResponse.json({ result: results[0], autoBinder });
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
