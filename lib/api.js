// Cliente HTTP del navegador: llama a la API del propio sitio.
// Devuelve siempre { ok, status, data } (data es {} si la respuesta no trae JSON).
export async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch {}
  return { ok: res.ok, status: res.status, data };
}
