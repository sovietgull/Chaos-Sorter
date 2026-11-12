'use client';

import { useState } from 'react';
import { api } from '@/lib/api';

// Gestión de administradores: el principal crea, elimina y restablece; cada administrador cambia su propia contraseña
export function AdminsPanel({ me, users, reload }) {
  const principal = !!me?.principal;
  const admins = users.filter((u) => !u.principal);
  const [newUser, setNewUser] = useState('');
  const [newPass, setNewPass] = useState('');
  const [oldPass, setOldPass] = useState('');
  const [myPass, setMyPass] = useState('');
  const [resetFor, setResetFor] = useState('');
  const [resetPw, setResetPw] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  async function call(method, body, okText, after) {
    setBusy(true); setMsg(null);
    const r = await api('/api/users', method, body);
    setBusy(false);
    if (!r.ok) { setMsg({ type: 'bad', text: r.data.error || 'Error' }); return; }
    setMsg({ type: 'ok', text: okText });
    after?.();
    await reload();
  }

  // Rellena el dato de reverso de las cartas ya guardadas; repite hasta terminar
  async function backfill() {
    setBusy(true); setMsg(null);
    let done = 0;
    for (let i = 0; i < 40; i++) {
      const r = await api('/api/backfill', 'POST');
      if (!r.ok) { setMsg({ type: 'bad', text: r.data.error || 'Error al actualizar los datos de las cartas' }); setBusy(false); return; }
      done += r.data.updated;
      if (r.data.remaining === 0) {
        setMsg({ type: 'ok', text: done ? `Listo: se revisaron ${done} cartas.` : 'No había cartas por revisar.' });
        break;
      }
      setMsg({ type: 'ok', text: `Actualizando datos… ${done} revisadas, quedan ${r.data.remaining}.` });
      if (r.data.updated === 0) {
        setMsg({ type: 'warn', text: `No se pudo continuar${r.data.stopped ? ` (${r.data.stopped})` : ''}. Quedan ${r.data.remaining} cartas; inténtalo más tarde.` });
        break;
      }
    }
    setBusy(false);
    await reload();
  }

  const create = (e) => {
    e.preventDefault();
    call('POST', { username: newUser, password: newPass }, `Administrador "${newUser}" creado.`, () => { setNewUser(''); setNewPass(''); });
  };
  const changeMine = (e) => {
    e.preventDefault();
    call('PATCH', { oldPassword: oldPass, newPassword: myPass }, 'Contraseña cambiada.', () => { setOldPass(''); setMyPass(''); });
  };
  const doReset = (u) =>
    call('PATCH', { user: u.owner, newPassword: resetPw }, `Contraseña de "${u.name}" restablecida.`, () => { setResetFor(''); setResetPw(''); });
  function remove(u) {
    if (!confirm(`¿Eliminar al administrador "${u.name}" y TODO su inventario? Esta acción no se puede deshacer.`)) return;
    if (prompt(`Para confirmar, escribe el nombre del administrador: ${u.name}`) !== u.name) return;
    call('DELETE', { user: u.owner }, `Administrador "${u.name}" eliminado junto con su inventario.`);
  }

  return (
    <details className="panel">
      <summary><b>{principal ? 'Administradores' : 'Mi cuenta'}</b></summary>
      <div style={{ marginTop: 12 }}>
        {principal ? (
          <>
            <p className="small" style={{ marginTop: 0 }}>
              Cada administrador tiene su propio inventario y binders. Tu contraseña (administrador principal) se cambia en Vercel (variable ADMIN_PASSWORD).
            </p>
            <form className="row" onSubmit={create}>
              <div className="grow"><input placeholder="Usuario nuevo (3–24: letras, números . _ -)" value={newUser} onChange={(e) => setNewUser(e.target.value)} /></div>
              <div className="grow"><input type="password" autoComplete="new-password" placeholder="Contraseña (mínimo 8 caracteres)" value={newPass} onChange={(e) => setNewPass(e.target.value)} /></div>
              <button disabled={busy || !newUser.trim() || !newPass}>Crear administrador</button>
            </form>
            <div style={{ marginTop: 12 }}>
              {admins.length === 0 && <div className="small">Aún no hay otros administradores.</div>}
              {admins.map((u) => (
                <div key={u.owner} style={{ marginBottom: 8 }}>
                  <div className="row" style={{ alignItems: 'center' }}>
                    <div className="grow"><b>{u.name}</b></div>
                    <button className="ghost small-btn" disabled={busy} onClick={() => { setResetFor(resetFor === u.owner ? '' : u.owner); setResetPw(''); }}>Restablecer contraseña</button>
                    <button className="danger" disabled={busy} onClick={() => remove(u)}>Eliminar</button>
                  </div>
                  {resetFor === u.owner && (
                    <div className="row" style={{ marginTop: 6 }}>
                      <div className="grow"><input type="password" autoComplete="new-password" placeholder="Nueva contraseña (mínimo 8 caracteres)" value={resetPw} onChange={(e) => setResetPw(e.target.value)} /></div>
                      <button disabled={busy || !resetPw} onClick={() => doReset(u)}>Guardar</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        ) : (
          <form className="row" onSubmit={changeMine}>
            <div className="grow"><input type="password" autoComplete="current-password" placeholder="Contraseña actual" value={oldPass} onChange={(e) => setOldPass(e.target.value)} /></div>
            <div className="grow"><input type="password" autoComplete="new-password" placeholder="Contraseña nueva (mínimo 8 caracteres)" value={myPass} onChange={(e) => setMyPass(e.target.value)} /></div>
            <button disabled={busy || !oldPass || !myPass}>Cambiar contraseña</button>
          </form>
        )}
        <div style={{ marginTop: 14 }}>
          <div className="small" style={{ marginBottom: 6 }}>
            Datos de Scryfall (reverso, tipo, colores, cmc y coste de maná): las cartas nuevas se completan solas al agregarlas o importarlas. Este botón completa las que ya estaban guardadas (las que faltan no aparecen en los filtros de la búsqueda).
          </div>
          <button className="ghost small-btn" disabled={busy} onClick={backfill}>
            Actualizar datos de cartas{principal ? ' (todos los inventarios)' : ''}
          </button>
        </div>
        {msg && <div className={`msg ${msg.type}`}>{msg.text}</div>}
      </div>
    </details>
  );
}
