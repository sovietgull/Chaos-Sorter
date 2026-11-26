'use client';

// Vista de imágenes del inventario: una cuadrícula con SOLO las fotos de las cartas de la página
// actual (sin nombre, binder, copias, precio ni ningún otro dato visible; el alt lleva el nombre).
//
// No pide nada a Scryfall por su cuenta: reutiliza lib/cardImage, que primero usa el Scryfall ID
// para armar la URL directa del CDN (cero llamadas a la API) y solo si no lo tiene recurre a
// set+número o al nombre, pasando por el limitador (1 petición / 100 ms, pausa de 60 s ante 429)
// y por la caché en memoria y del navegador. Aquí se pide la versión NORMAL (≈672×936, la que
// ya resuelve lib/cardImage) en lugar de la small, para que el texto de la carta se lea al
// tamaño de la celda; sigue siendo lazy y solo la cara frontal. Si una imagen no existe o
// falla, queda el marco vacío con la misma proporción (sin reintentos en bucle).

import { useEffect, useState } from 'react';
import { getCardImages } from '@/lib/cardImage';

/** Una carta de la cuadrícula: marco de proporción fija con la imagen normal dentro. */
function CardCell({ card }) {
  const [rutas, setRutas] = useState(undefined); // undefined = resolviendo, null = sin imagen
  const [loaded, setLoaded] = useState(false); // la imagen terminó de cargar
  const [failed, setFailed] = useState(false); // la imagen dio error: se queda el marco vacío

  // Se resuelve una sola vez por carta (mientras la celda esté montada): si no hay imagen,
  // getCardImages la recuerda en caché y no se vuelve a consultar en este mismo montaje.
  useEffect(() => {
    let live = true;
    getCardImages(card).then((r) => {
      if (live) setRutas(r || null);
    });
    return () => { live = false; };
  }, [card.uid]);

  const url = failed || !rutas ? null : rutas.front;
  // El pulso dura mientras se resuelve la URL y mientras la imagen descarga (igual que CardPreview)
  const cargando = url !== null && !loaded;
  return (
    <div className={`card-cell${cargando ? ' cargando' : ''}`}>
      {url && (
        <img
          src={url}
          alt={card.name}
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={() => { setFailed(true); setLoaded(true); }}
        />
      )}
    </div>
  );
}

/** Cuadrícula de imágenes de las filas de la página actual (mismas filas que vería la tabla).
 *  Con `onPedir` / `puedePedir` añade, al pasar el cursor por la carta, el botón "Pedir" a su derecha
 *  (mismos criterios que en la tabla: el invitado puede pedir cualquier carta, el administrador solo
 *  las de otros). El botón vive fuera de `.card-cell`, así que la celda sigue sin ningún texto. */
export function CardGrid({ rows, onPedir, puedePedir }) {
  return (
    <div className="card-grid">
      {rows.map((c, i) => (
        <div className="card-slot" key={c.uid || i}>
          <CardCell card={c} />
          {puedePedir?.(c) && (
            <button type="button" className="card-pedir ghost small-btn" onClick={() => onPedir?.(c)}>
              Pedir
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
