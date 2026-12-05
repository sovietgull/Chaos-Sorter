'use client';

// Caja de "Agregar carta" con sugerencias. Mientras se escribe un nombre (3+ letras y sin set),
// consulta /api/lookup con una pequeña espera y muestra las impresiones que existen en Scryfall,
// de la más nueva a la más vieja. Al elegir una se completa la misma línea que acepta el
// formulario: "cantidad nombre (SET) número"; después se pulsa Agregar como siempre.
// La lógica de guardado no cambia: el servidor sigue validando todo.

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';

const MIN_LETRAS = 3; // antes de esto no se consulta
const ESPERA_MS = 400; // pausa tras la última tecla (evita una consulta por letra)

// Separa la cantidad escrita ("3 ") del nombre. Sin cantidad, se usará 1.
function separar(value) {
  const m = String(value || '').match(/^(\d{1,3})\s*[xX]?\s+(.+)$/);
  return m ? { qty: m[1], resto: m[2] } : { qty: '', resto: String(value || '') };
}

// Si ya hay "(SET)" en el texto, la carta está elegida: no se sugieren más impresiones.
const tieneSet = (texto) => /\([A-Za-z0-9]{2,6}\)/.test(texto);

export function CardSuggest({ value, onChange, placeholder, onScan }) {
  const [abierto, setAbierto] = useState(false);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');
  const [nombre, setNombre] = useState('');
  const [nombres, setNombres] = useState([]);
  const [prints, setPrints] = useState([]);
  const [total, setTotal] = useState(0); // impresiones totales informadas por Scryfall
  const [hi, setHi] = useState(-1); // fila resaltada con las flechas
  const caja = useRef(null);
  const input = useRef(null);

  const { qty, resto } = separar(value);
  const consulta = resto.trim();

  // Un clic fuera de la caja cierra la lista
  useEffect(() => {
    const cerrar = (e) => {
      if (!caja.current?.contains(e.target)) setAbierto(false);
    };
    document.addEventListener('mousedown', cerrar);
    return () => document.removeEventListener('mousedown', cerrar);
  }, []);

  // Consulta con espera y cancelación: al escribir otra cosa se aborta la anterior.
  useEffect(() => {
    setHi(-1);
    if (consulta.length < MIN_LETRAS || tieneSet(consulta)) {
      setAbierto(false);
      setCargando(false);
      setError('');
      setNombres([]);
      setPrints([]);
      setTotal(0);
      return;
    }

    const ctrl = new AbortController();
    setCargando(true);
    setError('');
    setAbierto(true);

    const t = setTimeout(async () => {
      try {
        const r = await api(
          '/api/lookup?name=' + encodeURIComponent(consulta),
          'GET',
          undefined,
          { signal: ctrl.signal }
        );
        if (ctrl.signal.aborted) return;
        setCargando(false);
        if (!r.ok) {
          setError(r.data.error || 'No se pudo consultar Scryfall.');
          setNombres([]);
          setPrints([]);
          setTotal(0);
          return;
        }
        setNombre(r.data.name || '');
        setNombres(Array.isArray(r.data.names) ? r.data.names : []);
        const lista = Array.isArray(r.data.prints) ? r.data.prints : [];
        setPrints(lista);
        setTotal(Number(r.data.total) || lista.length);
      } catch {
        if (ctrl.signal.aborted) return; // la canceló una tecla nueva: no es un error
        setCargando(false);
        setError('No se pudo consultar Scryfall.');
        setNombres([]);
        setPrints([]);
        setTotal(0);
      }
    }, ESPERA_MS);

    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [consulta]);

  function elegirPrint(p) {
    onChange(`${qty || '1'} ${p.name} (${p.set}) ${p.number}`);
    setAbierto(false);
    setHi(-1);
    input.current?.focus();
  }

  function elegirNombre(n) {
    onChange(`${qty || '1'} ${n}`);
    input.current?.focus();
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') { setAbierto(false); setHi(-1); return; }
    if (!abierto || !prints.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHi((i) => (i + 1) % prints.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHi((i) => (i <= 0 ? prints.length - 1 : i - 1));
    } else if (e.key === 'Enter' && hi >= 0 && prints[hi]) {
      // Enter solo elige cuando hay una fila resaltada; si no, el formulario agrega como siempre.
      e.preventDefault();
      elegirPrint(prints[hi]);
    }
  }

  const visible = abierto && (cargando || !!error || prints.length > 0 || nombres.length > 0);

  return (
    <div className={onScan ? 'add-sug con-scan' : 'add-sug'} ref={caja}>
      <input
        ref={input}
        placeholder={placeholder}
        value={value}
        autoComplete="off"
        role="combobox"
        aria-expanded={visible}
        aria-autocomplete="list"
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => { if (prints.length || nombres.length || error) setAbierto(true); }}
        onKeyDown={onKeyDown}
      />

      {onScan && (
        <button
          type="button"
          className="scan-qr"
          title="Escanear una carta con la cámara"
          aria-label="Escanear una carta con la cámara"
          onClick={onScan}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path
              fill="currentColor"
              d="M3 3h7v7H3V3zm2 2v3h3V5H5zm9-2h7v7h-7V3zm2 2v3h3V5h-3zM3 14h7v7H3v-7zm2 2v3h3v-3H5zm9-2h3v3h-3v-3zm5 0h2v5h-3v-2h1v-3zm-5 5h2v2h-2v-2zm3 1h4v2h-4v-2z"
            />
          </svg>
        </button>
      )}

      {visible && (
        <div className="sug-panel" role="listbox" aria-label="Impresiones de la carta">
          {cargando && <div className="sug-estado">Buscando en Scryfall…</div>}

          {!cargando && error && <div className="sug-estado bad">{error}</div>}

          {!cargando && !error && nombres.length > 1 && (
            <div className="sug-nombres">
              {nombres.map((n) => (
                <button
                  type="button"
                  key={n}
                  className={n === nombre ? 'sug-nombre act' : 'sug-nombre'}
                  title={`Ver las impresiones de ${n}`}
                  onClick={() => elegirNombre(n)}
                >
                  {n}
                </button>
              ))}
            </div>
          )}

          {!cargando && !error && nombre && (
            <div className="sug-cabecera">
              {total > prints.length
                ? `Mostrando ${prints.length} de ${total} impresiones`
                : `${prints.length} ${prints.length === 1 ? 'impresión' : 'impresiones'}`}{' '}
              de <b>{nombre}</b>
              <span className="sug-ayuda"> · clic para completar set y número</span>
            </div>
          )}

          {!cargando && !error && nombre && prints.length === 0 && (
            <div className="sug-estado">Scryfall no devolvió impresiones para esta carta.</div>
          )}

          {!cargando && !error && !nombre && (
            <div className="sug-estado">No se encontraron cartas con ese nombre.</div>
          )}

          {!cargando && !error && prints.map((p, i) => (
            <button
              type="button"
              key={p.id || `${p.set}-${p.number}-${i}`}
              role="option"
              aria-selected={i === hi}
              className={i === hi ? 'sug-item act' : 'sug-item'}
              title={`${p.name} · ${p.set}${p.setName ? ' — ' + p.setName : ''} · N° ${p.number}`}
              onMouseEnter={() => setHi(i)}
              onClick={() => elegirPrint(p)}
            >
              {p.img ? (
                <img className="sug-img" src={p.img} alt="" loading="lazy" />
              ) : (
                <span className="sug-img vacia" aria-hidden="true" />
              )}
              <span className="sug-info">
                <span className="sug-linea1">
                  <span className="sug-code">{p.set}</span>
                  {p.setName ? ` · ${p.setName}` : ''}
                </span>
                <span className="sug-linea2">
                  N° {p.number}
                  {p.rarity ? ` · ${p.rarity}` : ''}
                  {p.released ? ` · ${p.released}` : ''}
                </span>
              </span>
            </button>
          ))}

          {!cargando && !error && total > prints.length && (
            <div className="sug-estado">
              Hay {total - prints.length} impresiones más antiguas (Scryfall entrega hasta {prints.length} por consulta).
            </div>
          )}
        </div>
      )}
    </div>
  );
}
