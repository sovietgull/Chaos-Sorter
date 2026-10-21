// Sesión y contraseñas, sin librerías externas:
//  - La sesión es una cookie firmada con HMAC (SESSION_SECRET) que guarda rol, usuario y dueño del inventario.
//  - Las contraseñas de los administradores adicionales se guardan con scrypt y una sal aleatoria.
//  - getSession() verifica la firma y, para administradores adicionales, que el usuario todavía exista.

import crypto from 'crypto';
import { cookies } from 'next/headers';
import { principal, userExists } from '@/lib/users';

// Nombre nuevo de cookie: las sesiones anteriores dejan de valer (hay que volver a entrar una vez).
const COOKIE = 'cs_session_v2';
const MAX_AGE = 7 * 24 * 60 * 60; // 7 días

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s) throw new Error('Falta configurar SESSION_SECRET');
  return s;
}

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const sign = (payload) => crypto.createHmac('sha256', secret()).update(payload).digest('base64url');

/** Comparación de tiempo constante (compara hashes, así no importa el largo). */
export function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [saltHex, hashHex] = String(stored || '').split(':');
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const calc = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(calc, expected);
}

/** sess: { role: 'admin' | 'guest', user?, owner?, principal? } */
export function startSession(sess) {
  const payload = b64(JSON.stringify({ ...sess, exp: Date.now() + MAX_AGE * 1000 }));
  cookies().set(COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: MAX_AGE,
  });
}

export function endSession() {
  cookies().delete(COOKIE);
}

/**
 * Sesión actual verificada, o null.
 * Un administrador eliminado pierde la sesión de inmediato.
 */
export async function getSession() {
  try {
    const raw = cookies().get(COOKIE)?.value;
    if (!raw) return null;
    const [payload, sig] = raw.split('.');
    if (!payload || !sig) return null;
    const expected = sign(payload);
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const s = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!s.exp || s.exp < Date.now()) return null;
    if (s.role === 'guest') return { role: 'guest' };
    if (s.role !== 'admin' || !s.owner) return null;
    if (s.principal) {
      if (s.owner !== principal().owner) return null;
    } else if (!(await userExists(s.owner))) {
      return null;
    }
    return { role: 'admin', user: s.user, owner: s.owner, principal: !!s.principal };
  } catch {
    return null;
  }
}
