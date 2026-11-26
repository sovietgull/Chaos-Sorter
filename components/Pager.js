'use client';

// Paginación de la tabla de inventario (la paginación se hace en el navegador, sobre las cartas ya cargadas).

export const PAGE_SIZES = [20, 40, 80];

/** Controles de página: anterior/siguiente, números con "…" y selector de cartas por página.
 *  `extra` se dibuja a la derecha del selector (p. ej. el cambio Tabla / Imágenes del Inventario). */
export function Pager({ page, totalPages, onPage, pageSize, onSize, total, extra }) {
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
        {extra}
      </div>
    </div>
  );
}
