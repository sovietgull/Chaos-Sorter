'use client';

// Página única de la app. Tres vistas según la sesión:
//  - Login (sin sesión), Invitado (solo lectura) y Administrador (agrega, importa y elimina en SU inventario).
// Al cargar se descargan la sesión y la lista de administradores; después cada
// inventario se pide por separado (el propio al abrir, los demás bajo demanda) y
// el navegador filtra, ordena y pagina sobre lo ya cargado;
// tras una acción propia solo se refresca el inventario propio (reloadMine).
// Las partes grandes viven en components/ (Login, AdminsPanel, CardPreview, Pager).

import { parseImport } from '@/lib/parse';
import { BINDER_RE, norm, compareCards } from '@/lib/shared';
import { parseSearch } from '@/lib/search';
import { api } from '@/lib/api';
import { unirLineas } from '@/lib/scanText';
import { AdminsPanel } from '@/components/AdminsPanel';
import { CardGrid } from '@/components/CardGrid';
import { CardPreview } from '@/components/CardPreview';
import { CardScanner } from '@/components/CardScanner';
import { CardSuggest } from '@/components/CardSuggest';
import { ExportPanel } from '@/components/ExportPanel';
import { Login } from '@/components/Login';
import { Pager } from '@/components/Pager';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';

const EXAMPLES = {
  auto: '1 Dark Ritual (A25) 82\n3 Cyclonic Rift (RVR) 40\n1 The One Ring (LTR) 246 *F*\nCounterspell',
  txt: '1 Dark Ritual (A25) 82\n3 Cyclonic Rift (RVR) 40\n1 The One Ring (LTR) 246 *F*\nCounterspell',
  csv: 'Binder Name,Binder Type,Name,Set code,Collector number,Foil,Quantity\nAA-001,binder,Dark Ritual,A25,82,normal,1\nAA-001,binder,Cyclonic Rift,RVR,40,normal,3\nAA-002,binder,The One Ring,LTR,246,foil,1',
  json: '[\n  {"name": "Dark Ritual", "set": "A25", "number": "82", "quantity": 1, "binder": "AA-001"},\n  {"name": "Cyclonic Rift", "set": "RVR", "number": "40", "quantity": 3},\n  {"name": "The One Ring", "set": "LTR", "number": "246", "foil": "foil"}\n]',
};
const label = (v) => (v ? String(v).replace(/_/g, ' ') : '');
const money = (c) => (c.price ? `${c.price}${c.currency ? ' ' + c.currency : ''}` : '');
const copias = (n) => `${n} ${n === 1 ? 'copia' : 'copias'}`;
// Clave del navegador donde se recuerda el nombre del invitado para los pedidos de cartas
const PED_NOMBRE_KEY = 'caos_pedido_nombre';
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

// Lista desplegable de filtro por tipo de carta. En la tabla se dibuja dentro del encabezado
// (sin caja, heredando la tipografía de la columna) y en la cuadrícula de imágenes como control normal.
function TypeFilter({ value, options, onChange, variant }) {
  const enCuadricula = variant === 'cuadricula';
  const estilo = enCuadricula
    ? { width: 'auto' }
    : {
        width: 'auto', padding: 0, margin: 0, border: 0, background: 'transparent', borderRadius: 0,
        font: 'inherit', fontWeight: 'inherit', letterSpacing: 'inherit', textTransform: 'inherit',
        color: value ? 'var(--accent2)' : 'inherit', cursor: 'pointer',
      };
  const estiloOpcion = enCuadricula ? undefined : { background: 'var(--panel)', color: 'var(--text)', textTransform: 'none' };
  return (
    <select
      value={value}
      onChange={onChange}
      aria-label="Filtrar por tipo de carta"
      title="Filtrar por tipo de carta"
      style={estilo}
    >
      <option value="" style={estiloOpcion}>Tipo</option>
      {options.types.map((t) => (
        <option key={t} value={t} style={estiloOpcion}>{t}</option>
      ))}
      {options.none && (
        <option value="__none" style={estiloOpcion}>Sin tipo</option>
      )}
    </select>
  );
}

// Cambio Tabla / Imágenes, a la derecha de la paginación (para invitados y administradores)
function ViewToggle({ mode, onChange }) {
  return (
    <span className="view-toggle" role="group" aria-label="Vista del inventario">
      <button
        type="button"
        className={mode === 'table' ? 'small-btn' : 'ghost small-btn'}
        aria-pressed={mode === 'table'}
        title="Ver los datos en tabla"
        onClick={() => onChange('table')}
      >
        Tabla
      </button>
      <button
        type="button"
        className={mode === 'images' ? 'small-btn' : 'ghost small-btn'}
        aria-pressed={mode === 'images'}
        title="Ver solo las imágenes de las cartas"
        onClick={() => onChange('images')}
      >
        Imágenes
      </button>
    </span>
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
  // Tags de Scryfall/Tagger ya resueltos: 'oracle:ramp' -> { ids, names, total, truncated }.
  // Los errores van aparte para poder reintentar al cambiar la consulta.
  const [tagData, setTagData] = useState({});
  const [tagErrors, setTagErrors] = useState({});
  const [tagCargando, setTagCargando] = useState(false);
  const [boxFilter, setBoxFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [sort, setSort] = useState({ key: null, dir: 'asc' }); // orden por Carta o Precio (null = orden por defecto)
  const [typeFilter, setTypeFilter] = useState(''); // '' = todos; 'Creature', 'Land', ... o '__none'
  const [open, setOpen] = useState({});
  const [selected, setSelected] = useState({});
  const [mode, setMode] = useState('table'); // 'table' = tabla de datos, 'images' = cuadrícula de imágenes
  const [loadingData, setLoadingData] = useState(false); // cargando inventarios por partes

  // Carga por administrador: se recuerda qué inventarios ya están en pantalla y
  // el ETag de cada uno para no volver a descargarlos si no cambiaron.
  const usersRef = useRef([]);
  const meRef = useRef(null);
  const viewRef = useRef(null);
  const loadedRef = useRef(new Set());
  const etagsRef = useRef({});
  const inflightRef = useRef(new Map());

  const [newName, setNewName] = useState('');
  const [newBinder, setNewBinder] = useState('');
  const [addMsg, setAddMsg] = useState(null);

  // Escáner de cartas: null (cerrado), 'multi' (Importar) o 'single' (Agregar carta)
  const [scanner, setScanner] = useState(null);
  const scanBaseRef = useRef(''); // texto que ya había en Importar al abrir el escáner
  const scanCountRef = useRef(0); // cartas escaneadas en esta sesión

  const [importText, setImportText] = useState('');
  const [importBinder, setImportBinder] = useState('');
  const [filename, setFilename] = useState('');
  const [importMsg, setImportMsg] = useState(null);
  const [repeatedList, setRepeatedList] = useState([]);
  const [conflicts, setConflicts] = useState(null); // binders del archivo que ya existen
  const [choices, setChoices] = useState({}); // código -> 'merge' | 'overwrite'
  const [busy, setBusy] = useState(false);

  // Cada vez que el escáner agrega o quita una carta, se actualiza el cuadro de Importar.
  const scanLineas = useCallback((lineas) => {
    scanCountRef.current = lineas.length;
    setImportText(unirLineas(lineas, scanBaseRef.current));
    setFilename('');
  }, []);

  // Vista previa de la carta (solo invitados)
  const HOVER_DELAY = 230;
  const [tip, setTip] = useState(null); // carta bajo el cursor
  const [touch, setTouch] = useState(false); // sin hover (celular/tablet)
  const [modalCard, setModalCard] = useState(null);
  const [toast, setToast] = useState('');

  // Pedidos de cartas (pestaña "Solicitadas" y botón "Pedir")
  const [tab, setTab] = useState('inventario'); // pestaña de la parte de arriba
  const [peds, setPeds] = useState([]); // pedidos que me hicieron (administrador)
  const [myPeds, setMyPeds] = useState([]); // pedidos que YO pedí a otros (administrador)
  const [hist, setHist] = useState([]); // historial de cartas que YO acepté (administrador)
  const [histPage, setHistPage] = useState(1); // paginación del historial (mismo Pager que el Inventario)
  const [histPageSize, setHistPageSize] = useState(20);
  const [pedModal, setPedModal] = useState(null); // carta en el diálogo de pedir
  const [pedDest, setPedDest] = useState(''); // a quien se la pide (eligen los invitados)
  const [pedQty, setPedQty] = useState(1); // copias que pide
  const [pedName, setPedName] = useState(''); // nombre del invitado que pide
  const [pedMsg, setPedMsg] = useState(null);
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
  useEffect(() => { clearTimeout(timerRef.current); setTip(null); }, [page, pageSize, query, boxFilter, mode]);

  // Reemplaza en pantalla las cartas y binders de UN dueño, sin tocar los demás.
  const applyOwner = useCallback((owner, d) => {
    const rank = Object.fromEntries(usersRef.current.map((u, i) => [u.owner, i]));
    const nuevas = (d.cards || []).map((c) => ({ ...c, owner, uid: c.uid || `${owner}::${c.id}` }));
    setCards((prev) => [...prev.filter((c) => c.owner !== owner), ...nuevas].sort((a, b) => compareCards(a, b, rank)));
    setBoxes((prev) => [
      ...prev.filter((b) => b.owner !== owner),
      ...(d.boxes || []).map((b) => ({ ...b, owner })),
    ]);
    setAutos((prev) => ({ ...prev, ...(d.autos || {}) }));
    const fresh = new Set(nuevas.map((c) => c.uid));
    setSelected((prev) => {
      const next = {};
      for (const k of Object.keys(prev)) {
        if (prev[k] && (!k.startsWith(owner + '::') || fresh.has(k))) next[k] = true;
      }
      return next;
    });
  }, []);

  // Carga o revalida el inventario de un dueño. Con force y ETag guardado, si
  // nada cambió el servidor responde 304 y no se descarga el hash completo.
  const loadOwner = useCallback(async (owner, { force = false } = {}) => {
    if (!owner) return false;
    if (!force && loadedRef.current.has(owner)) return true;
    if (inflightRef.current.has(owner)) return inflightRef.current.get(owner);
    const promesa = (async () => {
      setLoadingData(true);
      try {
        const etag = force && loadedRef.current.has(owner) ? etagsRef.current[owner] : '';
        const r = await api(
          '/api/cards?owner=' + encodeURIComponent(owner),
          'GET',
          undefined,
          etag ? { headers: { 'If-None-Match': etag } } : undefined,
        );
        if (r.status === 401) { setRole(null); setMe(null); return false; }
        if (r.status === 304) { loadedRef.current.add(owner); return true; }
        if (!r.ok) return false;
        etagsRef.current[owner] = r.etag || '';
        applyOwner(owner, r.data);
        loadedRef.current.add(owner);
        return true;
      } catch {
        return false;
      } finally {
        inflightRef.current.delete(owner);
        setLoadingData(inflightRef.current.size > 0);
      }
    })();
    inflightRef.current.set(owner, promesa);
    setLoadingData(true);
    return promesa;
  }, [applyOwner]);

  // Carga los dueños que falten, en lotes chicos para no disparar N funciones a la vez.
  const loadAllOwners = useCallback(async ({ force = false, users: lista = null } = {}) => {
    const owners = (lista || usersRef.current).map((u) => u.owner);
    let ok = true;
    for (let i = 0; i < owners.length; i += 4) {
      const res = await Promise.all(owners.slice(i, i + 4).map((o) => loadOwner(o, { force })));
      if (res.some((x) => x === false)) ok = false;
    }
    return ok;
  }, [loadOwner]);

  // Carga inicial: primero sesión y lista de administradores; después solo el
  // inventario que se va a ver (el propio para un administrador, todos para un invitado).
  const load = useCallback(async ({ force = false } = {}) => {
    const r = await api('/api/cards?meta=1');
    if (r.status === 401) { setRole(null); setMe(null); return false; }
    if (!r.ok) return false;
    const s = r.data.session;
    const us = r.data.users || [];
    usersRef.current = us;
    meRef.current = s;
    setRole(s.role); setMe(s); setUsers(us);

    const known = new Set(us.map((u) => u.owner));
    setCards((prev) => prev.filter((c) => known.has(c.owner)));
    setBoxes((prev) => prev.filter((b) => known.has(b.owner)));
    setAutos((prev) => Object.fromEntries(Object.entries(prev).filter(([o]) => known.has(o))));
    for (const o of [...loadedRef.current]) if (!known.has(o)) loadedRef.current.delete(o);
    for (const o of Object.keys(etagsRef.current)) if (!known.has(o)) delete etagsRef.current[o];
    if (force) { loadedRef.current.clear(); etagsRef.current = {}; }

    const deseado = viewRef.current && (viewRef.current === 'all' || known.has(viewRef.current))
      ? viewRef.current
      : s.role === 'admin' && s.owner ? s.owner : 'all';
    if (deseado === 'all') await loadAllOwners({ force, users: us });
    else await loadOwner(deseado, { force });
    return true;
  }, [loadOwner, loadAllOwners]);

  // Refresca solo MI inventario (tras agregar, importar o eliminar). El ETag
  // evita descargar de nuevo si el servidor dice que nada cambió.
  const reloadMine = useCallback(async () => {
    const owner = meRef.current?.owner;
    if (!owner) { await load({ force: true }); return; }
    await loadOwner(owner, { force: true });
  }, [loadOwner, load]);

  useEffect(() => { usersRef.current = users; }, [users]);
  useEffect(() => { meRef.current = me; }, [me]);
  useEffect(() => { viewRef.current = view; }, [view]);

  // Al abrir la página: sesión + lista de administradores y el inventario inicial.
  useEffect(() => {
    (async () => {
      await load();
      setRole((r) => (r === undefined ? null : r)); // si falló sin sesión clara, se muestra la pantalla de entrada
    })();
  }, [load]);

  // Pestaña "Solicitadas": se cargan los pedidos al abrirla (solo administradores tienen lista)
  const loadPeds = useCallback(async () => {
    const r = await api('/api/requests');
    if (r.ok) { setPeds(r.data.received || []); setMyPeds(r.data.sent || []); setHist(r.data.history || []); setHistPage(1); }
  }, []);
  useEffect(() => {
    if (tab === 'pedidas' && role === 'admin') loadPeds();
  }, [tab, role, loadPeds]);

  // `cards` y `boxes` contienen los inventarios ya cargados (el propio, otro
  // administrador o todos por partes), cada fila con su propietario.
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

  // La búsqueda acepta la sintaxis de Scryfall (c:, cmc:, t:, f:/format:, is:…) además del
  // texto de siempre. Los tags (otag:, function:, tag:, art:…) y los filtros que no se
  // pueden calcular con los datos guardados (is:commander, cube:…) se resuelven contra
  // Scryfall y se cruzan con las cartas ya cargadas; si la consulta está mal formada se avisa.
  const search = useMemo(() => parseSearch(query, tagData), [query, tagData]);
  const tagTerms = search.ok ? search.tagTerms || [] : [];
  const tagErrVisibles = tagTerms
    .map((t) => [t, tagErrors[`${t.kind}:${t.slug}`]])
    .filter(([, error]) => !!error);
  const tagTruncado = tagTerms.some((t) => tagData[`${t.kind}:${t.slug}`]?.truncated);

  // Pide a /api/tags los tags que falten. Espera 500 ms para no consultar cada
  // letra mientras se escribe el nombre del tag. El servidor cachea 24 h.
  useEffect(() => {
    if (!search.ok) { setTagCargando(false); return; }
    const terms = search.tagTerms || [];
    const faltan = terms.filter((t) => !tagData[`${t.kind}:${t.slug}`]);
    if (!faltan.length) { setTagCargando(false); return; }
    let cancelado = false;
    const timer = setTimeout(async () => {
      const nuevos = {};
      const errores = {};
      await Promise.all(faltan.map(async (t) => {
        const key = `${t.kind}:${t.slug}`;
        try {
          const r = await api(`/api/tags?kind=${encodeURIComponent(t.kind)}&slug=${encodeURIComponent(t.slug)}`);
          if (r.ok && r.data) {
            nuevos[key] = {
              mode: r.data.mode,
              ids: new Set((r.data.ids || []).map((x) => String(x).toLowerCase())),
              names: new Set(r.data.names || []),
              total: Number(r.data.total) || 0,
              truncated: !!r.data.truncated,
            };
          } else {
            errores[key] = r.data?.error || 'No se pudo consultar el filtro.';
          }
        } catch {
          errores[key] = 'No se pudo consultar el filtro.';
        }
      }));
      if (cancelado) return;
      if (Object.keys(nuevos).length) setTagData((prev) => ({ ...prev, ...nuevos }));
      setTagErrors((prev) => {
        const next = { ...prev };
        for (const k of Object.keys(nuevos)) delete next[k];
        for (const [k, v] of Object.entries(errores)) next[k] = v;
        return next;
      });
      setTagCargando(false);
    }, 500);
    setTagCargando(true);
    return () => { cancelado = true; clearTimeout(timer); };
  }, [search, tagData]);

  // El filtro de binder tiene la forma "dueño|AA-001" (los códigos pueden repetirse entre administradores)
  const filtered = useMemo(() => {
    const q = norm(query);
    const [fo, fc] = boxFilter ? boxFilter.split('|') : ['', ''];
    const list = cards.filter(
      (c) =>
        (effView === 'all' || c.owner === effView) &&
        (!boxFilter || (c.owner === fo && c.box === fc)) &&
        (!typeFilter || hasType(c, typeFilter)) &&
        (!q || (search.ok ? search.test(c) : [c.name, c.set, c.setName].some((v) => v && norm(String(v)).includes(q))))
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
  }, [cards, query, search, boxFilter, effView, typeFilter, sort]);

  const scoped = useMemo(() => (effView === 'all' ? cards : cards.filter((c) => c.owner === effView)), [cards, effView]);
  const totalCopies = useMemo(() => scoped.reduce((a, c) => a + c.qty, 0), [scoped]);
  // Valor total de las cartas que pasan los filtros actuales (binder, admin, búsqueda, tipo),
  // sumando todas las copias, no solo las de la página visible.
  const totalValor = useMemo(() => {
    const byCurrency = new Map();
    for (const c of filtered) {
      const p = parseFloat(c.price || 0);
      if (!Number.isNaN(p) && c.price) {
        const cur = c.currency || '';
        byCurrency.set(cur, (byCurrency.get(cur) || 0) + p * c.qty);
      }
    }
    let maxCur = '', maxTot = 0;
    for (const [cur, tot] of byCurrency) {
      if (tot > maxTot) { maxTot = tot; maxCur = cur; }
    }
    return { total: maxTot, currency: maxCur };
  }, [filtered]);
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
    setView(v); viewRef.current = v;
    setBoxFilter(''); setSelected({}); setPage(1);
    // "Todos" se arma por partes; un dueño se pide solo si todavía no está.
    if (v === 'all') loadAllOwners();
    else if (v) loadOwner(v);
  }
  // Al empezar a buscar, la búsqueda abarca todos los inventarios: se quita el filtro de propietario
  function onSearch(e) {
    const v = e.target.value;
    if (!query.trim() && v.trim() && effView !== 'all') changeView('all');
    setQuery(v); setPage(1);
  }

  // La pestaña Exportar necesita TODOS los inventarios para ofrecer todos los
  // administradores y binders; se cargan al abrirla (una sola vez).
  useEffect(() => {
    if (tab === 'exportar' && role === 'admin') loadAllOwners();
  }, [tab, role, loadAllOwners]);

  async function logout() {
    await api('/api/logout', 'POST');
    setRole(null); setMe(null); setUsers([]); setCards([]); setBoxes([]); setAutos({}); setView(null); setSelected({});
    usersRef.current = []; meRef.current = null; viewRef.current = null;
    loadedRef.current.clear(); etagsRef.current = {}; inflightRef.current.clear();
    setLoadingData(false);
    setTagData({}); setTagErrors({}); setTagCargando(false);
    // Limpia también la pestaña de pedidos
    setTab('inventario'); setPeds([]); setMyPeds([]); setPedModal(null);
  }

  // Agrega UNA carta al inventario propio (el servidor valida el binder y completa reverso y tipo con Scryfall)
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
    await reloadMine();
  }

  // Quita 1 copia (all = false) o todas las copias de una fila propia, con confirmación
  async function remove(card, all) {
    const text = all
      ? `¿Eliminar todas las copias de "${card.name}"${card.set ? ' (' + card.set + ')' : ''} (${card.qty}) del binder ${card.box}?`
      : `¿Quitar 1 copia de "${card.name}"${card.set ? ' (' + card.set + ')' : ''} del binder ${card.box}?`;
    if (!confirm(text)) return;
    const r = await api('/api/cards', 'DELETE', { id: card.id, all });
    if (!r.ok) alert(r.data.error || 'Error al eliminar');
    await reloadMine();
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

  // Elimina todas las copias de las cartas propias seleccionadas (las ajenas nunca se pueden seleccionar)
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
    await reloadMine();
  }

  // ---- Pedidos de cartas (pestaña "Solicitadas") ----

  // Dónde tiene cada administrador la carta del diálogo de pedir, con los mismos
  // criterios de identidad que el inventario (nombre + set + número + foil).
  // Se usa para avisar al invitado si elige a alguien que NO tiene la carta.
  function destinoPedidos(c) {
    const info = {};
    for (const fila of cards) {
      if (norm(fila.name) !== norm(c.name)) continue;
      const set = String(fila.set || '').toLowerCase();
      const numero = String(fila.number || '').toLowerCase();
      if (fila.set && c.set && set !== String(c.set).toLowerCase()) continue;
      if (fila.number && c.number && numero !== String(c.number).toLowerCase()) continue;
      if (fila.foil && c.foil && String(fila.foil).toLowerCase() !== String(c.foil).toLowerCase()) continue;
      const de = (info[fila.owner] = info[fila.owner] || { copias: 0, binders: [] });
      de.copias += Number(fila.qty) || 1;
      if (BINDER_RE.test(String(fila.box))) de.binders.push(String(fila.box));
    }
    return info;
  }

  // Recordatorio de dónde está la carta, recalculado solo cuando cambia el diálogo (los
  // datos de la pantalla no cambian mientras el diálogo está abierto)
  const pedDests = useMemo(() => (pedModal ? destinoPedidos(pedModal) : {}), [pedModal, cards]);

  // Abre el diálogo de pedir una carta de una fila. El administrador lo usa para
  // pedirle a otro administrador (sin nombre: sale de su sesión); el invitado debe
  // elegir a quién y escribir su nombre (que se recuerda en este navegador).
  function abrirPedir(c) {
    setPedModal(c);
    setPedQty(1);
    setPedMsg(null);
    if (role === 'admin') {
      setPedDest(c.owner); // la carta le pertenece a ese administrador
      setPedName('');
    } else {
      setPedDest('');
      try { setPedName(localStorage.getItem(PED_NOMBRE_KEY) || ''); } catch { setPedName(''); }
    }
  }

  // Envía el pedido a /api/requests. El servidor valida el destinatario y quién pide.
  async function enviarPedido(e) {
    e?.preventDefault();
    const c = pedModal;
    if (!c) return;
    const esAdmin = role === 'admin';
    if (!esAdmin) {
      if (!pedDest) { setPedMsg({ type: 'warn', text: 'Elige a qué administrador se la pides.' }); return; }
      if (!pedName.trim()) { setPedMsg({ type: 'warn', text: 'Escribe tu nombre para que sepan quién pide.' }); return; }
    }
    setBusy(true); setPedMsg(null);
    const r = await api('/api/requests', 'POST', {
      dest: esAdmin ? c.owner : pedDest,
      card: { name: c.name, set: c.set, number: c.number, foil: c.foil },
      qty: parseInt(pedQty, 10) || 1,
      name: pedName,
    });
    setBusy(false);
    if (!r.ok) { setPedMsg({ type: 'bad', text: r.data.error || 'No se pudo enviar el pedido' }); return; }
    if (!esAdmin) { try { localStorage.setItem(PED_NOMBRE_KEY, pedName.trim()); } catch { /* sin almacenamiento */ } }
    const destName = esAdmin
      ? (users.find((u) => u.owner === c.owner)?.name || c.owner)
      : (users.find((u) => u.owner === pedDest)?.name || pedDest);
    setPedModal(null);
    showToast(`Pedido enviado a ${destName}`);
  }

  // Rechaza un pedido que te hicieron (se borra; el inventario no cambia)
  async function rechazarPedido(p) {
    if (!confirm(`¿Rechazar el pedido de ${p.requesterName} (${copias(p.qty)} de ${p.name})? Se borra definitivamente y el inventario no cambia.`)) return;
    const r = await api('/api/requests', 'DELETE', { id: p.id });
    if (!r.ok) { alert(r.data.error || 'Error al rechazar'); return; }
    await loadPeds();
  }

  // Acepta un pedido que te hicieron: el servidor quita las copias pedidas de TU inventario
  // (las filas que quedan en 0 se eliminan y los conteos de binders bajan) y borra el pedido
  async function aceptarPedido(p) {
    const donde = (p.binders || []).join(', ') || 'sus binders';
    if (!confirm(`¿Aceptar el pedido de ${p.requesterName}? Se quitarán ${copias(p.qty)} de ${p.name} de tus binders (${donde}). Esta acción no se puede deshacer.`)) return;
    setBusy(true);
    const r = await api('/api/requests', 'PATCH', { id: p.id });
    setBusy(false);
    if (!r.ok) { alert(r.data.error || 'Error al aceptar el pedido'); return; }
    showToast(`Pedido aceptado: ${copias(r.data?.result?.deducted || 0)} de ${p.name} quitadas del inventario`);
    await loadPeds();
    await reloadMine(); // la tabla de Inventario se refresca con las copias descontadas
  }

  // Cancela un pedido que YO pedí a otro administrador (se borra; su inventario no cambia)
  async function cancelarPedido(id) {
    if (!confirm('¿Cancelar este pedido? Se borra definitivamente.')) return;
    const r = await api('/api/requests', 'DELETE', { id });
    if (!r.ok) { alert(r.data.error || 'Error al cancelar'); return; }
    await loadPeds();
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

  // Abre el escáner. En modo múltiple guarda el texto que ya había en Importar
  // para ir agregando las cartas escaneadas sin pisarlo.
  function abrirEscaner(modo) {
    if (modo === 'multi') {
      scanBaseRef.current = importText;
      scanCountRef.current = 0;
      resetImportState();
      setImportMsg(null);
    }
    setScanner(modo);
  }

  // Al cerrar el escáner de varias cartas, las líneas ya están en el cuadro de Importar.
  function cerrarEscaner() {
    const modo = scanner;
    setScanner(null);
    if (modo === 'multi' && scanCountRef.current > 0) {
      setImportMsg({
        type: 'ok',
        text: 'Cartas escaneadas listas en el cuadro. Elige el binder y pulsa Importar.',
      });
    }
  }

  // En modo simple, "Usar esta carta" completa la caja de Agregar y cierra el escáner.
  function scanListo(resultado) {
    setScanner(null);
    if (typeof resultado === 'string' && resultado) {
      setNewName(resultado);
      setAddMsg(null);
    }
  }

  // Importa el archivo o texto pegado. Si el servidor detecta binders ya existentes responde needsDecision y
  // se muestra el panel Unir / Sobreescribir; al decidir se vuelve a llamar con `resolutions` ({ 'AA-001': 'merge' | 'overwrite' }).
  async function doImport(resolutions) {
    setBusy(true); setImportMsg(null); setRepeatedList([]);
    const r = await api('/api/import', 'POST', {
      content: importText,
      format: 'auto',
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
      d.pendingBack ? `${d.pendingBack} cartas quedaron sin completar sus datos de Scryfall (reverso, tipo o colores): usa "Actualizar datos de cartas" en el panel superior.` : '',
      binderText ? `Binders: ${binderText}.` : '',
    ].filter(Boolean).join(' ');
    setImportMsg({
      type: 'ok',
      text: `Importación (${d.format.toUpperCase()}): ${d.processed} filas procesadas · ${d.created} nuevas · ${d.repeated} ya existían en su binder (copias sumadas). ${extra}`,
    });
    setRepeatedList(d.repeatedList || []);
    setImportText(''); setFilename('');
    await reloadMine();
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
  if (!role) return (
    <Login
      onLogin={async (d) => {
        setView(null); viewRef.current = null;
        setCards([]); setBoxes([]); setAutos({}); setSelected({});
        loadedRef.current.clear(); etagsRef.current = {};
        setRole(d.role); setMe(d); await load();
      }}
    />
  );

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
  // Paginación del historial de cartas entregadas (los datos ya están cargados; el corte es solo visual)
  const histTotalPages = Math.max(1, Math.ceil(hist.length / histPageSize));
  const curHistPage = Math.min(histPage, histTotalPages);
  const histVisible = hist.slice((curHistPage - 1) * histPageSize, curHistPage * histPageSize);
  const histChangeSize = (n) => { setHistPageSize(n); setHistPage(1); };
  const allChosen = (conflicts || []).every((c) => choices[c.code]);

  return (
    <div className={`wrap${mode === 'images' ? ' modo-imagenes' : ''}`}>
      <style>{'@keyframes cs-pulse{0%,100%{opacity:.55}50%{opacity:1}}'}</style>
      <header className="top">
        <div>
          <h1>Inventario Polillas </h1>
          <span className={`badge ${isAdmin ? 'admin' : ''}`}>{isAdmin ? `Administrador${me?.principal ? ' principal' : ''} · ${me?.user || ''}` : 'Invitado · solo lectura'}</span>
        </div>
        <button className="ghost" onClick={logout}>Salir</button>
      </header>

      {/* Pestañas de arriba: Inventario, Solicitadas y, para administradores, Exportar */}
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'inventario'} className={tab === 'inventario' ? 'tab activa' : 'tab'} onClick={() => setTab('inventario')}>Inventario</button>
        <button type="button" role="tab" aria-selected={tab === 'pedidas'} className={tab === 'pedidas' ? 'tab activa' : 'tab'} onClick={() => setTab('pedidas')}>Solicitadas</button>
        {isAdmin && (
          <button type="button" role="tab" aria-selected={tab === 'exportar'} className={tab === 'exportar' ? 'tab activa' : 'tab'} onClick={() => setTab('exportar')}>Exportar</button>
        )}
      </div>

      {/* Pestaña Inventario (se conserva todo: el agregado, la importación, la administración y la tabla) */}
      <div className={tab === 'inventario' ? 'pestana' : 'pestana oculta'}>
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
              <CardSuggest
                value={newName}
                onChange={setNewName}
                placeholder="2 Cyclonic Rift (RVR) 40 *F*"
                onScan={() => abrirEscaner('single')}
              />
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
              JSON, CSV o texto plano.
            </p>
            <div className="row" style={{ marginBottom: 10 }}>
              <div className="grow"><input type="file" accept=".json,.csv,.txt,text/plain,application/json,text/csv" onChange={onFile} /></div>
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
            <textarea rows={6} placeholder={EXAMPLES.auto} value={importText} onChange={(e) => { setImportText(e.target.value); setFilename(''); resetImportState(); }} />
            <div className="row" style={{ marginTop: 10 }}>
              <button type="button" className="ghost" onClick={() => abrirEscaner('multi')}>
                Escanear cartas
              </button>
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
          <div className="grow">
            <input
              placeholder="Buscar por carta, set o sintaxis de Scryfall (c:u, is:commander, commander:legal, otag:ramp)…"
              value={query}
              onChange={onSearch}
              title={'Sintaxis de Scryfall: c: (colores), id: (identidad), cmc: o mv: (coste convertido), mana:, t: (tipo), s:/set:, r: (rareza), f:/format:/legal: y <formato>:legal (p. ej. f:commander, commander:legal), banned:, restricted:, is: (is:reprint, is:commander, is:foil, is:nonfoil, is:etched…), foil:, number:, price:, o:, a:, kw:, pow:, tou:, year:, border:, frame:, game:, tags: otag:/oracletag:/function:/tag: (Oracle de Tagger) y art:/atag:/arttag: (arte); -niega, not: invierte is:, ( ) agrupa, or combina y el espacio hace de "y".'}
            />
            {search.ok && search.unknown.length > 0 && (
              <div className="small" style={{ color: '#8a5200' }}>
                Filtro no reconocido: {search.unknown.join(', ')} (se ignora; se admiten c:, id:, cmc:/mv:, mana:, t:, s:/set:, r:, f:/foil:, format:/legal:/banned:/restricted:, commander:legal y otros formatos como clave, is:, not:, o:, ft:, a:, kw:, pow:/tou:/loy:, year:, border:, frame:, game:, wm:, stamp:, number:, price:, otag:/function:/tag: y art:/atag:).
              </div>
            )}
            {!search.ok && (
              <div className="small" style={{ color: '#a40000' }}>
                Consulta inválida ({search.error}); se usa la búsqueda de texto de siempre.
              </div>
            )}
            {search.ok && tagCargando && (
              <div className="small" style={{ color: '#555' }}>
                Buscando en Scryfall… (la primera vez puede tardar unos segundos).
              </div>
            )}
            {search.ok && tagErrVisibles.map(([t, error]) => (
              <div key={`${t.kind}:${t.slug}`} className="small" style={{ color: '#a40000' }}>
                {t.kind === 'is'
                  ? `Filtro is:${t.slug}`
                  : t.kind === 'scry'
                    ? `Filtro «${t.slug}»`
                    : `Tag ${t.kind === 'oracle' ? 'Oracle' : 'de arte'} «${t.slug}»`}: {error}
              </div>
            ))}
            {search.ok && tagTruncado && (
              <div className="small" style={{ color: '#8a5200' }}>
                La consulta tiene más resultados de los que se consultaron; la lista puede estar incompleta.
              </div>
            )}
          </div>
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
          <div className="empty">
            {loadingData
              ? 'Cargando inventario…'
              : tagCargando
                ? 'Buscando tag en Scryfall…'
                : scoped.length === 0
                  ? 'Este inventario aún no tiene cartas.'
                  : 'Ninguna carta coincide con la búsqueda.'}
          </div>
        ) : (
          <>
          {loadingData && <div className="msg">Cargando el resto de los inventarios…</div>}
          {isAdmin && mode === 'table' && selectedIds.length > 0 && (
            <div className="bulkbar">
              <span><b>{selectedIds.length}</b> {selectedIds.length === 1 ? 'seleccionada' : 'seleccionadas'}</span>
              <button className="danger" disabled={busy} onClick={bulkDelete}>Eliminar seleccionadas</button>
              <button className="ghost small-btn" onClick={() => setSelected({})}>Deseleccionar</button>
            </div>
          )}
          <Pager page={curPage} totalPages={totalPages} onPage={(n) => goPage(n)} pageSize={pageSize} onSize={changeSize} total={filtered.length} extra={<ViewToggle mode={mode} onChange={setMode} />} />
          {mode === 'images' ? (
            <>
              {/* En la tabla el filtro de tipo vive en el encabezado: aquí se repite para que siga visible */}
              <div className="grid-filtro">
                <TypeFilter
                  value={typeFilter}
                  options={typeOptions}
                  onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}
                />
              </div>
              <CardGrid
                rows={visible}
                onPedir={abrirPedir}
                puedePedir={(c) => !isAdmin || !isMine(c)}
              />
            </>
          ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="cards">
              <thead>
                <tr>
                  {isAdmin && <th className="chk"><input type="checkbox" title="Seleccionar todas mis cartas que se ven con el filtro actual" checked={allSelected} disabled={mineFiltered.length === 0} onChange={toggleAll} /></th>}
                  <th><SortHead label="Carta" active={sort.key === 'name'} dir={sort.dir} onClick={() => toggleSort('name')} /></th>
                  {effView === 'all' && <th>Propietario</th>}<th>Binder</th><th>Copias</th><th>Set</th><th>N°</th>
                  <th>
                    {/* El encabezado ES la lista de filtro: un solo clic para elegir el tipo */}
                    <TypeFilter
                      value={typeFilter}
                      options={typeOptions}
                      onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}
                    />
                  </th>
                  <th><SortHead label="Precio" active={sort.key === 'price'} dir={sort.dir} onClick={() => toggleSort('price')} /></th><th></th>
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
                      <td className="act">
                        {isAdmin ? (
                          <>
                            {isMine(c) && c.qty > 1 && <button className="danger" onClick={() => remove(c, false)}>−1</button>}
                            {isMine(c) && <button className="danger" onClick={() => remove(c, true)}>Eliminar</button>}
                            {/* Se puede pedir una carta que no es propia (la tiene otro administrador) */}
                            {!isMine(c) && (
                              <button className="ghost small-btn" title={`Pedir esta carta a ${ownerName(c.owner)}`} onClick={() => abrirPedir(c)}>Pedir</button>
                            )}
                          </>
                        ) : (
                          // Invitado: pide la carta a un administrador (con su nombre)
                          <button className="ghost small-btn" title="Pedir esta carta" onClick={() => abrirPedir(c)}>Pedir</button>
                        )}
                      </td>
                    </tr>
                    {open[c.uid] && (
                      <tr className="detail">
                        <td colSpan={7 + (isAdmin ? 2 : 1) + (effView === 'all' ? 1 : 0)}>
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
              <tfoot>
                <tr className="total-row">
                  <td colSpan={8 + (isAdmin ? 1 : 0) + (effView === 'all' ? 1 : 0) - 2}>Total:</td>
                  <td className="nw">{totalValor.total > 0 ? `${Math.trunc(totalValor.total).toLocaleString('es-AR')}${totalValor.currency ? ' ' + totalValor.currency : ''}` : '—'}</td>
                  <td></td>
                </tr>
              </tfoot>
            </table>
          </div>
          )}
          <Pager page={curPage} totalPages={totalPages} onPage={(n) => goPage(n, true)} pageSize={pageSize} onSize={changeSize} total={filtered.length} extra={<ViewToggle mode={mode} onChange={setMode} />} />
          </>
        )}
      </div>
      </div>

      {/* Pestaña Solicitadas: los pedidos de cartas */}
      <div className={tab === 'pedidas' ? 'pestana' : 'pestana oculta'}>
        {isAdmin ? (
          <>
            <div className="panel">
              <h2>Cartas que te pidieron</h2>
              <p className="small" style={{ marginTop: 0 }}>
                La columna Binder(s) mira TU inventario: si ya tienes la carta se ve en qué binder está; si no, "—". <b>Aceptar</b> quita las copias pedidas de tus binders (las filas que quedan en 0 se eliminan solas) y borra el pedido; <b>Rechazar</b> solo lo borra.
              </p>
              {peds.length === 0 ? (
                <div className="empty">Nadie te ha pedido cartas todavía.</div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table>
                    <thead>
                      <tr><th>Carta</th><th>Pedida por</th><th>Copias</th><th>Set</th><th>N°</th><th>Binder(s)</th><th></th></tr>
                    </thead>
                    <tbody>
                      {peds.map((p) => (
                        <tr key={p.id + '-' + p.requesterOwner}>
                          <td>{p.foil ? <span className="tag">foil</span> : null}{p.name}</td>
                          <td className="nw">{p.requesterName}</td>
                          <td>{p.qty}</td>
                          <td className="nw">{p.set || ''}</td>
                          <td className="nw">{p.number || ''}</td>
                          <td className="box">{(p.binders || []).length ? p.binders.join(', ') : '—'}</td>
                          <td className="act">
                            {(p.binders || []).length > 0 && (
                              <button disabled={busy} title={`Quita ${copias(p.qty)} de tus binders y borra el pedido`} onClick={() => aceptarPedido(p)}>Aceptar</button>
                            )}
                            <button className="danger" disabled={busy} title="Borra el pedido sin cambiar el inventario" onClick={() => rechazarPedido(p)}>Rechazar</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="panel">
              <h2>Cartas que pediste a otros</h2>
              {myPeds.length === 0 ? (
                <div className="empty">No pediste cartas a otros administradores.</div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table>
                    <thead>
                      <tr><th>Carta</th><th>A quién</th><th>Copias</th><th>Set</th><th>N°</th><th></th></tr>
                    </thead>
                    <tbody>
                      {myPeds.map((p) => (
                        <tr key={p.id + '-' + p.owner}>
                          <td>{p.foil ? <span className="tag">foil</span> : null}{p.name}</td>
                          <td className="nw">{p.ownerName || p.owner}</td>
                          <td>{p.qty}</td>
                          <td className="nw">{p.set || ''}</td>
                          <td className="nw">{p.number || ''}</td>
                          <td className="act"><button className="danger" disabled={busy} onClick={() => cancelarPedido(p.id)}>Cancelar</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="small" style={{ marginBottom: 0 }}>
                Puedes pedir una carta con el botón "Pedir" que aparece en las filas de otros administradores (pestaña Inventario). "Cancelar" borra tu pedido sin cambiar el inventario de nadie.
              </p>
            </div>
            <div className="panel">
              <h2>Historial de cartas entregadas</h2>
              <p className="small" style={{ marginTop: 0 }}>
                Las cartas que te pidieron y aceptaste, con quién las pidió. Quedan solo el nombre de la carta y quién la pidió (sin copias ni fechas), y se guardan las últimas 300.
              </p>
              {hist.length === 0 ? (
                <div className="empty">Todavía no aceptaste ningún pedido.</div>
              ) : (
                <>
                  <Pager page={curHistPage} totalPages={histTotalPages} onPage={setHistPage} pageSize={histPageSize} onSize={histChangeSize} total={hist.length} />
                  <div style={{ overflowX: 'auto' }}>
                    <table>
                      <thead>
                        <tr><th>Carta</th><th>Pedida por</th></tr>
                      </thead>
                      <tbody>
                        {histVisible.map((h, i) => (
                          <tr key={`${h.name}|${h.requesterName}|${(curHistPage - 1) * histPageSize + i}`}>
                            <td>{h.name}</td>
                            <td className="nw">{h.requesterName || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <Pager page={curHistPage} totalPages={histTotalPages} onPage={setHistPage} pageSize={histPageSize} onSize={histChangeSize} total={hist.length} />
                </>
              )}
            </div>
          </>
        ) : (
          <div className="panel">
            <h2>Solicitadas</h2>
            <p className="small" style={{ marginTop: 0 }}>
              Con el botón "Pedir" de cada carta en la pestaña Inventario le pides a uno de los administradores que la tenga. Tu petición aparece en SU pestaña Solicitadas, con tu nombre, y él ve en qué binder tiene esa carta.
            </p>
            <div className="empty">Aquí no se ven pedidos ajenos: la lista la ve el administrador que los recibió.</div>
          </div>
        )}
      </div>

      {/* Pestaña Exportar: solo administradores. Elige administradores y binders y descarga un CSV. */}
      {isAdmin && (
        <div className={tab === 'exportar' ? 'pestana' : 'pestana oculta'}>
          <ExportPanel cards={cards} users={users} boxes={boxes} loading={loadingData} />
        </div>
      )}

      {!isAdmin && !touch && (
        <div
          ref={tipRef}
          style={{
            position: 'fixed', left: 0, top: 0, zIndex: 60, pointerEvents: 'none',
            display: tip ? 'block' : 'none', padding: 6, borderRadius: 3,
            background: '#ffffe1', border: '1px solid #6d6d5f', boxShadow: '2px 3px 8px rgba(0,0,0,.35)',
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
            style={{ position: 'fixed', top: 12, right: 12, zIndex: 101, width: 34, height: 26, borderRadius: 3, border: '2px outset #ece9d8', fontSize: 13, fontWeight: 'bold', background: '#ece9d8', color: '#000' }}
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

      {/* Diálogo para pedir una carta (el invitado elige a quién y escribe su nombre; el administrador no: sale de su sesión) */}
      {pedModal && (
        <div className="modal-bg" onClick={() => setPedModal(null)}>
          <div className="modal-xp" onClick={(e) => e.stopPropagation()}>
            <h2>Pedir carta</h2>
            <form onSubmit={enviarPedido}>
              <p className="small" style={{ marginTop: 0 }}>
                <b>{pedModal.name}</b>
                {pedModal.set ? ` (${pedModal.set}${pedModal.number ? ' ' + pedModal.number : ''})` : ''}
                {role === 'admin' ? ` — en el inventario de ${ownerName(pedModal.owner)}` : ''}
              </p>
              <div className="row" style={{ marginBottom: 8 }}>
                <div style={{ width: 110 }}>
                  <input type="number" min="1" max="999" title="Copias que pides" aria-label="Copias que pides" value={pedQty} onChange={(e) => setPedQty(e.target.value)} />
                </div>
                {role !== 'admin' && (
                  <div className="grow">
                    <input placeholder="Tu nombre" autoComplete="name" value={pedName} onChange={(e) => setPedName(e.target.value)} />
                  </div>
                )}
                {role !== 'admin' && (
                  <div className="grow">
                    <select value={pedDest} onChange={(e) => setPedDest(e.target.value)} title="A qué administrador se la pides (se marca si la tiene y en qué binder)">
                      <option value="">¿A quién se la pides?</option>
                      {users.map((u) => {
                        const de = pedDests[u.owner]; // si no está aquí, ese administrador no la tiene
                        return (
                          <option key={u.owner} value={u.owner}>
                            {de ? `${u.name} · ${copias(de.copias)}${de.binders.length ? ' · ' + de.binders.join(', ') : ''}` : `${u.name} · no la tiene`}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}
              </div>
              {role !== 'admin' && pedDest && !pedDests[pedDest] && (
                <div className="hint warn">⚠ {ownerName(pedDest)} no tiene ninguna copia de esta carta. Puedes enviarle el pedido igual.</div>
              )}
              <div className="hint">
                El pedido llega a la pestaña Solicitadas del destinatario, con {role === 'admin' ? 'tu usuario' : 'tu nombre'}; ahí se ve en qué binder tiene la carta.
              </div>
              {pedMsg && <div className={`msg ${pedMsg.type}`}>{pedMsg.text}</div>}
              <div className="row" style={{ marginTop: 10 }}>
                <button disabled={busy || (role !== 'admin' && (!pedName.trim() || !pedDest))}>Enviar pedido</button>
                <button type="button" disabled={busy} onClick={() => setPedModal(null)}>Cancelar</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Escáner de cartas (solo administradores): múltiple desde Importar, simple desde Agregar */}
      {isAdmin && scanner && (
        <CardScanner
          modo={scanner}
          onCerrar={cerrarEscaner}
          onListo={scanListo}
          onDetectar={(linea) => { setNewName(linea); setAddMsg(null); }}
          onLineas={scanLineas}
        />
      )}

      {toast && (
        <div style={{ position: 'fixed', left: '50%', bottom: 44, transform: 'translateX(-50%)', zIndex: 120, padding: '6px 12px', borderRadius: 3, background: '#ffffe1', border: '1px solid #6d6d5f', boxShadow: '2px 3px 8px rgba(0,0,0,.35)', color: '#000', fontSize: 13 }}>
          {toast}
        </div>
      )}
    </div>
  );
}
