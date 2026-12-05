// Reconocimiento del símbolo de expansión para las cartas que no imprimen el
// código de set (Exodus a M14). Se usa SOLO en el navegador, como ayuda del
// escáner: si el código inferior trae el número pero no el set, se compara el
// símbolo de la carta contra los íconos de los sets de esa época.
//
// El catálogo se arma una vez por sesión: /api/sets devuelve los sets con su
// ícono SVG; cada ícono se rasteriza, se recorta a su símbolo y se guarda como
// una máscara binaria de 32x32. La comparación es por distancia de Hamming.

import { api } from '@/lib/api';

const LADO = 32;
const UMBRAL_OSCURO = 200;
const DIFERENCIA_FONDO = 30;
const UMBRAL_MATCH = 340; // sobre 1024; más alto = más tolerante
const MARGEN_MATCH = 20; // el mejor tiene que despegarse del segundo

let catalogoCache = null;
let catalogoPromesa = null;

function esperar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function luminancia(datos, i) {
  return datos[i] * 0.299 + datos[i + 1] * 0.587 + datos[i + 2] * 0.114;
}

function mediana(valores) {
  if (!valores.length) return 255;
  const orden = [...valores].sort((a, b) => a - b);
  return orden[Math.floor(orden.length / 2)];
}

function cajaOscura(datos, ancho, alto) {
  let x1 = ancho;
  let y1 = alto;
  let x2 = -1;
  let y2 = -1;
  for (let y = 0; y < alto; y++) {
    for (let x = 0; x < ancho; x++) {
      const i = (y * ancho + x) * 4;
      if (luminancia(datos, i) < UMBRAL_OSCURO) {
        if (x < x1) x1 = x;
        if (y < y1) y1 = y;
        if (x > x2) x2 = x;
        if (y > y2) y2 = y;
      }
    }
  }
  if (x2 < x1 || y2 < y1) return null;
  return { x: x1, y: y1, w: x2 - x1 + 1, h: y2 - y1 + 1 };
}

function hashDesdeCanvas(canvas, caja) {
  const tmp = document.createElement('canvas');
  tmp.width = LADO;
  tmp.height = LADO;
  const ctx = tmp.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, LADO, LADO);
  ctx.drawImage(canvas, caja.x, caja.y, caja.w, caja.h, 0, 0, LADO, LADO);
  const datos = ctx.getImageData(0, 0, LADO, LADO).data;
  const hash = new Uint8Array(LADO * LADO);
  for (let i = 0, j = 0; i < datos.length; i += 4, j++) {
    hash[j] = luminancia(datos, i) < 128 ? 1 : 0;
  }
  return hash;
}

async function hashIcono(svg) {
  const blob = new Blob([svg], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const imagen = new Image();
      imagen.onload = () => resolve(imagen);
      imagen.onerror = () => reject(new Error('No se pudo leer el ícono'));
      imagen.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 64, 64);
    ctx.drawImage(img, 0, 0, 64, 64);
    const datos = ctx.getImageData(0, 0, 64, 64).data;
    const caja = cajaOscura(datos, 64, 64);
    if (!caja) return null;
    return hashDesdeCanvas(canvas, caja);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Carga (una vez por sesión) el catálogo de símbolos de los sets viejos.
 * Devuelve [{ code, hash }]. Si falla, devuelve [].
 */
export async function cargarCatalogoSimbolos() {
  if (catalogoCache) return catalogoCache;
  if (catalogoPromesa) return catalogoPromesa;

  catalogoPromesa = (async () => {
    try {
      const r = await api('/api/sets');
      if (!r.ok || !Array.isArray(r.data?.sets)) return [];
      const sets = r.data.sets.filter((s) => s.icon);
      const lista = [];
      for (let i = 0; i < sets.length; i += 6) {
        const lote = sets.slice(i, i + 6);
        const res = await Promise.allSettled(
          lote.map(async (s) => {
            const svg = await fetch(s.icon).then((x) => x.text());
            const hash = await hashIcono(svg);
            return hash ? { code: s.code, hash } : null;
          })
        );
        for (const x of res) {
          if (x.status === 'fulfilled' && x.value) lista.push(x.value);
        }
      }
      return lista;
    } catch {
      return [];
    }
  })();

  const lista = await catalogoPromesa;
  catalogoCache = lista;
  catalogoPromesa = null;
  return lista;
}

// Recorta una zona de la carta, separa el símbolo del fondo y devuelve dos
// máscaras: una para símbolos oscuros y otra para símbolos claros.
function hashesDeRegion(video, region) {
  const ancho = Math.max(8, Math.round(region.w));
  const alto = Math.max(8, Math.round(region.h));
  const canvas = document.createElement('canvas');
  canvas.width = ancho;
  canvas.height = alto;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  ctx.drawImage(video, region.x, region.y, region.w, region.h, 0, 0, ancho, alto);
  const datos = ctx.getImageData(0, 0, ancho, alto).data;

  // Fondo: mediana de los bordes del recorte (la franja de tipo suele ser uniforme).
  const bordes = [];
  for (let x = 0; x < ancho; x++) {
    for (const y of [0, 1, alto - 2, alto - 1]) {
      const i = (y * ancho + x) * 4;
      bordes.push(luminancia(datos, i));
    }
  }
  for (let y = 0; y < alto; y++) {
    for (const x of [0, 1, ancho - 2, ancho - 1]) {
      const i = (y * ancho + x) * 4;
      bordes.push(luminancia(datos, i));
    }
  }
  const fondo = mediana(bordes);

  // Marcar los píxeles que se separan del fondo (línea de tipo plana).
  const diff = new Uint8Array(ancho * alto);
  const sumFila = new Uint32Array(alto);
  const sumCol = new Uint32Array(ancho);
  for (let y = 0; y < alto; y++) {
    for (let x = 0; x < ancho; x++) {
      const i = (y * ancho + x) * 4;
      if (Math.abs(luminancia(datos, i) - fondo) > DIFERENCIA_FONDO) {
        diff[y * ancho + x] = 1;
        sumFila[y]++;
        sumCol[x]++;
      }
    }
  }

  // Excluir las líneas del marco: las horizontales ocupan casi todo el ancho
  // y las verticales casi todo el alto. El símbolo es compacto y queda adentro.
  let x1 = ancho;
  let y1 = alto;
  let x2 = -1;
  let y2 = -1;
  for (let y = 0; y < alto; y++) {
    if (sumFila[y] > ancho * 0.7) continue;
    for (let x = 0; x < ancho; x++) {
      if (sumCol[x] > alto * 0.9) continue;
      if (!diff[y * ancho + x]) continue;
      if (x < x1) x1 = x;
      if (y < y1) y1 = y;
      if (x > x2) x2 = x;
      if (y > y2) y2 = y;
    }
  }
  if (x2 < x1 || y2 < y1) {
    return [];
  }
  const w = x2 - x1 + 1;
  const h = y2 - y1 + 1;
  if (w < 6 || h < 6 || w > ancho * 0.98) {
    return [];
  }

  const caja = { x: x1, y: y1, w, h };
  const tmp = document.createElement('canvas');
  tmp.width = LADO;
  tmp.height = LADO;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  if (!tctx) return [];
  tctx.fillStyle = '#fff';
  tctx.fillRect(0, 0, LADO, LADO);
  tctx.drawImage(canvas, caja.x, caja.y, caja.w, caja.h, 0, 0, LADO, LADO);
  const d = tctx.getImageData(0, 0, LADO, LADO).data;

  const oscuro = new Uint8Array(LADO * LADO);
  const claro = new Uint8Array(LADO * LADO);
  let unosOscuro = 0;
  let unosClaro = 0;
  for (let i = 0, j = 0; i < d.length; i += 4, j++) {
    const l = luminancia(d, i);
    oscuro[j] = l < 128 ? 1 : 0;
    claro[j] = l >= 128 ? 1 : 0;
    if (oscuro[j]) unosOscuro++;
    if (claro[j]) unosClaro++;
  }

  // Descartar máscaras casi vacías o casi llenas: son fondos planos, no símbolos.
  const hashes = [];
  if (unosOscuro > 30 && unosOscuro < 994) hashes.push(oscuro);
  if (unosClaro > 30 && unosClaro < 994) hashes.push(claro);
  return hashes;
}

function hamming(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

// Busca las bandas horizontales más uniformes de la parte derecha de la carta.
// La línea de tipo (donde va el símbolo) es una franja de color plano; el arte
// y el texto tienen mucho más contraste. Así el recorte queda sobre el símbolo
// y no sobre el dibujo.
function bandasSimbolo(video, guia) {
  const sx = guia.x + guia.w * 0.80;
  const sy = guia.y + guia.h * 0.35;
  const sw = guia.w * 0.14;
  const sh = guia.h * 0.40;
  const ancho = 160;
  const alto = 360;

  const canvas = document.createElement('canvas');
  canvas.width = ancho;
  canvas.height = alto;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, ancho, alto);
  const datos = ctx.getImageData(0, 0, ancho, alto).data;
  const lum = (x, y) => luminancia(datos, (y * ancho + x) * 4);

  // Textura por fila: diferencia entre píxeles vecinos.
  const texturas = [];
  for (let y = 0; y < alto; y++) {
    let suma = 0;
    for (let x = 1; x < ancho; x++) suma += Math.abs(lum(x, y) - lum(x - 1, y));
    texturas.push(suma / (ancho - 1));
  }

  const ventana = Math.max(6, Math.round((alto * 0.05) / 0.40));
  const minY = Math.round((alto * 0.10) / 0.40);
  const maxY = Math.round((alto * 0.37) / 0.40);
  const orden = [];
  for (let y = minY; y <= maxY - ventana; y++) {
    let suma = 0;
    for (let k = 0; k < ventana; k++) suma += texturas[y + k];
    orden.push({ y, t: suma / ventana });
  }
  orden.sort((a, b) => a.t - b.t);

  const elegidos = [];
  for (const c of orden) {
    if (elegidos.some((e) => Math.abs(e.y - c.y) < ventana)) continue;
    elegidos.push(c);
    if (elegidos.length >= 4) break;
  }

  return elegidos.map((c) => {
    const centro = 0.35 + ((c.y + ventana / 2) / alto) * 0.40;
    return {
      x: sx,
      y: guia.y + guia.h * (centro - 0.019),
      w: sw,
      h: guia.h * 0.038,
      textura: c.t,
    };
  });
}

/**
 * Compara el símbolo de la carta contra el catálogo.
 * Primero detecta las bandas uniformes de la línea de tipo; si no, prueba
 * algunas alturas fijas. Devuelve el set solo si el mejor candidato se
 * despega claramente del segundo.
 */
export function reconocerSimbolo(video, guia, catalogo) {
  if (!catalogo?.length || !guia) return null;
  const candidatos = [];

  let bandas = [];
  try { bandas = bandasSimbolo(video, guia); } catch { bandas = []; }

  const fijas = [];
  for (let fy = 0.50; fy <= 0.661; fy += 0.02) {
    fijas.push({
      x: guia.x + guia.w * 0.80,
      y: guia.y + guia.h * fy,
      w: guia.w * 0.14,
      h: guia.h * 0.035,
    });
  }

  for (const region of [...bandas, ...fijas]) {
    let hashes = [];
    try {
      hashes = hashesDeRegion(video, region);
    } catch {
      hashes = [];
    }
    for (const hash of hashes) {
      for (const set of catalogo) {
        candidatos.push({ code: set.code, d: hamming(hash, set.hash) });
      }
    }
  }

  if (!candidatos.length) return null;
  candidatos.sort((a, b) => a.d - b.d);
  const mejor = candidatos[0];
  const segundo = candidatos[1];
  if (mejor.d > UMBRAL_MATCH) return null;
  if (segundo && segundo.d - mejor.d < MARGEN_MATCH) return null;
  return mejor.code;
}

export function esperarCatalogo(ms = 1500) {
  return Promise.race([
    cargarCatalogoSimbolos(),
    esperar(ms).then(() => []),
  ]);
}
