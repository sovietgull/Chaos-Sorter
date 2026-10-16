# Caos Sorter – Inventario de cartas por cajas

App Next.js (App Router) lista para Vercel.

- Cajas de 50 cartas con código `A-001`, `A-002`… Al llenarse, se abre la siguiente.
- Carta nueva → última caja con espacio. Carta repetida → va a la caja donde ya estaba (aunque pase de 50).
- **Administrador** (usuario/contraseña): agrega, quita, importa JSON / CSV / texto plano.
- **Invitado** (botón): solo ve la lista y busca.

## Despliegue en Vercel

1. Sube esta carpeta a un repositorio de GitHub.
2. En vercel.com → **Add New → Project** → importa el repo (Framework: Next.js, sin cambiar nada).
3. En el proyecto: **Storage → Create / Connect Database → Upstash Redis** (Marketplace). Conéctalo al proyecto; Vercel agrega `KV_REST_API_URL` y `KV_REST_API_TOKEN` automáticamente.
4. En **Settings → Environment Variables** agrega:
   - `ADMIN_USER` – tu usuario
   - `ADMIN_PASSWORD` – tu contraseña
   - `SESSION_SECRET` – texto aleatorio largo (`openssl rand -hex 32`)
5. **Deployments → Redeploy** para que tome las variables.

## Desarrollo local

```bash
npm install
cp .env.example .env.local   # completa los valores
npm run dev
```

## Formatos de importación

**Texto plano** (una carta por línea; `3x Nombre` para varias copias; `#` = comentario)
```
Dragón de fuego
3x Elfo arquero
```

**CSV** (con o sin cabecera; separador `,` `;` o tab)
```
name,quantity
Dragón de fuego,1
"Elfo, arquero",3
```

**JSON** (cualquiera de estas formas)
```json
["Dragón de fuego", "Elfo arquero"]
[{"name": "Dragón de fuego", "quantity": 2}]
{"cards": [{"nombre": "Elfo arquero", "cantidad": 3}]}
```

Nota: el límite de cuerpo de Vercel es ~4,5 MB por importación (hasta 20 000 filas).
