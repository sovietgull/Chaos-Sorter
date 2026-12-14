import { Redis } from '@upstash/redis';
import { BINDER_RE, normBinder, isBinderCode, cleanName, norm } from '@/lib/shared';

const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

export const redis = new Redis({ url, token });

// Acceso a Redis (Upstash) y lógica del inventario. Solo se usa en el servidor.
//
// Claves en Redis:
//   inv:<dueño>:cards  hash: id de la fila -> { name, box, qty, ...datos opcionales }
//   inv:<dueño>:boxes  hash: código de binder -> cantidad de copias ("box" es el nombre interno de "binder")
//   users              hash: dueño -> { name, pass, createdAt }  (ver lib/users.js)
//   rl:login:<ip>      contador temporal de intentos fallidos de inicio de sesión (ver app/api/login)
// Restos del sistema anterior: 'cards' y 'boxes' (inventario único) se renombran al administrador principal
// en ensureMigrated; 'names' y 'currentBox' ya no se usan y pueden seguir guardadas sin efecto.
//
// Identidad de una fila: nombre + set + número + foil + binder. El id es "<clave>@@<BINDER>"; las filas
// antiguas (sin binder en el id) siguen funcionando mientras estén en ese mismo binder.
const kc = (owner) => `inv:${owner}:cards`;
const kb = (owner) => `inv:${owner}:boxes`;
const kv = (owner) => `inv:${owner}:ver`;
const LEGACY_CARDS = 'cards';
const LEGACY_BOXES = 'boxes';

/** Versión del inventario: cambia en cada escritura y alimenta el ETag de la API. */
export async function inventoryVersion(owner) {
  const v = await redis.get(kv(owner));
  return String(v ?? '0');
}

let migrated = false;
/** Mueve el inventario único anterior al administrador principal (una sola vez, sin perder datos). */
export async function ensureMigrated(owner) {
  if (migrated) return;
  const [hasCards, hasBoxes] = await Promise.all([
    redis.exists(LEGACY_CARDS),
    redis.exists(LEGACY_BOXES),
  ]);
  let changed = false;
  if (hasCards && !(await redis.exists(kc(owner)))) {
    await redis.rename(LEGACY_CARDS, kc(owner));
    changed = true;
  }
  if (hasBoxes && !(await redis.exists(kb(owner)))) {
    await redis.rename(LEGACY_BOXES, kb(owner));
    changed = true;
  }
  if (changed) await redis.incr(kv(owner));
  migrated = true;
}

/** Borra por completo el inventario de un administrador. */
export async function deleteInventory(owner) {
  await redis.del(kc(owner), kb(owner), kv(owner));
}

// Datos opcionales que se guardan solo si vienen informados
const EXTRA_FIELDS = [
  'set', 'setName', 'number', 'foil', 'rarity', 'condition', 'language',
  'price', 'currency', 'scryfallId', 'oracleId', 'illustrationIds',
  // Datos de Scryfall para f:/legal: (formatos) e is: (reprint, reserved, layout…)
  'legalFormats', 'bannedFormats', 'restrictedFormats',
  'layout', 'reprint', 'reserved', 'digital', 'promo', 'fullArt', 'spotlight',
  'gameChanger', 'oversized', 'booster', 'setType', 'promoTypes',
  'finishes', 'frame', 'frameEffects', 'borderColor', 'highresImage', 'securityStamp',
  'scryfallPreview', 'oracleText', 'flavorText', 'artist', 'watermark', 'keywords',
  'power', 'toughness', 'loyalty', 'releasedAt', 'games', 'lang',
  'manaboxId',
  'misprint', 'altered', 'signed', 'proxy', 'added',
  'hasBack', // true si la carta tiene reverso (doble cara); se guarda también como false = "ya revisada"
  'type', // tipo de carta según Scryfall (ej. "Legendary Creature — Elf Druid"); vacío si no se conoce
  'colors', // colores según Scryfall (["W","U"]); [] = sin color conocida; ausente = todavía sin consultar
  'colorIdentity', // identidad de color según Scryfall (["W","U"])
  'cmc', // coste de maná convertido según Scryfall (0, 2.5…)
  'manaCost', // coste de maná impreso según Scryfall ("{1}{U}")
];

/** Código de binder número n (1 = AA-001, 999 = AA-999, 1000 = AB-001…). */
function boxCode(n) {
  const i = Math.floor((n - 1) / 999);
  const letters =
    String.fromCharCode(65 + (Math.floor(i / 26) % 26)) + String.fromCharCode(65 + (i % 26));
  const num = ((n - 1) % 999) + 1;
  return `${letters}-${String(num).padStart(3, '0')}`;
}

function codeNumber(code) {
  if (!BINDER_RE.test(code)) return 0;
  const a = code.charCodeAt(0) - 65;
  const b = code.charCodeAt(1) - 65;
  return (a * 26 + b) * 999 + parseInt(code.slice(3), 10);
}

/** Binder con menos copias entre los existentes; si no hay ninguno, AA-001. */
function pickAuto(boxesHash) {
  const list = Object.entries(boxesHash || {})
    .filter(([code]) => BINDER_RE.test(code))
    .map(([code, n]) => ({ code, n: Number(n) || 0 }));
  if (!list.length) return boxCode(1);
  list.sort((a, b) => a.n - b.n || codeNumber(a.code) - codeNumber(b.code));
  return list[0].code;
}

/**
 * Identifica una impresión concreta: nombre + set + número + foil.
 * Sin esos datos, el id es solo el nombre.
 * La fila final además se separa por binder: "<clave>@@<binder>".
 * Las filas antiguas (sin binder en el id) siguen funcionando.
 */
function entryKey(it) {
  const nk = norm(it.name);
  const parts = [it.set, it.number, it.foil].map((p) => String(p ?? '').toLowerCase());
  return parts.every((p) => !p) ? nk : [nk, ...parts].join('|');
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Cartas (sin ordenar) y binders de un dueño, más el binder que se usa si no se indica ninguno.
 * Además limpia las entradas de binders antiguos sin cartas (ver más abajo).
 */
export async function listAll(owner) {
  const [cardsHash, boxesHash] = await Promise.all([
    redis.hgetall(kc(owner)),
    redis.hgetall(kb(owner)),
  ]);

  // Limpieza: se eliminan para siempre las entradas de binders con formato inválido (ej. "A-001" del sistema
  // anterior) que no tienen ninguna carta. Si alguna carta sí estuviera en uno de ellos, no se toca.
  if (boxesHash) {
    const used = new Set(Object.values(cardsHash || {}).map((v) => v.box));
    const stale = Object.keys(boxesHash).filter((code) => !BINDER_RE.test(code) && !used.has(code));
    if (stale.length) {
      await redis.hdel(kb(owner), ...stale);
      for (const code of stale) delete boxesHash[code];
    }
  }

  // Sin ordenar: el orden por defecto lo aplica quien arma la respuesta (ver compareCards en lib/shared.js)
  const cards = Object.entries(cardsHash || {}).map(([id, v]) => ({ ...v, id }));
  const boxes = Object.entries(boxesHash || {})
    .map(([code, count]) => ({ code, count: Number(count) || 0 }))
    .sort((a, b) => a.code.localeCompare(b.code));

  return { cards, boxes, auto: pickAuto(boxesHash) };
}

/**
 * Agrega cartas. items: [{ name, qty, box?, ...datos opcionales }]
 * Binder de cada carta: el que trae la carta (CSV/JSON) → el indicado en `binder` → el más vacío.
 * La misma carta puede estar en varios binders. Si la misma impresión ya está en ESE binder,
 * se suman las copias y se completan los datos que faltaban.
 * No hay límite de cartas por binder.
 */
export async function addMany(items, { binder, owner } = {}) {
  const fixed = isBinderCode(binder) ? normBinder(binder) : '';
  const clean = [];
  for (const it of items) {
    const name = cleanName(it.name);
    if (!name) continue;
    const qty = Math.max(1, parseInt(it.qty, 10) || 1);
    const extra = {};
    for (const f of EXTRA_FIELDS) {
      const v = it[f];
      if (f === 'hasBack') {
        if (typeof v === 'boolean') extra.hasBack = v;
        continue;
      }
      if (v !== undefined && v !== null && v !== '' && v !== false) extra[f] = v;
    }
    clean.push({
      name,
      qty,
      extra,
      base: entryKey({ name, ...extra }),
      itemBox: isBinderCode(it.box) ? normBinder(it.box) : '',
    });
  }
  if (!clean.length) return { results: [], created: 0, repeated: 0, autoBinder: null };

  const boxes = (await redis.hgetall(kb(owner))) || {};
  const auto = pickAuto(boxes);
  let usedAuto = false;
  for (const c of clean) {
    c.box = c.itemBox || fixed || auto;
    if (!c.itemBox && !fixed) usedAuto = true;
    c.id = `${c.base}@@${c.box}`;
  }

  const lookup = [...new Set(clean.flatMap((c) => [c.id, c.base]))];
  const cards = {};
  for (const part of chunk(lookup, 500)) {
    const res = await redis.hmget(kc(owner), ...part);
    if (res) for (const [k, v] of Object.entries(res)) if (v) cards[k] = v;
  }

  const changedKeys = new Set();
  const changedBoxes = new Set();
  const results = [];
  let created = 0;
  let repeated = 0;

  for (const c of clean) {
    let key = c.id;
    let row = cards[key];
    // Fila antigua (sin binder en el id) que está en este mismo binder
    if (!row && cards[c.base] && cards[c.base].box === c.box) {
      key = c.base;
      row = cards[key];
    }
    const isRepeat = !!row;
    if (row) {
      row.qty += c.qty;
      for (const [f, v] of Object.entries(c.extra)) if (row[f] === undefined) row[f] = v;
    } else {
      row = { name: c.name, box: c.box, qty: c.qty, ...c.extra };
      cards[key] = row;
    }

    boxes[c.box] = (Number(boxes[c.box]) || 0) + c.qty;
    changedKeys.add(key);
    changedBoxes.add(c.box);
    if (isRepeat) repeated++;
    else created++;
    results.push({
      name: row.name,
      box: c.box,
      repeated: isRepeat,
      added: c.qty,
      total: row.qty,
      set: row.set,
      number: row.number,
    });
  }

  const p = redis.pipeline();
  for (const part of chunk([...changedKeys], 200)) {
    const obj = {};
    for (const k of part) obj[k] = cards[k];
    p.hset(kc(owner), obj);
  }
  const boxObj = {};
  for (const b of changedBoxes) boxObj[b] = boxes[b];
  if (changedBoxes.size) p.hset(kb(owner), boxObj);
  if (changedKeys.size) p.incr(kv(owner));
  await p.exec();

  return { results, created, repeated, autoBinder: usedAuto ? auto : null };
}

/** Copias actuales de cada binder indicado. */
export async function binderCounts(owner, codes) {
  const boxes = (await redis.hgetall(kb(owner))) || {};
  const out = {};
  for (const c of codes) out[c] = Number(boxes[c]) || 0;
  return out;
}

/** Elimina todas las cartas de un binder (deja el binder con 0 copias). */
export async function clearBinder(owner, code) {
  const all = (await redis.hgetall(kc(owner))) || {};
  const ids = Object.entries(all)
    .filter(([, v]) => v.box === code)
    .map(([id]) => id);
  for (const part of chunk(ids, 200)) await redis.hdel(kc(owner), ...part);
  await redis.hset(kb(owner), { [code]: 0 });
  await redis.incr(kv(owner));
  return ids.length;
}

/** Actualiza campos de filas existentes: patches = [{ id, fields }]. Devuelve cuántas filas cambió. */
export async function patchCards(owner, patches) {
  let n = 0;
  for (const part of chunk(patches, 200)) {
    const res = await redis.hmget(kc(owner), ...part.map((p) => p.id));
    const obj = {};
    for (const p of part) {
      const row = res?.[p.id];
      if (!row) continue;
      obj[p.id] = { ...row, ...p.fields };
      n++;
    }
    if (Object.keys(obj).length) await redis.hset(kc(owner), obj);
  }
  if (n) await redis.incr(kv(owner));
  return n;
}

/** Quita una copia (o todas) de una entrada, identificada por su id. */
export async function removeCard(owner, id, all = false) {
  const ex = await redis.hget(kc(owner), id);
  if (!ex) return null;
  const remove = all ? ex.qty : 1;
  const gone = remove >= ex.qty;
  const p = redis.pipeline();
  if (gone) p.hdel(kc(owner), id);
  else p.hset(kc(owner), { [id]: { ...ex, qty: ex.qty - remove } });
  p.hincrby(kb(owner), ex.box, -remove);
  p.incr(kv(owner));
  await p.exec();
  return { name: ex.name, box: ex.box, removed: remove, left: ex.qty - remove };
}

/** Elimina por completo varias entradas (todas sus copias) a la vez. */
export async function removeMany(owner, ids) {
  const unique = [...new Set(ids.map(String))];
  const found = {};
  for (const part of chunk(unique, 500)) {
    const res = await redis.hmget(kc(owner), ...part);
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
  for (const part of chunk(keys, 200)) p.hdel(kc(owner), ...part);
  for (const [box, n] of Object.entries(perBox)) p.hincrby(kb(owner), box, -n);
  p.incr(kv(owner));
  await p.exec();

  return { deleted: keys.length, copies };
}
