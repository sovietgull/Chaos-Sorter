'use client';

// Pestaña "Exportar" (solo administradores). Permite elegir uno o varios administradores y uno o
// varios binders, y descarga un CSV con todas las cartas de esa selección (todas las copias, no
// solo las de una página). Trabaja con los datos que ya están cargados en el navegador.

import { useState } from 'react';
import { construirCsv, seleccionarCartas } from '@/lib/csv';

export function ExportPanel({ cards = [], users = [], boxes = [], loading = false }) {
  // Todo aparece marcado por defecto; estos conjuntos guardan lo que el usuario desmarcó.
  const [sinOwners, setSinOwners] = useState(() => new Set());
  const [sinBoxes, setSinBoxes] = useState(() => new Set());
  const [msg, setMsg] = useState('');

  const listaOwners = users.map((u) => u.owner);
  const nombreOwner = (owner) => users.find((u) => u.owner === owner)?.name || owner;
  const conCartas = boxes.filter((b) => b.count > 0);

  const ownerActivo = (owner) => !sinOwners.has(owner);
  const clave = (b) => `${b.owner}|${b.code}`;
  const boxActiva = (b) => ownerActivo(b.owner) && !sinBoxes.has(clave(b));

  const ownersActivos = listaOwners.filter(ownerActivo);
  const boxesVisibles = conCartas.filter((b) => ownerActivo(b.owner));
  const boxesActivas = boxesVisibles.filter(boxActiva);

  const filas = seleccionarCartas(cards, ownersActivos, boxesActivas.map(clave));
  const copias = filas.reduce((a, c) => a + (Number(c.qty) || 0), 0);

  const todosOwners = listaOwners.length > 0 && listaOwners.every(ownerActivo);
  const todosBoxes = boxesVisibles.length > 0 && boxesVisibles.every(boxActiva);

  function alternarOwner(owner) {
    setMsg('');
    setSinOwners((prev) => {
      const n = new Set(prev);
      if (n.has(owner)) n.delete(owner);
      else n.add(owner);
      return n;
    });
  }

  function alternarBox(b) {
    setMsg('');
    setSinBoxes((prev) => {
      const n = new Set(prev);
      const k = clave(b);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  }

  // "Todos" marca todo; si ya está todo marcado, lo desmarca.
  function alternarTodosOwners() {
    setMsg('');
    setSinOwners(todosOwners ? new Set(listaOwners) : new Set());
  }

  function alternarTodosBoxes() {
    setMsg('');
    setSinBoxes((prev) => {
      const n = new Set(prev);
      for (const b of boxesVisibles) {
        if (todosBoxes) n.add(clave(b));
        else n.delete(clave(b));
      }
      return n;
    });
  }

  function descargar() {
    try {
      const csv = construirCsv(filas);
      // El BOM ayuda a que Excel abra el archivo como UTF-8 (la importación de la app lo ignora).
      const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `caos-sorter-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMsg(`Se descargó el CSV con ${filas.length} ${filas.length === 1 ? 'carta' : 'cartas'}.`);
    } catch {
      setMsg('No se pudo generar la descarga en este navegador.');
    }
  }

  return (
    <div className="panel">
      <h2>Exportar cartas</h2>
      <p className="small" style={{ marginTop: 0 }}>
        {loading
          ? 'Cargando el resto de los inventarios…'
          : 'Elegí uno o varios administradores y binders. El CSV incluye todas las copias de esa selección (no solo una página) y se puede volver a importar en la app.'}
      </p>

      <div className="export-grid">
        <div>
          <div className="export-cab">
            <span>Administradores</span>
            <button type="button" className="small-btn" onClick={alternarTodosOwners}>
              {todosOwners ? 'Ninguno' : 'Todos'}
            </button>
          </div>
          <div className="export-lista">
            {users.map((u) => (
              <label key={u.owner} className="export-item" data-owner={u.owner}>
                <input type="checkbox" checked={ownerActivo(u.owner)} onChange={() => alternarOwner(u.owner)} />
                <span>{u.name}{u.principal ? ' (principal)' : ''}</span>
              </label>
            ))}
            {users.length === 0 && <div className="export-vacio">No hay administradores.</div>}
          </div>
        </div>

        <div>
          <div className="export-cab">
            <span>Binders</span>
            <button
              type="button"
              className="small-btn"
              disabled={!boxesVisibles.length}
              onClick={alternarTodosBoxes}
            >
              {todosBoxes ? 'Ninguno' : 'Todos'}
            </button>
          </div>
          <div className="export-lista">
            {boxesVisibles.map((b) => (
              <label key={clave(b)} className="export-item" data-box={clave(b)}>
                <input type="checkbox" checked={boxActiva(b)} onChange={() => alternarBox(b)} />
                <span>{nombreOwner(b.owner)} · <b>{b.code}</b></span>
                <span className="export-cuenta">{b.count} {b.count === 1 ? 'copia' : 'copias'}</span>
              </label>
            ))}
            {!boxesVisibles.length && (
              <div className="export-vacio">Elegí al menos un administrador con binders.</div>
            )}
          </div>
        </div>
      </div>

      <div className="export-pie">
        <span className="export-resumen">
          <b>{filas.length}</b> {filas.length === 1 ? 'carta' : 'cartas'} ·{' '}
          <b>{copias}</b> {copias === 1 ? 'copia' : 'copias'}
        </span>
        <button type="button" disabled={!filas.length || loading} onClick={descargar}>Exportar CSV</button>
      </div>
      {msg && <div className="msg ok">{msg}</div>}
    </div>
  );
}
