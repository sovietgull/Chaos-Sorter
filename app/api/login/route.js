// /api/login — POST: entrar como administrador (usuario y contraseña) o como invitado ({ guest: true }).

import { NextResponse } from 'next/server';
import { redis, ensureMigrated } from '@/lib/db';
import { principal, getUser, slug } from '@/lib/users';
import { safeEqual, verifyPassword, startSession } from '@/lib/auth';

const fail = (error, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  try {
    if (body.guest) {
      startSession({ role: 'guest' });
      return NextResponse.json({ role: 'guest' });
    }

    // Límite de intentos fallidos por IP: 10 cada 15 minutos
    const ip = (req.headers.get('x-forwarded-for') || 'local').split(',')[0].trim();
    const rlKey = `rl:login:${ip}`;
    const tries = Number(await redis.get(rlKey)) || 0;
    if (tries >= 10) return fail('Demasiados intentos. Espera unos minutos e inténtalo de nuevo.', 429);

    const name = String(body.user || '').trim();
    const password = String(body.password || '');
    if (!name || !password) return fail('Usuario o contraseña incorrectos', 401);

    const pr = principal();
    const owner = slug(name);
    let sess = null;

    if (owner === pr.owner) {
      // Administrador principal: ADMIN_USER / ADMIN_PASSWORD
      const adminPass = process.env.ADMIN_PASSWORD || '';
      if (pr.name && adminPass && safeEqual(password, adminPass)) {
        sess = { role: 'admin', user: pr.name, owner: pr.owner, principal: true };
      }
    } else {
      const u = await getUser(owner);
      if (u && verifyPassword(password, u.pass)) {
        sess = { role: 'admin', user: u.name, owner, principal: false };
      }
    }

    if (!sess) {
      await redis.incr(rlKey);
      await redis.expire(rlKey, 900);
      return fail('Usuario o contraseña incorrectos', 401);
    }

    await redis.del(rlKey);
    if (sess.principal) await ensureMigrated(pr.owner);
    startSession(sess);
    return NextResponse.json({ role: 'admin', user: sess.user, owner: sess.owner, principal: sess.principal });
  } catch (e) {
    if (String(e.message).includes('SESSION_SECRET')) return fail(e.message, 500);
    return fail('Error de base de datos: ' + e.message, 500);
  }
}
