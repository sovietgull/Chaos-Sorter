import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { listAll, patchCards } from '@/lib/db';
import { listUsers } from '@/lib/users';
import { lookupBackFlags, BUDGET_MS } from '@/lib/scryfall';

// Rellena los datos de Scryfall (hasBack, tipo, colores, identidad, cmc y coste de maná, y el
// Scryfall ID si faltaba) en las cartas ya guardadas que aún no los tienen. Cada llamada
// procesa lo que alcance en su tiempo; el cliente repite hasta que no quede nada.
// Un administrador actualiza su inventario; el principal actualiza el de todos.
export const maxDuration = 60;

const bad = (error, status = 400) => NextResponse.json({ error }, { status });

const sinDatos = (c) =>
  typeof c.hasBack !== 'boolean' ||
  typeof c.type !== 'string' ||
  !Array.isArray(c.colors) ||
  typeof c.oracleId !== 'string' ||
  !Array.isArray(c.illustrationIds);

export async function POST() {
  const s = await getSession();
  if (s?.role !== 'admin') return bad('Solo administradores', 403);
  try {
    const owners = s.principal ? (await listUsers()).map((u) => u.owner) : [s.owner];

    const pending = [];
    for (const owner of owners) {
      const { cards } = await listAll(owner);
      for (const c of cards) {
        if (!sinDatos(c)) continue;
        pending.push({
          owner,
          id: c.id,
          item: { scryfallId: c.scryfallId, set: c.set, number: c.number, name: c.name },
        });
      }
    }
    const total = pending.length;
    if (!total) return NextResponse.json({ updated: 0, remaining: 0, total: 0, stopped: '' });

    const { results, stopped } = await lookupBackFlags(pending.map((p) => p.item), { budgetMs: BUDGET_MS });

    const byOwner = {};
    results.forEach((r, i) => {
      const p = pending[i];
      const fields = {};
      // Solo se copian los datos que la consulta trajo (los campos que faltan quedan pendientes)
      for (const f of ['hasBack', 'type', 'colors', 'colorIdentity', 'cmc', 'manaCost', 'oracleId', 'illustrationIds']) {
        if (r[f] !== undefined) fields[f] = r[f];
      }
      if (r.scryfallId && !p.item.scryfallId) fields.scryfallId = r.scryfallId;
      (byOwner[p.owner] = byOwner[p.owner] || []).push({ id: p.id, fields });
    });
    for (const [owner, patches] of Object.entries(byOwner)) await patchCards(owner, patches);

    const updated = results.size;
    return NextResponse.json({ updated, remaining: total - updated, total, stopped });
  } catch (e) {
    return bad('Error de base de datos: ' + e.message, 500);
  }
}
