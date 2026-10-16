import { NextResponse } from 'next/server';
import { COOKIE_NAME, cookieOptions, createToken, checkAdmin } from '@/lib/auth';

export async function POST(req) {
  if (!process.env.SESSION_SECRET) {
    return NextResponse.json({ error: 'Falta configurar SESSION_SECRET en el servidor' }, { status: 500 });
  }
  const body = await req.json().catch(() => ({}));
  let role = null;
  if (body.guest) role = 'guest';
  else if (checkAdmin(String(body.user ?? ''), String(body.password ?? ''))) role = 'admin';
  if (!role) return NextResponse.json({ error: 'Usuario o contraseña incorrectos' }, { status: 401 });

  const res = NextResponse.json({ role });
  res.cookies.set(COOKIE_NAME, createToken(role), cookieOptions);
  return res;
}
