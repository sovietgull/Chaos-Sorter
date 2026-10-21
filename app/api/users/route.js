// /api/users — GET: lista de administradores · POST: crear · PATCH: cambiar contraseña · DELETE: eliminar (crear, eliminar y restablecer solo el principal).

import { NextResponse } from 'next/server';
import { getSession, hashPassword, verifyPassword } from '@/lib/auth';
import {
  principal, slug, listUsers, getUser, createUser, setUserPassword, removeUser,
  USERNAME_RE, MIN_PASSWORD, MAX_PASSWORD,
} from '@/lib/users';

const bad = (error, status = 400) => NextResponse.json({ error }, { status });
const fail = (e) => bad('Error de base de datos: ' + e.message, 500);

function passwordError(pw) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD) return `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres`;
  if (pw.length > MAX_PASSWORD) return `La contraseña no puede superar ${MAX_PASSWORD} caracteres`;
  return '';
}

// Lista de administradores (nombres). La puede ver cualquier sesión, incluidos invitados.
export async function GET() {
  const s = await getSession();
  if (!s) return bad('No autenticado', 401);
  try {
    return NextResponse.json({ users: await listUsers() });
  } catch (e) {
    return fail(e);
  }
}

// Crear un administrador (solo el principal)
export async function POST(req) {
  const s = await getSession();
  if (!s?.principal) return bad('Solo el administrador principal puede crear administradores', 403);
  const { username, password } = await req.json().catch(() => ({}));
  const name = String(username || '').trim();
  if (!USERNAME_RE.test(name)) return bad('El usuario debe tener de 3 a 24 caracteres: letras, números, punto, guion o guion bajo');
  const pe = passwordError(password);
  if (pe) return bad(pe);
  const owner = slug(name);
  if (owner === principal().owner) return bad('Ese usuario ya existe', 409);
  try {
    if (await getUser(owner)) return bad('Ese usuario ya existe', 409);
    await createUser(name, hashPassword(password));
    return NextResponse.json({ ok: true, owner });
  } catch (e) {
    return fail(e);
  }
}

// Cambiar contraseña: la propia (con la actual) o, el principal, la de otro administrador
export async function PATCH(req) {
  const s = await getSession();
  if (s?.role !== 'admin') return bad('Solo administradores', 403);
  const { user, oldPassword, newPassword } = await req.json().catch(() => ({}));
  const pe = passwordError(newPassword);
  if (pe) return bad(pe);
  try {
    const target = user ? slug(user) : s.owner;
    if (target === principal().owner) {
      return bad('La contraseña del administrador principal se cambia en Vercel (variable ADMIN_PASSWORD)');
    }
    if (target === s.owner) {
      const u = await getUser(target);
      if (!u || !verifyPassword(String(oldPassword || ''), u.pass)) return bad('La contraseña actual no es correcta', 401);
    } else if (!s.principal) {
      return bad('Solo el administrador principal puede cambiar la contraseña de otros', 403);
    }
    if (!(await setUserPassword(target, hashPassword(newPassword)))) return bad('El administrador no existe', 404);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return fail(e);
  }
}

// Eliminar un administrador y su inventario (solo el principal)
export async function DELETE(req) {
  const s = await getSession();
  if (!s?.principal) return bad('Solo el administrador principal puede eliminar administradores', 403);
  const { user } = await req.json().catch(() => ({}));
  const owner = slug(user);
  if (!owner || owner === principal().owner) return bad('No se puede eliminar al administrador principal');
  try {
    if (!(await getUser(owner))) return bad('El administrador no existe', 404);
    await removeUser(owner);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return fail(e);
  }
}
