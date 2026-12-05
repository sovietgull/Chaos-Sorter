// /api/lookup — GET ?name=...: sugerencias para "Agregar carta".
// Devuelve la carta más probable para lo escrito y todas sus impresiones (set, set name,
// número, rareza, año e imagen), para elegir la que se quiere agregar antes de pulsar Agregar.
// Solo administradores: es parte del formulario de alta.
import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { suggestPrintings } from '@/lib/printings';

export const dynamic = 'force-dynamic';

export async function GET(req) {
  const s = await getSession();
  if (s?.role !== 'admin') return NextResponse.json({ error: 'Solo administradores' }, { status: 403 });

  const name = String(new URL(req.url).searchParams.get('name') || '').trim();
  if (name.length < 3) return NextResponse.json({ name: '', names: [], prints: [], total: 0 });
  if (name.length > 80) return NextResponse.json({ error: 'El nombre es demasiado largo' }, { status: 400 });

  const r = await suggestPrintings(name);
  if (r.error) return NextResponse.json({ error: r.error }, { status: r.status || 502 });
  return NextResponse.json(r);
}
