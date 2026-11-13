import { redis, deleteInventory } from '@/lib/db';
import { deleteRequests } from '@/lib/requests';

// Administradores adicionales: hash "users" en Redis -> dueño (minúsculas) -> { name, pass, createdAt }
// El administrador principal NO se guarda aquí: sale de ADMIN_USER / ADMIN_PASSWORD (Vercel).
const USERS = 'users';

export const USERNAME_RE = /^[A-Za-z0-9_.-]{3,24}$/;
export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 100;

/** Identificador seguro para usar en claves de Redis. */
export const slug = (s) =>
  String(s ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, '_');

export function principal() {
  const name = (process.env.ADMIN_USER || '').trim();
  return { name, owner: slug(name) || 'admin' };
}

export async function getUser(owner) {
  if (!owner) return null;
  return (await redis.hget(USERS, owner)) || null;
}

export async function userExists(owner) {
  return !!(await getUser(owner));
}

/** Lista de administradores: el principal primero, luego los demás por nombre. */
export async function listUsers() {
  const p = principal();
  const all = (await redis.hgetall(USERS)) || {};
  const others = Object.entries(all)
    .map(([owner, v]) => ({ owner, name: v.name || owner, principal: false }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
  return [{ owner: p.owner, name: p.name || p.owner, principal: true }, ...others];
}

export async function createUser(name, passHash) {
  const owner = slug(name);
  await redis.hset(USERS, { [owner]: { name, pass: passHash, createdAt: new Date().toISOString() } });
  return owner;
}

export async function setUserPassword(owner, passHash) {
  const u = await getUser(owner);
  if (!u) return false;
  await redis.hset(USERS, { [owner]: { ...u, pass: passHash } });
  return true;
}

/** Elimina al administrador, todo su inventario, sus pedidos (recibidos) y su historial. */
export async function removeUser(owner) {
  await redis.hdel(USERS, owner);
  await deleteInventory(owner);
  // Los pedidos que ESTE administrador hizo a otros quedan anotados solo con su nombre
  // (el que los recibió sigue viendo quién se los pidió); los recibidos y su historial
  // de aceptados se borran con él (deleteRequests también limpia reqs:hist:<dueño>).
  await deleteRequests(owner);
}
