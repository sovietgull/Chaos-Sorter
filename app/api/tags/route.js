// /api/tags — GET ?kind=oracle|art|is|scry&slug=<valor>: resuelve un tag de
// Scryfall/Tagger, un is:<valor> no local o una clave de Scryfall no local para la
// búsqueda del inventario. Cualquier sesión (administrador o invitado) puede buscar;
// el resultado se cachea 24 h en Redis y se respeta el límite de Scryfall (2 por segundo).
import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { buscarTag } from '@/lib/tags';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req) {
  const s = await getSession();
  if (!s) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  const p = new URL(req.url).searchParams;
  const r = await buscarTag(p.get('kind'), p.get('slug'));
  if (r.error) {
    return NextResponse.json(
      { error: r.error, notFound: !!r.notFound },
      { status: r.status || 400, headers: { 'Cache-Control': 'private, no-cache' } },
    );
  }
  return NextResponse.json(r, { headers: { 'Cache-Control': 'private, no-cache' } });
}
