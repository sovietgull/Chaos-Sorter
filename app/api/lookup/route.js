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

  // Rama del escáner: código inferior primero y nombre como respaldo.
  if (params.get('scan') === '1') {
    const name = String(params.get('name') || '').trim();
    const set = String(params.get('set') || '').trim();
    const number = String(params.get('number') || '').trim();
    const code = String(params.get('code') || '').trim();
    // Filtro para la búsqueda aproximada por nombre: NO es una búsqueda por
    // código (así un set dudoso no devuelve una carta que no corresponde).
    const setFiltro = String(params.get('setFiltro') || '').trim();

    if (!name && !set && !number && !code) {
      return NextResponse.json({ error: 'Falta el nombre o el código de la carta' }, { status: 400 });
    }
    if (name.length > 120 || code.length > 400 || set.length > 8 || setFiltro.length > 8 || number.length > 12) {
      return NextResponse.json({ error: 'Los datos de la carta son demasiado largos' }, { status: 400 });
    }
    if (!code && !set && !number && name.length < 3) {
      return NextResponse.json({ error: 'El nombre es demasiado corto' }, { status: 400 });
    }

    const carta = await suggestCard({ name, set, number, codeText: code, setFiltro });
    if (carta.error) {
      return NextResponse.json({ error: carta.error, parsed: carta.parsed }, { status: carta.status || 404 });
    }
    return NextResponse.json(carta);
  }

  const name = String(params.get('name') || '').trim();
  if (name.length < 3) return NextResponse.json({ name: '', names: [], prints: [], total: 0 });
  if (name.length > 80) return NextResponse.json({ error: 'El nombre es demasiado largo' }, { status: 400 });

  const r = await suggestPrintings(name);
  if (r.error) return NextResponse.json({ error: r.error }, { status: r.status || 502 });
  return NextResponse.json(r);
}
