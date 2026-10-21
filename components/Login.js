'use client';

import { useState } from 'react';
import { api } from '@/lib/api';

/** Pantalla de entrada: usuario y contraseña (administrador) o botón de invitado. */
export function Login({ onLogin }) {
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e, guest = false) {
    e?.preventDefault();
    setBusy(true); setError('');
    const r = await api('/api/login', 'POST', guest ? { guest: true } : { user, password });
    setBusy(false);
    if (r.ok) onLogin(r.data);
    else setError(r.data.error || 'No se pudo iniciar sesión');
  }

  return (
    <div className="wrap">
      <div className="panel login">
        <h1>Caos Sorter</h1>
        <p className="small">Inventario de cartas por binders</p>
        <form onSubmit={submit}>
          <input placeholder="Usuario" autoComplete="username" value={user} onChange={(e) => setUser(e.target.value)} />
          <input type="password" placeholder="Contraseña" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <button disabled={busy || !user || !password}>Entrar como administrador</button>
        </form>
        <div className="sep">— o —</div>
        <button className="ghost" style={{ width: '100%' }} disabled={busy} onClick={() => submit(null, true)}>
          Entrar como invitado (solo lectura)
        </button>
        {error && <div className="msg bad">{error}</div>}
      </div>
    </div>
  );
}
