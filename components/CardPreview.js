'use client';

// Vista previa de una carta (imagen o imágenes). La usan el tooltip de escritorio y la ventana de táctil.
import { useEffect, useState } from 'react';
import { getCardImages } from '@/lib/cardImage';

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
      {/* Se usa <img> a propósito (no next/image): son imágenes externas de Scryfall que no se deben re-procesar */}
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

/** Imagen(es) de una carta: carga con marco de proporción fija y muestra ambas caras si es de doble cara. */
export function CardPreview({ card, width, wrap, onUnavailable, onLayout }) {
  const [res, setRes] = useState(undefined);
  const [backGone, setBackGone] = useState(false); // el reverso dio error: se oculta

  // Se vuelve a consultar solo si cambia la carta (card.uid). onUnavailable cambia en cada render del padre y no debe repetir la consulta.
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
