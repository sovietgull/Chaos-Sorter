import { NextResponse } from 'next/server';
import { readRole } from '@/lib/auth';
import { addMany } from '@/lib/db';
import { parseImport } from '@/lib/parse';

const MAX_ITEMS = 20000;

export async function POST(req) {
  if (readRole() !== 'admin') return NextResponse.json({ error: 'Solo administradores' }, { status: 403 });
  const { content, format, filename } = await req.json().catch(() => ({}));
  if (!content || !String(content).trim()) {
    return NextResponse.json({ error: 'No hay contenido para importar' }, { status: 400 });
  }
  let parsed;
  try {
    parsed = parseImport(String(content), format, filename);
  } catch (e) {
    return NextResponse.json({ error: 'No se pudo leer el archivo: ' + e.message }, { status: 400 });
  }
  if (!parsed.items.length) return NextResponse.json({ error: 'No se encontraron cartas' }, { status: 400 });
  if (parsed.items.length > MAX_ITEMS) {
    return NextResponse.json({ error: `Máximo ${MAX_ITEMS} filas por importación` }, { status: 400 });
  }
  try {
    const { results, created, repeated } = await addMany(parsed.items);
    return NextResponse.json({
      format: parsed.format,
      processed: results.length,
      created,
      repeated,
      repeatedList: results.filter((r) => r.repeated).slice(0, 100),
    });
  } catch (e) {
    return NextResponse.json({ error: 'Error de base de datos: ' + e.message }, { status: 500 });
  }
}
