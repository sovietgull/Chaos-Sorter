import crypto from 'crypto';
import { cookies } from 'next/headers';

export const COOKIE_NAME = 'caos_session';
const MAX_AGE = 60 * 60 * 24 * 7; // 7 días

const secret = () => process.env.SESSION_SECRET || '';
const sign = (v) => crypto.createHmac('sha256', secret()).update(v).digest('hex');

export function createToken(role) {
  const v = `${role}.${Date.now() + MAX_AGE * 1000}`;
  return `${v}.${sign(v)}`;
}

export const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
  maxAge: MAX_AGE,
};

export function readRole() {
  const token = cookies().get(COOKIE_NAME)?.value;
  if (!token || !secret()) return null;
  const [role, exp, sig] = token.split('.');
  if (!role || !exp || !sig) return null;
  const expected = sign(`${role}.${exp}`);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (Date.now() > Number(exp)) return null;
  return role === 'admin' || role === 'guest' ? role : null;
}

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();

export function checkAdmin(user, pass) {
  const u = process.env.ADMIN_USER;
  const p = process.env.ADMIN_PASSWORD;
  if (!u || !p) return false;
  const okUser = crypto.timingSafeEqual(hash(user), hash(u));
  const okPass = crypto.timingSafeEqual(hash(pass), hash(p));
  return okUser && okPass;
}
