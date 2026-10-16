'use client';

import { parseImport } from '@/lib/parse';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';

const norm = (s) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
const PAGE = 200;
const EXAMPLES = {
  auto: '1 Dark Ritual (A25) 82\n3 Cyclonic Rift (RVR) 40\n1 The One Ring (LTR) 246 *F*\nCounterspell',
  txt: '1 Dark Ritual (A25) 82\n3 Cyclonic Rift (RVR) 40\n1 The One Ring (LTR) 246 *F*\nCounterspell',
  csv: 'Name,Set code,Collector number,Foil,Quantity\nDark Ritual,A25,82,normal,1\nCyclonic Rift,RVR,40,normal,3\nThe One Ring,LTR,246,foil,1',
  json: '[\n  {"name": "Dark Ritual", "set": "A25", "number": "82", "quantity": 1},\n  {"name": "Cyclonic Rift", "set": "RVR", "number": "40", "quantity": 3},\n  {"name": "The One Ring", "set": "LTR", "number": "246", "foil": "foil"}\n]',
};
const label = (v) => (v ? String(v).replace(/_/g, ' ') : '');
const money = (c) => (c.price ? `${c.price}${c.currency ? ' ' + c.currency : ''}` : '');
const hasDetail = (c) =>
  !!(c.setName || c.scryfallId || c.manaboxId || c.misprint || c.altered || c.signed || c.proxy || c.added);

async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch {}
  return { ok: res.ok, status: res.status, data };
}

function Login({ onLogin }) {
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e, guest = false) {
    e?.preventDefault();
    setBusy(true); setError('');
    const r = await api('/api/login', 'POST', guest ? { guest: true } : { user, password });
    setBusy(false);
    if (r.ok) onLogin(r.data.role);
    else setError(r.data.error || 'No se pudo iniciar sesión');
  }

  return (
    <div className="wrap">
      <div className="panel login">
        <h1>Caos Sorter</h1>
        <p className="small">Inventario de cartas por cajas</p>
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

export default function Home() {
  const [role, setRole] = useState(undefined); // undefined = cargando, null = sin sesión
  const [cards, setCards] = useState([]);
  const [boxes, setBoxes] = useState([]);
  const [target, setTarget] = useState(null);
  const [boxSize, setBoxSize] = useState(50);
  const [query, setQuery] = useState('');
  const [boxFilter, setBoxFilter] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState({});
  const [selected, setSelected] = useState({});

  const [newName, setNewName] = useState('');
  const [addMsg, setAddMsg] = useState(null);

  const [importText, setImportText] = useState('');
  const [importFormat, setImportFormat] = useState('auto');
  const [filename, setFilename] = useState('');
  const [importMsg, setImportMsg] = useState(null);
  const [repeatedList, setRepeatedList] = useState([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await api('/api/cards');
    if (r.status === 401) { setRole(null); return; }
    if (r.ok) {
      setCards(r.data.cards); setBoxes(r.data.boxes);
      setTarget(r.data.target); setBoxSize(r.data.boxSize);
      setSelected((prev) => {
        const ids = new Set(r.data.cards.map((c) => c.id));
        const next = {};
        for (const k of Object.keys(prev)) if (ids.has(k)) next[k] = true;
        return next;
      });
    }
  }, []);

  useEffect(() => {
    (async () => {
      const r = await api('/api/session');
      setRole(r.data.role || null);
      if (r.data.role) await load();
    })();
  }, [load]);

  // nombre -> { caja, copias totales } (una carta puede tener varias impresiones)
  const byName = useMemo(() => {
    const m = new Map();
    for (const c of cards) {
      const k = norm(c.name);
      const cur = m.get(k);
      if (cur) cur.qty += c.qty;
      else m.set(k, { box: c.box, qty: c.qty });
    }
    return m;
  }, [cards]);
  // Lo escrito en "Agregar carta" se lee con el mismo formato del texto plano
  const parsed = useMemo(() => {
    if (!newName.trim()) return null;
    try { return parseImport(newName, 'txt').items[0] || null; } catch { return null; }
  }, [newName]);
  const existing = parsed ? byName.get(norm(parsed.name)) : null;

  const filtered = useMemo(() => {
    const q = norm(query);
    return cards.filter(
      (c) =>
        (!q || [c.name, c.set, c.setName].some((v) => v && norm(String(v)).includes(q))) &&
        (!boxFilter || c.box === boxFilter)
    );
  }, [cards, query, boxFilter]);

  const totalCopies = useMemo(() => cards.reduce((a, c) => a + c.qty, 0), [cards]);

  async function logout() {
    await api('/api/logout', 'POST');
    setRole(null); setCards([]); setBoxes([]); setSelected({});
  }

  async function addCard(e) {
    e.preventDefault();
    if (!newName.trim()) return;
    const n = parsed?.qty || 1;
    setBusy(true); setAddMsg(null);
    const r = await api('/api/cards', 'POST', { text: newName });
    setBusy(false);
    if (!r.ok) { setAddMsg({ type: 'bad', text: r.data.error || 'Error al agregar' }); return; }
    const x = r.data.result;
    setAddMsg(x.repeated
      ? { type: 'warn', text: `"${x.name}" ya existía: se agregó ${n} ${n === 1 ? 'copia' : 'copias'} en la caja ${x.box}.` }
      : { type: 'ok', text: `"${x.name}" agregada a la caja ${x.box}${n > 1 ? ` (${n} copias)` : ''}.` });
    setNewName('');
    await load();
  }

  async function remove(card, all) {
    const text = all
      ? `¿Eliminar todas las copias de "${card.name}"${card.set ? ' (' + card.set + ')' : ''} (${card.qty}) de la caja ${card.box}?`
      : `¿Quitar 1 copia de "${card.name}"${card.set ? ' (' + card.set + ')' : ''} de la caja ${card.box}?`;
    if (!confirm(text)) return;
    const r = await api('/api/cards', 'DELETE', { id: card.id, all });
    if (!r.ok) alert(r.data.error || 'Error al eliminar');
    await load();
  }

  const selectedIds = Object.keys(selected);
  const allSelected = filtered.length > 0 && filtered.every((c) => selected[c.id]);

  function toggleAll() {
    if (allSelected) {
      const next = { ...selected };
      for (const c of filtered) delete next[c.id];
      setSelected(next);
    } else {
      const next = { ...selected };
      for (const c of filtered) next[c.id] = true;
      setSelected(next);
    }
  }

  async function bulkDelete() {
    if (!selectedIds.length) return;
    const copies = cards.filter((c) => selected[c.id]).reduce((a, c) => a + c.qty, 0);
    const n = selectedIds.length;
    if (!confirm(`¿Eliminar ${n} ${n === 1 ? 'carta' : 'cartas'} (${copies} ${copies === 1 ? 'copia' : 'copias'} en total) del inventario? Esta acción no se puede deshacer.`)) return;
    setBusy(true);
    const r = await api('/api/cards', 'DELETE', { ids: selectedIds });
    setBusy(false);
    if (!r.ok) alert(r.data.error || 'Error al eliminar');
    else setSelected({});
    await load();
  }

  async function onFile(e) {
    const f = e.target.files?.[0];
    if (!f) return;
    setFilename(f.name);
    setImportText(await f.text());
  }

  async function doImport() {
    setBusy(true); setImportMsg(null); setRepeatedList([]);
    const r = await api('/api/import', 'POST', { content: importText, format: importFormat, filename });
    setBusy(false);
    if (!r.ok) { setImportMsg({ type: 'bad', text: r.data.error || 'Error al importar' }); return; }
    const d = r.data;
    setImportMsg({
      type: 'ok',
      text: `Importación (${d.format.toUpperCase()}): ${d.processed} filas procesadas · ${d.created} cartas nuevas · ${d.repeated} repetidas agregadas a su caja.`,
    });
    setRepeatedList(d.repeatedList || []);
    setImportText(''); setFilename('');
    await load();
  }

  if (role === undefined) return <div className="wrap"><p className="small">Cargando…</p></div>;
  if (!role) return <Login onLogin={async (r) => { setRole(r); await load(); }} />;

  const isAdmin = role === 'admin';

  return (
    <div className="wrap">
      <header className="top">
        <div>
          <h1>Caos Sorter</h1>
          <span className={`badge ${isAdmin ? 'admin' : ''}`}>{isAdmin ? 'Administrador' : 'Invitado · solo lectura'}</span>
        </div>
        <button className="ghost" onClick={logout}>Salir</button>
      </header>

      {isAdmin && (
        <>
          <div className="panel">
            <h2>Agregar carta</h2>
            <form className="row" onSubmit={addCard}>
              <div className="grow"><input placeholder="2 Cyclonic Rift (RVR) 40 *F*" value={newName} onChange={(e) => setNewName(e.target.value)} /></div>
              <button disabled={busy || !parsed}>Agregar</button>
            </form>
            {parsed && (existing
              ? <div className="hint warn">⚠ Ya existe en la caja <b>{existing.box}</b> ({existing.qty} {existing.qty === 1 ? 'copia' : 'copias'}). Se agregará ahí.</div>
              : target && <div className="hint">Carta nueva → caja <b>{target.code}</b> ({target.count}/{boxSize}{target.count === 0 ? ', caja nueva' : ''}).</div>)}
            {parsed && (parsed.qty > 1 || parsed.set || parsed.number || parsed.foil) && (
              <div className="hint">
                Se agregará: {parsed.qty} × <b>{parsed.name}</b>
                {parsed.set ? ` · ${parsed.set}` : ''}{parsed.number ? ` ${parsed.number}` : ''}{parsed.foil ? ` · ${parsed.foil}` : ''}
              </div>
            )}
            {addMsg && <div className={`msg ${addMsg.type}`}>{addMsg.text}</div>}
          </div>

          <div className="panel">
            <h2>Importar cartas</h2>
            <p className="small" style={{ marginTop: 0 }}>
              JSON (lista de nombres u objetos), CSV (exportación de ManaBox o columnas name/quantity) o texto plano (una carta por línea: "1 Nombre (SET) 123", "3x Nombre" o solo el nombre). Los datos extra (set, número, foil, etc.) se guardan si vienen y se omiten si no.
            </p>
            <div className="row" style={{ marginBottom: 10 }}>
              <div className="grow"><input type="file" accept=".json,.csv,.txt,text/plain,application/json,text/csv" onChange={onFile} /></div>
              <div style={{ width: 160 }}>
                <select value={importFormat} onChange={(e) => setImportFormat(e.target.value)}>
                  <option value="auto">Formato: automático</option>
                  <option value="json">JSON</option>
                  <option value="csv">CSV</option>
                  <option value="txt">Texto plano</option>
                </select>
              </div>
            </div>
            <textarea rows={6} placeholder={EXAMPLES[importFormat] || EXAMPLES.auto} value={importText} onChange={(e) => { setImportText(e.target.value); setFilename(''); }} />
            <div style={{ marginTop: 10 }}><button disabled={busy || !importText.trim()} onClick={doImport}>Importar</button></div>
            {importMsg && <div className={`msg ${importMsg.type}`}>{importMsg.text}</div>}
            {repeatedList.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary className="small">Ver repetidas y su caja</summary>
                <div className="small">{repeatedList.map((r, i) => <div key={i}>{r.name} → {r.box}</div>)}</div>
              </details>
            )}
          </div>
        </>
      )}

      <div className="panel">
        <h2>Inventario</h2>
        <div className="stats">
          <span><b>{cards.length}</b> cartas distintas</span>
          <span><b>{totalCopies}</b> copias</span>
          <span><b>{boxes.length}</b> cajas</span>
        </div>
        <div className="row" style={{ marginBottom: 12 }}>
          <div className="grow"><input placeholder="Buscar por carta o set…" value={query} onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }} /></div>
          <div style={{ width: 200 }}>
            <select value={boxFilter} onChange={(e) => { setBoxFilter(e.target.value); setLimit(PAGE); }}>
              <option value="">Todas las cajas</option>
              {boxes.filter((b) => b.count > 0).map((b) => <option key={b.code} value={b.code}>{b.code} ({b.count})</option>)}
            </select>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="empty">{cards.length === 0 ? 'Aún no hay cartas.' : 'Ninguna carta coincide con la búsqueda.'}</div>
        ) : (
          <>
          {isAdmin && selectedIds.length > 0 && (
            <div className="bulkbar">
              <span><b>{selectedIds.length}</b> {selectedIds.length === 1 ? 'seleccionada' : 'seleccionadas'}</span>
              <button className="danger" disabled={busy} onClick={bulkDelete}>Eliminar seleccionadas</button>
              <button className="ghost small-btn" onClick={() => setSelected({})}>Deseleccionar</button>
            </div>
          )}
          <div style={{ overflowX: 'auto' }}>
            <table className="cards">
              <thead>
                <tr>
                  {isAdmin && <th className="chk"><input type="checkbox" title="Seleccionar todas las que se ven con el filtro actual" checked={allSelected} onChange={toggleAll} /></th>}
                  <th>Carta</th><th>Caja</th><th>Copias</th><th>Set</th><th>N°</th><th>Foil</th>
                  <th>Rareza</th><th>Estado</th><th>Idioma</th><th>Precio</th>{isAdmin && <th></th>}
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, limit).map((c) => (
                  <Fragment key={c.id}>
                    <tr className={selected[c.id] ? 'sel' : ''}>
                      {isAdmin && (
                        <td className="chk">
                          <input type="checkbox" checked={!!selected[c.id]} onChange={() => setSelected({ ...selected, [c.id]: !selected[c.id] })} />
                        </td>
                      )}
                      <td>
                        {c.name}
                        {hasDetail(c) && (
                          <button className="link" title="Más datos" onClick={() => setOpen({ ...open, [c.id]: !open[c.id] })}>
                            {open[c.id] ? '▾' : '▸'}
                          </button>
                        )}
                      </td>
                      <td className="box">{c.box}</td>
                      <td>{c.qty}</td>
                      <td className="nw" title={c.setName || ''}>{c.set || ''}</td>
                      <td className="nw">{c.number || ''}</td>
                      <td>{c.foil ? <span className="tag">{c.foil}</span> : ''}</td>
                      <td className="cap">{c.rarity || ''}</td>
                      <td className="cap nw">{label(c.condition)}</td>
                      <td className="up">{c.language || ''}</td>
                      <td className="nw">{money(c)}</td>
                      {isAdmin && (
                        <td className="act">
                          {c.qty > 1 && <button className="danger" onClick={() => remove(c, false)}>−1</button>}
                          <button className="danger" onClick={() => remove(c, true)}>Eliminar</button>
                        </td>
                      )}
                    </tr>
                    {open[c.id] && (
                      <tr className="detail">
                        <td colSpan={isAdmin ? 12 : 10}>
                          {c.setName && <span>Set: <b>{c.setName}</b></span>}
                          {c.added && <span>Agregada: <b>{c.added}</b></span>}
                          {c.manaboxId && <span>ManaBox ID: <b>{c.manaboxId}</b></span>}
                          {c.scryfallId && <span>Scryfall ID: <b>{c.scryfallId}</b></span>}
                          {c.misprint && <span className="tag">misprint</span>}
                          {c.altered && <span className="tag">alterada</span>}
                          {c.signed && <span className="tag">firmada</span>}
                          {c.proxy && <span className="tag">proxy</span>}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
        {filtered.length > limit && (
          <div style={{ marginTop: 12 }}>
            <button className="ghost" onClick={() => setLimit(limit + PAGE)}>Mostrar más ({filtered.length - limit} restantes)</button>
          </div>
        )}
      </div>
    </div>
  );
}
