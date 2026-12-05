// /api/sets — GET: sets con símbolo de expansión para el escáner.
// Devuelve solo los sets de Exodus a M14, que son los que no imprimen el código
// de set en la carta. El navegador usa esos íconos para reconocer el símbolo
// cuando el código inferior no alcanza. Solo administradores.
import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { obtenerSets } from '@/lib/printings';

export const dynamic = 'force-dynamic';

const DESDE = '1998-06-15'; // Exodus: primer set con símbolo de expansión
const HASTA = '2014-07-18'; // Magic 2015: desde acá se imprime el código de set

export async function GET() {
  const s = await getSession();
  if (s?.role !== 'admin') return NextResponse.json({ error: 'Solo administradores' }, { status: 403 });

  const sets = await obtenerSets();
  const lista = sets
    .filter((x) => x.icon && x.released >= DESDE && x.released < HASTA)
    .map((x) => ({ code: x.code, name: x.name, released: x.released, icon: x.icon }));

  return NextResponse.json({ sets: lista });
}
