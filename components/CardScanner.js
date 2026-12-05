'use client';

// Escáner de cartas con la cámara del dispositivo y OCR en el navegador.
//  - modo "multi": se capturan varias cartas; cada una se agrega sola a la lista.
//  - modo "single": se captura una carta y se confirma con el botón "Usar".
// El motor OCR (tesseract.js) se carga recién al abrir el escáner y se apaga al cerrarlo.
// La cámara también se libera al cerrar o al ocultar la pestaña. Nunca se pide permiso al cargar la página.
// Solo se usa desde el panel de administrador; el servidor vuelve a validar la sesión en /api/lookup?scan=1.

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { limpiarNombre, formatearLinea } from '@/lib/scanText';

// El visor tiene proporción 4:3 y el video se recorta con object-fit: cover.
// La guía y la banda del nombre se expresan en fracciones de ese cuadro visible;
// las mismas constantes se usan para dibujar la guía y para recortar la foto.
const VISOR_ASPECTO = 4 / 3;
const GUIA = {
  alto: 0.82,
  ancho: (0.82 / VISOR_ASPECTO) * (5 / 7), // proporción de carta 5:7
  izq: (1 - 0.82 / VISOR_ASPECTO * (5 / 7)) / 2,
  arr: (1 - 0.82) / 2,
};
const BANDA = { x: 0.09, y: 0.07, w: 0.82, h: 0.15 }; // zona del nombre dentro de la guía

const estiloGuia = {
  position: 'absolute',
  left: `${GUIA.izq * 100}%`,
  top: `${GUIA.arr * 100}%`,
  width: `${GUIA.ancho * 100}%`,
  height: `${GUIA.alto * 100}%`,
};
const estiloBanda = {
  position: 'absolute',
  left: `${BANDA.x * 100}%`,
  top: `${BANDA.y * 100}%`,
  width: `${BANDA.w * 100}%`,
  height: `${BANDA.h * 100}%`,
};

// Región del cuadro de video que corresponde a la banda del nombre.
// Tiene en cuenta el recorte de object-fit: cover para que coincida con lo que ve el usuario.
function regionCamara(vw, vh) {
  const visW = Math.min(vw, vh * VISOR_ASPECTO);
  const visH = Math.min(vh, vw / VISOR_ASPECTO);
  const offX = (vw - visW) / 2;
  const offY = (vh - visH) / 2;
  const bx = GUIA.izq + GUIA.ancho * BANDA.x;
  const by = GUIA.arr + GUIA.alto * BANDA.y;
  const bw = GUIA.ancho * BANDA.w;
  const bh = GUIA.alto * BANDA.h;
  return { x: offX + bx * visW, y: offY + by * visH, w: bw * visW, h: bh * visH };
}

// Recorta una región de la cámara o de una foto y la agranda para el OCR.
function recortar(origen, region) {
  const ancho = origen.videoWidth || origen.naturalWidth || origen.width || 0;
  const alto = origen.videoHeight || origen.naturalHeight || origen.height || 0;
  const r = {
    x: Math.max(0, region.x),
    y: Math.max(0, region.y),
    w: Math.min(region.w, ancho - region.x),
    h: Math.min(region.h, alto - region.y),
  };
  if (r.w < 8 || r.h < 8) return null;

  const escala = Math.min(2, Math.max(0.2, 1100 / r.w));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(r.w * escala));
  canvas.height = Math.max(1, Math.round(r.h * escala));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Un poco de gris y contraste ayuda con reflejos y fondos oscuros. Si el navegador
  // no soporta ctx.filter, simplemente se dibuja la imagen original.
  try { ctx.filter = 'grayscale(1) contrast(1.35)'; } catch {}
  ctx.drawImage(origen, r.x, r.y, r.w, r.h, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function mensajeCamara(e) {
  const nombre = e?.name || '';
  if (nombre === 'NotAllowedError' || nombre === 'SecurityError') {
    return 'Permiso de cámara denegado. Habilitalo en el navegador y volvé a intentar.';
  }
  if (nombre === 'NotFoundError' || nombre === 'OverconstrainedError') {
    return 'No se encontró una cámara en este dispositivo. Podés subir una foto.';
  }
  if (nombre === 'NotReadableError') return 'La cámara está siendo usada por otra aplicación.';
  return e?.message || 'No se pudo abrir la cámara.';
}

function mensajeError(e) {
  const texto = String(e?.message || e || '');
  if (/fetch|network|load|404|import|worker/i.test(texto)) {
    return 'No se pudo cargar el lector OCR. Revisá la conexión y reintentá.';
  }
  return texto || 'No se pudo leer la carta.';
}

export function CardScanner({ modo = 'multi', onCerrar, onListo }) {
  const [camaraLista, setCamaraLista] = useState(false);
  const [camaraIniciando, setCamaraIniciando] = useState(true);
  const [errorCamara, setErrorCamara] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [progreso, setProgreso] = useState('');
  const [mensaje, setMensaje] = useState(null);
  const [editando, setEditando] = useState(false);
  const [textoManual, setTextoManual] = useState('');
  const [encontrada, setEncontrada] = useState(null); // modo single
  const [escaneadas, setEscaneadas] = useState([]); // modo multi: { nombre, linea }
  const [ultimo, setUltimo] = useState('');

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const workerRef = useRef(null);
  const workerPromiseRef = useRef(null);
  const vivoRef = useRef(true);
  const camaraTokenRef = useRef(0);

  // ---------- Cámara ----------

  function detenerCamara() {
    camaraTokenRef.current++;
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) stream.getTracks().forEach((track) => track.stop());
    if (videoRef.current) videoRef.current.srcObject = null;
    if (vivoRef.current) setCamaraLista(false);
  }

  async function iniciarCamara() {
    detenerCamara();
    const token = camaraTokenRef.current;
    setErrorCamara('');
    setCamaraIniciando(true);

    try {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setErrorCamara('Este navegador no permite usar la cámara. Podés subir una foto.');
        return;
      }
      if (!window.isSecureContext) {
        setErrorCamara('La cámara necesita HTTPS o localhost. Si abriste la app por IP, usá https:// o subí una foto.');
        return;
      }

      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } },
        });
      } catch (e) {
        // Si el dispositivo no acepta la cámara trasera, se reintenta con la cámara por defecto.
        if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') throw e;
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
      }
      if (!vivoRef.current || token !== camaraTokenRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setCamaraLista(true);
    } catch (e) {
      if (!vivoRef.current || token !== camaraTokenRef.current) return;
      setErrorCamara(mensajeCamara(e));
    } finally {
      if (vivoRef.current && token === camaraTokenRef.current) setCamaraIniciando(false);
    }
  }

  // ---------- OCR ----------

  function actualizarProgreso(m) {
    if (!vivoRef.current || !m) return;
    if (m.status === 'loading tesseract core') setProgreso('Cargando motor OCR…');
    else if (m.status === 'loading language traineddata') setProgreso('Cargando idioma…');
    else if (m.status === 'initializing api') setProgreso('Iniciando OCR…');
    else if (m.status === 'recognizing text') {
      setProgreso(`Leyendo… ${Math.round((Number(m.progress) || 0) * 100)}%`);
    }
  }

  function crearWorker() {
    if (workerRef.current) return Promise.resolve(workerRef.current);
    if (workerPromiseRef.current) return workerPromiseRef.current;

    const promesa = import('tesseract.js')
      .then(({ createWorker }) =>
        createWorker('eng', 1, {
          workerPath: '/tesseract/worker.min.js',
          corePath: '/tesseract/core',
          langPath: '/tesseract/lang',
          logger: actualizarProgreso,
          errorHandler: (e) => {
            if (vivoRef.current) setMensaje({ tipo: 'bad', texto: mensajeError(e) });
          },
        })
      )
      .then((worker) => {
        if (!vivoRef.current) {
          worker.terminate().catch(() => {});
          return null;
        }
        workerRef.current = worker;
        return worker;
      })
      .finally(() => {
        workerPromiseRef.current = null;
      });

    workerPromiseRef.current = promesa;
    return promesa;
  }

  function terminarWorker() {
    const worker = workerRef.current;
    workerRef.current = null;
    if (worker) worker.terminate().catch(() => {});
  }

  // Busca el nombre corregido en Scryfall (a través de la API propia, solo administradores).
  async function buscar(texto) {
    const nombre = String(texto || '').trim();
    if (nombre.length < 3) {
      setTextoManual(nombre);
      setEditando(true);
      setMensaje({ tipo: 'warn', texto: 'Escribí al menos 3 letras del nombre.' });
      return false;
    }

    setOcupado(true);
    const r = await api('/api/lookup?scan=1&name=' + encodeURIComponent(nombre));
    if (!vivoRef.current) return false;
    setOcupado(false);

    if (!r.ok) {
      setTextoManual(nombre);
      setEditando(true);
      setMensaje({ tipo: 'warn', texto: r.data?.error || 'No se encontró la carta. Corregí el nombre.' });
      return false;
    }

    const carta = r.data;
    if (modo === 'single') {
      setEncontrada(carta);
      setEditando(false);
      setTextoManual('');
      setMensaje({ tipo: 'ok', texto: `Encontrada: ${carta.name} · ${carta.set} ${carta.number}` });
    } else {
      setEscaneadas((prev) => [...prev, { nombre: carta.name, linea: formatearLinea(carta) }]);
      setUltimo(carta.name);
      setEditando(false);
      setTextoManual('');
      setMensaje({ tipo: 'ok', texto: `Agregada: ${carta.name}` });
    }
    return true;
  }

  async function leer(origen, region) {
    setOcupado(true);
    setMensaje(null);
    setProgreso('');
    setEditando(false);
    try {
      const worker = await crearWorker();
      if (!worker) return;
      const canvas = recortar(origen, region);
      if (!canvas) throw new Error('No se pudo tomar la imagen.');

      const { data } = await worker.recognize(canvas);
      if (!vivoRef.current) return;

      const nombre = limpiarNombre(data?.text || '');
      if (!nombre) {
        setTextoManual('');
        setEditando(true);
        setMensaje({
          tipo: 'warn',
          texto: 'No se pudo leer el nombre. Acercá la carta, mejorá la luz o escribilo a mano.',
        });
        return;
      }
      await buscar(nombre);
    } catch (e) {
      if (!vivoRef.current) return;
      setTextoManual('');
      setEditando(true);
      setMensaje({ tipo: 'bad', texto: mensajeError(e) });
    } finally {
      if (vivoRef.current) {
        setOcupado(false);
        setProgreso('');
      }
    }
  }

  // ---------- Acciones ----------

  async function capturar() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || ocupado) return;
    await leer(video, regionCamara(video.videoWidth, video.videoHeight));
  }

  async function onArchivo(e) {
    const file = e.target.files?.[0];
    e.target.value = ''; // permite volver a elegir la misma foto
    if (!file) return;

    let fuente = null;
    let url = '';
    try {
      if (typeof createImageBitmap === 'function') {
        fuente = await createImageBitmap(file);
      } else {
        url = URL.createObjectURL(file);
        fuente = await new Promise((resolver, rechazar) => {
          const img = new Image();
          img.onload = () => resolver(img);
          img.onerror = () => rechazar(new Error('No se pudo abrir la imagen.'));
          img.src = url;
        });
      }
      const ancho = fuente.width || fuente.naturalWidth || 0;
      const alto = fuente.height || fuente.naturalHeight || 0;
      // Foto subida: se lee la mitad superior, donde está el nombre y con más tamaño.
      await leer(fuente, { x: 0, y: 0, w: ancho, h: alto * 0.5 });
    } catch {
      if (vivoRef.current) setMensaje({ tipo: 'bad', texto: 'No se pudo abrir la foto.' });
    } finally {
      if (fuente?.close) fuente.close();
      if (url) URL.revokeObjectURL(url);
    }
  }

  function quitarUltima() {
    const siguiente = escaneadas.slice(0, -1);
    setEscaneadas(siguiente);
    setUltimo(siguiente.length ? siguiente[siguiente.length - 1].nombre : '');
  }

  function usarEncontrada() {
    if (!encontrada) return;
    onListo(formatearLinea(encontrada));
  }

  function finalizar() {
    onListo(escaneadas.map((e) => e.linea));
  }

  function cerrar() {
    onCerrar();
  }

  // ---------- Ciclo de vida ----------

  useEffect(() => {
    vivoRef.current = true;
    iniciarCamara();

    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKey = (e) => { if (e.key === 'Escape') onCerrar(); };
    const onVisible = () => {
      if (!document.hidden) return;
      detenerCamara();
      if (vivoRef.current) {
        setErrorCamara('La cámara se detuvo al cambiar de pestaña. Pulsa "Activar cámara".');
      }
    };

    window.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      vivoRef.current = false;
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onVisible);
      document.body.style.overflow = overflow;
      detenerCamara();
      terminarWorker();
    };
    // Solo al montar/desmontar: el escáner vive mientras el modal está abierto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const titulo = modo === 'single' ? 'Escanear una carta' : 'Escanear varias cartas';
  const textoBotonListo = `Listo (${escaneadas.length})`;

  return (
    <div
      className="scan-overlay"
      onClick={(e) => { if (e.target === e.currentTarget) cerrar(); }}
    >
      <div className="scan-modal" role="dialog" aria-modal="true" aria-label="Escáner de cartas">
        <div className="scan-cabecera">
          <h3>{titulo}</h3>
          <button type="button" className="scan-cerrar" onClick={cerrar} aria-label="Cerrar">✕</button>
        </div>

        {modo === 'multi' && (
          <div className="scan-contador">
            <span><b>{escaneadas.length}</b> {escaneadas.length === 1 ? 'carta escaneada' : 'cartas escaneadas'}</span>
            <span>Última: <b>{ultimo || '—'}</b></span>
          </div>
        )}

        <div className="scan-video">
          <video ref={videoRef} playsInline muted autoPlay />
          <div className="scan-guia">
            <div className="scan-marco" style={estiloGuia}>
              <div className="scan-banda" style={estiloBanda} />
              <span className="scan-guia-texto">Poné el nombre en la franja amarilla</span>
            </div>
          </div>

          {ocupado && (
            <div className="scan-velo">
              <span className="scan-ocupado">{progreso || 'Leyendo carta…'}</span>
            </div>
          )}

          {!camaraLista && !ocupado && (
            <div className="scan-velo">
              <div className="scan-sin-camara">
                <p>{errorCamara || (camaraIniciando ? 'Pidiendo permiso de cámara…' : 'Cámara detenida.')}</p>
                {!camaraIniciando && (
                  <button type="button" onClick={iniciarCamara}>Activar cámara</button>
                )}
              </div>
            </div>
          )}
        </div>

        {mensaje && <div className={`msg ${mensaje.tipo} scan-mensaje`}>{mensaje.texto}</div>}

        {editando && (
          <div className="scan-manual">
            <label className="small" htmlFor="scan-nombre">
              Corregí el nombre que leyó el escáner:
            </label>
            <div className="row">
              <input
                id="scan-nombre"
                value={textoManual}
                onChange={(e) => setTextoManual(e.target.value)}
                placeholder="Cyclonic Rift"
                autoComplete="off"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); buscar(textoManual); }
                }}
              />
              <button
                type="button"
                onClick={() => buscar(textoManual)}
                disabled={ocupado || textoManual.trim().length < 3}
              >
                Buscar
              </button>
              <button type="button" className="ghost" onClick={capturar} disabled={!camaraLista || ocupado}>
                Reintentar
              </button>
            </div>
          </div>
        )}

        {modo === 'single' && encontrada && (
          <div className="scan-resultado">
            {encontrada.img ? (
              <img src={encontrada.img} alt="" />
            ) : (
              <span className="scan-resultado-vacio" aria-hidden="true" />
            )}
            <div className="scan-resultado-info">
              <b>{encontrada.name}</b>
              <span>{encontrada.set}{encontrada.setName ? ` · ${encontrada.setName}` : ''} · N° {encontrada.number}</span>
            </div>
            <button type="button" onClick={usarEncontrada}>Usar esta carta</button>
          </div>
        )}

        <div className="scan-acciones">
          <button type="button" onClick={capturar} disabled={!camaraLista || ocupado}>
            Capturar
          </button>
          {modo === 'multi' && (
            <button type="button" className="ghost" onClick={quitarUltima} disabled={ocupado || !escaneadas.length}>
              Quitar última
            </button>
          )}
          <label className={ocupado ? 'scan-archivo deshabilitado' : 'scan-archivo'}>
            Subir foto
            <input type="file" accept="image/*" onChange={onArchivo} disabled={ocupado} hidden />
          </label>
          <button
            type="button"
            className="ghost"
            onClick={() => { setTextoManual(''); setEditando(true); }}
            disabled={ocupado}
          >
            Escribir nombre
          </button>
          {modo === 'multi' && (
            <button type="button" onClick={finalizar} disabled={ocupado || !escaneadas.length}>
              {textoBotonListo}
            </button>
          )}
        </div>

        <div className="scan-pie small">
          La cámara solo se usa mientras este cuadro está abierto. Si no hay cámara, subí una foto o escribí el nombre.
        </div>
      </div>
    </div>
  );
}
