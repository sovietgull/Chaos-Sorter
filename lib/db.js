import { Redis } from '@upstash/redis';

const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

export const redis = new Redis({ url, token });

export const BOX_SIZE = 50;
const CARDS = 'cards'; // hash: id de la carta -> { name, box, qty, ...datos opcionales }
const BOXES = 'boxes'; // hash: código de caja -> cantidad de cartas
const NAMES = 'names'; // hash: nombre normalizado -> caja donde está esa carta
const CURRENT = 'currentBox'; // número de la última caja en uso

// Datos opcionales que se guardan solo si vienen informados
const EXTRA_FIELDS = [
  'set', 'setName', 'number', 'foil', 'rarity', 'condition', 'language',
  'price', 'currency', 'scryfallId', 'manaboxId',
  'misprint', 'altered', 'signed', 'proxy', 'added',
];

export function boxCode(n) {
  const letter = String.fromCharCode(65 + Math.floor((n - 1) / 999));
  const num = ((n - 1) % 999) + 1;
  return `${letter}-${String(num).padStart(3, '0')}`;
}

export const cleanName = (s) =>
  String(s ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');
export const norm = (s) => cleanName(s).toLowerCase();

/**
 * Identifica una impresión concreta: nombre + set + número + foil.
 * Sin esos datos, el id es solo el nombre (igual que antes).
 */
export function entryKey(it) {
  const nk = norm(it.name);
  const parts = [it.set, it.number, it.foil].map((p) => String(p ?? '').toLowerCase());
  return parts.every((p) => !p) ? nk : [nk, ...parts].join('|');
}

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
  const cards = Object.entries(cardsHash || {})
    .map(([id, v]) => ({ ...v, id }))
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }) ||
        String(a.set || '').localeCompare(String(b.set || '')) ||
        String(a.number || '').localeCompare(String(b.number || ''), undefined, { numeric: true })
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
 * Agrega cartas. items: [{ name, qty, ...datos opcionales }]
 * - Si el nombre ya existe: la copia va a la caja donde estaba (aunque supere 50).
 * - Si es nueva: va a la última caja con espacio (o abre una nueva).
 * - Los datos opcionales se guardan solo si vienen; si la carta ya existía y le
 *   faltaba algún dato, se completa.
 */
export async function addMany(items) {
  const clean = [];
  for (const it of items) {
    const name = cleanName(it.name);
    if (!name) continue;
    const qty = Math.max(1, parseInt(it.qty, 10) || 1);
    const extra = {};
    for (const f of EXTRA_FIELDS) {
      const v = it[f];
      if (v !== undefined && v !== null && v !== '' && v !== false) extra[f] = v;
    }
    clean.push({ name, qty, extra, key: entryKey({ name, ...extra }), nk: norm(name) });
  }
  if (!clean.length) return { results: [], created: 0, repeated: 0 };

  const cardKeys = [...new Set(clean.flatMap((c) => [c.key, c.nk]))];
  const nameKeys = [...new Set(clean.map((c) => c.nk))];

  const cards = {};
  for (const part of chunk(cardKeys, 500)) {
    const res = await redis.hmget(CARDS, ...part);
    if (res) for (const [k, v] of Object.entries(res)) if (v) cards[k] = v;
  }
  const nameBox = {};
  for (const part of chunk(nameKeys, 500)) {
    const res = await redis.hmget(NAMES, ...part);
    if (res) for (const [k, v] of Object.entries(res)) if (v) nameBox[k] = v;
  }

  const boxes = (await redis.hgetall(BOXES)) || {};
  let current = Number(await redis.get(CURRENT)) || 1;

  const changedKeys = new Set();
  const changedBoxes = new Set();
  const changedNames = new Set();
  const results = [];
  let created = 0;
  let repeated = 0;

  for (const c of clean) {
    const existing = cards[c.key];
    let code;
    let isRepeat;

    if (existing) {
      existing.qty += c.qty;
      for (const [f, v] of Object.entries(c.extra)) if (existing[f] === undefined) existing[f] = v;
      code = existing.box;
      isRepeat = true;
    } else {
      code = nameBox[c.nk] || cards[c.nk]?.box;
      isRepeat = !!code;
      if (!code) {
        code = boxCode(current);
        if ((Number(boxes[code]) || 0) >= BOX_SIZE) {
          current++;
          code = boxCode(current);
        }
      }
      cards[c.key] = { name: c.name, box: code, qty: c.qty, ...c.extra };
    }

    boxes[code] = (Number(boxes[code]) || 0) + c.qty;
    nameBox[c.nk] = nameBox[c.nk] || code;
    changedKeys.add(c.key);
    changedBoxes.add(code);
    changedNames.add(c.nk);
    if (isRepeat) repeated++;
    else created++;
    results.push({
      name: cards[c.key].name,
      box: code,
      repeated: isRepeat,
      total: cards[c.key].qty,
      set: cards[c.key].set,
      number: cards[c.key].number,
    });
  }

  const p = redis.pipeline();
  for (const part of chunk([...changedKeys], 200)) {
    const obj = {};
    for (const k of part) obj[k] = cards[k];
    p.hset(CARDS, obj);
  }
  const boxObj = {};
  for (const b of changedBoxes) boxObj[b] = boxes[b];
  if (changedBoxes.size) p.hset(BOXES, boxObj);
  for (const part of chunk([...changedNames], 200)) {
    const obj = {};
    for (const k of part) obj[k] = nameBox[k];
    p.hset(NAMES, obj);
  }
  p.set(CURRENT, current);
  await p.exec();

  return { results, created, repeated };
}

/** Quita una copia (o todas) de una entrada, identificada por su id. */
export async function removeCard(id, all = false) {
  const ex = await redis.hget(CARDS, id);
  if (!ex) return null;
  const remove = all ? ex.qty : 1;
  const gone = remove >= ex.qty;
  const p = redis.pipeline();
  if (gone) p.hdel(CARDS, id);
  else p.hset(CARDS, { [id]: { ...ex, qty: ex.qty - remove } });
  p.hincrby(BOXES, ex.box, -remove);
  await p.exec();

  if (gone) {
    // Si ya no queda ninguna impresión con ese nombre, se libera su caja asignada
    const nk = norm(ex.name);
    const rest = (await redis.hgetall(CARDS)) || {};
    if (!Object.values(rest).some((c) => norm(c.name) === nk)) await redis.hdel(NAMES, nk);
  }
  return { name: ex.name, box: ex.box, removed: remove, left: ex.qty - remove };
}

/** Elimina por completo varias entradas (todas sus copias) a la vez. */
export async function removeMany(ids) {
  const unique = [...new Set(ids.map(String))];
  const found = {};
  for (const part of chunk(unique, 500)) {
    const res = await redis.hmget(CARDS, ...part);
    if (res) for (const [k, v] of Object.entries(res)) if (v) found[k] = v;
  }
  const keys = Object.keys(found);
  if (!keys.length) return { deleted: 0, copies: 0 };

  const perBox = {};
  let copies = 0;
  for (const k of keys) {
    perBox[found[k].box] = (perBox[found[k].box] || 0) + found[k].qty;
    copies += found[k].qty;
  }
  const p = redis.pipeline();
  for (const part of chunk(keys, 200)) p.hdel(CARDS, ...part);
  for (const [box, n] of Object.entries(perBox)) p.hincrby(BOXES, box, -n);
  await p.exec();

  // Libera la caja asignada a los nombres que ya no tienen ninguna entrada
  const names = [...new Set(keys.map((k) => norm(found[k].name)))];
  const rest = (await redis.hgetall(CARDS)) || {};
  const remaining = new Set(Object.values(rest).map((c) => norm(c.name)));
  const free = names.filter((n) => !remaining.has(n));
  for (const part of chunk(free, 200)) await redis.hdel(NAMES, ...part);

  return { deleted: keys.length, copies };
}
