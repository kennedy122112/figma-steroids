# Changelog

Cambios de cada versión de figma-steroids. Formato basado en
[Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y versionado
[semántico](https://semver.org/lang/es/).

Casi todas las correcciones salen de pruebas reales contra Figma Desktop con Claude Code y
OpenCode: cuando una skill falla o le cuesta algo, se corrige la skill.

## [0.27.1] - 2026-12-28

### Corregido
- **«Pedir a la IA» se quedaba en «Preparando…» en archivos grandes** con una librería. Buscar los
  componentes ahora tiene un tope de tiempo, no recorre las capas ocultas y el pedido siguiente continúa
  donde se quedó. En un archivo real con más de 20.000 instancias pasó de colgarse a menos de 2 segundos.
- La IA ve primero los componentes que ya usa la pantalla, después los demás y al final los iconos. Las
  piezas internas de la librería (las que empiezan por «.» o «_») ya no se ofrecen.

## [0.27.0] - 2026-12-28

### Añadido
- **«Pedir a la IA» con varias pantallas**: selecciona hasta 5 y el cambio se hace en todas, cada una en
  su copia. Se aplican juntas y un solo Ctrl+Z las devuelve.
- **Tus librerías de componentes**, en los ajustes de «Pedir a la IA»: abre una vez el archivo de tu
  librería, guárdala, y la IA podrá usar sus componentes en cualquier otro archivo.
- **Google Gemini directamente**, con tu clave de Google AI Studio y sin pasar por OpenRouter.

### Seguridad
- **La clave guardada va cifrada** (AES-256-GCM) con una contraseña que pones tú y que no se guarda. Ni
  la contraseña ni la clave salen de la ventana del plugin, así que un asistente conectado solo puede
  ver los datos cifrados. Si tenías una guardada sin cifrar, el plugin te pide la contraseña y la
  convierte, o la borra si quitas «Recordar en este equipo».

### Corregido
- **La IA del plugin no usaba tus componentes.** Solo miraba la página actual y las llamadas
  «Componentes» o parecido. Ahora encuentra los de cualquier página y los de librerías que ya uses en el
  archivo, los prefiere a dibujar, y si dibuja a mano uno que ya tienes, el plugin se lo dice. También
  usa las variables y los estilos de librería que el diseño ya tenga.
- La ventana pequeña del plugin quedaba cortada al seleccionar varios elementos.
- Cada comando del chat dejaba un temporizador de 25 segundos sin cancelar.

## [0.26.0] - 2026-12-24

### Añadido
- **Pedir cambios a una IA desde el propio plugin** (opcional). Con tu clave de Claude, OpenAI u
  OpenRouter eliges el modelo, escribes el pedido y ves su costo aproximado. El modelo solo puede usar
  una lista cerrada de acciones de diseño, nunca código libre. La clave se borra al cerrar el plugin,
  salvo que marques «Recordar en este equipo». Trae ideas para empezar con un clic y, si la
  revisión encuentra algo, un botón para pedir que lo corrija.
- **Interruptor «Proponer en una copia»** (encendido de fábrica): los cambios se hacen al lado y tú
  decides si se aplican al original, que conserva sus IDs y enlaces de prototipo. Apagado, se cambia
  el elemento directamente. En ambos casos se deshace con un solo Ctrl+Z.
- **Interruptor «Duelo de modelos»**: el mismo pedido a dos o tres modelos, cada uno en su copia, con
  su costo, su tiempo y los avisos de nuestra revisión automática.
- **Interruptor «Tu chat propone en una copia»** (apagado de fábrica), en la ventana pequeña del plugin.
  Sirve para Claude Code, Codex o el chat que uses, sin configurarlo: lo que cambia en una pantalla que
  ya existía va a una copia al lado, y tú eliges **Aplicar**, **Ver** o **Descartar**. Al aplicar, la
  pantalla sigue siendo la misma, con sus comentarios y enlaces de prototipo, y se deshace con Ctrl+Z.
  Las pantallas que ya existían no se pueden borrar desde el chat mientras esté encendido. Los
  componentes, variables y estilos son de todo el archivo y se cambian directamente.
- **Interruptor «Varias propuestas para comparar»** (apagado de fábrica): tu chat hace 2 o 3 diseños
  distintos de lo que pidas, cada uno en su copia, y los comparas en el plugin con su miniatura, su
  idea y la revisión. Al elegir uno, los demás se quitan y el interruptor se apaga solo. Para no gastar
  de más ni poner lento Figma: 3 pantallas a la vez como máximo, y una sola propuesta si la pantalla
  pasa de 1.000 capas. También sirve para pantallas nuevas.

## [0.25.0] - 2026-12-24

### Añadido
- **Los scripts recuperan solos la conexión con Figma.** Con la computadora muy cargada, figma-cli
  podía cambiar su clave y desde ahí fallaba todo con «Not connected to Figma». Ahora se detecta, se
  reinicia y se repite el comando, solo cuando es seguro que no llegó a ejecutarse. También vuelven a
  encender figma-cli si se apagó por inactividad y, si el plugin está cerrado, lo dicen.

## [0.24.0] - 2026-12-24

### Añadido
- **Revisión automática al pasar a alta fidelidad** (`review.mjs`, solo lectura): contraste, tamaño de
  lo que se toca, textos cortados o pequeños y lo que quedó fuera del design system. Agrupa los
  avisos iguales y propone la variable o la variante del propio archivo que lo arregla. También se
  puede ejecutar aparte, y `hifi.mjs --no-review` se la salta.

## [0.23.0] - 2026-12-24

### Corregido
- **Repetir un script ya no pierde trabajo.** `screens.mjs`, `hifi.mjs`, `wireframe.mjs` y
  `responsive.mjs` borraban la pantalla anterior antes de dibujar la nueva. Ahora la quitan solo
  cuando la nueva está terminada y, si tenía cambios hechos a mano, la guardan como «· anterior».
- **Con Figma detrás de otra ventana, los scripts ya no se quedan parados.** Cargaban la fuente texto
  por texto y Figma congela esas cargas a partir de la sexta. Ahora piden cada fuente una sola vez:
  7 pantallas pasan de casi 2 minutos a 9 segundos. Aplica también a la auditoría.
- Si figma-cli repetía un comando que ya había terminado, se perdía el aviso de la pantalla guardada.
- `hifi.mjs` perdía los enlaces puestos dentro de una pieza (una pestaña, el texto de una fila) al
  cambiarla por el componente, y con `--id` rompía los que llegaban desde las demás copias.
- Los textos de ejemplo del componente («Card description») quedaban a la vista cuando la pieza
  tenía menos textos, y los que no cabían desaparecían sin aviso (ahora, en `textsDropped`).
- La etiqueta de un campo ocupaba el sitio del valor si el componente solo tenía uno.

### Añadido
- `hifi.mjs`: cada chip toma la variante de su estado; los filtros quedan neutros.
- `hifi.mjs --create-missing`: crea con las variables del archivo la barra de pestañas (con iconos
  de Lucide y una variante por pestaña activa), el avatar y la imagen que falten.
- `hifi.mjs` reintenta cada pantalla, sigue con las demás si una falla y termina con error si faltan
  pantallas o enlaces.
- Los textos se escriben por la propiedad del componente cuando la tiene.

## [0.22.1] - 2026-11-21

### Corregido
- **Los wireframes podían quedarse sin prototipo.** Al volver a dibujar el flujo, cada pantalla
  rehecha borraba los enlaces que llegaban a ella, y si una fallaba (un corte del plugin) el script
  se paraba antes de rehacer los enlaces, sin avisar. Ahora cada pantalla se reintenta, los enlaces
  se rehacen siempre (buscando las pantallas por nombre) y se comprueba cuántos quedaron en Figma;
  si faltan, termina con error y lo dice.
- Dos enlaces desde el mismo botón o fila se pisaban: el segundo borraba el primero.
- Figma crea solo un punto de inicio «Flow 1» con el primer enlace y rechaza dos en la misma
  pantalla: `screens.mjs` y `hifi.mjs` fallaban al poner el suyo. Ahora lo sustituyen.

### Añadido
- `screens.mjs --links-only`: rehace solo enlaces, flechas y notas, sin redibujar.
- Pruebas de los enlaces del prototipo con el Figma simulado, que ahora imita el «Flow 1»
  automático y el rechazo de puntos de inicio repetidos.

## [0.22.0] - 2026-11-21

### Añadido
- **De wireframe a alta fidelidad** (`figma-wireframe/scripts/hifi.mjs`): copia cada pantalla del
  flujo y cambia las piezas del kit por los componentes del design system (con sus textos, ancho y
  enlaces), vincula los grises a variables (fondo, tarjeta, apagado, texto, borde), aplica estilos
  de texto y tokens de espaciado y radio, y pasa el prototipo a las copias. `--dry-run` enseña el
  plan; `--map` elige a mano un componente o deja una pieza en wireframe. Funciona con variables
  por función (`background`, `foreground`…) y con paletas por escala (`neutral/0…900`), eligiendo
  los grises por su valor. Probado en Figma real con un flujo de 7 pantallas.
- **Pruebas sin Figma**: un Figma simulado (`tests/helpers/figma-mock.mjs`) que imita la parte de
  la Plugin API que usan los scripts y la forma en que `figma-cli eval` devuelve el resultado. Cubre
  la auditoría, `resolve` y la alta fidelidad; corre en `npm test` y en CI.

### Cambiado
- **La auditoría y `resolve` trabajan por lotes**: cada página, de 15 en 15 pantallas de primer
  nivel (`--batch`), y unen los resultados. En archivos grandes ya no chocan con el corte de 25 s
  del plugin ni dejan el trabajo a medias. El informe es el mismo (más `batches`). Repetir un lote
  es seguro: lo ya vinculado no se vuelve a tocar.

### Corregido
- `audit --fix` podía perder la vinculación de un relleno si el mismo nodo tenía otro relleno
  vinculable después.

## [0.21.0] - 2026-11-21

### Cambiado
- **figma-cli fijado a la versión probada.** Todo el proyecto se probó con el commit `0ff8772` de
  figma-cli (2.2.5), que nunca se publicó en npm: `npm install -g figma-ds-cli` instalaba 2.2.1 y,
  desde el 19 de noviembre, 2.4.0, ninguna de las dos probada. Ahora `setup`, la dependencia del
  paquete y todas las instrucciones instalan ese commit exacto, como `.tar.gz` por https (sin git ni
  SSH) desde el fork de respaldo `kennedy122112/figma-cli`.
- `setup` avisa si el figma-cli ya instalado es de otra versión, sin cambiarlo.

### Añadido
- Campo `figmaCli` en `package.json` como única fuente de la versión, y comprobación en
  `validate`: falla si la dependencia o alguna instrucción apuntan a otro origen.
- CONTRIBUTING: cómo actualizar figma-cli.

## [0.20.0] - 2026-11-06

### Añadido
- **De la idea a wireframes** en `figma-wireframe`: la IA propone el mapa de pantallas, y al
  aprobarlo `scripts/screens.mjs` las dibuja desde un JSON con un kit de componentes de wireframe
  (`scripts/kit.mjs`: Botón, Botón principal, Campo, Tarjeta, Fila, Imagen, Visor de cámara, Barra
  superior, Pestañas, Chip, Avatar), con auto-layout, en el orden del flujo, con flechas, "lleva a"
  debajo de cada pantalla y enlaces de prototipo navegables. Una llamada por pantalla (límite de
  25 s del plugin) y sin duplicar al repetir.

### Probado
- Idea "control biométrico fácil para el registro de asistencia" (app móvil del empleado): 7
  pantallas y 12 enlaces de prototipo en 26 s.

## [0.19.0] - 2026-11-06

### Añadido
- Skill **`figma-wireframe`** con `scripts/wireframe.mjs`: pasa una pantalla a wireframe (baja
  fidelidad) en una copia a su derecha, sin tocar la original y conservando el auto-layout, los
  textos y las instancias, así que sigue siendo editable. Aspecto `wirebox` (por defecto, como Wire
  Box): todo en blanco con una línea de 1 px de color en cada caja, iconos en contorno y textos en
  Roboto Regular. Aspecto `suave`: oscuros en gris suave y textos con su fuente. Imágenes → caja con
  una X, sin sombras ni degradados. Estilos: gris (por defecto), rosa, azul, verde, dorado, carbón y blueprint. La skill
  también explica cómo diseñar directamente en wireframe. Idea inspirada en Wire Box (Help Scout),
  con código propio.

### Probado
- En pantallas reales de un proyecto (formulario y carga de documentos, en gris y blueprint): misma
  estructura y textos en 1,3 s por pantalla; imágenes → caja con X.

## [0.18.0] - 2026-10-27

### Añadido
- **Antigravity** como plataforma: skills en `.agents/skills` (proyecto) y `~/.gemini/config/skills`
  (global), y el bloque de instrucciones en `AGENTS.md` / `~/.gemini/GEMINI.md`. Rutas tomadas de la
  documentación que trae el propio Antigravity (skill `agy-customizations`). Antigravity no tiene
  subagentes: los agentes van como roles en las instrucciones. `setup` lo detecta solo
  (`~/.gemini/antigravity`) e `init --ai antigravity` lo instala.

### Cambiado
- El mensaje final de `init` y el bloque de instrucciones recomiendan el plugin de figma-steroids
  en lugar de FigCli.

### Probado
- Instalación global en un Antigravity real (Windows): 9 skills en `~/.gemini/config/skills` sin
  tocar las skills propias del usuario, y el bloque en `GEMINI.md`.

## [0.17.0] - 2026-10-27

### Añadido
- `figma-build-ui/scripts/responsive.mjs`: crea las versiones tablet (768) y móvil (390) de una
  pantalla de escritorio, a su derecha y sin tocar la original. Oculta el menú lateral por debajo
  de 1024 px, pasa las tarjetas a 2 columnas o en columna, apila las filas mixtas, hace saltar de
  línea las barras de herramientas, encoge las barras de los gráficos y oculta la cabecera de las
  tablas en móvil. Es una primera pasada para afinar después.
- `figma-consistency-audit/scripts/resolve.mjs`: resuelve en bloque lo que la auditoría deja para
  decidir: redondear el espaciado a la escala (`--round-spacing`, máx. 2 px), añadir un valor a la
  escala (`--add-spacing`), usar una variable para un color (`--color`) y aplicar o crear un estilo
  de texto (`--text`).

### Cambiado
- La auditoría y `resolve` entran también en los componentes: corregir uno arregla sus instancias.

### Probado
- Dashboard de prueba: tras resolver, espaciado al 99 % y texto al 68 % del sistema; versiones de
  768 y 390 px sin nada fuera de la pantalla.

## [0.16.0] - 2026-10-27

### Añadido
- `figma-consistency-audit/scripts/componentize.mjs`: convierte copias hechas a mano (botones,
  badges, inputs…) en un componente con variantes y sustituye cada copia por una instancia, en su
  sitio, con su texto y su tamaño. Agrupa por aspecto y nombra cada variante con su color del
  sistema; `--dry-run` muestra el plan. Va en fases (analizar, crear, sustituir por lotes de 8)
  para no pasar de los 25 s por llamada del plugin, y es seguro repetirlo: reutiliza el componente
  y solo procesa las copias que quedan.

### Probado
- En el dashboard de prueba: 22 badges → componente `Badge` con 7 variantes y 10 botones →
  `Botón dashboard` con 5 variantes. Las dos pantallas quedan idénticas píxel a píxel (PSNR ∞).

## [0.15.0] - 2026-10-26

### Añadido
- Skill **`figma-consistency-audit`** con `scripts/audit.mjs`: revisa todas las páginas del archivo
  frente al design system. Agrupa por valor los colores, textos, espaciados y radios que no usan
  el sistema, con la variable o el estilo exacto (si existe) o el más cercano; detecta copias de
  componentes que deberían ser instancias y botones, inputs o chips dibujados a mano. Da la
  cobertura del sistema en %. `--fix` vincula solo las coincidencias exactas, sin cambiar el aspecto.

### Cambiado
- `figma-build-ui`: si el archivo no tiene design system, pregunta qué estilo usar (importar tus
  colores, un estilo base neutro con variables o una referencia) en lugar de usar shadcn por su
  cuenta. shadcn solo si el usuario lo pide.

### Probado
- Auditoría en un archivo real (3 páginas, 930 elementos): 4 s. `--fix` vinculó 475 espaciados,
  35 textos y 5 radios sin cambiar el aspecto; la cobertura de espaciado pasó del 1 % al 57 % y la
  de texto del 43 % al 56 %.

## [0.14.0] - 2026-10-26

### Añadido
- `figma-steroids setup`: la instalación en un solo comando, en Windows, macOS y Linux. Comprueba
  Node.js, instala figma-cli si falta, pone las skills en cada IA que encuentra (Claude Code, Codex,
  OpenCode, Cursor; sin duplicar si Claude Code ya tiene el plugin), copia el plugin de Figma, deja
  la ruta del `manifest.json` en el portapapeles, abre su carpeta y espera a que el plugin se conecte.
  Opciones `--ai`, `--no-cli`, `--no-open`, `--wait` y `--dry-run`.
- Pruebas de `setup` (detección de IAs, portapapeles y explorador por sistema) y CI ejecuta
  `setup --dry-run` en los tres sistemas.

### Cambiado
- README más corto: qué es, cómo funciona e instalación en 2 pasos; las novedades por versión
  quedan solo aquí.

### Probado
- `setup` en Windows 11: skills en Claude Code, Codex y OpenCode, ruta en el portapapeles, carpeta
  abierta y conexión con el plugin en 4 s. macOS y Linux: pruebas automáticas en CI.

## [0.13.0] - 2026-10-25

### Añadido
- `scripts/from-url.mjs` y `figma-steroids from-url`: de la URL a Figma en un comando. Abre la
  página con Playwright (Edge, Chrome o Chromium), lee los estilos de texto de Figma, ejecuta
  `domToFigmaAsync`, guarda el resultado y lo renderiza con `render-tree`. `--dry-run` solo lee.
- Los iconos SVG que no se identifican se copian del código, con los colores ya resueltos, y se
  dibujan como vector en su sitio (`out.svgs`, `scripts/place-svgs.mjs`, automático en
  `render-tree`).

### Corregido
- `render-tree.mjs`: mover una pieza dentro de su padre se reintenta si la conexión falla un
  momento (antes se paraba en la última pieza).

### Probado
- Dashboard de DentaFlow con `from-url`: lectura en 3 s, 56 piezas, logo e icono de ajustes
  propios como vectores.

## [0.12.0] - 2026-10-25

### Añadido
- Librería de iconos del proyecto (lucide o Material Symbols): `figma-design-system` la detecta y
  la anota, `figma-build-ui` la usa en `<Icon>` y `figma-to-code` traduce cada icono al
  componente de la librería del código.
- `dom-to-figma.js`: reconoce Material Symbols (outlined, rounded, sharp, relleno), Material
  Icons y `<mat-icon>` (texto o `fontIcon`) por su nombre, y los SVG sin nombre comparando su
  forma con lucide (`domToFigmaAsync`, umbral `minScore`). El informe da el parecido, las
  alternativas y el texto cercano de cada icono.

### Probado
- Dashboard de DentaFlow con iconos: 17 de 18 reconocidos por forma; 56 piezas, sin copias.

### Corregido
- `render-tree.mjs`: las piezas que son un solo texto o icono ya no fallan ("must start with
  <Frame>"), y los iconos cuentan más al partir el árbol para que ninguna pieza supere los 90 s.

## [0.11.0] - 2026-10-25

### Probado
- `figma-from-code` con una pantalla real: el dashboard de DentaFlow (proyecto clinica-dent,
  HTML + CSS, 1440×960, ~330 nodos). Resultado prácticamente idéntico al original.

### Añadido
- `scripts/render-tree.mjs`: renderiza pantallas grandes pieza a pieza, borra las copias que
  dejan los reintentos de figma-cli y repite las piezas que superan los 90 s.
- `dom-to-figma.js`: tablas, CSS grid, márgenes (también `margin: auto`) como espaciadores,
  proporciones distintas entre hijos que crecen, textos de una línea con `w="hug"`, árbol de
  piezas (`tree`) y solo variables de color con un prefijo genérico.

### Corregido
- El color del texto ya no sube hasta el `body` cuando un elemento más cercano declara un color
  fijo.
- Un padre "hug" con hijos "fill" (inválido en Figma) ahora lleva su ancho real.

## [0.10.0] - 2026-10-25

### Añadido
- Skill **`figma-from-code`**: reconstruye en Figma una pantalla que ya existe en el código, a
  partir del DOM renderizado. Script `scripts/dom-to-figma.js` (auto-layout, variables leídas
  del CSS, estilos de texto, instancias de componentes, Shadow DOM y `<slot>`), render en dos
  pasos (layout y luego instancias con `--parent`), vinculación de radios y espaciado por valor
  e informe de lo no mapeado.
- El validador comprueba la sintaxis de los scripts de las skills.

### Probado
- Ida y vuelta Figma → React → Figma con la tarjeta de perfil, y la misma lectura en Lit y en
  HTML/CSS: misma estructura, sin colores sueltos.

## [0.9.0] - 2026-10-25

### Añadido
- Adaptador **HTML + CSS + JavaScript** sin framework para `figma-to-code` (`stacks/html.md`):
  HTML semántico, tokens como variables CSS, modificadores de clase, modo oscuro y Web
  Components nativos si el proyecto ya los usa.

### Probado
- `figma-to-code` en **React 19 + Vite 8 + Tailwind 4**, **Lit 3 + TypeScript** y **HTML/CSS/JS**,
  además de Angular: la misma tarjeta coincide con Figma con menos de 1 px y el modo oscuro
  funciona en los cuatro.

### Cambiado
- QA visual: medir dentro del `shadowRoot` en Web Components y terminar las transiciones antes
  de leer colores tras cambiar de tema.
- Adaptador de Lit: propiedades `Array` desde JSON, modo oscuro a través del Shadow DOM, bordes
  que no ocupan espacio y decoradores según la configuración de TypeScript.

## [0.8.0] - 2026-10-25

### Añadido
- **Modo claro / oscuro** en `figma-design-system`: modos `Light`/`Dark` en planes de pago, o
  una colección paralela `… · Dark` en el plan gratuito (que solo permite un modo por
  colección); vista previa en una copia del diseño con `figma-cli use`; revisión de contraste;
  exportación de bloques `:root` / `.dark`.
- `figma-to-code`: cómo llevar el tema oscuro a Tailwind v4 (`.dark` y `@custom-variant`).

## [0.7.0] - 2026-10-25

### Añadido
- **Plugin de Figma propio** (`figma-plugin/`), basado en FigCli: archivo conectado, selección
  con ID para copiar, registro de actividad (lecturas, nodos creados / modificados / borrados,
  errores), botón de **pausa**, **Ver en el lienzo**, registro guardado por archivo y botón
  para copiarlo.
- Comando `figma-steroids plugin`: copia el plugin a `~/.figma-steroids/figma-plugin` y
  muestra la ruta de su manifiesto.
- `figma-connect` sabe qué hacer si el usuario pausa o si hay dos plugins abiertos.

### Corregido
- El manifiesto usa el permiso de red de FigCli: Figma rechaza `127.0.0.1` en
  `devAllowedDomains`.

## [0.6.0] - 2026-10-25

### Añadido
- `figma-design-system` completa el sistema: escala de espaciado, estilos de texto y un
  componente `Button` con variantes, tamaños y estados.
- `figma-build-ui` usa los estilos de texto y el espaciado cuando existen.
- README: sección "Probado en".

## [0.5.2] - 2026-10-25

### Corregido (prueba en Claude Code)
- `figma-build-ui`: controles interactivos de 44 px mínimo, copiar las medidas de botones
  sueltos existentes, icono alineado arriba en filas de varias líneas y títulos con truncado.
- `figma-to-code`: cargar todos los pesos de la fuente que usa el diseño.

## [0.5.1] - 2026-10-25

### Corregido (pruebas en OpenCode Desktop)
- `figma-connect`: daemon con el token desincronizado.
- `figma-build-ui`: cómo leer los valores de las variables, `bind radius`, `justify="between"`
  ignora `gap` y comprobación de rellenos, trazos y radios vinculados.
- `figma-a11y-review`: falsos positivos conocidos.
- `figma-to-code`: extender componentes de forma compatible y avisar de los servidores que se
  quedan corriendo.

## [0.5.0] - 2026-10-25

### Añadido
- Skill `figma-setup`: primer arranque sin terminal (Node.js, figma-cli, Figma, plugin).
- README: tabla "¿Dónde funciona?" (apps locales sí; chat y nube no).

## [0.4.1] - 2026-10-25

### Corregido (primera prueba real en Figma y en Angular)
- `figma-build-ui`: `rounded` solo acepta números, `eval` con la API async.
- `figma-a11y-review`: auditoría por nodo y `a11y focus`.
- `figma-to-code`: qué variable usa cada nodo, tipografía, bordes que no ocupan espacio,
  interlineado y QA visual midiendo.

## [0.4.0] - 2026-10-25

### Añadido
- Plugin para **Codex** (`plugin.json` portable y `.agents/plugins/marketplace.json`) y
  manifiesto para **Cursor** (`.cursor-plugin/`).

## [0.3.0] - 2026-10-25

### Añadido
- Instalador `figma-steroids init` para **Claude Code, Codex, OpenCode, Cursor** y el destino
  universal, con `update`, `uninstall`, `list`, `--global`, `--dry-run` y `--force`.
- Tests del instalador en Windows, macOS y Linux.

## [0.2.1] - 2026-10-25

### Cambiado
- README rediseñado: badges, banner, diagrama, tablas y solución de problemas.

## [0.2.0] - 2026-10-25

### Añadido
- Skill `figma-to-code` con adaptadores para Angular, React, Lit y uno genérico.

## [0.1.0] - 2026-10-25

### Añadido
- Primera versión: 5 skills, 3 agentes, plugin de Claude Code, plantillas, guía de
  contribución y validador.

[0.27.1]: https://github.com/kennedy122112/figma-steroids/compare/v0.27.0...v0.27.1
[0.27.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.26.0...v0.27.0
[0.26.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.25.0...v0.26.0
[0.25.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.24.0...v0.25.0
[0.24.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.23.0...v0.24.0
[0.23.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.22.1...v0.23.0
[0.22.1]: https://github.com/kennedy122112/figma-steroids/compare/v0.22.0...v0.22.1
[0.22.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.20.0...v0.21.0
[0.20.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.19.0...v0.20.0
[0.19.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.17.0...v0.18.0
[0.17.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.5.2...v0.6.0
[0.5.2]: https://github.com/kennedy122112/figma-steroids/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/kennedy122112/figma-steroids/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/kennedy122112/figma-steroids/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/kennedy122112/figma-steroids/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/kennedy122112/figma-steroids/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/kennedy122112/figma-steroids/releases/tag/v0.1.0
