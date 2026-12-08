// Cliente HTTP del navegador: llama a la API del propio sitio.
// Devuelve siempre { ok, status, data, etag } (data es {} si la respuesta no trae JSON).
// `init` permite pasar opciones extra al fetch (por ejemplo { signal } para cancelar
// o { headers: { 'If-None-Match': etag } } para revalidar con ETag).
export async function api(path, method = 'GET', body, init) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    ...init,
  });
  let data = {};
  try { data = await res.json(); } catch {}
  return { ok: res.ok, status: res.status, data, etag: res.headers.get('etag') || '' };
}
