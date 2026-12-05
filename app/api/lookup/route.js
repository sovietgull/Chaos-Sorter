// /api/lookup — GET ?name=...: sugerencias para "Agregar carta".
// Devuelve la carta más probable para lo escrito y todas sus impresiones (set, set name,
// número, rareza, año e imagen), para elegir la que se quiere agregar antes de pulsar Agregar.
// GET ?scan=1&name=...: una sola carta corregida por nombre aproximado (lo que leyó el escáner).
// Solo administradores: es parte del formulario de alta.
import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { suggestPrintings, suggestCard } from '@/lib/printings';

export const dynamic = 'force-dynamic';

export async function GET(req) {
  const s = await getSession();
  if (s?.role !== 'admin') return NextResponse.json({ error: 'Solo administradores' }, { status: 403 });

  const params = new URL(req.url).searchParams;

  // Rama del escáner: devuelve una sola carta con su set y número exactos.
  if (params.get('scan') === '1') {
    const texto = String(params.get('name') || '').trim();
    if (texto.length < 3) return NextResponse.json({ error: 'El nombre es demasiado corto' }, { status: 400 });
    if (texto.length > 120) return NextResponse.json({ error: 'El nombre es demasiado largo' }, { status: 400 });
    const carta = await suggestCard(texto);
    if (carta.error) return NextResponse.json({ error: carta.error }, { status: carta.status || 502 });
    return NextResponse.json(carta);
  }

  const name = String(params.get('name') || '').trim();
  if (name.length < 3) return NextResponse.json({ name: '', names: [], prints: [], total: 0 });
  if (name.length > 80) return NextResponse.json({ error: 'El nombre es demasiado largo' }, { status: 400 });

  const r = await suggestPrintings(name);
  if (r.error) return NextResponse.json({ error: r.error }, { status: r.status || 502 });
  return NextResponse.json(r);
}
