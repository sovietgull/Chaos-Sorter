# Caos Sorter – Inventario de cartas por binders

App Next.js (App Router) lista para Vercel.

- Las cartas se organizan en **binders** con código `AA-001`, `AA-002`… (tras `AA-999` sigue `AB-001`). No hay límite de cartas por binder.
- Una misma carta puede estar repetida en binders distintos.
- **Administrador principal** (`ADMIN_USER` / `ADMIN_PASSWORD` en Vercel): además crea, elimina y restablece la contraseña de otros administradores desde el panel "Administradores".
- **Administradores** (creados por el principal): cada uno tiene su **propio inventario y binders** (los códigos pueden repetirse entre usuarios). Agrega, quita e importa solo en el suyo, y puede cambiar su propia contraseña.
- **Invitado** (botón): solo ve y busca. Al entrar ve el inventario unido de todos los administradores.

## Aspecto: tema Windows XP (Luna azul)

La interfaz está inspirada en el tema Luna de Windows XP (solo estilos; la lógica no cambia). Fondo de escritorio con degradado cielo/colina; cada panel (agregar, importar, inventario, panel de administradores, login) se ve como una **ventana**: cara beige, marco azul, y su propio título convertido en barra de título azul degradada con botón de cierre decorativo (cerrar el panel de administradores lo colapsa, como una ventana "minimizada"). Botones biselados, campos con borde azul al enfocar, tabla con encabezado estilo explorador y selección azul `#316AC5`. Abajo hay una **barra de tareas** decorativa con botón "inicio" verde, el botón de la app y una bandeja con la fecha y el reloj (hora local). Los avisos y la vista previa al pasar el cursor usan el estilo de globo amarillo de XP. En pantallas chicas se simplifican los degradados y la barra de tareas se compacta.

## Buscar con la sintaxis de Scryfall

La caja de búsqueda del Inventario acepta **texto libre** (como siempre: nombre, código de set o nombre del set) y también la **sintaxis de Scryfall** (referencia: scryfall.com/docs/syntax):

- **Claves locales:** `c:`/`color:` (colores), `id:`/`identity:` (identidad de color), `cmc:`/`mv:` (coste convertido), `mana:`/`m:` (coste impreso), `t:`/`type:` (tipo), `s:`/`set:`/`e:`/`ed:`/`edition:`, `r:`/`rarity:` (c/u/r/m/s/b), `f:`/`foil:` (foil, etched o false), `number:`/`n:`/`cn:`, `price:`, `o:`/`oracle:`/`fo:` (texto de reglas), `ft:`/`flavor:` (ambientación), `a:`/`artist:` (artista), `kw:`/`keyword:` (habilidad), `pow:`/`power:`, `tou:`/`toughness:`, `loy:`/`loyalty:`, `year:`, `border:`, `frame:`, `game:`, `wm:`/`watermark:`, `stamp:` y `lang:`/`language:`.
- **Legalidad por formato:** `f:`, `format:` y `legal:` buscan cartas legales en un formato (`f:commander`, `format:modern`, `legal:legacy`); `banned:` y `restricted:` las prohibidas o restringidas (`banned:modern`, `restricted:vintage`). También se admite el formato como clave con `legal`, `banned` o `restricted` (por ejemplo `commander:legal` es lo mismo que `f:commander`, y `standard:banned` es `banned:standard`). Formatos reconocidos: standard, future, historic, timeless, gladiator, pioneer, explorer, modern, legacy, pauper, vintage, penny, commander, oathbreaker, standardbrawl, brawl, competitivebrawl, alchemy, paupercommander, duel, oldschool, premodern, predh y tlr. `f:foil`, `f:etched` y `f:false` siguen funcionando como acabado aunque no son sintaxis oficial de Scryfall (`foil:foil` es la forma oficial).
- **`is:`:** se calculan con los datos guardados `is:foil`, `is:nonfoil`, `is:etched`, `is:glossy`, `is:reprint`, `is:reserved`, `is:digital`, `is:promo`, `is:full`, `is:spotlight`, `is:gamechanger`, `is:oversized`, `is:booster`, `is:hires`, `is:old`, `is:new`, `is:masterpiece`, `is:alchemy`, `is:scryfallpreview`, los promos (`is:prerelease`, `is:datestamped`, `is:league`, `is:fnm`…), `is:permanent`, `is:spell`, `is:historic` y las disposiciones `is:split`, `is:flip`, `is:transform`/`is:tdfc`, `is:meld`, `is:leveler`, `is:mdfc`, `is:dfc`, `is:adventure`, `is:prototype` e `is:reversible`. `not:<valor>` es lo mismo que `-is:<valor>` (`not:reprint` = `-is:reprint`).
- **`is:` y claves remotas:** los valores de `is:` que no se pueden calcular con los datos guardados (`is:commander`, `is:brawler`, `is:partner`, `is:companion`, `is:vanilla`, `is:bear`, `is:manland`, `is:modal`, `is:party`, `is:outlaw`, `is:funny`, `is:universesbeyond`…) y las claves válidas de Scryfall que no tienen filtro local (`cube:`, `usd:`, `prints:`, `produces:`, `devotion:`…) se consultan a Scryfall igual que los tags, con caché de 24 h. Las propiedades de la carta se cruzan por `oracleId` (con el nombre como respaldo); las de la impresión, por `scryfallId`. Una clave que Scryfall no reconoce muestra un aviso bajo la caja en vez de decir "Filtro no reconocido".
- **Tags de Scryfall/Tagger:** `otag:`, `oracletag:`, `function:` y el alias `tag:` buscan **tags de Oracle** (por ejemplo `otag:ramp`, `function:removal`); `art:`, `atag:` y `arttag:` buscan **tags de arte** (por ejemplo `art:squirrel`). Se combinan con lo demás: `otag:ramp c:g -t:creature`, `otag:draw or otag:ramp`, `-art:squirrel`. Los datos de tags vienen del proyecto Tagger de Scryfall.
- **Comparadores:** `>`, `>=`, `<`, `<=`, `=`, `!=` y `:` (igual a); por ejemplo `cmc>=3`, `price<=10`, `pow>=4`, `year>=2020`. El `!=` niega el filtro (`c!=red` es "que no sea roja").
- **Combinaciones:** el espacio hace de "y", `or` combina, `-` niega y los paréntesis agrupan: `(c:w or c:u) t:instant -foil`. Los colores admiten letras juntas (TODAS: `c:wu`) o comas (O: `c:w,u`), y `c!w` exige exactitud.
- Los filtros locales se calculan en el navegador con los datos ya guardados (instantáneo, sin consultar Scryfall al escribir). Una carta que no tenga el dato (color, cmc, legalidad…) no aparece con ese filtro; el botón **Actualizar datos de cartas** completa las que faltan.
- **Cómo funcionan los tags y filtros remotos:** no se guardan en cada carta. Al usar un tag o un filtro remoto, el servidor lo consulta a Scryfall (`/cards/search`), respeta su límite de 2 consultas por segundo y guarda el resultado **24 h** en Redis; el navegador cruza los IDs con el inventario. La primera vez que se usa un término amplio puede tardar unos segundos (por ejemplo `otag:ramp` son 2.355 cartas en 14 páginas, o `is:commander` son 3.927 cartas en 23 páginas); después sale de caché al instante. Los tags de Oracle se cruzan por `oracleId` (con el nombre como respaldo); los de arte necesitan `illustrationIds`, que se completan con **Actualizar datos de cartas** en las cartas ya guardadas. Si un término supera el tope de páginas consultadas, se avisa que la lista puede estar incompleta. Los tags de Tagger son comunitarios y pueden cambiar; por eso la caché dura 24 h.
- Una clave que no existe se avisa bajo la caja y se ignora; una consulta mal formada (comilla o paréntesis sin cerrar, formato desconocido, valor de `is:` inválido) vuelve a la búsqueda de texto de siempre, también con aviso.

## Ver inventarios

Junto al filtro de binders hay un selector de inventario: **Todos (unido)**, el de cada administrador y, para los administradores, **Mi inventario**. En la vista unida aparece la columna **Propietario** y el filtro de binders se muestra como "Propietario · AA-001". La búsqueda siempre abarca todos los inventarios: al empezar a escribir se quita el filtro de propietario. Cualquiera puede ver cualquier inventario, pero cada administrador solo puede agregar, importar y quitar cartas en el suyo. La tabla muestra **20 cartas por página** por defecto (se puede subir a 40 o 80), con navegación arriba y abajo.

Para que la app siga funcionando con varios administradores, los inventarios se cargan **por partes**: al entrar, un administrador descarga solo el suyo; **Todos**, la búsqueda y **Exportar** piden los demás a medida que hacen falta. Cada inventario se revalida con **ETag**, así que si no cambió no se vuelve a descargar. Las respuestas de un administrador no repiten su nombre ni el identificador en cada carta: el navegador los deriva del dueño pedido.
- Al pie de la tabla hay una fila **"Total"** que suma el coste de precio de todas las cartas que pasan los filtros actuales (binder, propietario/admin, búsqueda y tipo), contando todas las copias, no solo las de la página visible. El total se trunca a la parte entera (sin decimales); las cartas sin precio no cuentan.

A la derecha de esa navegación (arriba y abajo de la tabla) hay un conmutador **Tabla / Imágenes**, disponible para invitados y administradores. En modo **Imágenes** se ve una cuadrícula con **solo las fotos** de las cartas de la página actual: sin nombre, binder, copias, precio ni ningún otro dato visible (el texto alternativo de cada imagen sí lleva el nombre). En ese modo la página se **ensancha** (hasta 1400 px y siempre dejando margen lateral, sin llegar a ocupar toda la ventana) y las celdas miden unos 200 px como mínimo, para que las cartas se lean; las imágenes se piden en versión **normal** (672×936) en lugar de la small. Se respeta todo lo demás: filtros (binder, tipo, propietario), búsqueda, orden, selector de inventario y paginación, así que muestra exactamente las mismas filas que mostraría la tabla. En ese modo no se ven casillas de selección ni botones **−1** / **Eliminar**, y al volver a la tabla todo funciona como antes.

Dos controles siguen disponibles en la cuadrícula:

- **Filtro de tipo:** el mismo desplegable del encabezado de la tabla, dibujado a la derecha justo encima de las imágenes.
- **Botón Pedir:** al pasar el cursor por encima de una carta aparece, **fuera de ella y a su derecha**, un pequeño recuadro con el botón **Pedir** (también aparece al enfocarlo con el teclado; en pantallas sin hover queda siempre visible, dentro de la carta, para no tapar a la vecina). Lo ve el invitado en todas las cartas y el administrador solo en las de otros, igual que en la tabla, y abre el mismo diálogo.

Al actualizar a esta versión, el inventario único anterior pasa solo al administrador principal la primera vez que alguien abre la app. Antes de actualizar conviene exportar una copia desde Upstash. Las sesiones anteriores dejan de valer: hay que volver a iniciar sesión una vez.

## Binders al agregar e importar

- Campo **Binder** (texto libre con sugerencias, formato `AA-001`) en "Agregar carta" e "Importar". Puede ser un binder nuevo.
- Si se deja vacío, las cartas van al binder con menos copias (o `AA-001` si no hay ninguno) y la app informa cuál.
- El importador siempre detecta automáticamente el formato (JSON, CSV o texto plano): no hay que elegirlo.
- Un CSV/JSON con binders (columna `Binder Name` de ManaBox o clave `binder`) los respeta. Si el binder ya existe en el inventario, la app pregunta por cada uno: **Unir** (suma) o **Sobreescribir** (reemplaza el contenido, mismo código).

## Sugerencias al agregar una carta

En "Agregar carta" (solo administradores), al escribir **3 o más letras** de un nombre la caja muestra un desplegable con las **impresiones que existen en Scryfall**, de la más nueva a la más vieja: miniatura, código de set, nombre del set, número de coleccionista, rareza y año (hasta 175, el límite de una consulta; si la carta tiene más, se avisa al pie). Arriba aparecen los **nombres alternativos** que empiezan con lo escrito.

- Al hacer clic en una impresión (o elegirla con las flechas ↑/↓ y **Enter**) se completa la línea con cantidad, nombre, `(SET)` y número, conservando la cantidad ya escrita. Después se pulsa **Agregar** como siempre, así queda guardado ese set y número exactos.
- Si la línea ya tiene un set entre paréntesis no se consulta nada. Un clic fuera o **Esc** cierra la lista; **Enter** sin una impresión resaltada agrega la carta como antes.
- La consulta la hace el servidor (`/api/lookup`, solo administradores) con una **caché de 10 minutos** para no repetir búsquedas mientras se escribe. Si Scryfall limita las consultas o no responde, el formulario sigue funcionando escribiendo el nombre a mano.

## Escanear cartas con la cámara (solo administradores)

Hay dos accesos al escáner:

- **Importar cartas → Escanear cartas:** escaneo múltiple y automático. Al poner una carta en la franja, el escáner la lee solo y la suma; no hay que pulsar "Capturar". Arriba se ve **cuántas cartas van** y el **nombre de la última**. Cada carta confirmada se escribe sola en el cuadro de Importar en el formato `1 Nombre (SET) 123`, sin pulsar "Listo"; **Quitar última** borra la última lectura y **Terminar** cierra el escáner. Después se elige el binder y se pulsa **Importar**.
- **Agregar carta → ícono QR** dentro de la caja de texto: escaneo de una sola carta. Al reconocerla se muestra la miniatura con el set y el número y **la caja de Agregar se completa sola**; **Usar esta carta** cierra el escáner. El usuario elige el binder y pulsa **Agregar**: el escáner no guarda nada por su cuenta.

Cómo funciona:

- Usa la **cámara trasera** del celular (`facingMode: environment`) y la **webcam** en la computadora. El navegador pide el permiso recién al abrir el escáner, nunca al cargar la página.
- La carta se coloca dentro del recuadro. La **franja amarilla** marca el nombre y la **franja celeste** la zona del código de colección. La franja celeste es orientativa: si la carta no llena el recuadro, el escáner **busca la línea real** en la parte baja y la marca con un **recuadro verde**.
- La identificación usa varias señales, en este orden:
  1. **Código inferior** (número, set e idioma) en cartas modernas: resuelve la impresión exacta sin depender del idioma ni de la posición del nombre. Esto cubre cartas en **Phyrexian**, **Secret Lair** y otros idiomas. Antes del OCR el recorte se ajusta a la línea encontrada, se pasa a **texto negro sobre fondo blanco** y se prueba primero esa zona y después un recorte más amplio. Los números se corrigen ante confusiones típicas del OCR (`O`/`Q`/`D` por `0`, `I`/`L` por `1`, `Z` por `2`, `S` por `5`, `B` por `8`, `G` por `6`) y se quitan los ceros a la izquierda que Scryfall no usa (`0395` → `395`). Una lectura se considera segura solo si trae **set, número e idioma impreso**; si falta el idioma o algo no coincide, el escáner lee el nombre y lo contrasta antes de agregar. Si el número no existe para esa carta pero está a **un dígito** de una impresión real (por ejemplo `209` → `289`), usa esa impresión en lugar de inventar otra carta.
  2. **Nombre corregido + número**: si la carta es vieja y no imprime el set, el OCR lee el nombre y el número; el servidor corrige el nombre y busca la impresión que coincide con ese número. Si el número leído no coincide con ninguna impresión, **no se agrega otra impresión solo por el nombre**.
  3. **Símbolo de expansión**: último recurso para cartas viejas con el nombre ilegible. Compara el símbolo contra los íconos de los sets y lo cruza con el número. El catálogo de símbolos se carga solo si hace falta.
  Si nada alcanza, queda el nombre difuso y el panel manual.
- El escaneo es **continuo**: la cámara mira la tarjeta cada pocos cientos de milisegundos, espera a que la imagen se quede quieta y solo hace OCR cuando la imagen cambió (o cada 3 segundos). Hace la lectura del código sobre la línea detectada y, si hace falta, sobre un recorte más amplio; lee el nombre solo cuando el código no alcanza o la lectura es dudosa. Mientras la misma carta siga enfrente no repite el OCR. Si la carta se mueve durante la lectura, descarta el resultado y lo intenta de nuevo.
- **No se duplica la misma carta**: una vez agregada, se ignora mientras siga enfrente. Cuando la sacas, se libera y puedes escanear otra (incluso la misma carta de nuevo).
- Si la lectura falla, el escáner sigue intentando solo. Los botones **Subir foto** y **Escribir nombre** quedan como alternativas manuales, pero no son parte del flujo normal.
- La cámara y el OCR se apagan al cerrar el escáner. El motor OCR (unos 6,6 MB en la primera lectura) se descarga **solo al abrir el escáner**, no en la carga inicial, y se reutiliza mientras el cuadro está abierto.
- La cámara necesita **HTTPS o localhost**. Si la app se abre por `http://192.168.x.x` en el celular, el navegador no dará acceso; en ese caso se puede subir una foto.
- El motor y el modelo están **self-hosted** en `public/tesseract/` (`worker.min.js`, los tres cores LSTM —relaxed SIMD, SIMD y sin SIMD— y `eng.traineddata.gz`), sin CDN. Al actualizar `tesseract.js`, hay que volver a copiar esos archivos.
- Límites: la luz, los reflejos, los foils y las cartas en español pueden requerir corrección manual. En cartas viejas sin set impreso se usa **nombre + número**; si el nombre también es ilegible, el **símbolo** puede ayudar, pero no siempre alcanza, y una carta vieja en un idioma no inglés puede necesitar corrección manual. La impresión elegida puede no ser exactamente la física; se muestra el set y el número para corregirla antes de agregar. Si un reflejo tapa el código, el escáner prefiere **no agregar nada** antes que agregar una carta equivocada; en ese caso conviene usar **Subir foto** o **Escribir nombre**. No se detecta foil.

## Pestañas y pedidos de cartas

Debajo del encabezado hay dos pestañas para todos y una tercera solo para administradores: **Inventario** (todo lo de siempre), **Solicitadas** (pedidos de cartas) y **Exportar**.

- **Pestaña Exportar (solo administradores):** permite elegir **uno o varios administradores** y **uno o varios binders** con casillas; los botones **Todos / Ninguno** marcan o desmarcan en bloque. El resumen muestra cuántas **cartas** y **copias** entran, y **Exportar CSV** descarga un archivo con todas las copias de esa selección (no solo una página). Las columnas usan los mismos nombres que acepta la importación (`Binder Name`, `Name`, `Set code`, `Quantity`, `Price`, `Currency`…), así que el archivo se puede volver a importar; los valores con comas, comillas o saltos de línea se escapan y el archivo lleva BOM para que Excel lo abra como UTF-8. La selección se hace sobre las cartas ya cargadas en el navegador; al abrir la pestaña se piden los inventarios que falten (por administrador y con ETag) para poder ofrecer la selección completa.

- **Pedir una carta:** botón **Pedir** en cada fila del Inventario. El administrador lo usa para pedirle una carta a **otro** administrador (su nombre sale de la sesión, sin formulario); el invitado elige a qué administrador se la pide en un selector y escribe **su nombre**, que se recuerda en ese navegador.
- El pedido llega a la pestaña Solicitadas del destinatario. Si se repite el mismo pedido (mismo remitente y misma carta) se suman las copias (máximo 999 por pedido).
- El selector del diálogo marca quién tiene la carta y en qué binder (según los datos ya cargados en la pantalla); si el invitado elige a un administrador sin copias de esa carta, aparece un aviso (aunque puede enviar el pedido igual). El servidor no cambia su validación: el pedido es válido aunque el destinatario no la tenga.
- **Pestaña Solicitadas del administrador:** arriba **"Cartas que te pidieron"** (quién la pidió, cuántas copias y en qué(s) **binder(s)** de tu inventario está esa carta; "—" si no la tienes) y abajo **"Cartas que pediste a otros"**, con un botón para cancelar los tuyos. Con **Aceptar** el servidor quita las copias pedidas de tu inventario (las filas que quedan en 0 se eliminan y los conteos de binders bajan) y borra el pedido; **Rechazar** solo lo borra. Si no tienes ninguna copia de la carta, no se puede aceptar.
- **Historial de cartas entregadas:** debajo de lo anterior, el registro de los pedidos que **tú aceptaste**. Para que no ocupe casi nada en la base de datos, cada entrada guarda solo el **nombre de la carta** y **quién la pidió** (sin copias, fecha, set ni binder), se muestran lo más nuevo primero y se conservan las **últimas 300** por administrador. Se ve **paginado** igual que el Inventario (20/40/80 por página, con el Pager arriba y abajo de la tabla); el corte se hace en el navegador con los datos ya cargados. Es de solo lectura: rechazar o cancelar un pedido no lo agrega al historial.
- El invitado solo ve una ayuda en esa pestaña: la lista de pedidos es privada del administrador que los recibió.
- Pedidos en `/api/requests` con validaciones en el servidor (quién pide sale de la sesión, destinatario debe existir, invitado solo llama al POST; PATCH aceptar solo el destinatario; DELETE rechazar/cancelar el destinatario o quien pidió).

## Imágenes y reversos de cartas

Los invitados ven la imagen de la carta al pasar el cursor (en celular, al tocar el nombre). Las imágenes no se guardan: se arman con el Scryfall ID desde `cards.scryfall.io`. La vista **Imágenes** (cuadrícula del inventario) usa exactamente el mismo resolutor (`lib/cardImage.js`): la versión **normal** (672×936) para que el texto de la carta se lea al tamaño de la celda, carga diferida (`loading="lazy"`, `decoding="async"`), solo la cara frontal y, si una imagen falta o falla, un marco vacío con la misma proporción sin reintentos; solo se consulta la API de Scryfall (una petición cada 100 ms, pausa de 60 s ante 429) cuando una carta no tiene Scryfall ID. El tooltip de la tabla sigue usando la versión **small** primero y la normal después. El reverso solo se muestra si la carta tiene `hasBack`, un dato que el servidor consulta a Scryfall al importar o agregar cartas. El tipo de carta (columna Tipo) también sale de Scryfall y se muestra sin subtipos: "Legendary Creature — Elf Druid" se ve como "Legendary Creature". Junto con esos datos se guardan los **colores**, la **identidad de color**, el **coste de maná convertido (cmc)**, el **coste impreso**, las **legalidades por formato** (`legalFormats`, `bannedFormats`, `restrictedFormats`), los datos de `is:` (reprint, reserved, layout, marco, acabados, tipo de set, promos, juego, etc.), el texto de reglas y de ambientación, artista, palabras clave, fuerza/resistencia/lealtad, año, borde, marca de seguridad, idioma y juegos, que usan los filtros de la búsqueda con sintaxis de Scryfall; también el `oracleId` y los `illustrationIds` (de cada cara) que usan los tags de Scryfall/Tagger y los filtros `is:` remotos. Si hay cartas sin esos datos (por ejemplo las guardadas antes de esta versión), usa el botón **Actualizar datos de cartas** del panel desplegable de administradores: el backfill completa todos esos campos (las filas viejas se vuelven a consultar a Scryfall si les falta alguno de los datos nuevos). Una carta que Scryfall no reconoce queda como revisada y **sin colores** (no aparece en los filtros de color hasta que se corrija a mano borrándola y agregándola de nuevo).

## Estructura del código

- `app/page.js`: pantalla principal (estado, filtros, orden, paginación, agregar e importar, pestañas y pedidos).
- `app/api/*`: la API (`cards`, `lookup`, `tags`, `import`, `backfill`, `users`, `requests`, `login`, `logout`). Cada archivo explica arriba qué hace.
- `components/`: partes de la pantalla (Login, panel de administradores, caja de agregar con sugerencias, escáner de cartas, vista previa de carta, cuadrícula de imágenes, paginación) y `Taskbar.js` (barra de tareas decorativa con reloj, parte del tema XP).
- `lib/`: lógica sin pantalla. `db.js` (Redis e inventario), `search.js` (parser de la búsqueda con sintaxis de Scryfall, legalidades, `is:`, claves locales y remotas), `tags.js` (resolución y caché de tags de Scryfall/Tagger, `is:` remotos y claves de Scryfall no locales), `auth.js` y `users.js` (sesión y administradores), `requests.js` (pedidos de cartas e historial de aceptados), `parse.js` (importación), `scanText.js` (limpieza del OCR y formato de las líneas escaneadas), `scryfall.js` y `cardImage.js` (reversos, tipos, colores, IDs de Oracle/ilustración e imágenes), `printings.js` (sugerencias de impresiones y búsqueda difusa del escáner), `shared.js` (utilidades comunes) y `api.js` (llamadas del navegador).

## Favicons y privacidad

La página lleva los favicons del tema (icono en el navegador, pantalla de inicio de Android y icono de Apple para "Agregar a inicio"): `app/favicon.ico` y en `public/` los PNG de 16/32 px, `apple-touch-icon.png`, los android-chrome de 192/512 px y `site.webmanifest` (nombre "Caos Sorter", colores del tema). Como es una app **privada**, no se indexa en buscadores: `public/robots.txt` prohíbe rastrear todo y el HTML lleva `<meta name="robots" content="noindex, nofollow">`.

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

Las pruebas automáticas del agente (compilar + probar la API con un Redis simulado y un Scryfall simulado + render en jsdom) viven **fuera del repositorio**: no se instalan ni afectan al despliegue. Nunca se prueban contra el Upstash real ni el Scryfall real: solo con valores de prueba.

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
