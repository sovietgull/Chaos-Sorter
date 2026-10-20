'use client';

import { parseImport } from '@/lib/parse';
import { getCardImages } from '@/lib/cardImage';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';

const norm = (s) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
const BINDER_RE = /^[A-Z]{2}-\d{3}$/;
const PAGE_SIZES = [25, 50, 100, 200];
const EXAMPLES = {
  auto: '1 Dark Ritual (A25) 82\n3 Cyclonic Rift (RVR) 40\n1 The One Ring (LTR) 246 *F*\nCounterspell',
  txt: '1 Dark Ritual (A25) 82\n3 Cyclonic Rift (RVR) 40\n1 The One Ring (LTR) 246 *F*\nCounterspell',
  csv: 'Binder Name,Binder Type,Name,Set code,Collector number,Foil,Quantity\nAA-001,binder,Dark Ritual,A25,82,normal,1\nAA-001,binder,Cyclonic Rift,RVR,40,normal,3\nAA-002,binder,The One Ring,LTR,246,foil,1',
  json: '[\n  {"name": "Dark Ritual", "set": "A25", "number": "82", "quantity": 1, "binder": "AA-001"},\n  {"name": "Cyclonic Rift", "set": "RVR", "number": "40", "quantity": 3},\n  {"name": "The One Ring", "set": "LTR", "number": "246", "foil": "foil"}\n]',
};
const label = (v) => (v ? String(v).replace(/_/g, ' ') : '');
const money = (c) => (c.price ? `${c.price}${c.currency ? ' ' + c.currency : ''}` : '');
const copias = (n) => `${n} ${n === 1 ? 'copia' : 'copias'}`;
const hasDetail = (c) =>
  !!(c.setName || c.scryfallId || c.manaboxId || c.misprint || c.altered || c.signed || c.proxy || c.added ||
    c.foil || c.rarity || c.condition || c.language || c.type);

// Tipo de carta que se muestra: solo el texto antes de "—" (sin subtipos). Ej. "Legendary Creature — Elf Druid" -> "Legendary Creature".
// En cartas de doble cara o partidas se toma cada cara: "Creature — A // Creature — B" -> "Creature".
const mainType = (t) =>
  String(t || '')
    .split(' // ')
    .map((part) => part.split('—')[0].trim())
    .filter((part, i, arr) => part && arr.indexOf(part) === i)
    .join(' // ');
const TYPE_ORDER = ['Creature', 'Land', 'Artifact', 'Enchantment', 'Instant', 'Sorcery', 'Planeswalker', 'Battle', 'Kindred', 'Tribal'];
const typeWords = (c) => mainType(c.type).split(/[\s/]+/).filter(Boolean);
const hasType = (c, f) => (f === '__none' ? typeWords(c).length === 0 : typeWords(c).includes(f));

// Encabezado de columna con orden ascendente / descendente
function SortHead({ label, active, dir, onClick }) {
  return (
    <button
      onClick={onClick}
      title="Ordenar (clic para alternar ascendente / descendente)"
      style={{ background: 'none', border: 0, padding: 0, margin: 0, font: 'inherit', fontWeight: 'inherit', color: active ? 'var(--text)' : 'inherit', letterSpacing: 'inherit', textTransform: 'inherit', cursor: 'pointer' }}
    >
      {label}
      {/* ↕ indica que la columna se puede ordenar; ▲ ascendente, ▼ descendente */}
      <span style={{ marginLeft: 5, opacity: active ? 1 : 0.45 }}>{active ? (dir === 'asc' ? '▲' : '▼') : '↕'}</span>
    </button>
  );
}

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

function Pager({ page, totalPages, onPage, pageSize, onSize, total }) {
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, page * pageSize);
  const nums = [];
  for (let i = 1; i <= totalPages; i++) {
    if (i === 1 || i === totalPages || Math.abs(i - page) <= 2) nums.push(i);
    else if (nums[nums.length - 1] !== '…') nums.push('…');
  }
  return (
    <div className="row" style={{ alignItems: 'center', justifyContent: 'space-between', margin: '10px 0' }}>
      <span className="small">Mostrando {from}–{to} de {total}</span>
      <div className="row" style={{ alignItems: 'center', gap: 6 }}>
        <button className="ghost small-btn" disabled={page <= 1} onClick={() => onPage(page - 1)}>‹ Anterior</button>
        {nums.map((n, i) =>
          n === '…' ? (
            <span key={'e' + i} className="small">…</span>
          ) : (
            <button key={n} className={n === page ? 'small-btn' : 'ghost small-btn'} onClick={() => onPage(n)}>{n}</button>
          )
        )}
        <button className="ghost small-btn" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>Siguiente ›</button>
        <select style={{ width: 'auto' }} value={pageSize} onChange={(e) => onSize(Number(e.target.value))} title="Cartas por página">
          {PAGE_SIZES.map((n) => <option key={n} value={n}>{n} por página</option>)}
        </select>
      </div>
    </div>
  );
}

// Imagen(es) de una carta: carga con marco de proporción fija y muestra ambas caras si es de doble cara
// Una cara de la carta: muestra primero la imagen pequeña (liviana, suele estar en caché) y la cambia por la normal
// cuando termina de cargar. Ambas ocupan el mismo ancho y alto, así que no hay saltos de tamaño.
function Face({ src, small, width, height, alt, onGood, onBad }) {
  const [smallOk, setSmallOk] = useState(false);
  const [normalOk, setNormalOk] = useState(false);
  const fill = { position: 'absolute', inset: 0, width: '100%', height: '100%' };
  return (
    <div
      style={{
        position: 'relative', width, height, flex: '0 0 auto', borderRadius: 12, overflow: 'hidden',
        background: 'rgba(128,128,128,.3)',
        animation: smallOk || normalOk ? 'none' : 'cs-pulse 1.2s ease-in-out infinite',
      }}
    >
      {small && (
        <img
          src={small} alt="" draggable={false}
          onLoad={() => { setSmallOk(true); onGood?.(); }}
          style={{ ...fill, opacity: smallOk ? 1 : 0 }}
        />
      )}
      {src && (
        <img
          src={src} alt={alt} draggable={false}
          onLoad={() => { setNormalOk(true); onGood?.(); }}
          onError={onBad}
          style={{ ...fill, opacity: normalOk ? 1 : 0, transition: 'opacity .15s' }}
        />
      )}
    </div>
  );
}

function CardPreview({ card, width, wrap, onUnavailable, onLayout }) {
  const [res, setRes] = useState(undefined);
  const [backGone, setBackGone] = useState(false); // el reverso dio error: se oculta

  useEffect(() => {
    let live = true;
    getCardImages(card).then((r) => {
      if (!live) return;
      if (r) setRes(r);
      else onUnavailable();
    });
    return () => { live = false; };
  }, [card.uid]);

  useEffect(() => { onLayout?.(); });

  const h = Math.round((width * 680) / 488);
  const showBack = res?.back && !backGone;
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: wrap ? 'wrap' : 'nowrap', justifyContent: 'center' }}>
      <Face src={res?.front} small={res?.frontSmall} width={width} height={h} alt={card.name} onBad={onUnavailable} />
      {showBack && (
        <Face
          src={res.back} small={res.backSmall} width={width} height={h} alt={card.name + ' (reverso)'}
          onBad={() => setBackGone(true)}
        />
      )}
    </div>
  );
}

// Gestión de administradores: el principal crea, elimina y restablece; cada administrador cambia su propia contraseña
function AdminsPanel({ me, users, reload }) {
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
            Reverso y tipo de las cartas: las cartas nuevas se completan solas al agregarlas o importarlas. Este botón completa las que ya estaban guardadas.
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

export default function Home() {
  const [role, setRole] = useState(undefined); // undefined = cargando, null = sin sesión
  const [me, setMe] = useState(null); // { user, owner, principal }
  const [view, setView] = useState(null); // inventario que se ve: null = el predeterminado, 'all' = unido, o el dueño
  const [users, setUsers] = useState([]); // administradores
  const [cards, setCards] = useState([]);
  const [boxes, setBoxes] = useState([]);
  const [autos, setAutos] = useState({}); // dueño -> binder que se usa si no se indica ninguno
  const [query, setQuery] = useState('');
  const [boxFilter, setBoxFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [sort, setSort] = useState({ key: null, dir: 'asc' }); // orden por Carta o Precio (null = orden por defecto)
  const [typeFilter, setTypeFilter] = useState(''); // '' = todos; 'Creature', 'Land', ... o '__none'
  const [open, setOpen] = useState({});
  const [selected, setSelected] = useState({});

  const [newName, setNewName] = useState('');
  const [newBinder, setNewBinder] = useState('');
  const [addMsg, setAddMsg] = useState(null);

  const [importText, setImportText] = useState('');
  const [importFormat, setImportFormat] = useState('auto');
  const [importBinder, setImportBinder] = useState('');
  const [filename, setFilename] = useState('');
  const [importMsg, setImportMsg] = useState(null);
  const [repeatedList, setRepeatedList] = useState([]);
  const [conflicts, setConflicts] = useState(null); // binders del archivo que ya existen
  const [choices, setChoices] = useState({}); // código -> 'merge' | 'overwrite'
  const [busy, setBusy] = useState(false);

  // Vista previa de la carta (solo invitados)
  const HOVER_DELAY = 230;
  const [tip, setTip] = useState(null); // carta bajo el cursor
  const [touch, setTouch] = useState(false); // sin hover (celular/tablet)
  const [modalCard, setModalCard] = useState(null);
  const [toast, setToast] = useState('');
  const tipRef = useRef(null);
  const timerRef = useRef(null);
  const posRef = useRef({ x: 0, y: 0 });

  const placeTip = useCallback(() => {
    const el = tipRef.current;
    if (!el) return;
    const { x, y } = posRef.current;
    const w = el.offsetWidth, h = el.offsetHeight;
    const pad = 16, vw = window.innerWidth, vh = window.innerHeight;
    let left = x + pad;
    if (left + w > vw - 8) left = x - pad - w;
    let top = y + pad;
    if (top + h > vh - 8) top = y - pad - h;
    left = Math.max(8, Math.min(left, vw - w - 8));
    top = Math.max(8, Math.min(top, vh - h - 8));
    el.style.transform = `translate(${left}px, ${top}px)`;
  }, []);

  function hoverStart(e, card) {
    posRef.current = { x: e.clientX, y: e.clientY };
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setTip(card), HOVER_DELAY);
  }
  function hoverMove(e) {
    posRef.current = { x: e.clientX, y: e.clientY };
    placeTip();
  }
  function hoverEnd() {
    clearTimeout(timerRef.current);
    setTip(null);
  }
  function showToast(text) {
    setToast(text);
    setTimeout(() => setToast(''), 2200);
  }

  useEffect(() => {
    const mq = window.matchMedia('(hover: none)');
    const upd = () => setTouch(mq.matches);
    upd();
    mq.addEventListener?.('change', upd);
    return () => mq.removeEventListener?.('change', upd);
  }, []);

  // Al hacer scroll, cambiar de página o filtrar, se oculta la vista previa
  useEffect(() => {
    const h = () => { clearTimeout(timerRef.current); setTip(null); };
    window.addEventListener('scroll', h, { passive: true });
    return () => window.removeEventListener('scroll', h);
  }, []);
  useEffect(() => { clearTimeout(timerRef.current); setTip(null); }, [page, pageSize, query, boxFilter]);

  const load = useCallback(async () => {
    const r = await api('/api/cards');
    if (r.status === 401) { setRole(null); return; }
    if (r.ok) {
      setCards(r.data.cards); setBoxes(r.data.boxes);
      setAutos(r.data.autos || {}); setUsers(r.data.users || []);
      setSelected((prev) => {
        const ids = new Set(r.data.cards.map((c) => c.uid));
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
      setMe(r.data);
      if (r.data.role) await load();
    })();
  }, [load]);

  // `cards` y `boxes` contienen los inventarios de TODOS los administradores (cada fila con su propietario).
  const meOwner = role === 'admin' ? me?.owner || '' : '';
  const isMine = (c) => !!meOwner && c.owner === meOwner;
  // Inventario que se ve: el elegido; por defecto, el propio (administrador) o el unido (invitado)
  const effView = view && (view === 'all' || users.some((u) => u.owner === view)) ? view : meOwner || 'all';
  const myCards = useMemo(() => cards.filter((c) => c.owner === meOwner), [cards, meOwner]);
  const myBoxes = useMemo(() => boxes.filter((b) => b.owner === meOwner), [boxes, meOwner]);
  const auto = autos[meOwner] || 'AA-001';
  // Al cambiar de inventario también se oculta la vista previa
  useEffect(() => { clearTimeout(timerRef.current); setTip(null); }, [effView]);

  // nombre -> lista de { binder, copias } en MI inventario (una carta puede estar en varios binders)
  const byName = useMemo(() => {
    const m = new Map();
    for (const c of myCards) {
      const k = norm(c.name);
      const list = m.get(k) || [];
      const f = list.find((x) => x.box === c.box);
      if (f) f.qty += c.qty;
      else list.push({ box: c.box, qty: c.qty });
      m.set(k, list);
    }
    return m;
  }, [myCards]);
  const counts = useMemo(() => Object.fromEntries(myBoxes.map((b) => [b.code, b.count])), [myBoxes]);

  // Lo escrito en "Agregar carta" se lee con el mismo formato del texto plano
  const parsed = useMemo(() => {
    if (!newName.trim()) return null;
    try { return parseImport(newName, 'txt').items[0] || null; } catch { return null; }
  }, [newName]);
  const existing = parsed ? byName.get(norm(parsed.name)) : null;
  const binderInput = newBinder.trim();
  const binderOk = !binderInput || BINDER_RE.test(binderInput);
  const dest = binderInput || auto;
  const hereRow = existing?.find((x) => x.box === dest);
  const elsewhere = (existing || []).filter((x) => x.box !== dest);

  const importBinderOk = !importBinder.trim() || BINDER_RE.test(importBinder.trim());

  // El filtro de binder tiene la forma "dueño|AA-001" (los códigos pueden repetirse entre administradores)
  const filtered = useMemo(() => {
    const q = norm(query);
    const [fo, fc] = boxFilter ? boxFilter.split('|') : ['', ''];
    const list = cards.filter(
      (c) =>
        (effView === 'all' || c.owner === effView) &&
        (!q || [c.name, c.set, c.setName].some((v) => v && norm(String(v)).includes(q))) &&
        (!boxFilter || (c.owner === fo && c.box === fc)) &&
        (!typeFilter || hasType(c, typeFilter))
    );
    const nameCmp = (a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' });
    const d = sort.dir === 'desc' ? -1 : 1;
    if (sort.key === 'name') {
      list.sort(
        (a, b) =>
          d * nameCmp(a, b) ||
          String(a.set || '').localeCompare(String(b.set || '')) ||
          String(a.number || '').localeCompare(String(b.number || ''), undefined, { numeric: true })
      );
    } else if (sort.key === 'price') {
      // Las cartas sin precio quedan siempre al final
      list.sort((a, b) => {
        const pa = parseFloat(a.price), pb = parseFloat(b.price);
        const na = Number.isNaN(pa), nb = Number.isNaN(pb);
        if (na && nb) return nameCmp(a, b);
        if (na) return 1;
        if (nb) return -1;
        return d * (pa - pb) || nameCmp(a, b);
      });
    }
    return list;
  }, [cards, query, boxFilter, effView, typeFilter, sort]);

  const scoped = useMemo(() => (effView === 'all' ? cards : cards.filter((c) => c.owner === effView)), [cards, effView]);
  const totalCopies = useMemo(() => scoped.reduce((a, c) => a + c.qty, 0), [scoped]);
  // Tipos que existen en el inventario que se ve (para el filtro de la columna Tipo)
  const typeOptions = useMemo(() => {
    const set = new Set();
    let none = false;
    for (const c of scoped) {
      const w = typeWords(c);
      if (!w.length) none = true;
      w.forEach((x) => set.add(x));
    }
    return { types: TYPE_ORDER.filter((t) => set.has(t)), none };
  }, [scoped]);
  const scopedBinders = useMemo(() => {
    const idx = Object.fromEntries(users.map((u, i) => [u.owner, i]));
    return boxes
      .filter((b) => b.count > 0 && (effView === 'all' || b.owner === effView))
      .sort((a, b) => (idx[a.owner] ?? 0) - (idx[b.owner] ?? 0) || a.code.localeCompare(b.code));
  }, [boxes, users, effView]);

  function toggleSort(key) {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));
    setPage(1);
  }

  function changeView(v) {
    setView(v); setBoxFilter(''); setSelected({}); setPage(1);
  }
  // Al empezar a buscar, la búsqueda abarca todos los inventarios: se quita el filtro de propietario
  function onSearch(e) {
    const v = e.target.value;
    if (!query.trim() && v.trim() && effView !== 'all') changeView('all');
    setQuery(v); setPage(1);
  }

  async function logout() {
    await api('/api/logout', 'POST');
    setRole(null); setMe(null); setUsers([]); setCards([]); setBoxes([]); setAutos({}); setView(null); setSelected({});
  }

  async function addCard(e) {
    e.preventDefault();
    if (!newName.trim() || !binderOk) return;
    const n = parsed?.qty || 1;
    setBusy(true); setAddMsg(null);
    const r = await api('/api/cards', 'POST', { text: newName, binder: binderInput });
    setBusy(false);
    if (!r.ok) { setAddMsg({ type: 'bad', text: r.data.error || 'Error al agregar' }); return; }
    const x = r.data.result;
    const autoNote = r.data.autoBinder ? ' (binder elegido automáticamente: el más vacío)' : '';
    setAddMsg(x.repeated
      ? { type: 'warn', text: `"${x.name}" ya estaba en el binder ${x.box}: se agregó ${copias(n)} (ahora ${x.total}).${autoNote}` }
      : { type: 'ok', text: `"${x.name}" agregada al binder ${x.box}${n > 1 ? ` (${copias(n)})` : ''}.${autoNote}` });
    setNewName('');
    await load();
  }

  async function remove(card, all) {
    const text = all
      ? `¿Eliminar todas las copias de "${card.name}"${card.set ? ' (' + card.set + ')' : ''} (${card.qty}) del binder ${card.box}?`
      : `¿Quitar 1 copia de "${card.name}"${card.set ? ' (' + card.set + ')' : ''} del binder ${card.box}?`;
    if (!confirm(text)) return;
    const r = await api('/api/cards', 'DELETE', { id: card.id, all });
    if (!r.ok) alert(r.data.error || 'Error al eliminar');
    await load();
  }

  const selectedIds = Object.keys(selected).filter((k) => selected[k]);
  const mineFiltered = filtered.filter(isMine);
  const allSelected = mineFiltered.length > 0 && mineFiltered.every((c) => selected[c.uid]);

  function toggleAll() {
    const next = { ...selected };
    if (allSelected) for (const c of mineFiltered) delete next[c.uid];
    else for (const c of mineFiltered) next[c.uid] = true;
    setSelected(next);
  }

  async function bulkDelete() {
    if (!selectedIds.length) return;
    const mine = cards.filter((c) => selected[c.uid] && isMine(c));
    const copies = mine.reduce((a, c) => a + c.qty, 0);
    const n = mine.length;
    if (!confirm(`¿Eliminar ${n} ${n === 1 ? 'carta' : 'cartas'} (${copias(copies)} en total) del inventario? Esta acción no se puede deshacer.`)) return;
    setBusy(true);
    const r = await api('/api/cards', 'DELETE', { ids: mine.map((c) => c.id) });
    setBusy(false);
    if (!r.ok) alert(r.data.error || 'Error al eliminar');
    else setSelected({});
    await load();
  }

  function resetImportState() {
    setConflicts(null); setChoices({});
  }

  async function onFile(e) {
    const f = e.target.files?.[0];
    if (!f) return;
    setFilename(f.name);
    setImportText(await f.text());
    resetImportState();
  }

  async function doImport(resolutions) {
    setBusy(true); setImportMsg(null); setRepeatedList([]);
    const r = await api('/api/import', 'POST', {
      content: importText,
      format: importFormat,
      filename,
      binder: importBinder.trim(),
      resolutions,
    });
    setBusy(false);
    if (!r.ok) { setImportMsg({ type: 'bad', text: r.data.error || 'Error al importar' }); return; }
    const d = r.data;
    if (d.needsDecision) {
      setConflicts(d.conflicts);
      setChoices({});
      return;
    }
    resetImportState();
    const list = d.binders || [];
    const binderText = list.slice(0, 12).map((b) => `${b.code} (${b.copies})`).join(', ') + (list.length > 12 ? '…' : '');
    const extra = [
      d.overwritten?.length ? `Sobreescritos: ${d.overwritten.join(', ')}.` : '',
      d.autoBinder ? `Sin binder indicado: se usó ${d.autoBinder} (el más vacío).` : '',
      d.pendingBack ? `${d.pendingBack} cartas quedaron sin completar su reverso y tipo: usa "Actualizar datos de cartas" en el panel superior.` : '',
      binderText ? `Binders: ${binderText}.` : '',
    ].filter(Boolean).join(' ');
    setImportMsg({
      type: 'ok',
      text: `Importación (${d.format.toUpperCase()}): ${d.processed} filas procesadas · ${d.created} nuevas · ${d.repeated} ya existían en su binder (copias sumadas). ${extra}`,
    });
    setRepeatedList(d.repeatedList || []);
    setImportText(''); setFilename('');
    await load();
  }

  function setAllChoices(value) {
    const next = {};
    for (const c of conflicts || []) next[c.code] = value;
    setChoices(next);
  }

  async function continueImport() {
    const over = (conflicts || []).filter((c) => choices[c.code] === 'overwrite');
    if (over.length) {
      const lines = over
        .map((c) => `${c.code}: ${copias(c.current)} actuales → ${copias(c.incomingCopies)} importadas`)
        .join('\n');
      if (!confirm(`Se eliminarán las cartas actuales de estos binders y quedarán solo las importadas:\n\n${lines}\n\n¿Continuar?`)) return;
    }
    await doImport(choices);
  }

  if (role === undefined) return <div className="wrap"><p className="small">Cargando…</p></div>;
  if (!role) return <Login onLogin={async (d) => { setRole(d.role); setMe(d); await load(); }} />;

  const isAdmin = role === 'admin';
  const ownerName = (o) => users.find((u) => u.owner === o)?.name || o;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const curPage = Math.min(page, totalPages);
  const visible = filtered.slice((curPage - 1) * pageSize, curPage * pageSize);
  const goPage = (n, scroll) => {
    setPage(n);
    if (scroll) document.getElementById('inventario')?.scrollIntoView({ behavior: 'smooth' });
  };
  const changeSize = (n) => { setPageSize(n); setPage(1); };
  const allChosen = (conflicts || []).every((c) => choices[c.code]);

  return (
    <div className="wrap">
      <style>{'@keyframes cs-pulse{0%,100%{opacity:.55}50%{opacity:1}}'}</style>
      <header className="top">
        <div>
          <h1>Caos Sorter</h1>
          <span className={`badge ${isAdmin ? 'admin' : ''}`}>{isAdmin ? `Administrador${me?.principal ? ' principal' : ''} · ${me?.user || ''}` : 'Invitado · solo lectura'}</span>
        </div>
        <button className="ghost" onClick={logout}>Salir</button>
      </header>

      <datalist id="binders-list">
        {/* Solo se sugieren binders con el formato AA-001 (se ocultan códigos antiguos como A-001) */}
        {myBoxes.filter((b) => BINDER_RE.test(b.code)).map((b) => <option key={b.code} value={b.code} />)}
      </datalist>

      {isAdmin && <AdminsPanel me={me} users={users} reload={load} />}

      {isAdmin && (
        <>
          <div className="panel">
            <h2>Agregar carta</h2>
            <form className="row" onSubmit={addCard}>
              <div className="grow"><input placeholder="2 Cyclonic Rift (RVR) 40 *F*" value={newName} onChange={(e) => setNewName(e.target.value)} /></div>
              <div style={{ width: 200 }}>
                <input
                  list="binders-list"
                  placeholder="Binder"
                  value={newBinder}
                  onChange={(e) => setNewBinder(e.target.value.toUpperCase())}
                />
              </div>
              <button disabled={busy || !parsed || !binderOk}>Agregar</button>
            </form>
            {!binderOk && <div className="hint warn">⚠ El binder debe tener el formato AA-001 (dos letras, guion y tres números).</div>}
            {parsed && binderOk && (
              <div className="hint">
                Se agregará al binder <b>{dest}</b>
                {dest in counts ? ` (${copias(counts[dest])} actuales)` : ' (binder nuevo)'}
                {!binderInput ? ' · el más vacío' : ''}.
              </div>
            )}
            {parsed && binderOk && hereRow && (
              <div className="hint warn">⚠ Ya existe en ese binder ({copias(hereRow.qty)}). Se sumarán las copias.</div>
            )}
            {parsed && binderOk && elsewhere.length > 0 && (
              <div className="hint">También la tienes en: {elsewhere.map((x) => `${x.box} (${x.qty})`).join(', ')}.</div>
            )}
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
              Si el archivo trae binders con código (ej. AA-001), se respetan; el campo "Binder" se usa para las cartas que no traen uno. Si lo dejas vacío, van al binder más vacío.
            </p>
            <div className="row" style={{ marginBottom: 10 }}>
              <div className="grow"><input type="file" accept=".json,.csv,.txt,text/plain,application/json,text/csv" onChange={onFile} /></div>
              <div style={{ width: 160 }}>
                <select value={importFormat} onChange={(e) => { setImportFormat(e.target.value); resetImportState(); }}>
                  <option value="auto">Formato: auto</option>
                  <option value="json">JSON</option>
                  <option value="csv">CSV</option>
                  <option value="txt">Texto plano</option>
                </select>
              </div>
              <div style={{ width: 200 }}>
                <input
                  list="binders-list"
                  placeholder="Binder"
                  value={importBinder}
                  onChange={(e) => { setImportBinder(e.target.value.toUpperCase()); resetImportState(); }}
                />
              </div>
            </div>
            {!importBinderOk && <div className="hint warn" style={{ marginBottom: 8 }}>⚠ El binder debe tener el formato AA-001.</div>}
            <textarea rows={6} placeholder={EXAMPLES[importFormat] || EXAMPLES.auto} value={importText} onChange={(e) => { setImportText(e.target.value); setFilename(''); resetImportState(); }} />
            <div style={{ marginTop: 10 }}>
              <button disabled={busy || !importText.trim() || !importBinderOk || !!conflicts} onClick={() => doImport()}>Importar</button>
            </div>

            {conflicts && (
              <div className="msg warn">
                <div><b>Estos binders del archivo ya existen en el inventario.</b> Elige qué hacer con cada uno:</div>
                <div className="small" style={{ margin: '4px 0 8px' }}>
                  Unir: se suman las cartas del archivo a las que ya hay. Sobreescribir: se eliminan las actuales y queda solo lo importado, con el mismo código.
                </div>
                <div className="row" style={{ marginBottom: 8 }}>
                  <button className="ghost small-btn" onClick={() => setAllChoices('merge')}>Unir todos</button>
                  <button className="ghost small-btn" onClick={() => setAllChoices('overwrite')}>Sobreescribir todos</button>
                </div>
                {conflicts.map((c) => (
                  <div className="row" key={c.code} style={{ alignItems: 'center', marginBottom: 6 }}>
                    <div className="grow" style={{ flex: '1 1 260px' }}>
                      <b>{c.code}</b> · {copias(c.current)} actuales → {copias(c.incomingCopies)} en el archivo
                    </div>
                    <div style={{ width: 230 }}>
                      <select value={choices[c.code] || ''} onChange={(e) => setChoices({ ...choices, [c.code]: e.target.value })}>
                        <option value="">Elegir…</option>
                        <option value="merge">Unir (sumar)</option>
                        <option value="overwrite">Sobreescribir (reemplazar)</option>
                      </select>
                    </div>
                  </div>
                ))}
                <div className="row" style={{ marginTop: 8 }}>
                  <button disabled={busy || !allChosen} onClick={continueImport}>Continuar con la importación</button>
                  <button className="ghost" disabled={busy} onClick={resetImportState}>Cancelar</button>
                </div>
              </div>
            )}

            {importMsg && <div className={`msg ${importMsg.type}`}>{importMsg.text}</div>}
            {repeatedList.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary className="small">Ver repetidas y su binder</summary>
                <div className="small">{repeatedList.map((r, i) => <div key={i}>{r.name} → {r.box}</div>)}</div>
              </details>
            )}
          </div>
        </>
      )}

      <div className="panel" id="inventario">
        <h2>Inventario</h2>
        <div className="stats">
          <span><b>{scoped.length}</b> cartas distintas</span>
          <span><b>{totalCopies}</b> copias</span>
          <span><b>{scopedBinders.length}</b> binders</span>
        </div>
        <div className="row" style={{ marginBottom: 12 }}>
          <div className="grow"><input placeholder="Buscar por carta o set… (en todos los inventarios)" value={query} onChange={onSearch} /></div>
          <div style={{ width: 230 }}>
            <select value={effView} onChange={(e) => changeView(e.target.value)} title="Inventario que se muestra">
              <option value="all">Todos</option>
              {users.map((u) => (
                <option key={u.owner} value={u.owner}>
                  {u.owner === meOwner ? `Mi inventario · ${u.name}` : u.name}
                </option>
              ))}
            </select>
          </div>
          <div style={{ width: 230 }}>
            <select value={boxFilter} onChange={(e) => { setBoxFilter(e.target.value); setPage(1); }}>
              <option value="">Todos los binders</option>
              {scopedBinders.map((b) => (
                <option key={b.owner + '|' + b.code} value={b.owner + '|' + b.code}>
                  {effView === 'all' ? `${ownerName(b.owner)} · ${b.code}` : b.code}
                </option>
              ))}
            </select>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="empty">{scoped.length === 0 ? 'Este inventario aún no tiene cartas.' : 'Ninguna carta coincide con la búsqueda.'}</div>
        ) : (
          <>
          {isAdmin && selectedIds.length > 0 && (
            <div className="bulkbar">
              <span><b>{selectedIds.length}</b> {selectedIds.length === 1 ? 'seleccionada' : 'seleccionadas'}</span>
              <button className="danger" disabled={busy} onClick={bulkDelete}>Eliminar seleccionadas</button>
              <button className="ghost small-btn" onClick={() => setSelected({})}>Deseleccionar</button>
            </div>
          )}
          <Pager page={curPage} totalPages={totalPages} onPage={(n) => goPage(n)} pageSize={pageSize} onSize={changeSize} total={filtered.length} />
          <div style={{ overflowX: 'auto' }}>
            <table className="cards">
              <thead>
                <tr>
                  {isAdmin && <th className="chk"><input type="checkbox" title="Seleccionar todas mis cartas que se ven con el filtro actual" checked={allSelected} disabled={mineFiltered.length === 0} onChange={toggleAll} /></th>}
                  <th><SortHead label="Carta" active={sort.key === 'name'} dir={sort.dir} onClick={() => toggleSort('name')} /></th>
                  {effView === 'all' && <th>Propietario</th>}<th>Binder</th><th>Copias</th><th>Set</th><th>N°</th>
                  <th>
                    {/* El encabezado ES la lista de filtro: un solo clic para elegir el tipo */}
                    <select
                      value={typeFilter}
                      onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}
                      aria-label="Filtrar por tipo de carta"
                      title="Filtrar por tipo de carta"
                      style={{
                        width: 'auto', padding: 0, margin: 0, border: 0, background: 'transparent', borderRadius: 0,
                        font: 'inherit', fontWeight: 'inherit', letterSpacing: 'inherit', textTransform: 'inherit',
                        color: typeFilter ? 'var(--accent2)' : 'inherit', cursor: 'pointer',
                      }}
                    >
                      <option value="" style={{ background: 'var(--panel)', color: 'var(--text)', textTransform: 'none' }}>Tipo</option>
                      {typeOptions.types.map((t) => (
                        <option key={t} value={t} style={{ background: 'var(--panel)', color: 'var(--text)', textTransform: 'none' }}>{t}</option>
                      ))}
                      {typeOptions.none && (
                        <option value="__none" style={{ background: 'var(--panel)', color: 'var(--text)', textTransform: 'none' }}>Sin tipo</option>
                      )}
                    </select>
                  </th>
                  <th><SortHead label="Precio" active={sort.key === 'price'} dir={sort.dir} onClick={() => toggleSort('price')} /></th>{isAdmin && <th></th>}
                </tr>
              </thead>
              <tbody>
                {visible.map((c) => (
                  <Fragment key={c.uid}>
                    <tr
                      className={selected[c.uid] ? 'sel' : ''}
                      onMouseEnter={!isAdmin && !touch ? (e) => hoverStart(e, c) : undefined}
                      onMouseMove={!isAdmin && !touch ? hoverMove : undefined}
                      onMouseLeave={!isAdmin && !touch ? hoverEnd : undefined}
                    >
                      {isAdmin && (
                        <td className="chk">
                          {isMine(c) && (
                            <input type="checkbox" checked={!!selected[c.uid]} onChange={() => setSelected({ ...selected, [c.uid]: !selected[c.uid] })} />
                          )}
                        </td>
                      )}
                      <td>
                        {!isAdmin && touch ? (
                          <button
                            onClick={() => setModalCard(c)}
                            style={{ background: 'none', border: 'none', padding: 0, margin: 0, color: 'inherit', font: 'inherit', textDecoration: 'underline dotted', cursor: 'pointer', textAlign: 'left' }}
                          >
                            {c.name}
                          </button>
                        ) : c.name}
                        {hasDetail(c) && (
                          <button className="link" title="Más datos" onClick={() => setOpen({ ...open, [c.uid]: !open[c.uid] })}>
                            {open[c.uid] ? '▾' : '▸'}
                          </button>
                        )}
                      </td>
                      {effView === 'all' && <td className="nw">{ownerName(c.owner)}</td>}
                      <td className="box">{c.box}</td>
                      <td>{c.qty}</td>
                      <td className="nw" title={c.setName || ''}>{c.set || ''}</td>
                      <td className="nw">{c.number || ''}</td>
                      <td title={c.type || ''}>{mainType(c.type)}</td>
                      <td className="nw">{money(c)}</td>
                      {isAdmin && (
                        <td className="act">
                          {isMine(c) && c.qty > 1 && <button className="danger" onClick={() => remove(c, false)}>−1</button>}
                          {isMine(c) && <button className="danger" onClick={() => remove(c, true)}>Eliminar</button>}
                        </td>
                      )}
                    </tr>
                    {open[c.uid] && (
                      <tr className="detail">
                        <td colSpan={7 + (isAdmin ? 2 : 0) + (effView === 'all' ? 1 : 0)}>
                          {c.setName && <span>Set: <b>{c.setName}</b></span>}
                          {c.type && <span>Tipo completo: <b>{c.type}</b></span>}
                          {c.foil && <span className="tag">{c.foil}</span>}
                          {c.rarity && <span>Rareza: <b style={{ textTransform: 'capitalize' }}>{c.rarity}</b></span>}
                          {c.condition && <span>Estado: <b style={{ textTransform: 'capitalize' }}>{label(c.condition)}</b></span>}
                          {c.language && <span>Idioma: <b>{String(c.language).toUpperCase()}</b></span>}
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
          <Pager page={curPage} totalPages={totalPages} onPage={(n) => goPage(n, true)} pageSize={pageSize} onSize={changeSize} total={filtered.length} />
          </>
        )}
      </div>

      {!isAdmin && !touch && (
        <div
          ref={tipRef}
          style={{
            position: 'fixed', left: 0, top: 0, zIndex: 60, pointerEvents: 'none',
            display: tip ? 'block' : 'none', padding: 6, borderRadius: 14,
            background: 'rgba(20,20,24,.92)', boxShadow: '0 10px 30px rgba(0,0,0,.45)',
            transition: 'transform .06s linear', willChange: 'transform',
          }}
        >
          {tip && <CardPreview key={tip.uid} card={tip} width={260} onUnavailable={() => setTip(null)} onLayout={placeTip} />}
        </div>
      )}

      {!isAdmin && touch && modalCard && (
        <div
          onClick={() => setModalCard(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(0,0,0,.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, overflow: 'auto' }}
        >
          <button
            onClick={() => setModalCard(null)}
            aria-label="Cerrar"
            style={{ position: 'fixed', top: 12, right: 12, zIndex: 101, width: 40, height: 40, borderRadius: 20, border: 'none', fontSize: 20, background: 'rgba(255,255,255,.9)', color: '#111' }}
          >
            ✕
          </button>
          <div onClick={(e) => e.stopPropagation()} style={{ margin: 'auto' }}>
            <CardPreview
              key={modalCard.uid}
              card={modalCard}
              width={Math.min(300, window.innerWidth - 48)}
              wrap
              onUnavailable={() => { setModalCard(null); showToast('No hay imagen disponible para esta carta'); }}
            />
          </div>
        </div>
      )}

      {toast && (
        <div style={{ position: 'fixed', left: '50%', bottom: 24, transform: 'translateX(-50%)', zIndex: 120, padding: '10px 16px', borderRadius: 10, background: 'rgba(20,20,24,.95)', color: '#fff', fontSize: 14 }}>
          {toast}
        </div>
      )}
    </div>
  );
}
