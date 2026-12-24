// Protege las pantallas al repetir un script. Este código se inyecta en el que corre en Figma:
//
//   1. la pantalla nueva se dibuja con un nombre provisional (tempName);
//   2. al terminar, fsSwap pone la nueva en el lugar de la anterior. Si el plugin se corta a la
//      mitad, la anterior sigue intacta;
//   3. la anterior solo se borra si sigue como la dejó el script. Si alguien la retocó (o es de una
//      versión que no dejaba marca y no se puede saber), se guarda como "<nombre> · anterior".
//
// Para saber si se retocó, al terminar se guarda en la pantalla una huella de su contenido
// (fsStamp), invisible en Figma. Los enlaces y el punto de inicio del prototipo que llegaban a la
// pantalla anterior pasan a la nueva.
//
// Cada ejecución lleva un identificador (runId). figma-cli repite por su cuenta el código si el plugin
// se corta un momento: si la primera vez sí llegó a terminar, la segunda lo reconoce, descarta lo que
// acaba de dibujar y devuelve lo mismo, sin tomar la pantalla recién hecha por una anterior.
//
// Hay una copia idéntica en figma-build-ui/scripts (cada skill se instala por separado).
export const TEMP_SUFFIX = ' · (dibujando)';
export const BACKUP = ' · anterior';
export const runId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const tempName = (name) => name + TEMP_SUFFIX;
export const isBackupOrTemp = (name) => name.endsWith(TEMP_SUFFIX) || / · anterior( \d+)?$/.test(name);

export const GUARD_HELPERS = `
const FS_NS = 'figma_steroids';
// Cada fuente se pide una sola vez, y todas juntas (fsLoadFonts). Con Figma detrás de otra ventana, las
// cargas de fuente hechas una tras otra se congelan a partir de la sexta y el comando no termina.
const fsFontCache = new Map();
const fsFont = (f) => {
  const key = JSON.stringify([f.family, f.style, f.variationSettings || null]);
  if (!fsFontCache.has(key)) fsFontCache.set(key, figma.loadFontAsync(f));
  return fsFontCache.get(key);
};
const fsFontsIn = (t) => (t.characters.length ? t.getRangeAllFontNames(0, t.characters.length) : [t.fontName]);
const fsLoadFonts = (fonts) => Promise.all(fonts.map((f) => fsFont(f).catch(() => null)));
const fsActions = (r) => r.actions || (r.action ? [r.action] : []);
const fsTree = (root) => [root, ...('findAll' in root ? root.findAll(() => true) : [])];
const fsLinks = (root) => fsTree(root).reduce((n, x) => n + (x.reactions || []).length, 0);
// Huella del contenido: textos, tamaños, colores, espaciados… Con una variable vinculada cuenta la
// variable y no su valor: cambiar un color del sistema no es retocar la pantalla.
function fsHash(root) {
  let h = 5381;
  const add = (s) => { for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; };
  const val = (v) => (typeof v === 'symbol' ? 'mixed' : typeof v === 'number' ? Math.round(v * 10) / 10 : v === undefined ? '' : v);
  const paints = (ps) => (!Array.isArray(ps) ? '' : ps.map((p) => {
    const bound = p.boundVariables && p.boundVariables.color;
    const c = p.color ? [p.color.r, p.color.g, p.color.b].map((x) => Math.round(x * 255)).join(' ') : '';
    return p.type + (bound ? bound.id : c) + ' ' + Math.round((p.opacity ?? 1) * 100) + (p.visible === false ? 'x' : '') + (p.imageHash || '');
  }).join('+'));
  for (const n of fsTree(root)) {
    const top = n === root;
    add([n.type, top ? '' : n.name, top ? '' : Math.round(n.x), top ? '' : Math.round(n.y), Math.round(n.width), Math.round(n.height),
      n.visible !== false, val(n.opacity), n.characters || '', val(n.fontSize), val(n.textStyleId), n.layoutMode || '',
      val(n.itemSpacing), val(n.paddingTop), val(n.paddingRight), val(n.paddingBottom), val(n.paddingLeft), val(n.cornerRadius),
      paints(n.fills), paints(n.strokes), (n.effects || []).length].join('|') + '\\n');
  }
  return String(h);
}
function fsStamp(root) {
  root.setSharedPluginData(FS_NS, 'hash', fsHash(root));
  root.setSharedPluginData(FS_NS, 'links', String(fsLinks(root)));
}
const fsLinksChanged = (n) => n.getSharedPluginData(FS_NS, 'links') !== String(fsLinks(n));
// '' si sigue como la dejó el script; si no, por qué se conserva.
function fsEdited(n) {
  const hash = n.getSharedPluginData(FS_NS, 'hash');
  if (!hash) return 'sin marca de una versión anterior';
  return hash !== fsHash(n) || fsLinksChanged(n) ? 'tiene cambios hechos a mano' : '';
}
// Pone node (dibujado con nombre provisional) en el lugar de las pantallas que se llaman name y
// guarda su huella. Devuelve la pantalla que queda y las que se guardaron como anteriores.
async function fsSwap(node, name, run) {
  const parent = node.parent;
  const twin = parent.children.find((c) => c !== node && c.name === name && c.getSharedPluginData(FS_NS, 'run') === run);
  if (twin) { node.remove(); return { node: twin, backups: JSON.parse(twin.getSharedPluginData(FS_NS, 'backups') || '[]') }; }
  const olds = parent.children.filter((c) => c !== node && c.name === name);
  const oldIds = olds.map((o) => o.id);
  const backups = [];
  if (olds.length) {
    const why = olds.map(fsEdited);
    // Los enlaces que llegaban a la anterior, antes de quitarla.
    for (const top of parent.children) {
      if (olds.includes(top) || / · anterior( \\d+)?$/.test(top.name)) continue;
      for (const n of fsTree(top)) {
        if (!(n.reactions || []).some((r) => fsActions(r).some((a) => a && oldIds.includes(a.destinationId)))) continue;
        await n.setReactionsAsync(n.reactions.map((r) => ({ trigger: r.trigger, actions: fsActions(r).map((a) => (a && oldIds.includes(a.destinationId) ? { ...a, destinationId: node.id } : a)) })));
      }
    }
    let page = parent;
    while (page && page.type !== 'PAGE') page = page.parent;
    const starts = (page && page.flowStartingPoints) || [];
    if (starts.some((s) => oldIds.includes(s.nodeId))) {
      const seen = new Set();
      page.flowStartingPoints = starts.map((s) => (oldIds.includes(s.nodeId) ? { nodeId: node.id, name: s.name } : { nodeId: s.nodeId, name: s.name }))
        .filter((s) => !seen.has(s.nodeId) && seen.add(s.nodeId));
    }
    for (let i = 0; i < olds.length; i++) {
      const old = olds[i];
      if (!why[i]) { old.remove(); continue; }
      let k = 1, label = name + '${BACKUP}';
      while (parent.children.some((c) => c.name === label)) label = name + '${BACKUP} ' + (++k);
      // Debajo de lo que hay en su misma columna: varias pantallas guardadas quedan en fila.
      const below = (c) => c !== old && (c.x || 0) < (old.x || 0) + old.width && (c.x || 0) + c.width > (old.x || 0);
      const bottom = parent.children.filter(below).reduce((m, c) => Math.max(m, (c.y || 0) + (c.height || 0)), 0);
      old.name = label;
      old.y = bottom + 200;
      backups.push({ name: label, why: why[i] });
    }
  }
  node.name = name;
  node.setSharedPluginData(FS_NS, 'run', run);
  node.setSharedPluginData(FS_NS, 'backups', JSON.stringify(backups));
  fsStamp(node);
  return { node, backups };
}
// Restos de un intento que se cortó a la mitad.
function fsClearTemp(parent, name) {
  for (const c of parent.children.filter((c) => c.name === name + '${TEMP_SUFFIX}')) c.remove();
}
`;

// Quita los restos provisionales de unas pantallas que no se pudieron dibujar.
export const cleanupCode = (names) => `
const names = ${JSON.stringify(names.map(tempName))};
let removed = 0;
for (const c of figma.currentPage.children.filter((c) => names.includes(c.name))) { c.remove(); removed++; };
JSON.stringify({ removed })`;
