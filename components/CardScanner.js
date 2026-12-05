'use client';

// Escáner de cartas con la cámara del dispositivo y OCR en el navegador.
//  - modo "multi": escanea varias cartas seguidas y las agrega solo.
//  - modo "single": escanea una carta y completa la caja de Agregar.
//
// El escaneo es AUTOMÁTICO y de una sola lectura por carta:
//  1. mira la banda del nombre y espera a que la imagen esté quieta;
//  2. compara una firma chica del cuadro para no hacer OCR si nada cambió;
//  3. hace OCR una vez y, si la carta se movió durante la lectura, descarta el resultado;
//  4. agrega la carta y no la vuelve a agregar mientras siga siendo la misma enfrente.
// Cuando la carta desaparece, se libera para poder escanear otra (incluso la misma).
//
// En modo "multi" cada carta confirmada se envía al cuadro de Importar al instante:
// no hay que pulsar "Listo". En modo "single" se completa la caja de Agregar sola.
//
// El motor OCR (tesseract.js) se precarga al abrir el escáner y se apaga al cerrarlo.
// La cámara también se libera al cerrar o al ocultar la pestaña.
// Solo se usa desde el panel de administrador; el servidor vuelve a validar la
// sesión en /api/lookup?scan=1.

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { limpiarNombre, formatearLinea } from '@/lib/scanText';
import { esperarCatalogo, reconocerSimbolo } from '@/lib/setSymbols';

// El visor tiene proporción 4:3 y el video se recorta con object-fit: cover.
// La guía y la banda del nombre se expresan en fracciones de ese cuadro visible;
// las mismas constantes se usan para dibujar la guía y para recortar la lectura.
const VISOR_ASPECTO = 4 / 3;
const GUIA = {
  alto: 0.90,
  ancho: (0.90 / VISOR_ASPECTO) * (5 / 7), // proporción de carta 5:7
  izq: (1 - 0.90 / VISOR_ASPECTO * (5 / 7)) / 2,
  arr: (1 - 0.90) / 2,
};
// Franja amarilla: el lugar ideal del nombre dentro de la carta.
const BANDA_NOMBRE = { x: 0.06, y: 0.045, w: 0.88, h: 0.11 };
// Franja celeste: zona aproximada del código de colección. Es solo una guía:
// el escáner busca la línea real más arriba o más abajo si la carta no llena
// el recuadro (ver detectarZonasCodigo).
const BANDA_CODIGO = { x: 0.06, y: 0.90, w: 0.88, h: 0.08 };
// Zonas que se leen. La del nombre es amplia para tolerar cartas corridas;
// la del código es el respaldo cuando la detección no encuentra la línea.
const RECORTE_NOMBRE = { x: 0.03, y: 0.025, w: 0.94, h: 0.15 };
const RECORTE_CODIGO = { x: 0.03, y: 0.84, w: 0.94, h: 0.16 };
const RECORTE_GUIA = { x: 0, y: 0, w: 1, h: 1 };
// Parte del recuadro donde se busca la línea de colección (abajo, casi todo
// el ancho de la carta). Se analiza a 480 px de ancho: es rápido y suficiente.
const ZONA_CODIGO = { x: 0.02, y: 0.28, w: 0.96, h: 0.72 };
const DETECCION_ANCHO = 480;

const estiloGuia = {
  position: 'absolute',
  left: `${GUIA.izq * 100}%`,
  top: `${GUIA.arr * 100}%`,
  width: `${GUIA.ancho * 100}%`,
  height: `${GUIA.alto * 100}%`,
};
const estiloBandaNombre = {
  position: 'absolute',
  left: `${BANDA_NOMBRE.x * 100}%`,
  top: `${BANDA_NOMBRE.y * 100}%`,
  width: `${BANDA_NOMBRE.w * 100}%`,
  height: `${BANDA_NOMBRE.h * 100}%`,
};
const estiloBandaCodigo = {
  position: 'absolute',
  left: `${BANDA_CODIGO.x * 100}%`,
  top: `${BANDA_CODIGO.y * 100}%`,
  width: `${BANDA_CODIGO.w * 100}%`,
  height: `${BANDA_CODIGO.h * 100}%`,
};

const ESPERA_ENTRE_LECTURAS = 300; // pausa después de cada OCR
const ESPERA_SIN_CAMBIOS = 250; // pausa cuando la imagen no cambió (sin OCR)
const ESPERA_MOVIMIENTO = 160; // pausa mientras la imagen se está moviendo
const FORZAR_OCR_MS = 3000; // aunque no cambie la imagen, reintenta cada 3 s
const PAUSA_TRAS_AGREGAR = 700; // deja cambiar de carta antes de volver a leer
const DIFERENCIA_FIRMA = 12; // cuánto tiene que cambiar la imagen para volver a leer
const MOVIMIENTO_FIRMA = 10; // cambio entre dos miradas seguidas = se está moviendo
const MOVIMIENTO_OCR = 30; // cambio muy grande durante el OCR para descartar la lectura
const FALLOS_PARA_LIBERAR = 3; // lecturas seguidas sin carta para permitir la misma de nuevo
const FIRMA_ANCHO = 24;
const FIRMA_ALTO = 32;

// Región del cuadro de video que corresponde a un recorte de la carta.
// Tiene en cuenta el recorte de object-fit: cover para que coincida con lo que ve el usuario.
function regionCamara(vw, vh, recorte = RECORTE_NOMBRE) {
  const visW = Math.min(vw, vh * VISOR_ASPECTO);
  const visH = Math.min(vh, vw / VISOR_ASPECTO);
  const offX = (vw - visW) / 2;
  const offY = (vh - visH) / 2;
  const bx = GUIA.izq + GUIA.ancho * recorte.x;
  const by = GUIA.arr + GUIA.alto * recorte.y;
  const bw = GUIA.ancho * recorte.w;
  const bh = GUIA.alto * recorte.h;
  return { x: offX + bx * visW, y: offY + by * visH, w: bw * visW, h: bh * visH };
}

// Toda la carta: se usa para detectar cambios y movimientos, no para leer.
function regionGuia(vw, vh) {
  return regionCamara(vw, vh, RECORTE_GUIA);
}

function medidas(origen) {
  const ancho = origen.videoWidth || origen.naturalWidth || origen.width || 0;
  const alto = origen.videoHeight || origen.naturalHeight || origen.height || 0;
  return { ancho, alto };
}

// Recorta una región de la cámara o de una foto y la agranda para el OCR.
function recortar(origen, region, anchoObjetivo = 750, filtro = 'grayscale(1) contrast(1.35)') {
  const { ancho, alto } = medidas(origen);
  const r = {
    x: Math.max(0, region.x),
    y: Math.max(0, region.y),
    w: Math.min(region.w, ancho - region.x),
    h: Math.min(region.h, alto - region.y),
  };
  if (r.w < 8 || r.h < 8) return null;

  // Suficiente resolución para el nombre o el código sin inflar el trabajo del OCR.
  const escala = Math.min(3, Math.max(1, anchoObjetivo / r.w));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(r.w * escala));
  canvas.height = Math.max(1, Math.round(r.h * escala));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Un poco de gris y contraste ayuda con reflejos y fondos oscuros. Si el navegador
  // no soporta ctx.filter, simplemente se dibuja la imagen original.
  try { ctx.filter = filtro; } catch {}
  ctx.drawImage(origen, r.x, r.y, r.w, r.h, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function grisDeDatos(data, total) {
  const gris = new Uint8Array(total);
  const hist = new Uint32Array(256);
  for (let i = 0, j = 0; i < data.length; i += 4, j++) {
    const v = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) | 0;
    gris[j] = v;
    hist[v]++;
  }
  return { gris, hist };
}

/** Umbral de Otsu: el que mejor separa tinta y fondo. */
function umbralOtsu(hist, total) {
  let suma = 0;
  for (let t = 0; t < 256; t++) suma += t * hist[t];
  let sumaFondo = 0;
  let pesoFondo = 0;
  let maxima = 0;
  let umbral = 128;
  for (let t = 0; t < 256; t++) {
    pesoFondo += hist[t];
    if (!pesoFondo) continue;
    const pesoFrente = total - pesoFondo;
    if (!pesoFrente) break;
    sumaFondo += t * hist[t];
    const mediaFondo = sumaFondo / pesoFondo;
    const mediaFrente = (suma - sumaFondo) / pesoFrente;
    const varianza = pesoFondo * pesoFrente * (mediaFondo - mediaFrente) ** 2;
    if (varianza > maxima) { maxima = varianza; umbral = t; }
  }
  return umbral;
}

/**
 * Prepara el recorte del código para Tesseract: lo deja como tinta negra
 * sobre fondo blanco y con un margen. La línea de colección suele ser texto
 * claro sobre el borde negro; si la carta es de borde claro, se detecta el
 * fondo y se invierte al revés. Este paso es el que más ayuda al OCR.
 */
function prepararCodigo(origen, region) {
  const base = recortar(origen, region, 1400, 'grayscale(1)');
  if (!base) return null;
  const ctx = base.getContext('2d', { willReadFrequently: true });
  if (!ctx) return base;

  let imagen;
  try { imagen = ctx.getImageData(0, 0, base.width, base.height); } catch { return base; }
  const { data } = imagen;
  const total = base.width * base.height;
  const { gris, hist } = grisDeDatos(data, total);
  if (!total) return base;

  let sumaGris = 0;
  for (let i = 0; i < total; i++) sumaGris += gris[i];
  const fondoOscuro = sumaGris / total < 120;
  const otsu = umbralOtsu(hist, total);

  // Con texto claro, el corte se sesga hacia el color del texto para no
  // cerrar los contornos de letras gruesas (la "B" del número, por ejemplo).
  let corte = otsu;
  if (fondoOscuro) {
    let sumaClaro = 0;
    let cuentaClaro = 0;
    for (let i = 0; i < total; i++) {
      if (gris[i] > otsu) { sumaClaro += gris[i]; cuentaClaro++; }
    }
    const mediaClaro = cuentaClaro ? sumaClaro / cuentaClaro : otsu;
    corte = otsu + 0.3 * (mediaClaro - otsu);
  }

  for (let i = 0, j = 0; i < data.length; i += 4, j++) {
    const tinta = fondoOscuro ? gris[j] > corte : gris[j] < corte;
    const v = tinta ? 0 : 255;
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }

  // Margen blanco: Tesseract lee mal los glifos que tocan el borde.
  const pad = Math.max(8, Math.round(base.height * 0.18));
  const salida = document.createElement('canvas');
  salida.width = base.width + pad * 2;
  salida.height = base.height + pad * 2;
  const ctxSalida = salida.getContext('2d');
  if (!ctxSalida) return base;
  ctxSalida.fillStyle = '#fff';
  ctxSalida.fillRect(0, 0, salida.width, salida.height);
  ctxSalida.putImageData(imagen, pad, pad);
  return salida;
}

function solapan(a, b, umbral = 0.6) {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  if (x1 <= x0 || y1 <= y0) return false;
  const interseccion = (x1 - x0) * (y1 - y0);
  const menor = Math.min(a.w * a.h, b.w * b.h);
  return menor > 0 && interseccion / menor >= umbral;
}

/**
 * Busca la línea de colección dentro de la parte baja del recuadro. La carta
 * puede no llenar la guía: en lugar de asumir una posición fija, se buscan
 * filas de texto claro sobre el borde oscuro y se devuelven hasta dos zonas
 * (la más prometedora primero). Cada zona incluye los renglones vecinos,
 * porque en cartas modernas el número va encima del set.
 */
function detectarZonasCodigo(video) {
  const vw = video.videoWidth || 0;
  const vh = video.videoHeight || 0;
  if (!vw || !vh) return [];
  const zona = regionCamara(vw, vh, ZONA_CODIGO);
  if (zona.w < 24 || zona.h < 24) return [];

  const escala = Math.min(2, Math.max(1, DETECCION_ANCHO / zona.w));
  const w = Math.max(1, Math.round(zona.w * escala));
  const h = Math.max(1, Math.round(zona.h * escala));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  try { ctx.drawImage(video, zona.x, zona.y, zona.w, zona.h, 0, 0, w, h); } catch { return []; }

  let datos;
  try { datos = ctx.getImageData(0, 0, w, h).data; } catch { return []; }

  const filas = [];
  for (let y = 0; y < h; y++) {
    let oscuros = 0;
    let brillantes = 0;
    let minX = w;
    let maxX = -1;
    const base = y * w;
    for (let x = 0; x < w; x++) {
      const i = (base + x) * 4;
      const v = datos[i] * 0.299 + datos[i + 1] * 0.587 + datos[i + 2] * 0.114;
      if (v <= 70) oscuros++;
      else if (v >= 160) {
        brillantes++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    filas.push({ y, oscuros, brillantes, minX, maxX });
  }

  // Agrupa filas consecutivas que parecen texto claro sobre fondo oscuro.
  const bandas = [];
  let actual = null;
  for (const f of filas) {
    const ok =
      f.oscuros / w >= 0.30 &&
      f.brillantes / w >= 0.010 &&
      f.brillantes / w <= 0.42;
    if (ok) {
      if (!actual) actual = { y0: f.y, y1: f.y, brillantes: 0, minX: w, maxX: 0 };
      actual.y1 = f.y;
      actual.brillantes += f.brillantes;
      if (f.minX < actual.minX) actual.minX = f.minX;
      if (f.maxX > actual.maxX) actual.maxX = f.maxX;
    } else if (actual) {
      bandas.push(actual);
      actual = null;
    }
  }
  if (actual) bandas.push(actual);

  const candidatas = [];
  for (const b of bandas) {
    const alto = b.y1 - b.y0 + 1;
    if (alto < 2 || alto > h * 0.12) continue;
    const anchoTexto = b.maxX - b.minX + 1;
    if (anchoTexto < w * 0.03 || anchoTexto > w * 0.78) continue;
    const densidad = b.brillantes / Math.max(1, alto * anchoTexto);
    if (densidad < 0.015) continue;
    // Abajo y con texto alineado a la izquierda suma; el ruido del arte
    // queda por encima y con menos densidad.
    const score =
      (b.y1 / h) * 30 +
      Math.min(1, anchoTexto / (w * 0.30)) * 25 +
      Math.min(1, b.brillantes / 60) * 15;
    candidatas.push({ ...b, alto, anchoTexto, score });
  }
  candidatas.sort((a, b) => b.score - a.score);
  if (!candidatas.length) return [];

  const zonas = [];
  for (const b of candidatas) {
    if (zonas.length >= 2) break;
    const alto = b.alto;
    // Renglón de arriba y de abajo: número + set en dos líneas.
    const ry0 = Math.max(0, b.y0 - alto * 2.6 - 2);
    const ry1 = Math.min(h, b.y1 + alto * 2.6 + 2);
    const rx0 = Math.max(0, b.minX - w * 0.02);
    // Se abre a la derecha para incluir la línea del set aunque el número
    // esté solo en el primer renglón.
    const rx1 = Math.min(w, Math.max(b.maxX + w * 0.05, w * 0.58));
    const fila = {
      region: {
        x: zona.x + (rx0 / w) * zona.w,
        y: zona.y + (ry0 / h) * zona.h,
        w: ((rx1 - rx0) / w) * zona.w,
        h: ((ry1 - ry0) / h) * zona.h,
      },
      guia: {
        x: ZONA_CODIGO.x + (rx0 / w) * ZONA_CODIGO.w,
        y: ZONA_CODIGO.y + (ry0 / h) * ZONA_CODIGO.h,
        w: ((rx1 - rx0) / w) * ZONA_CODIGO.w,
        h: ((ry1 - ry0) / h) * ZONA_CODIGO.h,
      },
    };
    if (zonas.some((z) => solapan(fila.region, z.region, 0.55))) continue;
    zonas.push(fila);
  }
  return zonas;
}

// Firma chica de la banda del nombre: sirve para saber si la imagen cambió sin hacer OCR.
function firmaBanda(origen, region) {
  const { ancho, alto } = medidas(origen);
  const x = Math.max(0, region.x);
  const y = Math.max(0, region.y);
  const w = Math.min(region.w, ancho - x);
  const h = Math.min(region.h, alto - y);
  if (w < 8 || h < 8) return null;

  const canvas = document.createElement('canvas');
  canvas.width = FIRMA_ANCHO;
  canvas.height = FIRMA_ALTO;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(origen, x, y, w, h, 0, 0, FIRMA_ANCHO, FIRMA_ALTO);
  const datos = ctx.getImageData(0, 0, FIRMA_ANCHO, FIRMA_ALTO).data;
  const firma = new Array(FIRMA_ANCHO * FIRMA_ALTO);
  for (let i = 0, j = 0; i < datos.length; i += 4, j++) {
    firma[j] = (datos[i] * 0.299 + datos[i + 1] * 0.587 + datos[i + 2] * 0.114) | 0;
  }
  return firma;
}

function diferenciaFirma(a, b) {
  if (!a || !b || a.length !== b.length) return 255;
  let suma = 0;
  for (let i = 0; i < a.length; i++) suma += Math.abs(a[i] - b[i]);
  return suma / a.length;
}

function mensajeCamara(e) {
  const nombre = e?.name || '';
  if (nombre === 'NotAllowedError' || nombre === 'SecurityError') {
    return 'Permiso de cámara denegado. Habilítalo en el navegador y vuelve a intentar.';
  }
  if (nombre === 'NotFoundError' || nombre === 'OverconstrainedError') {
    return 'No se encontró una cámara en este dispositivo. Puedes subir una foto.';
  }
  if (nombre === 'NotReadableError') return 'La cámara está siendo usada por otra aplicación.';
  return e?.message || 'No se pudo abrir la cámara.';
}

function mensajeError(e) {
  const texto = String(e?.message || e || '');
  if (/fetch|network|load|404|import|worker/i.test(texto)) {
    return 'No se pudo cargar el lector OCR. Revisa la conexión y reintenta.';
  }
  return texto || 'No se pudo leer la carta.';
}

function claveDe(carta) {
  return `${carta.name}|${carta.set}|${carta.number}`.toLowerCase();
}

/** Parecido entre dos nombres (0 a 1), sin acentos ni puntuación. */
function similitudNombre(a, b) {
  const limpiar = (s) => String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
  const x = limpiar(a);
  const y = limpiar(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const m = x.length;
  const n = y.length;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const fila = [i];
    for (let j = 1; j <= n; j++) {
      const costo = x[i - 1] === y[j - 1] ? 0 : 1;
      fila[j] = Math.min(prev[j] + 1, fila[j - 1] + 1, prev[j - 1] + costo);
    }
    prev = fila;
  }
  return 1 - prev[n] / Math.max(m, n);
}

/**
 * Número que vale la pena cruzar con el nombre. Un "7/7" de fuerza/resistencia
 * o un número suelto de una línea de reglas no debe convertirse en impresión.
 */
function numeroParaNombre(parsed) {
  if (!parsed) return '';
  const base = String(parsed.number || '');
  const digitos = base.replace(/\D/g, '').length;
  if (parsed.total && Number(parsed.total) >= 30) return base;
  if (parsed.set) return base;
  if (digitos >= 3) return base;
  const alternativo = (parsed.numbers || []).find((n) => String(n).replace(/\D/g, '').length >= 3);
  return alternativo || '';
}

export function CardScanner({ modo = 'multi', onCerrar, onListo, onDetectar, onLineas }) {
  const [camaraLista, setCamaraLista] = useState(false);
  const [camaraIniciando, setCamaraIniciando] = useState(true);
  const [errorCamara, setErrorCamara] = useState('');
  const [errorOcr, setErrorOcr] = useState(false);
  const [ocupado, setOcupado] = useState(false); // operación manual (foto o búsqueda)
  const [autoLeyendo, setAutoLeyendo] = useState(false);
  const [progreso, setProgreso] = useState('');
  const [estadoAuto, setEstadoAuto] = useState('Acerca una carta a la franja.');
  const [mensaje, setMensaje] = useState(null);
  const [editando, setEditando] = useState(false);
  const [textoManual, setTextoManual] = useState('');
  const [encontrada, setEncontrada] = useState(null); // modo single
  const [escaneadas, setEscaneadas] = useState([]); // modo multi: { nombre, linea }
  const [ultimo, setUltimo] = useState('');
  const [zonaCodigo, setZonaCodigo] = useState(null); // recuadro verde sobre la línea detectada

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const workerRef = useRef(null);
  const workerPromiseRef = useRef(null);
  const vivoRef = useRef(true);
  const camaraTokenRef = useRef(0);

  // Bucle de escaneo automático
  const bucleRef = useRef(null);
  const bucleTimerRef = useRef(null);
  const bucleActivoRef = useRef(false);
  const procesandoRef = useRef(false);
  const pausaManualRef = useRef(false);
  const pausaHastaRef = useRef(0);
  const firmaRef = useRef(null); // firma del último cuadro leído con OCR
  const firmaTickRef = useRef(null); // firma del último vistazo (para detectar movimiento)
  const ultimoOcrRef = useRef(0);
  const ultimaClaveRef = useRef('');
  const fallosRef = useRef(0);
  const zonaCodigoRef = useRef(null);

  // Cada vez que cambia la lista del modo múltiple, se envía al cuadro de Importar.
  useEffect(() => {
    if (modo !== 'multi' || !onLineas) return;
    onLineas(escaneadas.map((e) => e.linea));
  }, [escaneadas, modo, onLineas]);

  // ---------- Cámara ----------

  function detenerBucle() {
    bucleActivoRef.current = false;
    clearTimeout(bucleTimerRef.current);
    bucleTimerRef.current = null;
  }

  function programarBucle(ms) {
    if (!vivoRef.current || !bucleActivoRef.current) return;
    clearTimeout(bucleTimerRef.current);
    bucleTimerRef.current = setTimeout(() => bucleRef.current?.(), ms);
  }

  function iniciarBucle() {
    if (!vivoRef.current) return;
    firmaRef.current = null;
    firmaTickRef.current = null;
    ultimoOcrRef.current = 0;
    pausaHastaRef.current = 0;
    fallosRef.current = 0;
    bucleActivoRef.current = true;
    programarBucle(350);
  }

  function detenerCamara() {
    detenerBucle();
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
    setErrorOcr(false);
    setCamaraIniciando(true);

    try {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setErrorCamara('Este navegador no permite usar la cámara. Puedes subir una foto.');
        return;
      }
      if (!window.isSecureContext) {
        setErrorCamara('La cámara necesita HTTPS o localhost. Si abriste la app por IP, usa https:// o sube una foto.');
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
      iniciarBucle();
    } catch (e) {
      if (!vivoRef.current || token !== camaraTokenRef.current) return;
      setErrorCamara(mensajeCamara(e));
      setEstadoAuto('Cámara no disponible.');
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
      // Un bloque de texto: el nombre puede ocupar una o dos líneas sin problema.
      .then(async (worker) => {
        try { await worker.setParameters({ tessedit_pageseg_mode: '6' }); } catch {}
        return worker;
      })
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

  async function consultarCarta({ name = '', set = '', number = '', code = '', setFiltro = '' } = {}) {
    const params = new URLSearchParams({ scan: '1' });
    if (name) params.set('name', name);
    if (set) params.set('set', set);
    if (number) params.set('number', number);
    if (code) params.set('code', code);
    if (setFiltro) params.set('setFiltro', setFiltro);
    try {
      const r = await api('/api/lookup?' + params.toString());
      if (!r.ok) return { error: r.data?.error || 'No se encontró la carta.', parsed: r.data?.parsed };
      return { carta: r.data };
    } catch {
      return { error: 'No se pudo consultar el catálogo. Revisa la conexión.' };
    }
  }

  // Comprueba si la carta se movió mucho durante una lectura.
  function seMovio(video, region, firmaAntes) {
    let despues = null;
    try { despues = firmaBanda(video, region); } catch {}
    return !!(firmaAntes && despues && diferenciaFirma(firmaAntes, despues) >= MOVIMIENTO_OCR);
  }

  // Agrega o muestra una carta ya confirmada (la usan el escaneo, la foto y el modo manual).
  function aplicarCarta(carta, source) {
    if (!carta?.name) return;
    const clave = claveDe(carta);
    ultimaClaveRef.current = clave;
    fallosRef.current = 0;
    setMensaje(null);
    const como = source === 'code' ? ' por código' : source === 'symbol' ? ' por símbolo' : source === 'name+number' ? ' por nombre y número' : source === 'name' ? ' por nombre' : '';
    if (modo === 'single') {
      setEncontrada(carta);
      // La caja de "Agregar carta" se completa sola; el usuario solo elige el binder.
      if (onDetectar) onDetectar(formatearLinea(carta));
      setMensaje({ tipo: 'ok', texto: `Encontrada: ${carta.name} · ${carta.set} ${carta.number}` });
      setEstadoAuto(`Carta detectada${como}. Ya se completó la caja de Agregar. Pulsa "Usar esta carta" para cerrar.`);
    } else {
      setEscaneadas((prev) => [...prev, { nombre: carta.name, linea: formatearLinea(carta) }]);
      setUltimo(carta.name);
      setMensaje({ tipo: 'ok', texto: `Agregada: ${carta.name}` });
      setEstadoAuto(`Agregada${como}. Cambia la carta para escanear la siguiente.`);
    }
    pausaHastaRef.current = Date.now() + PAUSA_TRAS_AGREGAR;
  }

  // Lee el código inferior probando primero la línea detectada y, si no
  // alcanza, el recorte fijo de respaldo. Para en la primera carta que
  // resuelve, así una lectura buena no paga las demás.
  async function leerCodigoAuto(video, worker, regionGuia, firmaAntes) {
    const zonas = detectarZonasCodigo(video);
    const guia = zonas[0]?.guia || null;
    const previa = zonaCodigoRef.current;
    const cambioZona = guia
      ? !previa || guia.x !== previa.x || guia.y !== previa.y || guia.w !== previa.w || guia.h !== previa.h
      : !!previa;
    if (cambioZona) {
      zonaCodigoRef.current = guia;
      setZonaCodigo(guia);
    }

    const candidatas = zonas.map((z) => z.region);
    candidatas.push(regionCamara(video.videoWidth, video.videoHeight, RECORTE_CODIGO));

    let parsed = null;
    let textoCodigo = '';
    let intentos = 0;
    let cartaMedia = null;
    let parsedMedia = null;
    const vistos = new Set();
    for (const region of candidatas) {
      if (!vivoRef.current) return { cancelado: true };
      if (pausaManualRef.current) return { cancelado: true };
      intentos++;
      setEstadoAuto(intentos === 1 ? 'Leyendo código…' : 'Reintentando código…');
      let texto = '';
      try {
        const canvas = prepararCodigo(video, region);
        if (canvas) {
          const { data } = await worker.recognize(canvas);
          texto = data?.text || '';
        }
      } catch {
        texto = '';
      }

      if (!vivoRef.current) return { cancelado: true };
      if (pausaManualRef.current) return { cancelado: true };
      if (seMovio(video, regionGuia, firmaAntes)) {
        setAutoLeyendo(false);
        setProgreso('');
        return { movido: true };
      }

      if (!/\d/.test(texto)) continue;
      if (!textoCodigo) textoCodigo = texto;
      // Dos recortes pueden dar el mismo texto: se consulta una sola vez.
      const claveTexto = texto.replace(/\s+/g, ' ').trim();
      if (vistos.has(claveTexto)) continue;
      vistos.add(claveTexto);
      setProgreso('');
      setEstadoAuto('Buscando por código…');
      const res = await consultarCarta({ code: texto.slice(0, 400) });
      if (!vivoRef.current || pausaManualRef.current) return { cancelado: true };
      // En una respuesta exitosa el parsed viaja dentro de la carta.
      const parsedLeido = res.carta?.parsed || res.parsed || null;
      parsed = parsedLeido || parsed;
      if (res.carta) {
        // Una lectura exacta (set + número + idioma) gana enseguida. Una
        // lectura media se guarda y se sigue probando: puede ser ruido del
        // arte y el recorte siguiente (o el de respaldo) leer la línea real.
        if (res.carta.confianza === 'alta') {
          setAutoLeyendo(false);
          setProgreso('');
          return { carta: res.carta, source: 'code', confianza: 'alta', parsed };
        }
        if (!cartaMedia) {
          cartaMedia = res.carta;
          parsedMedia = parsedLeido || parsed;
        }
      }
    }

    if (cartaMedia) {
      return { carta: cartaMedia, source: 'code', confianza: 'media', parsed: parsedMedia || parsed };
    }
    return { parsed, codigo: textoCodigo };
  }

  // Lee un cuadro y devuelve { carta, source }, { fallo }, { movido } o { fatal }.
  // Primero prueba el código inferior; si no alcanza, lee el nombre.
  // No agrega nada: el bucle decide después de comprobar que la carta no se movió.
  async function procesarAuto(video, regionGuia, firmaAntes) {
    setAutoLeyendo(true);
    setEstadoAuto('Leyendo código…');

    let worker;
    try {
      worker = await crearWorker();
    } catch (e) {
      if (!vivoRef.current) return {};
      setAutoLeyendo(false);
      setErrorOcr(true);
      setMensaje({ tipo: 'bad', texto: mensajeError(e) });
      setEstadoAuto('No se pudo iniciar el OCR.');
      detenerBucle();
      return { fatal: true };
    }
    if (!vivoRef.current) return {};
    if (!worker) {
      setAutoLeyendo(false);
      return {};
    }

    // 1) Código de colección de la parte inferior: no depende del idioma ni
    //    del nombre. Se busca la línea real dentro del recuadro, así la carta
    //    puede estar más arriba o más abajo que la franja celeste.
    const porCodigo = await leerCodigoAuto(video, worker, regionGuia, firmaAntes);
    if (porCodigo.cancelado) {
      setAutoLeyendo(false);
      setProgreso('');
      return {};
    }
    if (porCodigo.movido) return { movido: true };
    // Con set exacto y número exacto no hace falta leer el nombre: es la vía
    // rápida de las cartas modernas. Si la confianza es media, se contrasta
    // con el nombre antes de agregar nada.
    if (porCodigo.carta && porCodigo.confianza === 'alta') return porCodigo;

    const cartaCodigo = porCodigo.carta || null;
    const parsed = porCodigo.parsed || null;
    const textoCodigo = porCodigo.codigo || '';

    // 2) Nombre + número: la vía principal para cartas viejas que no imprimen
    //    el set. El servidor cruza el nombre corregido con el número leído.
    setAutoLeyendo(true);
    setEstadoAuto('Leyendo nombre…');
    let textoNombre = '';
    try {
      const regionNombre = regionCamara(video.videoWidth, video.videoHeight, RECORTE_NOMBRE);
      const canvas = recortar(video, regionNombre, 750);
      if (canvas) {
        const { data } = await worker.recognize(canvas);
        textoNombre = data?.text || '';
      }
    } catch {
      textoNombre = '';
    }

    if (!vivoRef.current) return {};
    setAutoLeyendo(false);
    setProgreso('');
    if (pausaManualRef.current) return {};
    if (seMovio(video, regionGuia, firmaAntes)) return { movido: true };

    const nombre = limpiarNombre(textoNombre);
    const letrasNombre = nombre ? (nombre.match(/[A-Za-z]/g) || []).length : 0;
    const nombreUtil = letrasNombre >= 6;

    // Código dudoso: solo se acepta si el nombre se leyó y coincide. Si el
    // nombre es ilegible, no se agrega a ciegas: se intenta nombre + número y,
    // si tampoco alcanza, se descarta la lectura (mejor reintentar que sumar
    // una carta equivocada por un reflejo).
    if (cartaCodigo && nombreUtil && similitudNombre(nombre, cartaCodigo.name) >= 0.55) {
      return { carta: cartaCodigo, source: 'code', confianza: porCodigo.confianza };
    }

    // Sin un nombre mínimamente legible no se arriesga una búsqueda difusa.
    if (nombreUtil && nombre.length >= 3) {
      setEstadoAuto('Buscando por nombre…');
      const numero = numeroParaNombre(parsed);
      const res = await consultarCarta({ name: nombre, number: numero, setFiltro: parsed?.set || '' });
      if (!vivoRef.current || pausaManualRef.current) return {};
      if (res.carta) return { carta: res.carta, source: res.carta.source || 'name' };
    }

    if (cartaCodigo) {
      return {
        fallo: 'Código dudoso; acerca la carta o corrige el nombre.',
        parsed,
        codigo: textoCodigo,
      };
    }

    // 3) Símbolo de expansión: último recurso si había número pero el nombre
    //    no alcanzó (por ejemplo, nombre ilegible en una carta vieja).
    const numeroSimbolo = numeroParaNombre(parsed);
    if (numeroSimbolo) {
      setProgreso('');
      setEstadoAuto('Reconociendo símbolo…');
      let catalogo = [];
      try { catalogo = await esperarCatalogo(2500); } catch { catalogo = []; }
      if (!vivoRef.current || pausaManualRef.current) return {};
      if (catalogo.length) {
        const setSimbolo = reconocerSimbolo(video, regionGuia, catalogo);
        if (setSimbolo) {
          const res = await consultarCarta({ set: setSimbolo, number: numeroSimbolo });
          if (!vivoRef.current || pausaManualRef.current) return {};
          if (res.carta) {
            setAutoLeyendo(false);
            setProgreso('');
            return { carta: res.carta, source: 'symbol' };
          }
        }
      }
    }

    return {
      fallo: parsed ? 'No se encontró; sigue intentando…' : 'No se reconoció; seguimos buscando…',
      parsed,
      codigo: textoCodigo,
    };
  }

  // Bucle: espera que la imagen se quede quieta, evita OCR si no cambió y lee una vez.
  function bucle() {
    if (!vivoRef.current || !bucleActivoRef.current) return;
    const video = videoRef.current;
    if (!video || !video.videoWidth || pausaManualRef.current || Date.now() < pausaHastaRef.current) {
      programarBucle(350);
      return;
    }
    if (procesandoRef.current) {
      programarBucle(250);
      return;
    }

    const region = regionGuia(video.videoWidth, video.videoHeight);
    let firma = null;
    try { firma = firmaBanda(video, region); } catch { firma = null; }
    const ahora = Date.now();
    const forzar = !ultimoOcrRef.current || ahora - ultimoOcrRef.current >= FORZAR_OCR_MS;

    // Mientras la imagen se mueve, no gastamos OCR: esperamos a que se quede quieta.
    const anterior = firmaTickRef.current;
    firmaTickRef.current = firma;
    if (!forzar && anterior && diferenciaFirma(anterior, firma) >= MOVIMIENTO_FIRMA) {
      programarBucle(ESPERA_MOVIMIENTO);
      return;
    }

    const cambio = !firmaRef.current || diferenciaFirma(firmaRef.current, firma) >= DIFERENCIA_FIRMA;
    if (!forzar && !cambio) {
      programarBucle(ESPERA_SIN_CAMBIOS);
      return;
    }

    // Ya se agregó esta carta y sigue quieta: no se repite el OCR cada 3 s.
    const mismaCarta =
      ultimaClaveRef.current &&
      firmaRef.current &&
      diferenciaFirma(firmaRef.current, firma) < DIFERENCIA_FIRMA;
    if (forzar && mismaCarta) {
      setEstadoAuto('Misma carta; cambia la carta para continuar.');
      programarBucle(ESPERA_SIN_CAMBIOS);
      return;
    }

    procesandoRef.current = true;
    let firmaResultado = firma;
    let actualizarFirma = true;
    procesarAuto(video, region, firma)
      .then((res) => {
        if (!vivoRef.current || res?.fatal) return;

        if (res?.movido) {
          actualizarFirma = false; // se movió: no marques este cuadro como leído
          return;
        }

        firmaResultado = firma;

        if (res?.fallo) {
          fallosRef.current++;
          if (fallosRef.current >= FALLOS_PARA_LIBERAR) {
            // Sin carta durante varias lecturas: se libera para poder repetir la misma.
            ultimaClaveRef.current = '';
            setEstadoAuto('Acerca una carta a la franja.');
          } else {
            actualizarFirma = false; // reintenta enseguida sin esperar los 3 s
            setEstadoAuto(res.fallo);
            if (res.codigo && fallosRef.current >= 2) {
              const muestra = String(res.codigo).replace(/\s+/g, ' ').trim().slice(0, 110);
              if (muestra) setMensaje({ tipo: 'warn', texto: `Código leído: «${muestra}»` });
            }
          }
          return;
        }

        if (res?.carta) {
          const clave = claveDe(res.carta);
          fallosRef.current = 0;
          if (clave === ultimaClaveRef.current) {
            setEstadoAuto('Misma carta; cambia la carta para continuar.');
            return;
          }
          aplicarCarta(res.carta, res.source);
        }
      })
      .catch(() => {})
      .finally(() => {
        procesandoRef.current = false;
        if (actualizarFirma) firmaRef.current = firmaResultado;
        ultimoOcrRef.current = Date.now();
        if (vivoRef.current) {
          setAutoLeyendo(false);
          setProgreso('');
        }
        programarBucle(ESPERA_ENTRE_LECTURAS);
      });
  }
  // El bucle se guarda en un ref después del render; los temporizadores
  // siempre llaman a la versión más reciente.
  useEffect(() => {
    bucleRef.current = bucle;
  });

  // ---------- Acciones manuales ----------

  function abrirManual() {
    pausaManualRef.current = true;
    setTextoManual('');
    setEditando(true);
    setEstadoAuto('Escaneo pausado mientras corriges el nombre.');
  }

  function cerrarManual() {
    setEditando(false);
    pausaManualRef.current = false;
    setEstadoAuto('Acerca una carta a la franja.');
    programarBucle(250);
  }

  async function buscarManual() {
    const nombre = textoManual.trim();
    if (nombre.length < 3) {
      setMensaje({ tipo: 'warn', texto: 'Escribe al menos 3 letras del nombre.' });
      return;
    }

    setOcupado(true);
    setMensaje(null);
    const res = await consultarCarta({ name: nombre });
    if (!vivoRef.current) return;
    setOcupado(false);

    if (res.error) {
      setMensaje({ tipo: 'warn', texto: res.error });
      return;
    }

    aplicarCarta(res.carta);
    setEditando(false);
    pausaManualRef.current = false;
    setEstadoAuto(modo === 'single' ? 'Carta detectada.' : 'Agregada. Acerca la siguiente.');
    programarBucle(300);
  }

  async function onArchivo(e) {
    const file = e.target.files?.[0];
    e.target.value = ''; // permite volver a elegir la misma foto
    if (!file) return;

    pausaManualRef.current = true;
    setOcupado(true);
    setMensaje(null);
    setProgreso('');
    setEstadoAuto('Leyendo la foto…');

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
      const { ancho, alto } = medidas(fuente);
      // Foto subida: se lee la mitad superior, donde está el nombre y con más tamaño.
      const region = { x: 0, y: 0, w: ancho, h: alto * 0.5 };

      const worker = await crearWorker();
      if (!worker) return;

      const canvas = recortar(fuente, region);
      if (!canvas) throw new Error('No se pudo tomar la imagen.');
      const { data } = await worker.recognize(canvas);
      if (!vivoRef.current) return;

      const nombre = limpiarNombre(data?.text || '');
      if (!nombre) {
        setMensaje({ tipo: 'warn', texto: 'No se pudo leer el nombre en la foto. Prueba con otra foto o escríbelo a mano.' });
        setEstadoAuto('No se reconoció la foto.');
        return;
      }

      const res = await consultarCarta({ name: nombre });
      if (!vivoRef.current) return;
      if (res.error) {
        setMensaje({ tipo: 'warn', texto: res.error });
        setEstadoAuto('No se encontró la carta en la foto.');
        return;
      }
      aplicarCarta(res.carta);
      setEstadoAuto(modo === 'single' ? 'Carta detectada en la foto.' : 'Agregada desde la foto.');
    } catch (err) {
      if (vivoRef.current) {
        setMensaje({ tipo: 'bad', texto: mensajeError(err) });
        setEstadoAuto('No se pudo leer la foto.');
      }
    } finally {
      if (fuente?.close) fuente.close();
      if (url) URL.revokeObjectURL(url);
      if (vivoRef.current) {
        setOcupado(false);
        setProgreso('');
        pausaManualRef.current = false;
        programarBucle(400);
      }
    }
  }

  function quitarUltima() {
    const siguiente = escaneadas.slice(0, -1);
    setEscaneadas(siguiente);
    setUltimo(siguiente.length ? siguiente[siguiente.length - 1].nombre : '');
    // Si la carta sigue enfrente, se puede volver a agregar enseguida.
    ultimaClaveRef.current = '';
    fallosRef.current = 0;
    firmaRef.current = null;
    pausaHastaRef.current = 0;
    programarBucle(250);
  }

  function reintentarAuto() {
    setErrorOcr(false);
    setMensaje(null);
    setEstadoAuto('Reiniciando escaneo…');
    terminarWorker();
    fallosRef.current = 0;
    firmaRef.current = null;
    firmaTickRef.current = null;
    ultimoOcrRef.current = 0;
    pausaHastaRef.current = 0;
    bucleActivoRef.current = true;
    programarBucle(200);
  }

  function usarEncontrada() {
    if (!encontrada) return;
    onListo(formatearLinea(encontrada));
  }

  function cerrar() {
    onCerrar();
  }

  // ---------- Ciclo de vida ----------

  useEffect(() => {
    vivoRef.current = true;
    iniciarCamara();
    // Precarga el OCR mientras el usuario acomoda la primera carta.
    crearWorker().catch(() => {});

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
              <div className="scan-banda" style={estiloBandaNombre} />
              <span className="scan-guia-texto">Coloca el nombre en la franja amarilla</span>
              <span className="scan-guia-codigo">Código de colección</span>
              <div className="scan-banda scan-banda-codigo" style={estiloBandaCodigo} />
              {zonaCodigo && (
                <div
                  className="scan-banda scan-banda-detectada"
                  style={{
                    position: 'absolute',
                    left: `${zonaCodigo.x * 100}%`,
                    top: `${zonaCodigo.y * 100}%`,
                    width: `${zonaCodigo.w * 100}%`,
                    height: `${zonaCodigo.h * 100}%`,
                  }}
                />
              )}
            </div>
          </div>

          {ocupado && (
            <div className="scan-velo">
              <span className="scan-ocupado">{progreso || 'Leyendo…'}</span>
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

        <div className="scan-auto" aria-live="polite">
          <span className={autoLeyendo ? 'scan-auto-punto activo' : 'scan-auto-punto'} />
          <span>{autoLeyendo ? (progreso || estadoAuto) : estadoAuto}</span>
        </div>

        {mensaje && <div className={`msg ${mensaje.tipo} scan-mensaje`}>{mensaje.texto}</div>}

        {editando && (
          <div className="scan-manual">
            <label className="small" htmlFor="scan-nombre">
              Corrige el nombre que leyó el escáner:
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
                  if (e.key === 'Enter') { e.preventDefault(); buscarManual(); }
                }}
              />
              <button
                type="button"
                onClick={buscarManual}
                disabled={ocupado || textoManual.trim().length < 3}
              >
                Buscar
              </button>
              <button type="button" className="ghost" onClick={cerrarManual} disabled={ocupado}>
                Volver al escaneo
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
          {errorOcr && (
            <button type="button" onClick={reintentarAuto}>
              Reintentar escaneo
            </button>
          )}
          {modo === 'multi' && (
            <button type="button" className="ghost" onClick={quitarUltima} disabled={ocupado || !escaneadas.length}>
              Quitar última
            </button>
          )}
          <label className={ocupado ? 'scan-archivo deshabilitado' : 'scan-archivo'}>
            Subir foto
            <input type="file" accept="image/*" onChange={onArchivo} disabled={ocupado} hidden />
          </label>
          <button type="button" className="ghost" onClick={abrirManual} disabled={ocupado}>
            Escribir nombre
          </button>
          {modo === 'multi' && (
            <button type="button" onClick={cerrar}>
              Terminar
            </button>
          )}
        </div>

        <div className="scan-pie small">
          El escaneo es automático: acerca una carta a la franja y espera la confirmación. Las cartas se agregan solas al cuadro de Importar. La cámara solo se usa mientras este cuadro está abierto.
        </div>
      </div>
    </div>
  );
}
