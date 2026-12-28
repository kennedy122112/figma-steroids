/**
 * Plugin figma-steroids: puente con el daemon de figma-cli (modo Safe) con
 * registro de actividad, pausa, selección con ID y archivo conectado.
 *
 * El protocolo con el daemon es el mismo que el del plugin FigCli de figma-cli:
 * la UI abre el WebSocket y reenvía aquí los mensajes `eval` / `eval-batch`.
 * Se añade lo que ve el usuario; la ejecución del código no cambia mientras esa opción esté apagada.
 *
 * Con "Proponer en una copia", lo que el asistente cambia va a una copia hasta que el usuario lo aprueba.
 *
 * Aparte, "Pedir a la IA" deja usar un modelo con la clave del usuario, sin daemon ni asistente.
 */

const SIZES = { collapsed: { width: 280, height: 216 }, expanded: { width: 340, height: 640 } };

figma.showUI(__html__, { ...SIZES.collapsed, position: { x: -9999, y: 9999 }, themeColors: true });

let paused = false;

// Igual que en el plugin FigCli: añade `return` a la última sentencia y limita el tiempo.
async function executeCode(code, scope, timeoutMs = 25000) {
  let trimmed = code.trim();

  if (!trimmed.startsWith('return ')) {
    const isSimpleExpr = !trimmed.includes(';');
    const isIIFE = trimmed.startsWith('(function') || trimmed.startsWith('(async function');
    const isArrowIIFE = trimmed.startsWith('(() =>') || trimmed.startsWith('(async () =>');

    if (isSimpleExpr || isIIFE || isArrowIIFE) {
      trimmed = `return ${trimmed}`;
    } else {
      const lastSemicolon = trimmed.lastIndexOf(';');
      if (lastSemicolon !== -1) {
        const beforeLast = trimmed.substring(0, lastSemicolon + 1);
        const lastStmt = trimmed.substring(lastSemicolon + 1).trim();
        if (lastStmt && !lastStmt.startsWith('return ')) {
          trimmed = beforeLast + ' return ' + lastStmt;
        }
      }
    }
  }

  // El sandbox de Figma bloquea `new Function`; eval corre donde `figma` ya es global.
  // Con una propuesta en marcha, `figma` es el de chatFigma(): lleva los cambios a la copia.
  const execPromise = scope ? eval(`(async (figma) => { ${trimmed} })`)(scope) : eval(`(async () => { ${trimmed} })()`);
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Execution timeout (${timeoutMs / 1000}s)`)), timeoutMs);
  });

  return Promise.race([execPromise, timeoutPromise]).finally(() => clearTimeout(timer));
}

// ---- Cambios en el documento hechos por cada comando ----
// nodechange de la página actual distingue lecturas de escrituras sin cargar todas las páginas.
// Figma lo emite entre 0,25 s (borrados) y 1 s (creaciones) después del cambio, así que no
// se espera: la respuesta sale enseguida y la UI actualiza la entrada cuando llegan los
// cambios. Cada evento se asigna al último comando que empezó al menos LAG_MS antes; pasado
// WINDOW_MS desde que terminó, se ignora (así no se cuentan las ediciones del usuario a mano).
// Si la IA lanza comandos con menos de ~1 s de separación, un cambio tardío puede contarse
// en el comando siguiente.
const LAG_MS = 100;
const WINDOW_MS = 3000;
const MAX_IDS = 300;
const runs = []; // { id, start, end, changes, nodeIds }
let watchedPage = null;

function onNodeChange(event) {
  // Una copia que vuelve con Ctrl+Z cuenta aunque el plugin se haya reiniciado y no la recuerde.
  const back = (c) => c.type === 'CREATE' && c.node && !c.node.removed && 'getPluginData' in c.node && c.node.getPluginData(CHAT_KEY);
  if (chatJobs.size || event.nodeChanges.some(back)) { // sin repetirlo por cada tecla o arrastre del usuario
    for (const c of event.nodeChanges) if (c.node && !c.node.removed) chatTouch(chatScreen(c.node));
    clearTimeout(chatTimer);
    chatTimer = setTimeout(() => chatRefresh().then(chatSend), 400);
  }
  const now = Date.now();
  let run = null;
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i];
    if (r.start <= now - LAG_MS && (r.end === undefined || now - r.end <= WINDOW_MS)) { run = r; break; }
  }
  if (!run || run.id === 'ia') return; // lo que hace "Pedir a la IA" no es de ningún comando
  for (const c of event.nodeChanges) {
    if (c.type === 'CREATE') run.changes.created++;
    else if (c.type === 'DELETE') run.changes.deleted++;
    else run.changes.modified++;
    // Los borrados no se pueden mostrar; el resto sirve para "Ver en el lienzo".
    if (c.type !== 'DELETE' && c.node && run.nodeIds.size < MAX_IDS) run.nodeIds.add(c.node.id);
  }
  figma.ui.postMessage({ type: 'changes', id: run.id, changes: { ...run.changes }, nodeIds: [...run.nodeIds] });
}

function watchCurrentPage() {
  if (watchedPage) watchedPage.off('nodechange', onNodeChange);
  watchedPage = figma.currentPage;
  watchedPage.on('nodechange', onNodeChange);
}

function startRun(id) {
  const run = { id, start: Date.now(), end: undefined, changes: { created: 0, deleted: 0, modified: 0 }, nodeIds: new Set() };
  runs.push(run);
  if (runs.length > 20) runs.shift();
  return run;
}

async function runCode(code) {
  let out;
  const asks = chatAsks;
  // Algunos comandos de figma-cli tapan el mensaje («fetch failed»): se repite hasta que el chat lo lea.
  if (chatMustSay() && Date.now() - chatAsked < 300000 && !code.includes('propuesta')) return { error: chatHowTo() };
  try {
    const scope = await chatScope();
    const result = await executeCode(code, scope);
    out = { result: scope ? chatRaw(result) : result };
  } catch (error) {
    out = { error: error.message };
  }
  if (chatMustSay() && chatAsks > asks) out = { error: chatHowTo() };
  const extra = chatNewScreens();
  if (chatJobs.size) chatSend();
  return extra ? { error: extra } : out;
}

// ---- "Ver en el lienzo" ----
// Selecciona lo que tocó un comando: solo los nodos que siguen existiendo y, de cada rama,
// el de más arriba (un frame creado ya incluye su texto). Si están en otra página, cambia a ella.
async function showNodes(ids) {
  const nodes = [];
  for (const id of ids) {
    const n = await figma.getNodeByIdAsync(id);
    if (n && !n.removed && n.type !== 'PAGE' && n.type !== 'DOCUMENT') nodes.push(n);
  }
  const set = new Set(nodes.map((n) => n.id));
  const top = nodes.filter((n) => {
    for (let p = n.parent; p; p = p.parent) if (set.has(p.id)) return false;
    return true;
  });
  if (!top.length) {
    figma.notify('Lo que hizo ese comando ya no está en el archivo.', { timeout: 2000 });
    return;
  }
  let page = top[0].parent;
  while (page && page.type !== 'PAGE') page = page.parent;
  if (page && page.id !== figma.currentPage.id) await figma.setCurrentPageAsync(page);
  const visible = top.filter((n) => {
    let p = n.parent;
    while (p && p.type !== 'PAGE') p = p.parent;
    return p && p.id === figma.currentPage.id;
  });
  figma.currentPage.selection = visible;
  figma.viewport.scrollAndZoomIntoView(visible);
}

// ---- Registro guardado por archivo (clientStorage es local a este usuario y equipo) ----
const logKey = () => 'log:' + figma.root.name;

async function restoreLog() {
  try {
    const entries = await figma.clientStorage.getAsync(logKey());
    if (Array.isArray(entries) && entries.length) figma.ui.postMessage({ type: 'restore-log', entries });
  } catch (e) {}
}

// ---- Estado que ve el usuario ----
function sendFileInfo() {
  figma.ui.postMessage({ type: 'file', file: figma.root.name, page: figma.currentPage.name });
}

function sendSelection() {
  const sel = figma.currentPage.selection.map((n) => ({ id: n.id, name: n.name, type: n.type }));
  figma.ui.postMessage({ type: 'selection', selection: sel });
}

watchCurrentPage();
sendFileInfo();
sendSelection();
restoreLog();

figma.on('selectionchange', sendSelection);
figma.on('currentpagechange', () => {
  watchCurrentPage();
  sendFileInfo();
  sendSelection();
  chatRefresh().then(chatSend);
});

const PAUSED_ERROR =
  'Pausado desde el plugin figma-steroids en Figma: el usuario detuvo la ejecución. ' +
  'Espera a que lo reanude antes de reintentar.';

// ---- "Pedir a la IA": propuestas sobre una copia ----
// El modelo (lo llama la interfaz con la clave del usuario) nunca ejecuta código: solo puede usar las
// acciones de iaApply, y solo dentro de la copia. Cada acción hecha se apunta en prop.log; al aplicar
// se repiten sobre el original, que así conserva su ID, sus enlaces de prototipo y sus instancias.
// Los nodos se nombran con referencias cortas (n1, n2…). Las de nodos que ya existían se apuntan como
// { padre, indice } para encontrar el mismo nodo en el original al repetir.
// Puede haber varias a la vez (duelo de modelos). Con el interruptor de la copia apagado (directo), la
// "copia" es el propio original.
const IA_MAX_LINES = 400;
const IA_VECTORS = ['VECTOR', 'BOOLEAN_OPERATION', 'ELLIPSE', 'LINE', 'STAR', 'POLYGON', 'RECTANGLE'];
const IA_TYPES = { FRAME: 'MARCO', GROUP: 'GRUPO', TEXT: 'TEXTO', INSTANCE: 'INSTANCIA', COMPONENT: 'COMPONENTE', COMPONENT_SET: 'VARIANTES', RECTANGLE: 'RECTANGULO', ELLIPSE: 'ELIPSE', SECTION: 'SECCION' };
const IA_WEIGHTS = {
  regular: ['Regular', 'Normal', 'Book'],
  medium: ['Medium'],
  semibold: ['Semi Bold', 'SemiBold', 'Semibold', 'DemiBold', 'Demi Bold'],
  bold: ['Bold'],
};
const IA_MAX_ROOTS = 5; // pantallas a la vez: cada una suma al gasto y a la espera
const iaProps = new Map(); // id -> { roots: [{ ref, copyId, originalId, copyPrint, originalPrint }], nuevo, directo, map, byId, seq, log, lib }
let iaPropSeq = 0;

const iaRound = (n) => Math.round(n * 10) / 10;
const iaHex = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
const iaAuto = (n) => !!n && 'layoutMode' in n && n.layoutMode !== 'NONE' && n.layoutMode !== undefined;
const iaKids = (n) => ('children' in n ? n.children : []);

function iaInInstance(node) {
  for (let p = node.parent; p && p.type !== 'PAGE'; p = p.parent) if (p.type === 'INSTANCE') return true;
  return false;
}

// Un icono se cuenta como una sola pieza: sus trazos no le sirven al modelo y gastan tokens.
function iaIsIcon(node) {
  if (!iaKids(node).length || node.width > 64 || node.height > 64) return false;
  const only = (n) => iaKids(n).every((c) => IA_VECTORS.indexOf(c.type) !== -1 || ((c.type === 'GROUP' || c.type === 'FRAME') && only(c)));
  return only(node);
}

function iaPaintText(paints, lib) {
  if (paints === figma.mixed) return 'mixto';
  const p = (paints || []).filter((x) => x.visible !== false).pop();
  if (!p) return '';
  if (p.type !== 'SOLID') return p.type === 'IMAGE' ? 'imagen' : 'degradado';
  const bound = p.boundVariables && p.boundVariables.color;
  const name = bound && lib && lib.names.get(bound.id);
  return name ? `${iaHex(p.color)} (${name})` : iaHex(p.color);
}

function iaLine(node, lib) {
  const icon = iaIsIcon(node);
  const parts = [`${icon ? 'ICONO' : IA_TYPES[node.type] || node.type} ${JSON.stringify(node.name)} ${iaRound(node.width)}x${iaRound(node.height)}`];
  const add = (k, v) => { if (v !== '' && v !== undefined && v !== null) parts.push(`${k}=${v}`); };
  if (node.visible === false) parts.push('oculto');
  if (!iaAuto(node.parent) && node.parent && node.parent.type !== 'PAGE') parts.push(`en ${iaRound(node.x)},${iaRound(node.y)}`);
  if (iaAuto(node.parent) || iaAuto(node)) {
    const s = { FIXED: 'fijo', HUG: 'ajustar', FILL: 'llenar' };
    add('ancho', s[node.layoutSizingHorizontal]);
    add('alto', s[node.layoutSizingVertical]);
  }
  if (iaAuto(node)) {
    add('direccion', { HORIZONTAL: 'horizontal', VERTICAL: 'vertical' }[node.layoutMode] || node.layoutMode);
    add('separacion', node.primaryAxisAlignItems === 'SPACE_BETWEEN' ? 'auto' : iaRound(node.itemSpacing));
    const m = [node.paddingTop, node.paddingRight, node.paddingBottom, node.paddingLeft].map(iaRound);
    if (m.some(Boolean)) add('margen', m.join(','));
    add('alinear', { CENTER: 'centro', MAX: 'fin', SPACE_BETWEEN: 'repartir' }[node.primaryAxisAlignItems]);
    add('cruzar', { CENTER: 'centro', MAX: 'fin' }[node.counterAxisAlignItems]);
  }
  if (!icon && 'fills' in node) add('color', iaPaintText(node.fills, lib));
  if (!icon && 'strokes' in node && node.strokes.length) add('borde', iaPaintText(node.strokes, lib));
  if (typeof node.cornerRadius === 'number' && node.cornerRadius) add('radio', iaRound(node.cornerRadius));
  if (node.opacity !== undefined && node.opacity < 1) add('opacidad', iaRound(node.opacity));
  if (node.type === 'TEXT') {
    if (node.fontName !== figma.mixed) add('fuente', `${node.fontName.family} ${node.fontName.style}`);
    if (node.fontSize !== figma.mixed) add('tamano_texto', node.fontSize);
    add('texto', JSON.stringify(node.characters.length > 300 ? node.characters.slice(0, 300) + '…' : node.characters));
  }
  if (node.type === 'INSTANCE') {
    if (lib && lib.mains.has(node.id)) add('componente', JSON.stringify(lib.mains.get(node.id)));
    const props = Object.entries(node.componentProperties || {}).map(([k, v]) => `${k.split('#')[0]}: ${v.value}`);
    if (props.length) add('propiedades', `{${props.join('; ')}}`);
  }
  return parts.join(' ');
}

// Árbol en texto, una línea por nodo. Con refs, da una referencia a cada nodo que aparece.
function iaTree(root, lib, refs, max = IA_MAX_LINES) {
  const lines = [];
  let skipped = 0;
  const walk = (node, depth, parentRef, index) => {
    if (lines.length >= max) { skipped++; return; }
    const ref = refs ? refs(node, parentRef, index) : '';
    lines.push('  '.repeat(depth) + (ref ? ref + ' ' : '') + iaLine(node, lib));
    if (!iaIsIcon(node)) iaKids(node).forEach((c, i) => walk(c, depth + 1, ref, i));
  };
  walk(root, 0, null, 0);
  if (skipped) lines.push(`… hay más nodos sin mostrar: usa leer con la referencia de una parte.`);
  return lines.join('\n');
}

const iaRefs = (prop) => (node, parentRef, index) => {
  const known = prop.byId.get(node.id);
  if (known) return known;
  const ref = 'n' + ++prop.seq;
  prop.map.set(ref, node);
  prop.byId.set(node.id, ref);
  if (parentRef) prop.log.push({ accion: '_ref', ref, padre: parentRef, indice: index });
  return ref;
};

// ---- Lo que el archivo ofrece: variables, estilos de texto y componentes ----
// Los componentes salen de tres sitios: los creados en cualquier página del archivo, los de librerías que
// ya se usan en él, y las librerías que el usuario guardó (IA_ORDERS.aprender). Figma no deja que un
// plugin pregunte qué componentes tiene una librería, así que no hay otra forma de conocerlos.
const IA_KIT_PAGE = /compon|kit|sistema|design|librer|library/i;
const IA_PRIVATE = /^[._]/; // Figma no publica los que empiezan así: son piezas internas
const IA_LIST = 60; // componentes con todas sus propiedades en el primer mensaje
const iaPlain = (t) => String(t).replace(/([a-z0-9])([A-Z])/g, '$1 $2').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const iaAsset = (c) => (c.parent && c.parent.type === 'COMPONENT_SET' ? c.parent : c);
const iaVariant = (c) => c.type === 'COMPONENT' && c.parent && c.parent.type === 'COMPONENT_SET';

function iaCompProps(c) {
  let defs = {};
  try { defs = c.componentPropertyDefinitions || {}; } catch (e) { /* variantes en conflicto: Figma no las da */ }
  return Object.entries(defs).map(([k, d]) => (d.type === 'VARIANT' ? `${k}: ${d.variantOptions.join('|')}`
    : `${k.split('#')[0]}: ${d.type === 'BOOLEAN' ? 'true|false' : d.type === 'TEXT' ? 'texto' : 'nombre de un componente'}`)).join('; ');
}

// Lo que llegue a tiempo. La primera vez, Figma puede tardar más de 10 segundos en traer lo de una librería;
// lo que falte sigue bajando y ya está para el pedido siguiente.
async function iaWithin(jobs, ms) {
  const got = [];
  let timer;
  await Promise.race([
    Promise.all(jobs.map((j) => j.then((x) => { if (x) got.push(x); }, () => {}))),
    new Promise((r) => { timer = setTimeout(r, ms); }),
  ]);
  clearTimeout(timer);
  return got.slice();
}

// De qué componente es cada instancia: id de la instancia -> { asset, main }.
async function iaMains(instances, end) {
  const out = new Map();
  for (let i = 0; i < instances.length && Date.now() < end; i += 50) {
    const lot = instances.slice(i, i + 50).map((n) => n.getMainComponentAsync().then((main) => main && { id: n.id, asset: iaAsset(main), main }));
    for (const { id, asset, main } of await iaWithin(lot, Math.max(200, end - Date.now()))) out.set(id, { asset, main });
  }
  return out;
}

// Buscar instancias en un archivo grande puede bloquear Figma muchos segundos la primera vez. Por eso se mira
// pantalla a pantalla, con un tope de tiempo, y el pedido siguiente continúa donde se quedó; las pantallas de
// un archivo suelen repetir los mismos componentes. Sin pausas con setTimeout: con Figma detrás de otra
// ventana, cada una tarda un segundo o más.
const IA_SCAN_MS = 2500;
const IA_FAR_MS = 4000; // variables y estilos de librería
const iaKey = (c) => c.key || c.id;
const iaSeen = new Set(); // pantallas ya miradas
const iaUsed = new Map(); // clave -> { asset, main, uses }: lo encontrado en ellas
let iaCatalogCache = null; // un duelo lo pide tres veces seguidas
async function iaCatalog() {
  const here = figma.currentPage;
  if (iaCatalogCache && iaCatalogCache.page === here.id && Date.now() - iaCatalogCache.at < 20000) return iaCatalogCache;
  const rank = (p) => (p.id === here.id ? 0 : IA_KIT_PAGE.test(p.name) ? 1 : 2);
  const entries = new Map(); // clave -> { asset, main, key, set, uses, from }
  const screens = [];
  let missing = 0;
  const endPages = Date.now() + 5000;
  for (const page of [...figma.root.children].sort((a, b) => rank(a) - rank(b))) {
    if (Date.now() > endPages) { missing++; continue; }
    if (page.id !== here.id) await page.loadAsync();
    for (const c of page.findAllWithCriteria({ types: ['COMPONENT', 'COMPONENT_SET'] })) {
      if (!iaVariant(c)) entries.set(iaKey(c), { asset: c, key: c.key, set: c.type === 'COMPONENT_SET', uses: 0, from: 'archivo' });
    }
    screens.push(...page.children);
  }
  const end = Date.now() + IA_SCAN_MS;
  for (const s of screens) {
    if (iaSeen.has(s.id)) continue;
    if (Date.now() > end) break;
    iaSeen.add(s.id);
    const instances = s.type === 'INSTANCE' ? [s] : 'findAllWithCriteria' in s ? s.findAllWithCriteria({ types: ['INSTANCE'] }) : [];
    // Las que están dentro de otra instancia van después: suelen repetir los mismos iconos.
    instances.sort((a, b) => (a.id[0] === 'I') - (b.id[0] === 'I'));
    for (const { asset, main } of (await iaMains(instances.slice(0, 600), end + 1000)).values()) {
      const u = iaUsed.get(iaKey(asset));
      if (u) u.uses++; else iaUsed.set(iaKey(asset), { asset, main, uses: 1 });
    }
  }
  for (const [key, { asset, main, uses }] of iaUsed) {
    if (entries.has(key)) entries.get(key).uses = uses;
    else entries.set(key, { asset, main, key: asset.key, set: asset.type === 'COMPONENT_SET', uses, from: 'librería' });
  }
  const saved = (await figma.clientStorage.getAsync('librerias')) || {};
  for (const [name, kit] of Object.entries(saved)) {
    for (const i of kit.items) if (!entries.has(i.key)) entries.set(i.key, { ...i, uses: 0, from: name });
  }
  iaCatalogCache = { page: here.id, at: Date.now(), entries, missing };
  return iaCatalogCache;
}

// roots: lo que va a cambiar el modelo. skip: ids que no se ofrecen (un componente no cabe en sí mismo).
async function iaLibrary(roots, skip = []) {
  const lib = { colors: new Map(), numbers: new Map(), names: new Map(), styles: new Map(), components: new Map(), mains: new Map(), told: new Set(), missing: 0 };
  const inside = (types) => roots.flatMap((r) => [...(types.includes(r.type) ? [r] : []), ...('findAllWithCriteria' in r ? r.findAllWithCriteria({ types }) : [])]);
  const texts = inside(['TEXT']);
  const [vars, styles] = await Promise.all([figma.variables.getLocalVariablesAsync(), figma.getLocalTextStylesAsync()]);
  // Variables y estilos de librería que el diseño ya usa: también valen para lo nuevo.
  const local = new Set(vars.map((v) => v.id));
  const used = new Set();
  for (const n of roots.flatMap((r) => [r, ...('findAll' in r ? r.findAll(() => true) : [])])) {
    for (const b of Object.values(n.boundVariables || {})) for (const a of Array.isArray(b) ? b : [b]) if (a && a.id && !local.has(a.id)) used.add(a.id);
  }
  const usedStyles = new Set(texts.map((t) => t.textStyleId).filter((id) => typeof id === 'string' && id && !styles.some((x) => x.id === id)));
  const [farVars, farStyles] = await Promise.all([
    iaWithin([...used].slice(0, 150).map((id) => figma.variables.getVariableByIdAsync(id)), IA_FAR_MS),
    iaWithin([...usedStyles].slice(0, 30).map((id) => figma.getStyleByIdAsync(id)), IA_FAR_MS),
  ]);
  vars.push(...farVars);
  styles.push(...farStyles);
  for (const v of vars) {
    lib.names.set(v.id, v.name);
    const map = { COLOR: lib.colors, FLOAT: lib.numbers }[v.resolvedType];
    if (map && !map.has(v.name)) map.set(v.name, v);
  }
  for (const x of styles) if (!lib.styles.has(x.name)) lib.styles.set(x.name, x);

  const { entries, missing } = await iaCatalog();
  lib.missing = missing;
  const mains = await iaMains(inside(['INSTANCE']).slice(0, 600), Date.now() + 3000);
  const mine = new Map(); // cuántas veces lo usa ya este diseño, sin contar lo que va dentro de otro componente
  for (const [id, { asset }] of mains) {
    if (id[0] !== 'I') mine.set(iaKey(asset), (mine.get(iaKey(asset)) || 0) + 1);
  }
  const all = new Map(entries);
  for (const { asset, main } of mains.values()) {
    if (!all.has(iaKey(asset))) all.set(iaKey(asset), { asset, main, key: asset.key, set: asset.type === 'COMPONENT_SET', uses: 1, from: 'librería' });
  }
  const list = [];
  for (const [key, e] of all) {
    const { asset } = e;
    if (asset && (asset.removed || skip.includes(asset.id))) continue;
    const name = asset ? asset.name : e.name;
    if (IA_PRIVATE.test(name) && !mine.has(key)) continue;
    list.push({ ...e, id: key, name, icon: asset ? iaTiny(e.main || (e.set && asset.defaultVariant) || asset) : e.icon, mine: mine.get(key) || 0 });
  }
  // Los iconos al final; antes, primero lo que ya usa el diseño y luego lo más usado en el archivo.
  list.sort((a, b) => !!a.icon - !!b.icon || b.mine - a.mine || b.uses - a.uses);
  const byKey = new Map();
  for (const e of list) {
    let name = e.name;
    for (let i = 2; lib.components.has(name); i++) name = `${e.name} · ${i}`; // dos librerías pueden tener un «Button»
    e.props = e.asset ? iaCompProps(e.asset) : e.props;
    lib.components.set(name, e);
    byKey.set(e.id, name);
  }
  for (const [id, { asset }] of mains) if (byKey.has(iaKey(asset))) lib.mains.set(id, byKey.get(iaKey(asset)));
  const first = texts.find((t) => t.fontName !== figma.mixed);
  lib.family = first ? first.fontName.family : 'Inter';
  return lib;
}

const iaTiny = (c) => Math.max(c.width, c.height) <= 32;
const iaCompLine = ([name, e]) => `- ${name}${e.props ? ` {${e.props}}` : ''}`;
function iaLibraryText(lib) {
  const out = [];
  const some = (map, n, f) => [...map.values()].slice(0, n).map(f).join(', ');
  const value = (v) => { const x = Object.values(v.valuesByMode)[0]; return x && x.r !== undefined ? ' ' + iaHex(x) : typeof x === 'number' ? ' ' + iaRound(x) : ''; };
  if (lib.colors.size) out.push('Variables de color: ' + some(lib.colors, 80, (v) => v.name + value(v)));
  if (lib.numbers.size) out.push('Variables de número: ' + some(lib.numbers, 40, (v) => v.name + value(v)));
  if (lib.styles.size) out.push('Estilos de texto: ' + some(lib.styles, 30, (x) => `${x.name} (${x.fontName.style} ${x.fontSize})`));
  const comps = [...lib.components];
  if (comps.length) {
    out.push('Componentes (úsalos con la acción instancia):\n' + comps.slice(0, IA_LIST).map(iaCompLine).join('\n'));
    const rest = comps.slice(IA_LIST);
    if (rest.length) out.push(`Hay ${rest.length} componentes más (sus propiedades, con la herramienta componentes): ${rest.slice(0, 200).map(([n]) => n).join(', ')}${rest.length > 200 ? '…' : ''}`);
  }
  return out.join('\n') || 'El archivo no tiene variables, estilos ni componentes propios.';
}

const iaCompCount = (lib) => {
  const all = [...lib.components.values()];
  return { archivo: all.filter((e) => e.from === 'archivo').length, librerias: all.filter((e) => e.from !== 'archivo').length, sin_mirar: lib.missing };
};

function iaFindComps(lib, text) {
  const words = iaPlain(text).split(' ').filter(Boolean).flatMap((w) => IA_KINDS.find((k) => k.includes(w)) || [w]);
  return [...lib.components].filter(([n]) => { const plain = ` ${iaPlain(n)} `; return words.some((w) => (w.length > 3 ? plain.includes(w) : plain.includes(` ${w} `))); });
}

// El componente principal que hay que instanciar; los de una librería guardada se traen en ese momento.
async function iaMain(lib, name) {
  let e = lib.components.get(name);
  if (!e) {
    const same = [...lib.components].filter(([n]) => iaPlain(n) === iaPlain(name));
    if (same.length !== 1) {
      const near = (same.length ? same : iaFindComps(lib, name)).slice(0, 6).map(([n]) => `"${n}"`);
      throw new Error(`el componente "${name}" no está en la lista${near.length ? `. Parecidos: ${near.join(', ')}` : ''}`);
    }
    [name, e] = same[0];
  }
  if (!e.asset || e.asset.removed) {
    try { e.asset = await (e.set ? figma.importComponentSetByKeyAsync(e.key) : figma.importComponentByKeyAsync(e.key)); } catch (err) {
      throw new Error(`Figma no dejó traer "${name}" de la librería "${e.from}" (¿sigue publicada y tienes acceso?). Usa otro componente o dibújalo.`);
    }
  }
  return { name, main: e.asset.type === 'COMPONENT_SET' ? e.asset.defaultVariant || e.main : e.asset };
}

// Si el modelo dibuja a mano algo que ya existe como componente, se le dice para que lo cambie.
const IA_KINDS = [
  ['boton', 'button', 'btn', 'cta'], ['campo', 'input', 'textfield', 'field', 'entrada'], ['tarjeta', 'card'],
  ['casilla', 'checkbox', 'check'], ['interruptor', 'switch', 'toggle'], ['radio'], ['selector', 'select', 'dropdown', 'combobox'],
  ['navegacion', 'nav', 'navbar', 'navigation', 'tabbar', 'menu', 'sidebar'], ['encabezado', 'header', 'appbar', 'topbar', 'cabecera'],
  ['insignia', 'badge', 'chip', 'tag', 'etiqueta'], ['avatar'], ['pestanas', 'tabs', 'tab'], ['alerta', 'alert', 'toast', 'banner', 'aviso'],
];
function iaHandmade(lib, op) {
  if (op.accion !== 'crear' || !op.nombre || (op.tipo && op.tipo !== 'marco')) return '';
  const kind = IA_KINDS.find((k) => iaPlain(op.nombre).split(' ').some((w) => k.includes(w)));
  if (!kind) return '';
  const hit = [...lib.components].filter(([n, e]) => !e.icon && iaPlain(n).split(' ').some((w) => kind.includes(w))).slice(0, 3);
  if (!hit.length || lib.told.has(kind)) return '';
  lib.told.add(kind); // una vez por tipo: quizá de verdad no le sirve
  return `Dibujaste "${op.nombre}" a mano y el usuario ya tiene ${hit.map(([n, e]) => `"${n}"${e.props ? ` {${e.props}}` : ''}`).join(', ')}. Si sirve, sustitúyelo por una instancia (acción instancia en el mismo sitio y borrar lo dibujado).`;
}

// ---- Tipografías: cada una se pide una vez y todas juntas ----
const iaFontCache = new Map();
function iaFont(font) {
  const key = font.family + '|' + font.style;
  if (!iaFontCache.has(key)) iaFontCache.set(key, figma.loadFontAsync(font).then(() => true, () => { iaFontCache.delete(key); return false; }));
  return iaFontCache.get(key);
}
async function iaTextFonts(node) {
  const texts = node.type === 'TEXT' ? [node] : 'findAllWithCriteria' in node ? node.findAllWithCriteria({ types: ['TEXT'] }) : [];
  const fonts = [];
  for (const t of texts) if (t.characters.length) fonts.push(...t.getRangeAllFontNames(0, t.characters.length)); else if (t.fontName !== figma.mixed) fonts.push(t.fontName);
  const ok = await Promise.all(fonts.map(iaFont));
  return ok.every(Boolean);
}
async function iaWeight(family, weight) {
  for (const style of IA_WEIGHTS[weight] || [weight]) if (await iaFont({ family, style })) return { family, style };
  throw new Error(`${family} no tiene el peso "${weight}"`);
}

// ---- Acciones ----
function iaPaints(value, lib) {
  if (value === 'ninguno') return [];
  const v = lib.colors.get(value);
  if (v) return [figma.variables.setBoundVariableForPaint({ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }, 'color', v)];
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(value));
  if (!m) throw new Error(`el color "${value}" no existe: usa #RRGGBB, "ninguno" o una variable de la lista`);
  const h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
  const at = (i) => parseInt(h.slice(i, i + 2), 16) / 255;
  const paint = { type: 'SOLID', color: { r: at(0), g: at(2), b: at(4) } };
  if (h.length === 8) paint.opacity = at(6);
  return [paint];
}

function iaNumber(node, props, value, lib) {
  if (typeof value === 'string' && lib.numbers.has(value)) {
    for (const p of props) node.setBoundVariable(p, lib.numbers.get(value));
    return;
  }
  const n = Number(value);
  if (value === '' || !(n >= 0)) throw new Error(`"${value}" no es un número ni una variable de número de la lista`);
  for (const p of props) node[p] = n;
}

function iaSize(node, wide, value) {
  const prop1 = wide ? 'layoutSizingHorizontal' : 'layoutSizingVertical';
  const prop2 = wide ? 'layoutSizingVertical' : 'layoutSizingHorizontal';
  const inAuto = iaAuto(node.parent) && node.layoutPositioning !== 'ABSOLUTE';
  if (value === 'llenar') {
    if (!inAuto) throw new Error('"llenar" solo vale dentro de un marco con direccion');
    if (node.type === 'TEXT' && wide) node.textAutoResize = 'HEIGHT';
    node[prop1] = 'FILL';
    return;
  }
  if (value === 'ajustar') {
    if (node.type === 'TEXT') { node.textAutoResize = wide ? 'WIDTH_AND_HEIGHT' : 'HEIGHT'; return; }
    if (!iaAuto(node)) throw new Error('"ajustar" solo vale en un marco con direccion o en un texto');
    node[prop1] = 'HUG';
    return;
  }
  const n = Number(value);
  if (!(n > 0 && n <= 10000)) throw new Error(`tamaño "${value}" no válido: número, "llenar" o "ajustar"`);
  const layout = inAuto || iaAuto(node);
  const other = layout ? node[prop2] : null;
  if (node.type === 'TEXT') node.textAutoResize = wide ? 'HEIGHT' : 'NONE';
  if (layout) node[prop1] = 'FIXED';
  node.resize(wide ? n : node.width, wide ? node.height : n);
  if (other && other !== 'FIXED' && node.type !== 'TEXT') node[prop2] = other; // resize() fija los dos ejes
}

function iaNeedAuto(node) {
  if (!iaAuto(node)) throw new Error('este nodo no tiene direccion: ponla antes');
}

// Cada campo se aplica por separado: si uno falla, los demás se quedan y solo se apuntan los hechos.
const IA_FIELDS = {
  nombre: (n, v) => { n.name = String(v).slice(0, 200); },
  texto: async (n, v) => {
    if (n.type !== 'TEXT') throw new Error('no es un texto');
    if (!(await iaTextFonts(n))) throw new Error('usa una tipografía que no está instalada');
    n.characters = String(v);
  },
  estilo_texto: async (n, v, lib) => {
    const s = lib.styles.get(v);
    if (!s) throw new Error(`el estilo de texto "${v}" no existe`);
    await Promise.all([iaTextFonts(n), iaFont(s.fontName)]);
    await n.setTextStyleIdAsync(s.id);
  },
  peso: async (n, v, lib) => {
    await iaTextFonts(n);
    n.fontName = await iaWeight(n.fontName === figma.mixed ? lib.family : n.fontName.family, v);
  },
  tamano_texto: async (n, v) => {
    await iaTextFonts(n);
    if (!(Number(v) >= 1 && Number(v) <= 400)) throw new Error('tamaño de texto no válido');
    n.fontSize = Number(v);
  },
  alineacion: async (n, v) => {
    await iaTextFonts(n);
    n.textAlignHorizontal = { izquierda: 'LEFT', centro: 'CENTER', derecha: 'RIGHT' }[v] || 'LEFT';
  },
  propiedades: async (n, v, lib) => {
    if (n.type !== 'INSTANCE') throw new Error('solo las instancias tienen propiedades');
    await iaTextFonts(n);
    const keys = Object.keys(n.componentProperties);
    const next = {};
    for (let [k, value] of Object.entries(v)) {
      const key = keys.find((x) => x === k || x.split('#')[0] === k);
      if (!key) throw new Error(`no tiene la propiedad "${k}" (tiene: ${keys.map((x) => x.split('#')[0]).join(', ')})`);
      if (n.componentProperties[key].type === 'INSTANCE_SWAP') value = (await iaMain(lib, value)).main.id;
      next[key] = n.componentProperties[key].type === 'BOOLEAN' ? value === true || value === 'true' : String(value);
    }
    n.setProperties(next);
  },
  direccion: (n, v) => {
    if (!('layoutMode' in n)) throw new Error('solo los marcos tienen direccion');
    n.layoutMode = { horizontal: 'HORIZONTAL', vertical: 'VERTICAL', ninguna: 'NONE' }[v] || 'VERTICAL';
  },
  separacion: (n, v, lib) => { iaNeedAuto(n); iaNumber(n, ['itemSpacing'], v, lib); },
  margen: (n, v, lib) => {
    iaNeedAuto(n);
    const m = Array.isArray(v) ? v : [v];
    if ([1, 2, 4].indexOf(m.length) === -1) throw new Error('margen: 1, 2 o 4 valores');
    const [t, r, b, l] = m.length === 4 ? m : [m[0], m[m.length - 1], m[0], m[m.length - 1]];
    iaNumber(n, ['paddingTop'], t, lib); iaNumber(n, ['paddingRight'], r, lib);
    iaNumber(n, ['paddingBottom'], b, lib); iaNumber(n, ['paddingLeft'], l, lib);
  },
  alinear: (n, v) => { iaNeedAuto(n); n.primaryAxisAlignItems = { inicio: 'MIN', centro: 'CENTER', fin: 'MAX', repartir: 'SPACE_BETWEEN' }[v] || 'MIN'; },
  cruzar: (n, v) => { iaNeedAuto(n); n.counterAxisAlignItems = { inicio: 'MIN', centro: 'CENTER', fin: 'MAX' }[v] || 'MIN'; },
  ancho: (n, v) => iaSize(n, true, v),
  alto: (n, v) => iaSize(n, false, v),
  x: (n, v) => { if (iaAuto(n.parent)) throw new Error('el marco coloca a sus hijos: usa posicion, separacion o margen'); n.x = Number(v) || 0; },
  y: (n, v) => { if (iaAuto(n.parent)) throw new Error('el marco coloca a sus hijos: usa posicion, separacion o margen'); n.y = Number(v) || 0; },
  color: (n, v, lib) => {
    const paints = iaPaints(v, lib);
    if (!iaIsIcon(n)) { n.fills = paints; return; }
    for (const c of n.findAll((x) => IA_VECTORS.indexOf(x.type) !== -1)) {
      if (c.fills !== figma.mixed && c.fills.length) c.fills = paints;
      if (c.strokes.length) c.strokes = paints;
    }
  },
  borde: (n, v, lib) => { n.strokes = iaPaints(v, lib); },
  grosor_borde: (n, v, lib) => iaNumber(n, ['strokeWeight'], v, lib),
  radio: (n, v, lib) => iaNumber(n, typeof v === 'string' && lib.numbers.has(v) ? ['topLeftRadius', 'topRightRadius', 'bottomLeftRadius', 'bottomRightRadius'] : ['cornerRadius'], v, lib),
  opacidad: (n, v) => { n.opacity = Math.max(0, Math.min(1, Number(v))); },
  visible: (n, v) => { n.visible = v === true || v === 'true'; },
};

const iaIsRoot = (ctx, node) => ctx.roots.some((r) => (ctx.map.get(r.ref) || {}).id === node.id);
function iaGet(ctx, ref) {
  const node = ctx.map.get(ref);
  if (!node) throw new Error(`no existe "${ref}"`);
  let gone = true;
  try { gone = node.removed; } catch (e) { /* una capa de instancia que se ocultó: Figma ya no la da */ }
  if (gone) throw new Error(`"${ref}" ya no existe: usa leer para ver las referencias actuales`);
  return node;
}

function iaPlace(ctx, op, node, fallback) {
  const parent = op.padre ? iaGet(ctx, op.padre) : fallback;
  if (!parent && ctx.roots.length > 1) throw new Error(`hay varias pantallas: di en cuál con padre (${ctx.roots.map((r) => r.ref).join(', ')})`);
  if (!parent || !('insertChild' in parent) || parent.type === 'INSTANCE' || iaInInstance(parent)) {
    throw new Error('ahí no se pueden meter nodos (¿es una instancia?)');
  }
  const max = parent.children.length;
  const at = op.posicion === undefined || op.posicion === null ? max : Math.max(0, Math.min(max, Number(op.posicion) || 0));
  parent.insertChild(at, node);
}

async function iaCreate(ctx, op, lib) {
  if (op.accion === 'instancia') {
    const { name, main } = await iaMain(lib, op.componente);
    const i = main.createInstance();
    lib.mains.set(i.id, name);
    return i;
  }
  if (op.tipo === 'texto') {
    const font = await iaWeight(lib.family, 'regular').catch(() => iaWeight('Inter', 'regular'));
    const t = figma.createText();
    t.fontName = font;
    return t;
  }
  if (op.tipo === 'rectangulo') return figma.createRectangle();
  if (op.tipo === 'elipse') return figma.createEllipse();
  if (op.tipo === 'svg') {
    const svg = String(op.svg || '');
    if (!/^\s*<svg[\s>]/i.test(svg) || svg.length > 20000 || /<image|<script|<foreignObject|href\s*=/i.test(svg)) throw new Error('svg no válido');
    return figma.createNodeFromSvg(svg);
  }
  if (op.tipo && op.tipo !== 'marco') throw new Error(`tipo "${op.tipo}" no válido`);
  const f = figma.createFrame();
  f.fills = [];
  return f;
}

// Hace una acción. Devuelve la acción reducida a lo que se pudo hacer (null si nada) y los fallos.
async function iaApply(ctx, op, lib) {
  const bad = [];
  const done = { accion: op.accion };
  let node;
  let touched = false;
  try {
    if (['crear', 'instancia', 'duplicar'].indexOf(op.accion) !== -1) {
      if (op.id && ctx.byId && /^n\d+$/.test(op.id)) throw new Error('el id no puede tener la forma n1: usa una palabra');
      const id = op.id || 'n' + ++ctx.seq;
      if (ctx.map.has(id)) throw new Error(`la referencia "${id}" ya está usada`);
      if (op.accion === 'duplicar') {
        const from = iaGet(ctx, op.ref);
        if (iaIsRoot(ctx, from) || iaInInstance(from)) throw new Error('eso no se puede duplicar');
        const index = from.parent.children.indexOf(from) + 1;
        node = from.clone();
        const place = { padre: op.padre, posicion: op.posicion === undefined && !op.padre ? index : op.posicion };
        try { iaPlace(ctx, place, node, from.parent); } catch (e) { node.remove(); throw e; }
        done.ref = op.ref;
      } else {
        node = await iaCreate(ctx, op, lib);
        try { iaPlace(ctx, op, node, ctx.roots.length === 1 ? iaGet(ctx, 'n1') : null); } catch (e) { node.remove(); throw e; }
        if (op.accion === 'crear' && (op.tipo === 'marco' || !op.tipo) && op.direccion !== 'ninguna') {
          node.layoutMode = op.direccion === 'horizontal' ? 'HORIZONTAL' : 'VERTICAL';
          node.layoutSizingHorizontal = 'HUG';
          node.layoutSizingVertical = 'HUG';
        }
      }
      for (const k of ['tipo', 'padre', 'posicion', 'componente', 'svg']) if (op[k] !== undefined) done[k] = op[k];
      done.id = id;
      ctx.map.set(id, node);
      if (ctx.byId) ctx.byId.set(node.id, id);
      touched = true;
    } else {
      node = iaGet(ctx, op.ref);
      done.ref = op.ref;
      if (op.accion === 'mover' || op.accion === 'borrar') {
        if (iaIsRoot(ctx, node)) throw new Error('el elemento principal no se puede mover ni borrar');
        if (iaInInstance(node)) throw new Error('está dentro de una instancia: usa visible=false u otra variante');
        if (op.accion === 'borrar') node.remove();
        else {
          for (let p = op.padre ? iaGet(ctx, op.padre) : null; p; p = p.parent) if (p.id === node.id) throw new Error('no se puede meter dentro de sí mismo');
          iaPlace(ctx, op, node, node.parent);
          if (op.padre !== undefined) done.padre = op.padre;
          if (op.posicion !== undefined) done.posicion = op.posicion;
        }
        return { done, bad };
      }
      if (op.accion !== 'cambiar') throw new Error(`la acción "${op.accion}" no existe`);
    }
  } catch (e) {
    return { done: null, bad: [e.message] };
  }
  for (const k of Object.keys(IA_FIELDS)) {
    if (op[k] === undefined || op[k] === null) continue;
    try {
      if ((k === 'x' || k === 'y') && iaIsRoot(ctx, node)) throw new Error('el elemento principal no se mueve');
      await IA_FIELDS[k](node, op[k], lib);
      done[k] = op[k];
      touched = true;
    } catch (e) { bad.push(`${k}: ${e.message}`); }
  }
  return { done: touched ? done : null, bad };
}

// ---- Órdenes que pide la interfaz ----
function iaFreeSpot(width, height, x, y, ignore, page = figma.currentPage) {
  const others = page.children.filter((n) => n.id !== ignore);
  for (let guard = 0; guard < 500; guard++) {
    const hit = others.find((n) => n.x < x + width + 40 && n.x + n.width + 40 > x && n.y < y + height && n.y + n.height > y);
    if (!hit) break;
    x = hit.x + hit.width + 80;
  }
  return { x, y };
}

const IA_GONE = 'La propuesta ya no está en el archivo. Vuelve a pedirla.';
async function iaCopies(prop) {
  const copies = await Promise.all(prop.roots.map((r) => figma.getNodeByIdAsync(r.copyId)));
  if (copies.some((c) => !c || c.removed)) {
    for (const c of copies) if (!prop.directo && c && !c.removed) c.remove(); // sin una de ellas ya no se puede aplicar
    iaProps.delete(prop.id);
    throw new Error(IA_GONE);
  }
  return copies;
}
const iaOriginals = (prop) => Promise.all(prop.roots.map((r) => (r.originalId ? figma.getNodeByIdAsync(r.originalId) : null)));
const iaTrees = (prop, copies) => copies.map((c) => iaTree(c, prop.lib, iaRefs(prop), Math.floor(IA_MAX_LINES / copies.length))).join('\n');
const iaScreens = (prop) => prop.roots.map((r) => ({ ref: r.ref, nombre: r.name }));

// Lo seleccionado que se puede cambiar, en el orden en que se ve: de izquierda a derecha y de arriba abajo.
function iaPicked(sel) {
  const ids = new Set(sel.map((n) => n.id));
  const inside = (n) => { for (let p = n.parent; p; p = p.parent) if (ids.has(p.id)) return true; return false; };
  const list = sel.filter((n) => !inside(n));
  if (list.length > IA_MAX_ROOTS) throw new Error(`Selecciona como máximo ${IA_MAX_ROOTS} elementos a la vez.`);
  if (list.some(iaInInstance)) throw new Error('Está dentro de una instancia: selecciona la instancia completa.');
  if (list.some((n) => !('clone' in n))) throw new Error('Ese elemento no se puede usar.');
  const at = (n) => n.absoluteBoundingBox || n;
  return list.sort((a, b) => (Math.abs(at(a).y - at(b).y) > 200 ? at(a).y - at(b).y : at(a).x - at(b).x));
}

function iaNewScreen(name) {
  const f = figma.createFrame();
  f.name = name;
  f.resize(390, 844);
  f.layoutMode = 'VERTICAL';
  f.primaryAxisSizingMode = 'FIXED';
  f.counterAxisSizingMode = 'FIXED';
  const c = figma.viewport.center;
  const spot = iaFreeSpot(390, 844, Math.round(c.x - 195), Math.round(c.y - 422), f.id);
  f.x = spot.x; f.y = spot.y;
  return f;
}

function iaCloneBeside(original, name) {
  let top = original;
  while (top.parent && top.parent.type !== 'PAGE') top = top.parent;
  const copy = original.clone();
  const page = top.parent || figma.currentPage;
  page.appendChild(copy);
  copy.name = name;
  const spot = iaFreeSpot(copy.width, copy.height, top.x + top.width + 80, top.y, copy.id, page);
  copy.x = spot.x; copy.y = spot.y;
  return copy;
}

// Órdenes que crean o no necesitan una propuesta.
const IA_ORDERS = {
  // Prepara lo que va a cambiar el modelo: una copia de cada elemento seleccionado, los propios originales
  // (directo) o una pantalla nueva si no hay nada seleccionado. etiqueta: el modelo, en un duelo.
  async empezar({ ids, directo, etiqueta }) {
    const originals = iaPicked(ids ? (await Promise.all(ids.map((id) => figma.getNodeByIdAsync(id)))).filter(Boolean) : [...figma.currentPage.selection]);
    const nuevo = !originals.length;
    figma.commitUndo();
    const copies = nuevo ? [iaNewScreen(directo ? 'Pantalla nueva' : 'Propuesta' + (etiqueta ? ' · ' + etiqueta : ''))]
      : directo ? originals : originals.map((o) => iaCloneBeside(o, `${o.name} · ${etiqueta || 'propuesta'}`));
    const prop = { id: ++iaPropSeq, nuevo, directo: !!directo, map: new Map(), byId: new Map(), seq: 0, log: [] };
    prop.roots = copies.map((c, i) => ({ copyId: c.id, originalId: nuevo ? null : originals[i].id, name: (originals[i] || c).name }));
    iaProps.set(prop.id, prop);
    try {
      prop.lib = await iaLibrary(copies, [...originals, ...copies].map((n) => n.id));
      const tree = iaTrees(prop, copies);
      prop.roots.forEach((r, i) => {
        r.ref = prop.byId.get(r.copyId);
        r.copyPrint = iaTree(copies[i], prop.lib);
        r.originalPrint = nuevo ? null : iaTree(originals[i], prop.lib);
      });
      if (directo && nuevo) figma.currentPage.selection = copies;
      const all = await Promise.all([...iaProps.values()].flatMap((x) => x.roots).map((r) => figma.getNodeByIdAsync(r.copyId)));
      if (!directo || nuevo) figma.viewport.scrollAndZoomIntoView([...originals, ...all].filter((n) => n && !n.removed));
      return { p: prop.id, copias: copies.map((c) => c.id), nuevo, pantallas: iaScreens(prop), arbol: tree, archivo: iaLibraryText(prop.lib), componentes: iaCompCount(prop.lib) };
    } catch (e) {
      if (!directo || nuevo) for (const c of copies) c.remove();
      iaProps.delete(prop.id);
      throw e;
    }
  },

  // Guarda los componentes publicados de este archivo, para usarlos después desde cualquier otro.
  async aprender() {
    const found = [];
    for (const page of figma.root.children) {
      if (page.id !== figma.currentPage.id) await page.loadAsync();
      found.push(...page.findAllWithCriteria({ types: ['COMPONENT', 'COMPONENT_SET'] }).filter((c) => !iaVariant(c) && !IA_PRIVATE.test(c.name)));
    }
    if (!found.length) throw new Error('Este archivo no tiene componentes. Abre el archivo de tu librería y pulsa el botón ahí.');
    const items = [];
    for (let i = 0; i < found.length; i += 50) {
      await Promise.all(found.slice(i, i + 50).map(async (c) => {
        const status = await c.getPublishStatusAsync().catch(() => 'UNPUBLISHED');
        if (status !== 'UNPUBLISHED') items.push({ name: c.name, key: c.key, set: c.type === 'COMPONENT_SET', props: iaCompProps(c).slice(0, 600), icon: iaTiny((c.type === 'COMPONENT_SET' && c.defaultVariant) || c) });
      }));
    }
    if (!items.length) throw new Error(`Los componentes de este archivo no están publicados, y Figma no deja usarlos en otros. Publícalos en Figma (Assets → icono del libro → Publish) y repite.`);
    const all = (await figma.clientStorage.getAsync('librerias')) || {};
    all[figma.root.name] = { items };
    await figma.clientStorage.setAsync('librerias', all);
    iaCatalogCache = null;
    return { nombre: figma.root.name, guardados: items.length, sin_publicar: found.length - items.length };
  },
  async librerias() {
    const all = (await figma.clientStorage.getAsync('librerias')) || {};
    return { lista: Object.entries(all).map(([nombre, k]) => ({ nombre, n: k.items.length })) };
  },
  async olvidar_libreria({ nombre }) {
    const all = (await figma.clientStorage.getAsync('librerias')) || {};
    delete all[nombre];
    await figma.clientStorage.setAsync('librerias', all);
    iaCatalogCache = null;
    return {};
  },

  // La clave solo llega aquí si el usuario marcó "Recordar en este equipo".
  async ajustes() { return (await figma.clientStorage.getAsync('ia')) || {}; },
  async guardar_ajustes({ ajustes }) { await figma.clientStorage.setAsync('ia', ajustes); return {}; },
};

async function iaReviewShort(ids) {
  const { findings } = await iaReview([].concat(ids));
  const line = (f) => `${f.type}: ${f.problem}`;
  const high = findings.filter((f) => f.level === 'alta');
  const low = findings.filter((f) => f.level !== 'alta');
  return { altas: high.length, menores: low.length, avisos: [...high, ...low].map(line) };
}

// Órdenes sobre una propuesta abierta (datos.p).
const IA_PROP_ORDERS = {
  async contexto(datos, prop) {
    const copies = await iaCopies(prop);
    return { nuevo: prop.nuevo, pantallas: iaScreens(prop), arbol: iaTrees(prop, copies), archivo: iaLibraryText(prop.lib) };
  },

  async leer({ ref }, prop) {
    const copies = await iaCopies(prop);
    if (!ref && copies.length > 1) return { texto: iaTrees(prop, copies) };
    const node = iaGet(prop, ref || 'n1');
    const refs = iaRefs(prop);
    return { texto: iaTree(node, prop.lib, (n, parentRef, i) => (n.id === node.id ? ref || 'n1' : refs(n, parentRef, i))) };
  },

  async componentes({ buscar }, prop) {
    const hit = buscar ? iaFindComps(prop.lib, buscar) : [...prop.lib.components];
    if (!hit.length) return { texto: prop.lib.components.size ? 'Ninguno coincide. Prueba con otra palabra, también en inglés.' : 'El archivo no tiene componentes.' };
    return { texto: hit.slice(0, 40).map(iaCompLine).join('\n') + (hit.length > 40 ? `\n… y ${hit.length - 40} más: busca algo más concreto.` : '') };
  },

  async editar({ cambios }, prop) {
    if (paused) throw new Error(PAUSED_ERROR);
    const copies = await iaCopies(prop);
    if (!Array.isArray(cambios) || !cambios.length) throw new Error('"cambios" debe ser una lista con al menos una acción.');
    const run = startRun('ia');
    const fails = [];
    const made = [];
    const hints = [];
    let ok = 0;
    for (let i = 0; i < cambios.length; i++) {
      const op = cambios[i] || {};
      const { done, bad } = await iaApply(prop, op, prop.lib);
      if (done) {
        ok++;
        prop.log.push(done);
        if (done.id && !op.id) made.push(`#${i + 1} es ${done.id}`);
        const hint = iaHandmade(prop.lib, op);
        if (hint) hints.push(hint);
      }
      if (bad.length) fails.push(`#${i + 1} (${op.accion} ${op.ref || op.id || ''}): ${bad.join('; ')}`);
    }
    run.end = Date.now();
    prop.roots.forEach((r, i) => { r.copyPrint = iaTree(copies[i], prop.lib); });
    return { hechos: ok, texto: [`${ok} de ${cambios.length} acciones hechas.`, made.join(', '), fails.length ? 'Fallos:\n' + fails.join('\n') : '', ...hints].filter(Boolean).join('\n') };
  },

  async ver({ ref }, prop) {
    const copies = await iaCopies(prop);
    if (!ref && copies.length > 1) return { texto: `Hay ${copies.length} pantallas: usa ver con ref ${prop.roots.map((r) => `${r.ref} ("${r.name}")`).join(', ')}.` };
    const copy = ref ? iaGet(prop, ref) : copies[0];
    const wide = copy.width >= copy.height;
    const bytes = await copy.exportAsync({ format: 'PNG', constraint: { type: wide ? 'WIDTH' : 'HEIGHT', value: Math.min(1024, Math.max(1, Math.round((wide ? copy.width : copy.height) * 2))) } });
    return { imagen: figma.base64Encode(bytes) };
  },

  // La misma revisión de los scripts (contraste, zona táctil, textos cortados…), sin modelo.
  async revisar(datos, prop) { await iaCopies(prop); return iaReviewShort(prop.roots.map((r) => r.copyId)); },

  async aplicar({ seguro }, prop) {
    const copies = await iaCopies(prop);
    const originals = await iaOriginals(prop);
    const gone = !prop.nuevo && originals.some((o) => !o || o.removed);
    const many = copies.length > 1;
    if (gone && !seguro) return { confirmar: many ? 'Alguno de los originales ya no existe. Si aplicas, las propuestas se quedan como pantallas nuevas.' : 'El original ya no existe. Si aplicas, la propuesta se queda como pantalla nueva.' };
    if (prop.nuevo || gone) {
      for (const c of copies) if (/^Propuesta( · |$)/.test(c.name)) c.name = 'Pantalla nueva';
      figma.currentPage.selection = copies;
      iaProps.delete(prop.id);
      figma.commitUndo();
      return { mensaje: many ? 'Las pantallas nuevas se quedan en el lienzo.' : 'La pantalla nueva se queda en el lienzo.' };
    }
    if (!seguro) {
      const why = [];
      if (prop.roots.some((r, i) => iaTree(copies[i], prop.lib) !== r.copyPrint)) why.push('Retocaste la copia a mano y esos retoques no pasan al original.');
      if (prop.roots.some((r, i) => iaTree(originals[i], prop.lib) !== r.originalPrint)) why.push('El original cambió después de pedir la propuesta.');
      if (why.length) return { confirmar: why.join(' ') };
    }
    // La copia se quita en un paso aparte: así un solo Ctrl+Z después de aplicar deshace los cambios
    // del original sin devolver la copia.
    await Promise.all(originals.map(iaTextFonts));
    const run = startRun('ia');
    figma.commitUndo();
    for (const c of copies) c.remove();
    figma.commitUndo();
    const ctx = { map: new Map(prop.roots.map((r, i) => [r.ref, originals[i]])), seq: 0, roots: prop.roots };
    const fails = [];
    for (const op of prop.log) {
      if (op.accion === '_ref') {
        const parent = ctx.map.get(op.padre);
        const child = parent && !parent.removed && iaKids(parent)[op.indice];
        if (child) ctx.map.set(op.ref, child);
        continue;
      }
      const { bad } = await iaApply(ctx, op, prop.lib);
      if (bad.length) fails.push(bad.join('; '));
    }
    run.end = Date.now();
    if (fails.length) {
      // Sin commitUndo, el primer triggerUndo se llevaría también el paso anterior. Se deshacen los
      // cambios a medias (si los hubo) y el borrado de la copia, y nada más.
      figma.commitUndo();
      for (let i = 0; i < 2 && !(await figma.getNodeByIdAsync(prop.roots[0].copyId)); i++) figma.triggerUndo();
      throw new Error(`No se pudo aplicar entero y el original quedó como estaba. Motivo: ${fails[0]}`);
    }
    figma.currentPage.selection = originals; // antes de cerrar el paso, o Ctrl+Z solo desharía esto
    figma.commitUndo();
    iaProps.delete(prop.id);
    return { mensaje: (many ? `Aplicado a los ${copies.length} originales.` : 'Aplicado al original.') + ' Con Ctrl+Z (Cmd+Z en Mac) se deshace.' };
  },

  async descartar(datos, prop) {
    const copies = await Promise.all(prop.roots.map((r) => figma.getNodeByIdAsync(r.copyId)));
    if (!prop.directo) for (const c of copies) if (c && !c.removed) c.remove();
    iaProps.delete(prop.id);
    return { mensaje: 'Propuesta descartada. El original no cambió.' };
  },

  // Modo directo: cierra el pedido como un solo paso de deshacer.
  async terminar() { figma.commitUndo(); return {}; },
};

// ---- "Proponer en una copia" para el chat conectado ----
// El chat (Claude Code, Codex…) envía código libre. Con el interruptor encendido, ese código no recibe
// el `figma` real sino uno que lo envuelve: leer funciona igual, y la primera vez que va a cambiar una
// pantalla que ya existía se hace una copia al lado y el cambio cae ahí. El chat no lo nota: la copia
// responde con los IDs y el nombre del original, así que sirve para cualquier chat y cualquier script.
// (No se usan los avisos `nodechange`: con Figma detrás de otra ventana llegan segundos tarde.)
// Van directos: lo que el propio chat crea, y componentes, variables y estilos, que son de todo el archivo.
// La copia lleva apuntado de quién es (pluginData), así que la propuesta sobrevive si se cierra el plugin.
//
// Con "Varias propuestas para comparar" hay hasta tres copias por pantalla. El chat dice en cuál trabaja
// con figma.propuesta(n, idea); si empieza sin decirlo, se le explica y no se cambia nada. Desde ahí todo
// va a esa copia, también los comandos siguientes. Lo que crea nuevo cuenta como pantalla de esa propuesta.
const CHAT_KEY = 'propuesta';
const CHAT_TAIL = / · propuesta( \d)?$/;
const CHAT_SCREENS = 3; // pantallas a la vez con varias propuestas
const CHAT_HEAVY = 1000; // capas: desde aquí, una sola propuesta (copiarla y leerla ya tarda casi un segundo)
const CHAT_READS = /^(get|find|export|is|to(JSON|String)$|on$|once$|off$|loadAsync$)/;
const CHAT_FREE = /^set(Shared)?PluginData$|^setRelaunchData$/; // no se ven: no merecen una copia
const CHAT_CREATES = /^(create|clone$|outlineStroke$|group$|union$|subtract$|intersect$|exclude$|flatten$|combineAsVariants$)/;
const CHAT_SPACES = ['ui', 'viewport', 'variables', 'clientStorage', 'teamLibrary', 'util', 'constants', 'annotations'];
let chatOn = false;
let chatTimer = null;
let chatMax = 1; // propuestas por pantalla
let chatAsked = 0; // cuándo se le pidió que lo dijera
let chatAsks = 0; // y cuántas veces
let chatN = 0; // en cuál trabaja el chat; 0: no lo ha dicho
const chatIdeas = {}; // número -> la idea en una frase
const chatJobs = new Map(); // id de la copia -> { copyId, originalId, print, pairs, n, idea, nuevo, copy, original, v }
const chatAlias = new Map(); // "propuesta|id en el original" -> { node: su pareja (null si se borró), job }; "x|id": la ya aplicada
const chatReal = new Map(); // id en la copia -> id en el original
const chatOwn = new Set(); // pantallas creadas por el chat
const chatMade = new Set(); // las de este comando
const chatCache = new Map(); // un solo envoltorio por nodo, para que === funcione
const chatStates = new WeakMap(); // envoltorio -> nodo real

const chatLive = (job) => !!job.copy && !job.copy.removed;
// Todos los nodos, también los ocultos de las instancias (un script pudo pedir a Figma que se los salte).
function chatAll(root) {
  if (!('findAll' in root)) return [root];
  const skip = figma.skipInvisibleInstanceChildren;
  figma.skipInvisibleInstanceChildren = false;
  try { return [root, ...root.findAll(() => true)]; } finally { figma.skipInvisibleInstanceChildren = skip; }
}
const chatOpen = () => [...chatJobs.values()].filter(chatLive);
const chatIsNode = (v) => !!v && typeof v === 'object' && 'parent' in v && 'removed' in v && typeof v.id === 'string';
const chatIsCopy = (n) => chatOpen().some((j) => j.copyId === n.id);
const chatTitle = (name) => name.replace(CHAT_TAIL, '');
const chatTail = (n) => ' · propuesta' + (chatMax > 1 || n > 1 ? ` ${n}` : '');
const chatNow = () => chatN || 1;
const chatTouch = (screen) => { const j = screen && chatJobs.get(screen.id); if (j) j.v = (j.v || 0) + 1; };
const chatAdd = (id) => { chatOwn.add(id); chatMade.add(id); };
const chatUp = (n, types) => { while (n && !types.includes(n.type)) n = n.parent; return n || null; };

function chatScreen(node) {
  if (['DOCUMENT', 'PAGE', 'SECTION'].includes(node.type)) return null;
  while (node.parent && node.parent.type !== 'PAGE' && node.parent.type !== 'SECTION') node = node.parent;
  return node;
}

function chatCanon(id) { while (chatReal.has(id)) id = chatReal.get(id); return id; }

// El nodo que corresponde ahora a ese id: el de la copia si la hay, o null si se borró en la copia.
function chatResolve(id, node) {
  const alive = (a) => a && a.node && !a.node.removed;
  const a = chatAlias.get(`${chatNow()}|${id}`);
  if (alive(a)) return chatResolve(a.node.id, a.node);
  if (a && chatLive(a.job)) return null;
  if (node && !node.removed && node.id === id) return node;
  const x = chatAlias.get(`x|${id}`); // el original se reemplazó al aplicar
  if (alive(x)) return chatResolve(x.node.id, x.node);
  return node && node.id !== id ? chatResolve(node.id, node) : node;
}

// Huella para saber si alguien tocó el original después de copiarlo. Su posición no cuenta.
const CHAT_PRINT = ['name', 'type', 'x', 'y', 'width', 'height', 'visible', 'opacity', 'characters', 'fontSize', 'fills', 'strokes', 'effects', 'cornerRadius', 'layoutMode', 'itemSpacing', 'layoutSizingHorizontal', 'layoutSizingVertical', 'textStyleId'];
function chatPrint(root, ids = true) {
  const list = chatAll(root);
  let h = 5381;
  for (const n of list) {
    const text = JSON.stringify(CHAT_PRINT.map((p) => {
      if (n === root && (p === 'x' || p === 'y' || p === 'name')) return 0;
      const v = p in n ? n[p] : 0;
      return typeof v === 'symbol' ? 'mixto' : typeof v === 'number' ? iaRound(v) : v;
    })) + (ids ? n.id : '');
    for (let i = 0; i < text.length; i++) h = (h * 33 + text.charCodeAt(i)) % 9007199254740881;
  }
  return `${list.length}:${h}`;
}

function chatPair(job) {
  const nodes = new Map(chatAll(job.copy).map((n) => [n.id, n]));
  for (const [o, c] of job.pairs) {
    const key = `${job.n}|${o}`;
    const old = chatAlias.get(key);
    chatAlias.set(key, { job, node: nodes.get(c) || (old && old.job === job && old.node && !old.node.removed ? old.node : null) });
    chatReal.set(c, o);
  }
}

function chatStore(job) {
  const { copyId, originalId, print, pairs, n, idea, nuevo } = job;
  const data = JSON.stringify({ copyId, originalId, print, pairs, n, idea, nuevo });
  // Tope de Figma: 100 kB.
  job.copy.setPluginData(CHAT_KEY, data.length > 90000 ? JSON.stringify({ copyId, originalId, print, pairs: pairs.slice(0, 1), n, idea, nuevo }) : data);
}

function chatFree(copy) { // deja de ser una propuesta
  copy.setPluginData(CHAT_KEY, '');
  copy.name = chatTitle(copy.name);
  chatOwn.delete(copy.id); // aprobada: desde ahora se protege como cualquier pantalla
  const job = chatJobs.get(copy.id); // se guarda por si vuelve con Ctrl+Z
  if (job) job.copy = null;
}

// Pone al día las propuestas: el usuario pudo borrar, deshacer o cerrar el plugin entre dos comandos.
async function chatRefresh() {
  for (const n of figma.currentPage.children) {
    const data = !chatJobs.has(n.id) && 'getPluginData' in n && n.getPluginData(CHAT_KEY);
    if (!data) continue;
    const job = JSON.parse(data);
    if (job.copyId !== n.id) continue; // un duplicado hecho a mano
    chatJobs.set(n.id, { n: 1, ...job });
    for (const [o, c] of job.pairs) chatReal.set(c, o);
  }
  for (const job of [...chatJobs.values()]) {
    const copy = await figma.getNodeByIdAsync(job.copyId);
    job.copy = copy && !copy.removed && copy.getPluginData(CHAT_KEY) ? copy : null;
    job.original = job.originalId ? await figma.getNodeByIdAsync(job.originalId) : null;
    if (job.nuevo && job.copy && chatScreen(job.copy) !== job.copy) chatFree(job.copy); // era una pieza: ya está dentro de una pantalla
    else if (job.copy && job.n === chatNow()) chatPair(job); // solo la que se está usando: recorrerlas todas sería lento
  }
}

function chatCopy(screen) {
  if ('findAllWithCriteria' in screen && screen.findAllWithCriteria({ types: ['COMPONENT', 'COMPONENT_SET'] }).length) {
    throw new Error(`«Proponer en una copia» está encendido en el plugin y «${screen.name}» contiene componentes principales, que no se pueden copiar sin duplicarlos. No se cambió nada. Dile al usuario que apague ese interruptor si quiere cambiarla directamente.`);
  }
  const n = chatNow();
  const from = chatAll(screen);
  if (chatMax > 1 || n > 1) {
    const open = chatOpen();
    const others = new Set(open.filter((j) => j.originalId && j.originalId !== screen.id).map((j) => j.originalId));
    if (others.size >= CHAT_SCREENS || open.filter((j) => j.n === n).length >= CHAT_SCREENS) {
      figma.notify(`Hay propuestas de ${CHAT_SCREENS} pantallas sin decidir: es el máximo.`, { timeout: 6000 });
      throw new Error(`Ya hay propuestas de ${CHAT_SCREENS} pantallas, que es el máximo a la vez. «${screen.name}» no se cambió. Pide al usuario que elija en el plugin antes de seguir con más pantallas.`);
    }
    if (n > 1 && from.length > CHAT_HEAVY) {
      figma.notify(`«${screen.name}» es muy grande (${from.length} capas): solo se hace una propuesta.`, { timeout: 6000 });
      throw new Error(`«${screen.name}» tiene ${from.length} capas: para no poner lento Figma, de esta pantalla solo se hace la propuesta 1. No hagas más y díselo al usuario.`);
    }
  }
  const print = chatPrint(screen);
  const copy = iaCloneBeside(screen, screen.name + chatTail(n));
  const to = chatAll(copy);
  const pairs = [];
  for (let i = 0; i < from.length && to[i] && from[i].type === to[i].type; i++) pairs.push([from[i].id, to[i].id]);
  const job = { copyId: copy.id, originalId: screen.id, print, pairs, n, idea: chatN ? chatIdeas[n] : undefined, copy, original: screen };
  chatStore(job);
  chatJobs.set(copy.id, job);
  chatPair(job);
  figma.notify(`Tu chat trabaja en una copia de «${screen.name}». Tú decides en el plugin.`, { timeout: 4000 });
}

// Con varias propuestas, el chat tiene que decir en cuál trabaja antes de cambiar o crear nada.
const chatMustSay = () => chatOn && chatMax > 1 && !chatN;
function chatAsk() {
  if (!chatMustSay()) return;
  chatAsked = Date.now();
  chatAsks++;
  throw new Error(chatHowTo());
}

// En una sola línea: figma-cli solo muestra la primera.
const chatHowTo = () => `El usuario encendió en el plugin de Figma «Varias propuestas para comparar»: quiere ${chatMax} diseños distintos de lo que pide. No se cambió nada todavía. Hazlo así: `
  + `(1) figma-cli eval "figma.propuesta(1, 'la idea en una frase corta')". `
  + '(2) Trabaja como siempre, con los mismos IDs: todo lo que cambies o crees va a esa propuesta hasta que pases a otra; el original no se toca. '
  + `(3) Repite con figma.propuesta(2, '…')${chatMax > 2 ? " y figma.propuesta(3, '…')" : ''}: cada una parte del original, no de la anterior. `
  + '(4) Para retocar una ya hecha, figma.propuesta(1) vuelve a ella sin perder nada. '
  + 'Las ideas deben distinguirse en composición, jerarquía o forma de uso, no solo en el color. Si la pantalla es nueva, créala completa en cada propuesta. '
  + `El plugin las coloca en fila. Como máximo, ${CHAT_SCREENS} pantallas distintas a la vez, cada una con sus propuestas. Al terminar, resume cada idea en una línea y pide al usuario que elija en el plugin.`;

function chatPropose(n, idea) {
  const open = chatOpen();
  if (n === undefined) return { propuestas: chatMax, actual: chatN, ideas: { ...chatIdeas } };
  if (chatMax < 2 && !open.some((j) => j.n === n)) throw new Error('El usuario no tiene encendido «Varias propuestas para comparar» en el plugin. Haz un solo diseño, o pídele que lo encienda.');
  if (!Number.isInteger(n) || n < 1 || (n > chatMax && !open.some((j) => j.n === n))) throw new Error(`El usuario pidió ${chatMax} propuestas: usa un número del 1 al ${chatMax}.`);
  const mine = open.filter((j) => j.n === n);
  if (!mine.length) delete chatIdeas[n];
  else if (!chatIdeas[n]) chatIdeas[n] = mine[0].idea;
  if (idea) chatIdeas[n] = String(idea).trim().slice(0, 90);
  if (!chatIdeas[n]) throw new Error(`Di también la idea, para que el usuario pueda comparar: figma.propuesta(${n}, 'la idea en una frase corta')`);
  if (n !== chatN) figma.commitUndo(); // cada propuesta, su paso de Ctrl+Z
  chatN = n;
  for (const j of mine) {
    if (j.idea !== chatIdeas[n]) { j.idea = chatIdeas[n]; chatStore(j); }
    chatPair(j);
  }
  return `Propuesta ${n} de ${Math.max(chatMax, n)}: ${chatIdeas[n]}. ${mine.length ? 'Sigues sobre lo que ya hiciste en ella.' : 'Parte del original.'} Lo que cambies o crees desde ahora va aquí.`;
}

// Al terminar un comando: las pantallas que creó quedan como parte de su propuesta.
function chatNewScreens() {
  const made = [...chatMade];
  chatMade.clear();
  if (!chatOn || chatMax < 2 || !chatN) return '';
  const over = [];
  for (const top of figma.currentPage.children) {
    for (const f of top.type === 'SECTION' ? top.children : [top]) {
      if (f.type !== 'FRAME' || !made.includes(f.id) || chatIsCopy(f)) continue;
      if (chatOpen().filter((j) => j.n === chatN).length >= CHAT_SCREENS) { over.push(f); continue; }
      const job = { copyId: f.id, originalId: null, print: '', pairs: [], n: chatN, idea: chatIdeas[chatN], nuevo: true, copy: f, original: null };
      f.name += chatTail(chatN);
      if (f === top) Object.assign(f, iaFreeSpot(f.width, f.height, f.x, f.y, f.id)); // el chat suele crearlas en el mismo sitio
      chatStore(job);
      chatJobs.set(f.id, job);
    }
  }
  if (!over.length) return '';
  const names = over.map((f) => `«${f.name}»`).join(', ');
  for (const f of over) f.remove();
  return `Cada propuesta tiene como máximo ${CHAT_SCREENS} pantallas. Se quitó lo que acabas de crear de más: ${names}. Sigue con la propuesta siguiente o pide al usuario que elija.`;
}

// Antes de cambiar un nodo: si es de una pantalla que ya existía, se copia.
function chatWrite(px, what) {
  const node = chatRaw(px);
  if (CHAT_FREE.test(what)) return;
  const place = ['DOCUMENT', 'PAGE', 'SECTION'].includes(node.type);
  if (!place && chatUp(node, ['COMPONENT', 'COMPONENT_SET'])) return;
  const screen = chatScreen(node);
  const job = screen && chatOpen().find((j) => j.copyId === screen.id);
  if (screen && (chatOwn.has(screen.id) || (job && job.nuevo))) { chatTouch(screen); return; }
  if (!chatOn && !job) return; // apagado, solo se termina lo que ya estaba en una copia
  if (what === 'remove' && (place || node === screen)) {
    // También aquí: algunos comandos de figma-cli cambian el mensaje por «fetch failed».
    figma.notify(`Tu chat quiso borrar «${chatTitle(node.name)}» y no se borró: ya existía.`, { timeout: 6000 });
    throw new Error(`«Proponer en una copia» está encendido en el plugin: no se borra «${chatTitle(node.name)}», que ya existía. Si hay que borrarlo, dile al usuario que lo haga o que apague ese interruptor.`);
  }
  if (place) return;
  chatAsk();
  if (job) { chatTouch(screen); return; }
  if (chatOpen().some((j) => j.originalId === screen.id && j.n === chatNow())) {
    throw new Error(`«${node.name}» no está en la propuesta abierta de «${screen.name}»: se añadió al original después. Dile al usuario que la aplique o la descarte en el plugin y repite el cambio.`);
  }
  chatCopy(screen);
}

const chatRaw = (v) => (v && typeof v === 'object' && chatStates.has(v) ? chatStates.get(v)() : Array.isArray(v) ? v.map(chatRaw) : v);

function chatWrap(v) {
  if (!v || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.some(chatIsNode) ? [...new Set(v.map(chatWrap))].filter(Boolean) : v; // original y copia son el mismo
  if (chatIsNode(v)) return chatNode(v);
  if ('node' in v && chatIsNode(v.node)) return { ...v, node: chatNode(v.node) };
  return v;
}

function chatArgs(args) {
  return args.map((a) => (typeof a !== 'function' ? chatRaw(a) : (...given) => {
    const seen = given.map(chatWrap);
    if (seen.some((s, i) => s === null && given[i])) return false; // borrado en la copia
    return chatRaw(a(...seen));
  }));
}

function chatDone(name, out, touched) {
  const end = (r) => {
    if (CHAT_CREATES.test(name) && chatIsNode(r)) {
      if ('getPluginData' in r && r.getPluginData(CHAT_KEY)) { r.setPluginData(CHAT_KEY, ''); r.name = chatTitle(r.name); }
      chatAdd(r.id);
    }
    for (const t of touched) { // sacado de una pantalla a la página: ya es una pieza del chat
      const n = chatRaw(t);
      if (n && !n.removed && chatScreen(n) === n && !chatIsCopy(n)) chatAdd(n.id);
    }
    return chatWrap(r);
  };
  return out && typeof out.then === 'function' ? out.then(end) : end(out);
}

function chatNode(node) {
  const id = chatCanon(node.id);
  if (!chatResolve(id, node)) return null;
  if (chatCache.has(id)) return chatCache.get(id);
  const now = () => chatResolve(id, node) || node;
  const px = new Proxy({}, {
    get(_, p) {
      if (p === 'id') return id;
      if (p === 'then' || typeof p === 'symbol') return undefined;
      if (p === 'removed') return !chatResolve(id, node) || now().removed;
      const v = now()[p];
      if (p === 'name') return chatIsCopy(now()) ? chatTitle(v) : v;
      if (typeof v !== 'function') return chatWrap(v);
      return (...args) => {
        if (p === 'clone') chatAsk();
        const touched = [];
        if (!CHAT_READS.test(p) && p !== 'clone' && p !== 'createInstance') {
          chatWrite(px, p);
          for (const a of args.flat()) if (a && chatStates.has(a)) { chatWrite(a, p); touched.push(a); }
        }
        const n = now();
        return chatDone(p, n[p](...chatArgs(args)), touched);
      };
    },
    set(_, p, v) {
      chatWrite(px, p);
      const n = now();
      n[p] = p === 'name' && chatIsCopy(n) ? v + (n.name.match(CHAT_TAIL) || [chatTail(chatNow())])[0] : chatRaw(v);
      return true;
    },
    has: (_, p) => p in now(),
    ownKeys: () => ['id'], // como los nodos de Figma
    getOwnPropertyDescriptor: (_, p) => (p === 'id' ? { value: id, enumerable: true, configurable: true } : undefined),
  });
  chatStates.set(px, now);
  chatCache.set(id, px);
  return px;
}

function chatFigma(real) {
  return new Proxy({}, {
    get(_, p) {
      if (p === 'getNodeByIdAsync') {
        return async (id) => {
          const n = await real.getNodeByIdAsync(id);
          return chatWrap(n || chatResolve(chatCanon(id), null));
        };
      }
      if (p === 'propuesta' && real === figma) return chatPropose;
      const v = real[p];
      if (typeof v === 'function') {
        return (...args) => {
          if (real === figma && /^create(?!Component|Page|Section|Image|.*Style)/.test(p)) chatAsk();
          const touched = real === figma ? args.flat().filter((a) => a && typeof a === 'object' && chatStates.has(a)) : [];
          for (const a of touched) chatWrite(a, p);
          return chatDone(p, real[p](...chatArgs(args)), touched);
        };
      }
      return real === figma && CHAT_SPACES.includes(p) && v ? chatFigma(v) : chatWrap(v);
    },
    set(_, p, v) { real[p] = chatRaw(v); return true; },
    has: (_, p) => p in real || (p === 'propuesta' && real === figma),
  });
}

async function chatScope() {
  if (figma.editorType && figma.editorType !== 'figma') return null;
  if (!chatOn && !chatJobs.size) return null;
  chatCache.clear();
  chatMade.clear();
  await chatRefresh();
  return chatOn || chatOpen().length ? chatFigma(figma) : null; // una propuesta abierta se termina aunque se apague
}

function chatSend() {
  figma.ui.postMessage({ type: 'chat-copias', lista: chatOpen().map((j) => ({
    id: j.copyId, nombre: chatTitle(j.copy.name), de: j.nuevo ? 'nuevo' : j.originalId, original: j.original ? j.original.name : '', n: j.n, idea: j.idea || '', v: j.v || 0,
  })) });
}

// ---- Aplicar lo que hizo el chat ----
const CHAT_ROOT = ['layoutMode', 'layoutWrap', 'primaryAxisSizingMode', 'counterAxisSizingMode', 'primaryAxisAlignItems', 'counterAxisAlignItems', 'counterAxisAlignContent',
  'itemSpacing', 'counterAxisSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'gridRowCount', 'gridColumnCount', 'gridRowGap', 'gridColumnGap', 'gridRowSizes', 'gridColumnSizes',
  'itemReverseZIndex', 'strokesIncludedInLayout', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'clipsContent', 'overflowDirection', 'numberOfFixedChildren',
  'fills', 'strokes', 'strokeAlign', 'strokeJoin', 'dashPattern', 'strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight',
  'topLeftRadius', 'topRightRadius', 'bottomLeftRadius', 'bottomRightRadius', 'cornerSmoothing', 'effects', 'opacity', 'blendMode', 'visible', 'layoutGrids', 'guides', 'exportSettings', 'constraints'];
const CHAT_STYLES = { fillStyleId: 'setFillStyleIdAsync', strokeStyleId: 'setStrokeStyleIdAsync', effectStyleId: 'setEffectStyleIdAsync', gridStyleId: 'setGridStyleIdAsync' };

// El original recibe el contenido y el aspecto de la copia: sigue siendo el mismo marco, en su sitio y
// con los enlaces y comentarios que apuntan a él.
async function chatPour(original, copy) {
  const want = chatPrint(copy, false);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const c of [...original.children]) c.remove();
  for (const p of CHAT_ROOT) {
    if (!(p in copy) || typeof copy[p] === 'symbol' || same(copy[p], original[p])) continue;
    try { original[p] = copy[p]; } catch (e) { /* no aplica a este marco; la huella de abajo lo comprueba */ }
  }
  for (const [p, set] of Object.entries(CHAT_STYLES)) if (typeof copy[p] === 'string' && copy[p] !== original[p]) await original[set](copy[p]);
  const bound = copy.boundVariables || {};
  const had = original.boundVariables || {};
  for (const p of new Set([...Object.keys(bound), ...Object.keys(had)])) {
    const to = bound[p];
    if ((to && !to.id) || (!to && !had[p].id) || same(to, had[p])) continue; // fills y demás listas ya van con su variable
    original.setBoundVariable(p, to ? await figma.variables.getVariableByIdAsync(to.id) : null);
  }
  for (const [id, mode] of Object.entries(copy.explicitVariableModes || {})) {
    if ((original.explicitVariableModes || {})[id] === mode) continue;
    const c = await figma.variables.getVariableCollectionByIdAsync(id);
    if (c) original.setExplicitVariableModeForCollection(c, mode);
  }
  if (!same(copy.reactions, original.reactions)) await original.setReactionsAsync(chatReactions(copy.reactions));
  original.resize(copy.width, copy.height);
  if (copy.layoutMode !== 'NONE') for (const p of ['primaryAxisSizingMode', 'counterAxisSizingMode']) original[p] = copy[p]; // resize los deja fijos
  for (const c of [...copy.children]) original.appendChild(c);
  if (chatPrint(original, false) !== want) throw new Error('el resultado no quedó igual que la copia');
  original.name = chatTitle(copy.name);
  copy.remove();
  return original;
}

// Para lo que no es un marco (o si lo anterior no queda idéntico): la copia ocupa el lugar del original.
async function chatSwap(original, copy) {
  const { x, y, parent } = original;
  parent.insertChild(parent.children.indexOf(original), copy);
  copy.x = x; copy.y = y;
  copy.name = chatTitle(copy.name);
  copy.setPluginData(CHAT_KEY, '');
  copy.setPluginData('aplicando', '');
  original.remove();
  return copy;
}

const chatReactions = (list, ids) => list.map(({ trigger, actions, action }) => ({
  trigger,
  actions: (actions || (action ? [action] : [])).map((a) => (a && ids && ids.has(a.destinationId) ? { ...a, destinationId: ids.get(a.destinationId) } : a)),
}));

// Los enlaces de prototipo que llevaban a un nodo reemplazado pasan a llevar a su pareja.
async function chatRelink(page, ids) {
  const points = (n) => 'reactions' in n && n.reactions.some((r) => (r.actions || [r.action]).some((a) => a && ids.has(a.destinationId)));
  for (const n of page.findAll(points)) await n.setReactionsAsync(chatReactions(n.reactions, ids));
}

async function chatJob(id) {
  await chatRefresh();
  const job = chatJobs.get(id);
  if (!job || !chatLive(job)) throw new Error('La propuesta ya no está en el archivo.');
  return job;
}

const chatGroup = (job) => chatOpen().filter((j) => (job.nuevo ? j.nuevo : j.originalId === job.originalId));

// Tras decidir: si no queda nada abierto, "Varias propuestas" se apaga para que un cambio pequeño no haga tres.
async function chatSettle(chosen) {
  await chatRefresh();
  if (!chatOpen().length) {
    chatN = 0;
    if (chosen && chatMax > 1) { chatMax = 1; figma.ui.postMessage({ type: 'chat-elegida' }); }
  }
  chatSend();
}

Object.assign(IA_ORDERS, {
  async chat_encender({ on, propuestas }) {
    const max = on && propuestas > 1 ? Math.min(propuestas, 3) : 1;
    if ((max > 1) !== (chatMax > 1) && !chatOpen().some((j) => j.idea)) chatN = 0;
    chatOn = !!on;
    chatMax = max;
    chatAsked = 0;
    await chatRefresh();
    chatSend();
    return {};
  },

  async chat_revisar({ id }) { return iaReviewShort((await chatJob(id)).copyId); },

  async chat_miniatura({ id }) {
    const { copy } = await chatJob(id);
    const tall = copy.height > copy.width * 1.8;
    return { imagen: figma.base64Encode(await copy.exportAsync({ format: 'PNG', constraint: tall ? { type: 'HEIGHT', value: 220 } : { type: 'WIDTH', value: 120 } })) };
  },

  async chat_descartar({ id, todas }) {
    const job = await chatJob(id);
    const name = job.original ? job.original.name : chatTitle(job.copy.name);
    figma.commitUndo();
    for (const j of todas ? chatGroup(job) : [job]) j.copy.remove();
    figma.commitUndo();
    await chatSettle(false);
    return { mensaje: job.nuevo ? 'Pantallas nuevas descartadas.' : `${todas ? 'Propuestas' : 'Copia'} de «${name}» descartada${todas ? 's' : ''}. El original no cambió.` };
  },

  // Con varias propuestas, elegir una quita las demás de esa pantalla (en el mismo paso de Ctrl+Z).
  async chat_aplicar({ id, seguro }) {
    const job = await chatJob(id);
    if (!job.nuevo && !seguro && !job.original) return { confirmar: 'El original ya no existe. Si aplicas, la copia se queda como pantalla nueva.' };
    if (!job.nuevo && !seguro && chatPrint(job.original) !== job.print) return { confirmar: 'El original cambió después de hacerse la copia. Si aplicas, esos cambios se pierden.' };
    const group = chatGroup(job);
    const keep = job.nuevo ? group.filter((j) => j.n === job.n) : [job];
    const rest = group.filter((j) => !keep.includes(j));
    startRun('ia').end = Date.now();
    figma.commitUndo();
    if (!job.original) {
      const kept = keep.map((j) => j.copy);
      for (const j of rest) j.copy.remove();
      for (const c of kept) chatFree(c);
      const here = kept.filter((c) => chatUp(c, ['PAGE']) === figma.currentPage);
      if (here.length) figma.currentPage.selection = here;
      figma.commitUndo();
      await chatSettle(true);
      return { mensaje: kept.length > 1 ? `Te quedas con ${kept.length} pantallas nuevas.` : `«${kept[0].name}» se queda como pantalla nueva.` };
    }
    chatPair(job);
    let failed;
    for (const way of job.original.type === 'FRAME' && job.copy.type === 'FRAME' ? [chatPour, chatSwap] : [chatSwap]) {
      const page = chatUp(job.original, ['PAGE']);
      try {
        job.copy.setPluginData('aplicando', '1'); // así siempre hay algo que deshacer si falla
        const result = await way(job.original, job.copy);
        await chatRelink(page, new Map(job.pairs.filter(([o]) => way === chatSwap || o !== job.originalId)));
        for (const j of rest) j.copy.remove();
        for (const [o] of job.pairs) chatAlias.set(`x|${o}`, chatAlias.get(`${job.n}|${o}`)); // el chat sigue usando los IDs de siempre
        if (page === figma.currentPage) figma.currentPage.selection = [result]; // antes de cerrar el paso, o Ctrl+Z solo desharía esto
        figma.commitUndo();
        const name = result.name;
        await chatSettle(true);
        return { mensaje: `Aplicado a «${name}». Con Ctrl+Z (Cmd+Z en Mac) vuelve como estaba.` };
      } catch (e) {
        failed = e;
        figma.commitUndo();
        figma.triggerUndo();
        await chatRefresh();
        if (!job.copy || !job.original) break;
      }
    }
    throw new Error(`No se pudo aplicar y todo quedó como estaba. Motivo: ${failed.message}`);
  },
});

let iaPending = []; // copias sin decidir
let iaBusy = 0; // órdenes en marcha: un duelo tiene varias a la vez
let iaSkipBefore = false;
async function iaOrder(msg) {
  const datos = msg.datos || {};
  // Sin las capas ocultas de las instancias: no le sirven al modelo y en una librería grande son miles.
  if (!iaBusy++) { iaSkipBefore = figma.skipInvisibleInstanceChildren; figma.skipInvisibleInstanceChildren = true; }
  const has = (o) => Object.prototype.hasOwnProperty.call(o, msg.orden);
  try {
    if (has(IA_ORDERS)) return { data: await IA_ORDERS[msg.orden](datos) };
    if (!has(IA_PROP_ORDERS)) throw new Error('Orden desconocida.');
    const prop = iaProps.get(datos.p);
    if (!prop) throw new Error(IA_GONE);
    return { data: await IA_PROP_ORDERS[msg.orden](datos, prop) };
  } catch (e) {
    return { error: e.message };
  } finally {
    const copies = await Promise.all([...iaProps.values()].filter((x) => !x.directo).flatMap((x) => x.roots).map((r) => figma.getNodeByIdAsync(r.copyId)));
    iaPending = copies.filter(Boolean);
    if (!--iaBusy) figma.skipInvisibleInstanceChildren = iaSkipBefore;
  }
}

// <revision> Generado con scripts/plugin-review.mjs a partir de review.mjs: no editar aquí.
async function iaReview(IDS) {
const SUFFIX = " · Alta fidelidad";
const CONTROL = /\b(button|bot[oó]n|btn|input|campo|text ?field|checkbox|switch|toggle|radio|select)\b/i;
const TAP = /^(ON_CLICK|ON_PRESS|ON_DRAG|MOUSE_UP|MOUSE_DOWN)$/;
const hex = (c) => '#' + [c.r, c.g, c.b].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
const lin = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const over = (top, a, under) => ({ r: top.r * a + under.r * (1 - a), g: top.g * a + under.g * (1 - a), b: top.b * a + under.b * (1 - a) });
const shown = (ps) => (Array.isArray(ps) ? ps.filter((p) => p.visible !== false && (p.opacity ?? 1) > 0) : []);
const box = (n) => n.absoluteBoundingBox || null;
const cut2 = (x) => Math.floor(x * 100) / 100;

// ---- Colores del sistema, para proponer uno que sí se lea ----
const dark = new Set((await figma.variables.getLocalVariableCollectionsAsync()).filter((c) => /dark|oscuro/i.test(c.name)).map((c) => c.id));
const colorOf = async (v, depth = 0) => {
  const val = Object.values(v.valuesByMode)[0];
  if (val && val.type === 'VARIABLE_ALIAS') { const t = depth < 5 && await figma.variables.getVariableByIdAsync(val.id); return t ? colorOf(t, depth + 1) : null; }
  return val;
};
const COLORS = [];
for (const v of await figma.variables.getLocalVariablesAsync()) {
  if (v.resolvedType !== 'COLOR' || dark.has(v.variableCollectionId)) continue;
  const c = await colorOf(v);
  if (c && c.r !== undefined && (c.a ?? 1) === 1) COLORS.push({ name: v.name, c });
};
const suggest = (fg, bg, min) => COLORS.filter((x) => ratio(x.c, bg) >= min)
  .sort((a, b) => ['r', 'g', 'b'].reduce((d, k) => d + (a.c[k] - fg[k]) ** 2 - (b.c[k] - fg[k]) ** 2, 0))[0];

// ---- Avisos, agrupados ----
const found = new Map();
let unmeasured = 0;
let screenName = '';
function add(key, base, example) {
  if (!found.has(key)) found.set(key, { ...base, count: 0, screens: [], examples: [] });
  const g = found.get(key);
  g.count++;
  if (!g.screens.includes(screenName)) g.screens.push(screenName);
  if (g.examples.length < 3 && !g.examples.includes(example)) g.examples.push(example);
}

// Lo que se ve detrás de un texto. null si hay una foto o un degradado sin nada opaco encima.
function behind(layers, at) {
  let bg = { r: 1, g: 1, b: 1 };
  for (const l of layers) {
    if (l.box && at && (at.x < l.box.x || at.y < l.box.y || at.x > l.box.x + l.box.width || at.y > l.box.y + l.box.height)) continue;
    for (const p of l.paints) {
      const a = (p.opacity ?? 1) * l.opacity;
      if (p.type !== 'SOLID') bg = null;
      else if (a >= 0.99) bg = p.color;
      else if (bg) bg = over(p.color, a, bg);
    }
  }
  return bg;
}
const parts = (t) => (t.fills === figma.mixed || t.fontSize === figma.mixed || t.fontName === figma.mixed
  ? t.getStyledTextSegments(['fills', 'fontSize', 'fontName']) : [{ characters: t.characters, fills: t.fills, fontSize: t.fontSize, fontName: t.fontName }]);

function checkText(t, ctx) {
  const words = /[A-Za-z0-9\u00C0-\u024F]/.test(t.characters);
  const b = box(t);
  const label = t.characters.replace(/\s+/g, ' ').slice(0, 40);
  for (const s of parts(t)) {
    if (!s.characters.trim()) continue;
    if (words && s.fontSize < 12) add('small|' + s.fontSize + '|' + ctx.comp, { type: 'texto pequeño', level: 'media', problem: s.fontSize + ' px (mínimo recomendado 12)', component: ctx.comp }, label);
    if (ctx.off) continue; // WCAG no pide contraste a lo desactivado
    const paints = shown(s.fills);
    const top = paints[paints.length - 1];
    if (!top) continue;
    const bg = behind(ctx.layers, b && { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    if (top.type !== 'SOLID' || !bg) { unmeasured++; continue; }
    const fg = over(top.color, (top.opacity ?? 1) * ctx.opacity, bg);
    const bold = /bold|black|heavy/i.test(s.fontName.style) && !/semi|demi/i.test(s.fontName.style);
    const min = !words || s.fontSize >= 24 || (bold && s.fontSize >= 18.66) ? 3 : 4.5;
    const r = ratio(fg, bg);
    if (r >= min) continue;
    const fix = suggest(fg, bg, min);
    add(['contrast', hex(fg), hex(bg), min, ctx.comp].join('|'), {
      type: 'contraste', level: 'alta', problem: cut2(r) + ':1 (mínimo ' + min + ':1), ' + hex(fg) + ' sobre ' + hex(bg), component: ctx.comp,
      fix: fix ? 'texto con la variable ' + fix.name + ' (' + cut2(ratio(fix.c, bg)) + ':1)' : null,
    }, label);
  }
  const c = ctx.clip;
  if (b && c && (b.x < c.x - 1 || b.y < c.y - 1 || b.x + b.width > c.x + c.width + 1 || b.y + b.height > c.y + c.height + 1)) {
    add('cut|' + ctx.comp + '|' + label, { type: 'texto cortado', level: 'alta', problem: 'se sale de su marco y no se ve entero', component: ctx.comp }, label);
  }
}

// Una variante igual pero de otro tamaño que sí llegue al mínimo ("Size=L").
const bySize = {};
async function biggerVariant(inst, min) {
  const main = inst.type === 'INSTANCE' ? await inst.getMainComponentAsync() : null;
  const set = main && main.parent && main.parent.type === 'COMPONENT_SET' ? main.parent : null;
  if (!set) return null;
  if (main.id in bySize) return bySize[main.id];
  const props = (k) => Object.fromEntries(k.name.split(',').map((s) => s.split('=').map((x) => x.trim())));
  const isSize = (p) => /^(size|tama[ñn]o)$/i.test(p);
  const mine = props(main);
  const ok = set.children.filter((k) => { const o = props(k); return k !== main && k.height >= min && Object.keys(mine).some(isSize) && Object.keys(mine).every((p) => isSize(p) || o[p] === mine[p]); })
    .sort((a, b) => a.height - b.height)[0];
  return (bySize[main.id] = ok ? Object.entries(props(ok)).filter(([p]) => isSize(p)).map((x) => x.join('=')).join() + ' (' + Math.round(ok.height) + ' px)' : null);
}
const labelOf = (n) => { const t = n.type === 'TEXT' ? n : 'findOne' in n ? n.findOne((x) => x.type === 'TEXT' && /[A-Za-z0-9]/.test(x.characters)) : null; return (t ? t.characters : n.name).slice(0, 40); };

async function walk(n, ctx) {
  if (n.visible === false || n.opacity === 0) return;
  const inst = n.type === 'INSTANCE';
  const wire = inst && /^WF\//.test(n.name);
  const c = { ...ctx, opacity: ctx.opacity * (n.opacity ?? 1), comp: ctx.comp || (inst ? n.name : null), off: ctx.off || /disabled|deshabilitad|desactivad/i.test(n.name) };
  if (inst && !c.off) { const m = await n.getMainComponentAsync(); if (m && /disabled|deshabilitad|desactivad/i.test(m.name)) c.off = true; }

  // Lo que se toca. Dentro de un botón, su texto no cuenta aparte (salvo que tenga su propio enlace).
  const linked = (n.reactions || []).some((r) => r.trigger && TAP.test(r.trigger.type));
  const control = inst && !ctx.control && CONTROL.test(n.name);
  if (!ctx.root && (linked || control)) {
    c.control = true;
    const small = Math.min(n.width, n.height);
    if (!c.off && Math.round(small) < ctx.min) {
      const fix = await biggerVariant(n, ctx.min);
      const size = Math.round(n.width) < ctx.min ? Math.round(n.width) + '×' + Math.round(n.height) + ' px' : Math.round(n.height) + ' px de alto';
      add(['tap', size, c.comp].join('|'), { type: 'zona táctil', level: small < 24 ? 'alta' : 'media', problem: size + ' (mínimo ' + ctx.min + ')', component: c.comp, fix: fix ? 'variante ' + fix : null }, labelOf(n));
    }
  }

  // Fuera del sistema. Lo de dentro de una instancia es cosa del componente.
  if (wire && !ctx.comp) add('wf|' + n.name, { type: 'pieza de wireframe', level: 'media', problem: 'sin componente del design system', component: n.name }, labelOf(n));
  if (!ctx.comp && !inst) {
    for (const p of [...shown(n.fills), ...shown(n.strokes)]) {
      if (p.type === 'SOLID' && !(p.boundVariables && p.boundVariables.color)) add('hex|' + hex(p.color), { type: 'color suelto', level: 'media', problem: hex(p.color) + ' sin variable', component: null }, n.name.slice(0, 40));
    }
    if (n.type === 'TEXT' && !n.textStyleId) add('style', { type: 'texto sin estilo', level: 'media', problem: 'no usa un estilo de texto', component: null }, n.characters.slice(0, 40));
  }

  if (n.type === 'TEXT') { checkText(n, c); return; }
  if (!('children' in n)) return;
  // Si el marco recorta, sus textos no pueden salirse; si se desplaza, sí.
  if (n.overflowDirection && n.overflowDirection !== 'NONE') c.clip = null;
  else if (n.clipsContent && box(n)) c.clip = box(n);
  const layer = (x, opacity, own) => ({ paints: shown(x.fills), opacity, box: own ? null : box(x) });
  const own = shown(n.fills).length ? [...ctx.layers, layer(n, c.opacity, true)] : ctx.layers;
  const free = !n.layoutMode || n.layoutMode === 'NONE';
  const under = [];
  for (const k of n.children) {
    await walk(k, { ...c, root: false, layers: free || k.layoutPositioning === 'ABSOLUTE' ? [...own, ...under] : own });
    // Un hermano pintado antes también es fondo (una caja detrás del texto).
    if (k.visible !== false && k.type !== 'TEXT' && box(k) && shown(k.fills).length) under.push(layer(k, c.opacity * (k.opacity ?? 1)));
  }
}
let screens = 0;
for (const id of IDS) {
  const s = await figma.getNodeByIdAsync(id);
  if (!s) continue;
  screens++;
  screenName = s.name.replace(SUFFIX, '');
  await walk(s, { root: true, opacity: 1, comp: null, off: false, control: false, layers: [], clip: null, min: s.width < 1024 ? 44 : 24 });
};
return ({ screens, unmeasured, findings: [...found.entries()].map(([key, g]) => ({ key, ...g })) });
}
// </revision>

// Al cerrar el plugin no se puede esperar: las copias sin decidir se borran en el acto.
figma.on('close', () => { for (const n of iaPending) if (!n.removed) n.remove(); });

figma.ui.onmessage = async (msg) => {
  if (msg.type === 'deshacer') { // Ctrl+Z con el teclado en la ventana del plugin
    figma.commitUndo(); // sin esto, triggerUndo también se lleva el paso anterior
    figma.triggerUndo();
    return;
  }
  if (msg.type === 'ia') {
    const { data, error } = await iaOrder(msg);
    figma.ui.postMessage({ type: 'ia-respuesta', id: msg.id, datos: data, error });
    return;
  }
  if (msg.type === 'eval') {
    if (paused) {
      figma.ui.postMessage({ type: 'result', id: msg.id, error: PAUSED_ERROR, log: { paused: true, ms: 0, changes: null } });
      return;
    }
    const run = startRun(msg.id);
    const out = await runCode(msg.code);
    run.end = Date.now();
    figma.ui.postMessage({
      type: 'result',
      id: msg.id,
      result: out.result,
      error: out.error,
      log: { ms: run.end - run.start, changes: { ...run.changes } },
    });
    sendFileInfo();
  }

  if (msg.type === 'eval-batch') {
    if (paused) {
      const results = msg.codes.map(() => ({ success: false, error: PAUSED_ERROR }));
      figma.ui.postMessage({ type: 'batch-result', id: msg.id, results, log: { paused: true, ms: 0, changes: null } });
      return;
    }
    const run = startRun(msg.id);
    const results = [];
    for (const code of msg.codes) {
      const out = await runCode(code);
      results.push(out.error ? { success: false, error: out.error } : { success: true, result: out.result });
    }
    run.end = Date.now();
    figma.ui.postMessage({ type: 'batch-result', id: msg.id, results, log: { ms: run.end - run.start, changes: { ...run.changes } } });
    sendFileInfo();
  }

  if (msg.type === 'set-paused') {
    paused = !!msg.paused;
    figma.notify(paused ? 'figma-steroids: IA en pausa' : 'figma-steroids: IA reanudada', { timeout: 1500 });
  }

  if (msg.type === 'resize') {
    const { width, height } = SIZES[msg.size];
    figma.ui.resize(width, msg.alto ? Math.min(Math.max(msg.alto, 120), 640) : height);
  }

  if (msg.type === 'show-nodes') await showNodes(msg.ids);

  if (msg.type === 'save-log') {
    try { await figma.clientStorage.setAsync(logKey(), msg.entries); } catch (e) {}
  }
  if (msg.type === 'clear-log') {
    try { await figma.clientStorage.deleteAsync(logKey()); } catch (e) {}
  }

  if (msg.type === 'notify') figma.notify(msg.text, { timeout: 1500 });

  if (msg.type === 'connected') {
    figma.notify('✓ figma-steroids conectado', { timeout: 2000 });
    sendFileInfo();
  }
  if (msg.type === 'disconnected') figma.notify('figma-steroids desconectado', { timeout: 2000 });
  if (msg.type === 'error') figma.notify('figma-steroids: ' + msg.message, { error: true });
};
