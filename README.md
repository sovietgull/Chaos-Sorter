# Caos Sorter – Inventario de cartas por binders

App Next.js (App Router) lista para Vercel.

- Las cartas se organizan en **binders** con código `AA-001`, `AA-002`… (tras `AA-999` sigue `AB-001`). No hay límite de cartas por binder.
- Una misma carta puede estar repetida en binders distintos.
- **Administrador principal** (`ADMIN_USER` / `ADMIN_PASSWORD` en Vercel): además crea, elimina y restablece la contraseña de otros administradores desde el panel "Administradores".
- **Administradores** (creados por el principal): cada uno tiene su **propio inventario y binders** (los códigos pueden repetirse entre usuarios). Agrega, quita e importa solo en el suyo, y puede cambiar su propia contraseña.
- **Invitado** (botón): solo ve y busca. Al entrar ve el inventario unido de todos los administradores.

## Ver inventarios

Junto al filtro de binders hay un selector de inventario: **Todos (unido)**, el de cada administrador y, para los administradores, **Mi inventario**. En la vista unida aparece la columna **Propietario** y el filtro de binders se muestra como "Propietario · AA-001". La búsqueda siempre abarca todos los inventarios: al empezar a escribir se quita el filtro de propietario. Cualquiera puede ver cualquier inventario, pero cada administrador solo puede agregar, importar y quitar cartas en el suyo.

Al actualizar a esta versión, el inventario único anterior pasa solo al administrador principal la primera vez que alguien abre la app. Antes de actualizar conviene exportar una copia desde Upstash. Las sesiones anteriores dejan de valer: hay que volver a iniciar sesión una vez.

## Binders al agregar e importar

- Campo **Binder** (texto libre con sugerencias, formato `AA-001`) en "Agregar carta" e "Importar". Puede ser un binder nuevo.
- Si se deja vacío, las cartas van al binder con menos copias (o `AA-001` si no hay ninguno) y la app informa cuál.
- Un CSV/JSON con binders (columna `Binder Name` de ManaBox o clave `binder`) los respeta. Si el binder ya existe en el inventario, la app pregunta por cada uno: **Unir** (suma) o **Sobreescribir** (reemplaza el contenido, mismo código).

## Imágenes y reversos de cartas

Los invitados ven la imagen de la carta al pasar el cursor (en celular, al tocar el nombre). Las imágenes no se guardan: se arman con el Scryfall ID desde `cards.scryfall.io`. El reverso solo se muestra si la carta tiene `hasBack`, un dato que el servidor consulta a Scryfall al importar o agregar cartas. El tipo de carta (columna Tipo) también sale de Scryfall y se muestra sin subtipos: "Legendary Creature — Elf Druid" se ve como "Legendary Creature". Si hay cartas sin esos datos (por ejemplo las guardadas antes de esta versión), usa el botón **Actualizar datos de cartas** del panel desplegable de administradores.

## Estructura del código

- `app/page.js`: pantalla principal (estado, filtros, orden, paginación, agregar e importar).
- `app/api/*`: la API (`cards`, `import`, `backfill`, `users`, `login`, `logout`). Cada archivo explica arriba qué hace.
- `components/`: partes de la pantalla (Login, panel de administradores, vista previa de carta, paginación).
- `lib/`: lógica sin pantalla. `db.js` (Redis e inventario), `auth.js` y `users.js` (sesión y administradores), `parse.js` (importación), `scryfall.js` y `cardImage.js` (reversos, tipos e imágenes), `shared.js` (utilidades comunes) y `api.js` (llamadas del navegador).

## Despliegue en Vercel

1. Sube esta carpeta a un repositorio de GitHub.
2. En vercel.com → **Add New → Project** → importa el repo (Framework: Next.js, sin cambiar nada).
3. En el proyecto: **Storage → Create / Connect Database → Upstash Redis** (Marketplace). Vercel agrega `KV_REST_API_URL` y `KV_REST_API_TOKEN` automáticamente.
4. En **Settings → Environment Variables** agrega:
   - `ADMIN_USER` – usuario del administrador principal
   - `ADMIN_PASSWORD` – contraseña del administrador principal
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
1 Dark Ritual (A25) 82
1 The One Ring (LTR) 246 *F*
3x Elfo arquero
```

**CSV** (exportación de ManaBox u otro con cabecera; separador `,` `;` o tab)
```
Binder Name,Binder Type,Name,Set code,Collector number,Foil,Quantity
AA-001,binder,Dark Ritual,A25,82,normal,1
```

**JSON**
```json
["Dragón de fuego", "Elfo arquero"]
[{"name": "Dark Ritual", "quantity": 2, "set": "A25", "number": "82", "binder": "AA-001"}]
{"cards": [{"nombre": "Elfo arquero", "cantidad": 3}]}
```

Nota: el límite de cuerpo de Vercel es ~4,5 MB por importación (hasta 20 000 filas).
