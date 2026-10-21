// /api/import — POST: importa JSON / CSV / texto al inventario propio.
// Si el archivo trae binders que ya existen con cartas, responde { needsDecision, conflicts } y no importa nada
// hasta que el cliente reenvía la petición con la decisión de cada binder (unir o sobreescribir).

import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { addMany, binderCounts, clearBinder } from '@/lib/db';
import { isBinderCode, normBinder } from '@/lib/shared';
import { parseImport } from '@/lib/parse';
import { enrichItems } from '@/lib/scryfall';

// El tiempo de esta función se amplía donde Vercel lo permite (las consultas a Scryfall tienen su propio tope)
export const maxDuration = 60;

const MAX_ITEMS = 20000;
const bad = (error, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req) {
  // Se importa siempre al inventario propio (el dueño sale de la sesión)
  const s = await getSession();
  if (s?.role !== 'admin') return bad('Solo administradores', 403);
  const owner = s.owner;
  const { content, format, filename, binder, resolutions } = await req.json().catch(() => ({}));
  if (!content || !String(content).trim()) return bad('No hay contenido para importar');

  const fixed = normBinder(binder);
  if (fixed && !isBinderCode(fixed)) return bad('El binder debe tener el formato AA-001');

  let parsed;
  try {
    parsed = parseImport(String(content), format, filename);
  } catch (e) {
    return bad('No se pudo leer el archivo: ' + e.message);
  }
  if (!parsed.items.length) return bad('No se encontraron cartas');
  if (parsed.items.length > MAX_ITEMS) return bad(`Máximo ${MAX_ITEMS} filas por importación`);

  try {
    // Binders que trae el propio archivo (columna Binder Name / clave "binder")
    const incoming = {};
    for (const it of parsed.items) {
      if (!it.box) continue;
      const x = (incoming[it.box] = incoming[it.box] || { rows: 0, copies: 0 });
      x.rows += 1;
      x.copies += it.qty || 1;
    }
    const codes = Object.keys(incoming);

    // ¿Alguno ya existe en el inventario con cartas?
    let conflicts = [];
    if (codes.length) {
      const counts = await binderCounts(owner, codes);
      conflicts = codes
        .filter((c) => counts[c] > 0)
        .sort()
        .map((code) => ({
          code,
          current: counts[code],
          incomingRows: incoming[code].rows,
          incomingCopies: incoming[code].copies,
        }));
    }

    const choice = resolutions && typeof resolutions === 'object' ? resolutions : {};
    const pending = conflicts.filter((c) => choice[c.code] !== 'overwrite' && choice[c.code] !== 'merge');
    if (pending.length) {
      return NextResponse.json({ needsDecision: true, format: parsed.format, conflicts });
    }

    // Reversos: se consulta a Scryfall (en lotes) qué cartas nuevas tienen reverso y, si falta, su Scryfall ID.
    // Se hace antes de tocar el inventario. Lo que no alcance a consultarse queda pendiente.
    const { pending: pendingBack } = await enrichItems(parsed.items, { owner });

    // Sobreescribir: se vacía el binder actual y queda solo lo importado (mismo código)
    const overwritten = conflicts.filter((c) => choice[c.code] === 'overwrite').map((c) => c.code);
    for (const code of overwritten) await clearBinder(owner, code);

    const { results, created, repeated, autoBinder } = await addMany(parsed.items, { binder: fixed, owner });

    const perBinder = {};
    for (const r of results) perBinder[r.box] = (perBinder[r.box] || 0) + r.added;
    const binders = Object.entries(perBinder)
      .map(([code, copies]) => ({ code, copies }))
      .sort((a, b) => a.code.localeCompare(b.code));

    return NextResponse.json({
      format: parsed.format,
      processed: results.length,
      created,
      repeated,
      binders,
      autoBinder,
      overwritten,
      pendingBack,
      repeatedList: results.filter((r) => r.repeated).slice(0, 100),
    });
  } catch (e) {
    return bad('Error de base de datos: ' + e.message, 500);
  }
}
