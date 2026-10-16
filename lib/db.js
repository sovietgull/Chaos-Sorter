import { Redis } from '@upstash/redis';

const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

export const redis = new Redis({ url, token });

export const BOX_SIZE = 50;
const CARDS = 'cards'; // hash: nombre normalizado -> { name, box, qty }
const BOXES = 'boxes'; // hash: código de caja -> cantidad de cartas
const CURRENT = 'currentBox'; // número de la última caja en uso

export function boxCode(n) {
  const letter = String.fromCharCode(65 + Math.floor((n - 1) / 999));
  const num = ((n - 1) % 999) + 1;
  return `${letter}-${String(num).padStart(3, '0')}`;
}

export const cleanName = (s) =>
  String(s ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');
export const norm = (s) => cleanName(s).toLowerCase();

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export async function listAll() {
  const [cardsHash, boxesHash, cur] = await Promise.all([
    redis.hgetall(CARDS),
    redis.hgetall(BOXES),
    redis.get(CURRENT),
  ]);
  const cards = Object.values(cardsHash || {}).sort((a, b) =>
    a.name.localeCompare(b.name, 'es', { sensitivity: 'base' })
  );
  const boxes = Object.entries(boxesHash || {})
    .map(([code, count]) => ({ code, count: Number(count) || 0 }))
    .sort((a, b) => a.code.localeCompare(b.code));

  const current = Number(cur) || 1;
  const curCount = Number((boxesHash || {})[boxCode(current)]) || 0;
  const target =
    curCount >= BOX_SIZE
      ? { code: boxCode(current + 1), count: 0 }
      : { code: boxCode(current), count: curCount };

  return { cards, boxes, target, boxSize: BOX_SIZE };
}

/**
 * Agrega cartas. items: [{ name, qty }]
 * - Si la carta ya existe: se suma a su caja (aunque supere 50).
 * - Si es nueva: va a la última caja con espacio (o abre una nueva).
 */
export async function addMany(items) {
  const clean = [];
  for (const it of items) {
    const name = cleanName(it.name);
    const qty = Math.max(1, parseInt(it.qty, 10) || 1);
    if (name) clean.push({ name, qty });
  }
  if (!clean.length) return { results: [], created: 0, repeated: 0 };

  const keys = [...new Set(clean.map((c) => norm(c.name)))];
  const cards = {};
  for (const part of chunk(keys, 500)) {
    const res = await redis.hmget(CARDS, ...part);
    if (res) for (const [k, v] of Object.entries(res)) if (v) cards[k] = v;
  }

  const boxes = (await redis.hgetall(BOXES)) || {};
  let current = Number(await redis.get(CURRENT)) || 1;

  const changedKeys = new Set();
  const changedBoxes = new Set();
  const results = [];
  let created = 0;
  let repeated = 0;

  for (const { name, qty } of clean) {
    const k = norm(name);
    const existing = cards[k];
    if (existing) {
      existing.qty += qty;
      boxes[existing.box] = (Number(boxes[existing.box]) || 0) + qty;
      changedKeys.add(k);
      changedBoxes.add(existing.box);
      repeated++;
      results.push({ name: existing.name, box: existing.box, repeated: true, total: existing.qty });
    } else {
      let code = boxCode(current);
      if ((Number(boxes[code]) || 0) >= BOX_SIZE) {
        current++;
        code = boxCode(current);
      }
      cards[k] = { name, box: code, qty };
      boxes[code] = (Number(boxes[code]) || 0) + qty;
      changedKeys.add(k);
      changedBoxes.add(code);
      created++;
      results.push({ name, box: code, repeated: false, total: qty });
    }
  }

  const p = redis.pipeline();
  for (const part of chunk([...changedKeys], 200)) {
    const obj = {};
    for (const k of part) obj[k] = cards[k];
    p.hset(CARDS, obj);
  }
  const boxObj = {};
  for (const c of changedBoxes) boxObj[c] = boxes[c];
  if (changedBoxes.size) p.hset(BOXES, boxObj);
  p.set(CURRENT, current);
  await p.exec();

  return { results, created, repeated };
}

/** Quita una copia (o todas) de una carta. */
export async function removeCard(name, all = false) {
  const k = norm(name);
  const ex = await redis.hget(CARDS, k);
  if (!ex) return null;
  const remove = all ? ex.qty : 1;
  const p = redis.pipeline();
  if (remove >= ex.qty) p.hdel(CARDS, k);
  else p.hset(CARDS, { [k]: { ...ex, qty: ex.qty - remove } });
  p.hincrby(BOXES, ex.box, -remove);
  await p.exec();
  return { name: ex.name, box: ex.box, removed: remove, left: ex.qty - remove };
}
