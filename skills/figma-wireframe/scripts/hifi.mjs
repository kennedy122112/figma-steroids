#!/usr/bin/env node
// De wireframe a alta fidelidad: hace una copia de cada pantalla ("<pantalla> · Alta fidelidad",
// debajo de la original) y en la copia
//   - cambia cada pieza del kit de wireframe (instancias de WF/…) por el componente del design
//     system que le corresponde, con los mismos textos, el mismo ancho y los mismos enlaces. Los
//     chips toman la variante de su estado ("Aprobado" → éxito, "Sin marcar" → pendiente);
//   - vincula los grises del wireframe a las variables del sistema (fondo, tarjeta, apagado, texto,
//     texto secundario, borde);
//   - aplica a cada texto el estilo de texto de tamaño más cercano;
//   - vincula espaciados y radios al token más cercano (a 4 px como mucho).
// Al final, los enlaces de prototipo entre copias apuntan a las copias, no a los wireframes.
//
//   node hifi.mjs --all                       todas las pantallas de wireframe de la página actual
//   node hifi.mjs --id "12:34" [--id …]       solo esas pantallas
//   node hifi.mjs --all --dry-run             solo el plan: qué componente y qué variable usará
//   node hifi.mjs --all --map mapa.json       elegir a mano piezas del kit:
//        { "Botón principal": "Button[Variant=Default]", "Fila": "List Item", "Imagen": null }
//
//   node hifi.mjs --all --create-missing      crea con las variables del archivo las piezas que falten
//        en el design system: barra de pestañas (con iconos), avatar e imagen
//
// Al terminar revisa las copias (review.mjs): contraste, tamaño de lo que se toca, textos cortados y lo
// que quedó fuera del sistema. Solo avisa, no corrige. --no-review se la salta.
//
// Las pantallas originales no se tocan. Repetirlo rehace las copias; una copia con cambios hechos a
// mano se guarda como "… · anterior" (guard.mjs). Cada pantalla es una llamada a Figma (el plugin
// corta a los 25 s) y se reintenta si falla.
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { figmaRun, withRetry } from './lib.mjs';
import { GUARD_HELPERS, TEMP_SUFFIX, cleanupCode, runId } from './guard.mjs';
import { iconFor, iconSvg } from './icons.mjs';
import { review, reportText } from './review.mjs';

export const SUFFIX = ' · Alta fidelidad';

// Qué componentes del design system sirven para cada pieza del kit (por nombre) y, si son un
// conjunto de variantes, qué variante buscar.
export const KIT_RULES = {
  'Botón principal': { name: '\\b(button|bot[oó]n|btn)\\b', variant: 'primary|principal|default|filled|solid' },
  Botón: { name: '\\b(button|bot[oó]n|btn)\\b', variant: 'secondary|secundario|outline|ghost' },
  Campo: { name: '\\b(input|campo|text ?field|textfield|field)\\b' },
  Tarjeta: { name: '\\b(card|tarjeta)\\b' },
  Fila: { name: '\\b(list ?item|list ?row|row|fila|item)\\b' },
  Chip: { name: '\\b(badge|chip|tag|pill)\\b' },
  Avatar: { name: '\\bavatar\\b' },
  'Barra superior': { name: '\\b(app ?bar|top ?bar|header|nav ?bar|navbar|toolbar)\\b' },
  Pestañas: { name: '\\b(tab ?bar|bottom ?nav(igation)?|tabs|pestañas)\\b' },
  Imagen: { name: '\\b(image|imagen|placeholder)\\b' },
  'Visor de cámara': { name: '\\b(camera|c[aá]mara)\\b' },
};

// Papel de cada variable de color, por el final de su nombre ("color/muted-foreground" → muted-foreground).
export const ROLES = {
  background: '^(background|bg|base)$',
  card: '^(card|surface|surface-?1|paper)$',
  muted: '^(muted|secondary|surface-?2|subtle|accent)$',
  foreground: '^(foreground|text|fg|on-?background|text-?primary)$',
  mutedForeground: '^(muted-?foreground|text-?muted|text-?secondary|subtle-?foreground|secondary-?foreground)$',
  border: '^(border|stroke|outline|divider)$',
  primary: '^(primary|brand)(-(default|500|600))?$',
};

// Estado de un chip por su texto (sin acentos). El primero que coincide; si ninguno, neutro: "Esta
// semana" o "Noviembre" son filtros, no estados.
export const TONE_WORDS = [
  ['success', '^(sin|no hay) (error|errores|faltas|problemas|deudas?|pendientes)\\b'],
  ['warning', '^(sin|no|not) |\\b(pendientes?|por (vencer|aprobar|revisar|confirmar)|en (proceso|revision|curso|espera)|tarde|tardanzas?|atrasad[oa]s?|borrador|pending|draft|late|in (progress|review)|warning)\\b'],
  ['danger', '\\b(rechazad[oa]s?|cancelad[oa]s?|vencid[oa]s?|fallid[oa]s?|faltas?|ausentes?|inactiv[oa]s?|error(es)?|bloquead[oa]s?|agotad[oa]s?|rejected|cancell?ed|overdue|expired|failed|absent|inactive|blocked)\\b'],
  ['success', '\\b(aprobad[oa]s?|completad[oa]s?|confirmad[oa]s?|pagad[oa]s?|activ[oa]s?|presentes?|a tiempo|puntual|registrad[oa]s?|marcad[oa]s?|verificad[oa]s?|entregad[oa]s?|list[oa]|exito|approved|completed?|confirmed|paid|active|present|on time|verified|delivered|done|success)\\b'],
  ['info', '\\b(nuev[oa]s?|beta|info|new)\\b'],
];
// Cómo suelen llamarse esas variantes en un design system.
export const TONE_VARIANTS = {
  success: 'success|positive|exito|green|verde',
  warning: 'warning|pending|pendiente|caution|yellow|amber|orange|amarillo|naranja',
  danger: 'danger|error|destructive|negative|critical|red|rojo',
  info: 'info|informative|blue|azul',
  neutral: 'neutral|secondary|outline|subtle|gr[ae]y|gris|default',
};
// Piezas que --create-missing sabe crear.
export const CREATABLE = ['Pestañas', 'Avatar', 'Imagen'];
const PLAIN = `const plain = (s) => String(s).normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().trim();`;
const HAS_WORDS = `const hasWords = (s) => /[A-Za-z0-9\\u00C0-\\u024F]/.test(s);`;

// Fase 1: el plan (componentes, variables, estilos y, con --all, las pantallas).
export function planCode({ map = {}, ids = [], all = false }) {
  return `
const RULES = ${JSON.stringify(KIT_RULES)};
const ROLES = ${JSON.stringify(ROLES)};
const OVERRIDE = ${JSON.stringify(map)};
const IDS = ${JSON.stringify(ids)};
const ALL = ${!!all};
const TONES = ${JSON.stringify(TONE_VARIANTS)};
${PLAIN}
${HAS_WORDS}

// ---- Componentes del design system (sin el kit de wireframe) ----
const comps = [];
for (const p of figma.root.children) {
  await p.loadAsync();
  for (const c of p.findAllWithCriteria({ types: ['COMPONENT', 'COMPONENT_SET'] })) {
    if (c.type === 'COMPONENT' && c.parent && c.parent.type === 'COMPONENT_SET') continue;
    if (/^WF\\//.test(c.name)) continue;
    comps.push(c);
  }
};
const props = (k) => Object.fromEntries(k.name.split(',').map((s) => s.split('=').map((x) => x.trim().toLowerCase())).filter((x) => x.length === 2));
function pickVariant(set, vre, want) {
  if (set.type !== 'COMPONENT_SET') return { node: set, exact: true };
  const kids = set.children.filter((k) => k.type === 'COMPONENT');
  if (want) {
    const k = kids.find((k) => Object.entries(want).every(([p, v]) => props(k)[p.toLowerCase()] === String(v).toLowerCase()));
    return k ? { node: k, exact: true } : null;
  }
  const score = (k) => (vre && vre.test(k.name) ? 10 : 0)
    + (/size\\s*=\\s*(default|md|medium|m)\\b/i.test(k.name) || !/size\\s*=/i.test(k.name) ? 2 : 0)
    - (/disabled|hover|pressed|focus|loading|active/i.test(k.name) ? 5 : 0);
  let best = set.defaultVariant || kids[0], bs = -Infinity;
  for (const k of kids) { const s = score(k); if (s > bs) { bs = s; best = k; } }
  return { node: best, exact: !vre || vre.test(best.name) };
}
// Barras de pestañas con una variante por pestaña activa ("Active=Inicio, Historial…").
const tabs = [];
const isTabSet = (c) => c.type === 'COMPONENT_SET' && c.children.length > 1 && c.children.every((k) => { const v = props(k).active; return v && !/^(true|false|on|off|yes|no)$/.test(v); });
for (const c of comps.filter(isTabSet)) {
  const labels = c.children[0].findAll((n) => n.type === 'TEXT').map((t) => plain(t.characters));
  tabs.push({ label: c.name, key: labels.join('|'), variants: Object.fromEntries(c.children.map((k) => [plain(props(k).active), k.id])) });
};
const kit = {};
for (const [piece, rule] of Object.entries(RULES)) {
  let found = null;
  if (piece in OVERRIDE) {
    const o = OVERRIDE[piece];
    if (o) {
      const m = String(o).match(/^(.*?)\\s*(?:\\[(.*)\\])?$/);
      const want = m[2] ? Object.fromEntries(m[2].split(',').map((s) => s.split('=').map((x) => x.trim()))) : null;
      const c = comps.find((c) => c.name.toLowerCase() === m[1].toLowerCase()) || comps.find((c) => c.name.split('/').pop().toLowerCase() === m[1].toLowerCase());
      found = c && pickVariant(c, null, want);
      if (!found) { kit[piece] = { error: 'no encuentro ' + o }; continue; }
    }
  } else {
    const re = new RegExp(rule.name, 'i');
    const cands = comps.filter((c) => re.test(c.name.split('/').pop()) && !/icon|icono/i.test(c.name) && !isTabSet(c));
    // El nombre más corto suele ser el componente base ("Button" antes que "Button Group").
    cands.sort((a, b) => a.name.split('/').pop().length - b.name.split('/').pop().length);
    if (cands.length) found = pickVariant(cands[0], rule.variant ? new RegExp(rule.variant, 'i') : null);
  }
  kit[piece] = found ? { id: found.node.id, label: found.node.parent && found.node.parent.type === 'COMPONENT_SET' ? found.node.parent.name + ' (' + found.node.name + ')' : found.node.name, exact: found.exact } : null;
  // Chips: una variante por estado, salvo que se haya pedido una concreta con --map.
  const set = found && found.node.parent;
  if (piece === 'Chip' && set && set.type === 'COMPONENT_SET' && !/\\[/.test(OVERRIDE[piece] || '')) {
    const tones = {};
    for (const [tone, src] of Object.entries(TONES)) {
      const values = (k) => k.name.split(',').map((x) => plain(x.split('=').pop()));
      const same = set.children.filter((k) => values(k).some((v) => new RegExp('^(' + src + ')$').test(v)));
      if (same.length) tones[tone] = pickVariant({ type: 'COMPONENT_SET', children: same, defaultVariant: same[0] }, null).node.id;
    }
    if (Object.keys(tones).length > 1) kit[piece].tones = tones;
  }
};

// ---- Variables de color por papel (sin las colecciones de tema oscuro) ----
const darkCols = new Set((await figma.variables.getLocalVariableCollectionsAsync()).filter((c) => /dark|oscuro/i.test(c.name)).map((c) => c.id));
const allVars = (await figma.variables.getLocalVariablesAsync()).filter((v) => !darkCols.has(v.variableCollectionId));
const norm = (s) => s.toLowerCase().replace(/[\\s_]+/g, '-');
const vars = {};
for (const [role, src] of Object.entries(ROLES)) {
  const re = new RegExp(src);
  const colors = allVars.filter((v) => v.resolvedType === 'COLOR');
  const v = colors.find((v) => re.test(norm(v.name.split('/').pop())))
    || colors.find((v) => re.test(norm(v.name.split('/').slice(-2).join('-'))));
  vars[role] = v ? { id: v.id, name: v.name } : null;
};
// Paletas por escala ("color/neutral/0…900") en vez de nombres por función: los papeles que falten
// se eligen entre los grises por su luminosidad (el más claro, fondo; el más oscuro, texto…).
if (Object.values(vars).some((v) => !v)) {
  const resolveVal = async (v, d = 0) => { const val = Object.values(v.valuesByMode)[0]; if (val && val.type === 'VARIABLE_ALIAS' && d < 5) { const t = await figma.variables.getVariableByIdAsync(val.id); return t ? resolveVal(t, d + 1) : null; } return val; };
  let greys = [];
  for (const v of allVars.filter((v) => v.resolvedType === 'COLOR')) {
    const c = await resolveVal(v);
    if (!c || !('r' in c) || (c.a ?? 1) < 0.99) continue;
    greys.push({ v, l: 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b, spread: Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) });
  }
  // Por nombre si la paleta dice cuáles son los neutros (los "slate" son grises algo azulados);
  // si no, los colores casi sin saturación.
  const named = greys.filter((g) => /neutral|gr[ae]y|slate|zinc|stone|gris/i.test(g.v.name));
  greys = named.length >= 3 ? named : greys.filter((g) => g.spread <= 0.15);
  greys.sort((a, b) => b.l - a.l);
  const closest = (lo, hi, target, not = []) => greys.filter((g) => g.l > lo && g.l <= hi && !not.includes(g)).sort((a, b) => Math.abs(a.l - target) - Math.abs(b.l - target))[0];
  const light = greys[0] && greys[0].l > 0.95 ? greys[0] : null;
  const dark = greys.length && greys[greys.length - 1].l < 0.25 ? greys[greys.length - 1] : null;
  const pickByValue = {
    background: light, card: light,
    muted: closest(0.85, 0.99, 0.95, [light]),
    border: closest(0.65, 0.92, 0.82, [light]),
    foreground: dark,
    mutedForeground: closest(0.2, 0.65, 0.4, [dark]),
  };
  for (const [role, g] of Object.entries(pickByValue)) if (!vars[role] && g) vars[role] = { id: g.v.id, name: g.v.name, byValue: true };
};
const firstVal = (v) => Object.values(v.valuesByMode)[0];
const floats = allVars.filter((v) => v.resolvedType === 'FLOAT' && typeof firstVal(v) === 'number');
const spacing = floats.filter((v) => /spac|gap|space|padding/i.test(v.name)).map((v) => ({ id: v.id, value: firstVal(v) }));
const radius = floats.filter((v) => /radius|round|corner/i.test(v.name)).map((v) => ({ id: v.id, value: firstVal(v) }));
const styles = (await figma.getLocalTextStylesAsync()).map((s) => ({ id: s.id, name: s.name, size: s.fontSize, font: s.fontName }));

// ---- Pantallas ----
const used = {}, tabLists = {};
const screens = [];
const cands = ALL ? figma.currentPage.children.filter((c) => c.type === 'FRAME' && !c.name.endsWith(${JSON.stringify(SUFFIX)}) && c.name !== 'Kit de wireframe' && c.name !== '__flujo' && !c.name.endsWith(${JSON.stringify(TEMP_SUFFIX)}) && !/ · anterior( \\d+)?$/.test(c.name))
  : (await Promise.all(IDS.map((id) => figma.getNodeByIdAsync(id)))).filter(Boolean);
for (const s of cands) {
  let wf = 0;
  for (const i of s.findAll((n) => n.type === 'INSTANCE')) {
    const main = ((await i.getMainComponentAsync()) || {}).name || '';
    if (!main.startsWith('WF/')) continue;
    wf++;
    used[main.slice(3)] = (used[main.slice(3)] || 0) + 1;
    if (main === 'WF/Pestañas') { const l = i.findAll((n) => n.type === 'TEXT').map((t) => t.characters).filter(hasWords); tabLists[l.map(plain).join('|')] = l; }
  }
  if (ALL && !wf) continue;
  screens.push({ id: s.id, name: s.name, x: s.x, wfPieces: wf });
};
screens.sort((a, b) => a.x - b.x);
JSON.stringify({ kit, tabs, tabLists, used, vars, spacing, radius, styles, screens })`;
}

// Fase 1b (--create-missing): los componentes que faltan, una vez por archivo y con sus variables.
export function createCode({ plan, pieces, lists }) {
  const icons = Object.fromEntries([...new Set(lists.flat())].map((l) => [l, iconSvg(iconFor(l))]));
  return `
const VARS = ${JSON.stringify(plan.vars)};
const STYLES = ${JSON.stringify(plan.styles)};
const RADIUS = ${JSON.stringify(plan.radius)};
const PIECES = ${JSON.stringify(pieces)};
const LISTS = ${JSON.stringify(lists)};
const ICONS = ${JSON.stringify(icons)};
const USER = ${JSON.stringify(iconSvg('user', 32))};
const IMAGE = ${JSON.stringify(iconSvg('image', 32))};
const RUN = ${JSON.stringify(runId())};
const NS = 'figma_steroids';
const FALLBACK = { background: 1, card: 1, muted: 0.95, border: 0.85, mutedForeground: 0.35, foreground: 0.1, primary: 0.1 };
const V = {};
for (const [role, v] of Object.entries(VARS)) V[role] = v && await figma.variables.getVariableByIdAsync(v.id);
const paint = (role) => { const g = FALLBACK[role]; const p = { type: 'SOLID', color: { r: g, g, b: g } }; return V[role] ? figma.variables.setBoundVariableForPaint(p, 'color', V[role]) : p; };
const page = figma.currentPage;
const HOLDER = 'Componentes nuevos';
let holder = page.children.find((c) => c.name === HOLDER);
if (!holder) {
  holder = figma.createFrame(); holder.name = HOLDER; page.appendChild(holder);
  holder.layoutMode = 'VERTICAL'; holder.itemSpacing = 40; holder.primaryAxisSizingMode = 'AUTO'; holder.counterAxisSizingMode = 'AUTO';
  holder.paddingTop = holder.paddingBottom = holder.paddingLeft = holder.paddingRight = 40;
  // Fondo claro: sobre el gris apagado no se distinguirían el avatar ni la imagen.
  holder.fills = [paint('background')]; holder.strokes = [paint('border')];
  const wk = page.children.find((c) => c.name === 'Kit de wireframe');
  holder.x = wk ? wk.x : -700; holder.y = wk ? wk.y + wk.height + 120 : 0;
}
// Si figma-cli repite este código: lo que ya se terminó no se vuelve a crear, y lo que quedó a medias
// se quita y se empieza de nuevo.
const doneBefore = holder.getSharedPluginData(NS, 'run') === RUN && holder.getSharedPluginData(NS, 'created');
if (doneBefore) { PIECES.length = 0; LISTS.length = 0; }
else for (const c of holder.children.filter((c) => c.getSharedPluginData(NS, 'run') === RUN)) c.remove();
const mark = (n) => { holder.appendChild(n); n.setSharedPluginData(NS, 'run', RUN); };
const center = (f, dir) => { f.layoutMode = dir; f.primaryAxisAlignItems = 'CENTER'; f.counterAxisAlignItems = 'CENTER'; };
const fixed = (f, w, h) => { f.primaryAxisSizingMode = 'FIXED'; f.counterAxisSizingMode = 'FIXED'; f.resize(w, h); };
function icon(svg, role, size) {
  const f = figma.createNodeFromSvg(svg);
  f.name = 'icono'; f.fills = []; f.resize(size, size);
  for (const v of f.findAll((n) => n.strokes && n.strokes.length)) v.strokes = [paint(role)];
  return f;
}
const created = doneBefore ? JSON.parse(doneBefore) : [];
if (PIECES.includes('Avatar')) {
  const c = figma.createComponent(); c.name = 'Avatar'; mark(c);
  center(c, 'HORIZONTAL'); fixed(c, 64, 64); c.cornerRadius = 32; c.fills = [paint('muted')];
  c.appendChild(icon(USER, 'mutedForeground', 32));
  created.push(c.name);
}
if (PIECES.includes('Imagen')) {
  const c = figma.createComponent(); c.name = 'Image'; mark(c);
  center(c, 'HORIZONTAL'); fixed(c, 160, 120); c.fills = [paint('muted')]; c.cornerRadius = 8;
  const r = RADIUS.slice().sort((a, b) => Math.abs(a.value - 8) - Math.abs(b.value - 8))[0];
  if (r && Math.abs(r.value - 8) <= 4) { const v = await figma.variables.getVariableByIdAsync(r.id); for (const k of ['topLeftRadius', 'topRightRadius', 'bottomLeftRadius', 'bottomRightRadius']) c.setBoundVariable(k, v); }
  c.appendChild(icon(IMAGE, 'mutedForeground', 32));
  created.push(c.name);
}
// Una variante por pestaña activa: el icono activo va en el color principal y su texto en el de más contraste.
const style = STYLES.filter((x) => x.size >= 11 && x.size <= 14).sort((a, b) => Math.abs(a.size - 12) - Math.abs(b.size - 12))[0];
const font = style ? style.font : { family: 'Inter', style: 'Regular' };
if (LISTS.length) await figma.loadFontAsync(font);
for (const labels of LISTS) {
  const variants = [];
  for (const active of labels) {
    const c = figma.createComponent(); c.name = 'Active=' + active; mark(c);
    c.layoutMode = 'HORIZONTAL'; c.counterAxisAlignItems = 'CENTER'; fixed(c, 390, 64);
    c.paddingLeft = c.paddingRight = 8; c.fills = [paint('background')]; c.strokes = [paint('border')];
    c.strokeTopWeight = 1; c.strokeRightWeight = 0; c.strokeBottomWeight = 0; c.strokeLeftWeight = 0;
    for (const label of labels) {
      const on = label === active;
      const t = figma.createFrame(); t.name = label; t.fills = []; c.appendChild(t);
      center(t, 'VERTICAL'); t.itemSpacing = 4; fixed(t, 72, 48); t.layoutGrow = 1;
      t.appendChild(icon(ICONS[label], on ? 'primary' : 'mutedForeground', 24));
      const x = figma.createText(); x.fontName = font; x.fontSize = 12; x.characters = label; x.name = 'texto';
      if (style) await x.setTextStyleIdAsync(style.id);
      x.fills = [paint(on ? 'foreground' : 'mutedForeground')];
      t.appendChild(x);
    }
    variants.push(c);
  }
  const set = figma.combineAsVariants(variants, holder);
  set.setSharedPluginData(NS, 'run', RUN);
  const taken = page.findAllWithCriteria({ types: ['COMPONENT_SET'] }).filter((x) => x !== set && /^Tab Bar( \\d+)?$/.test(x.name)).length;
  set.name = 'Tab Bar' + (taken ? ' ' + (taken + 1) : '');
  set.layoutMode = 'VERTICAL'; set.itemSpacing = 16; set.primaryAxisSizingMode = 'AUTO'; set.counterAxisSizingMode = 'AUTO';
  set.paddingTop = set.paddingBottom = set.paddingLeft = set.paddingRight = 16;
  created.push(set.name);
};
holder.setSharedPluginData(NS, 'created', JSON.stringify(created));
holder.setSharedPluginData(NS, 'run', RUN);
figma.commitUndo();
JSON.stringify({ created })`;
}

// Fase 2: una pantalla.
export function screenCode({ id, plan }) {
  return `${GUARD_HELPERS}
${PLAIN}
${HAS_WORDS}
const TABS = ${JSON.stringify(plan.tabs || [])};
const TONE_WORDS = ${JSON.stringify(TONE_WORDS)};
const ID = ${JSON.stringify(id)};
const SUFFIX = ${JSON.stringify(SUFFIX)};
const KIT = ${JSON.stringify(plan.kit)};
const VARS = ${JSON.stringify(plan.vars)};
const SPACING = ${JSON.stringify(plan.spacing)};
const RADIUS = ${JSON.stringify(plan.radius)};
const STYLES = ${JSON.stringify(plan.styles)};
const report = { swapped: {}, kept: {}, fills: 0, strokes: 0, texts: 0, spacing: 0, radius: 0, textsDropped: [], placeholdersHidden: 0, linksLost: 0, errors: [] };
const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };
const reactionsOf = (n) => (n.reactions || []).map((r) => ({ trigger: r.trigger, actions: r.actions || (r.action ? [r.action] : []) }));

const src = await figma.getNodeByIdAsync(ID);
if (!src) throw new Error('No existe la pantalla ' + ID);
const name = src.name + SUFFIX;
fsClearTemp(src.parent, name);
const copy = src.clone();
copy.name = name + ${JSON.stringify(TEMP_SUFFIX)};
src.parent.appendChild(copy);
copy.x = src.x; copy.y = src.y + src.height + 300;

// ---- Piezas del kit → componentes del sistema ----
const mainName = async (n) => ((await n.getMainComponentAsync()) || {}).name || '';
const navLinks = (root) => fsTree(root).reduce((n, x) => n + (x.reactions || []).reduce((m, r) => m + fsActions(r).filter((a) => a && a.destinationId && a.navigation === 'NAVIGATE').length, 0), 0);
const linksBefore = navLinks(copy);
const shown = (n, top) => { for (let p = n; p && p !== top; p = p.parent) if (p.visible === false) return false; return true; };
// La variante que toca: la del estado del chip o la de la pestaña de esta pantalla.
const toneOf = (text) => (TONE_WORDS.find(([, re]) => new RegExp(re).test(plain(text))) || ['neutral'])[0];
function targetId(piece, texts) {
  if (piece === 'Pestañas') {
    const set = TABS.find((t) => t.key === texts.map(plain).join('|'));
    if (set) {
      const here = plain(src.name);
      const active = texts.map(plain).filter((l) => here.includes(l)).sort((a, b) => b.length - a.length)[0];
      return set.variants[active] || set.variants[plain(texts[0])];
    }
  }
  const k = KIT[piece];
  if (k && k.tones) return k.tones[toneOf(texts[0] || '')] || k.tones.neutral || k.tones.info || k.id;
  return k && k.id;
}
// Escribe un texto de una instancia: por la propiedad del componente si la tiene (es lo que se ve en
// el panel de Figma y lo que se conserva al cambiar de variante) y, si no, directo.
async function setText(t, value) {
  await Promise.all(fsFontsIn(t).map(fsFont));
  const prop = t.componentPropertyReferences && t.componentPropertyReferences.characters;
  let owner = t.parent;
  while (owner && owner.type !== 'INSTANCE') owner = owner.parent;
  if (prop && owner) { try { owner.setProperties({ [prop]: value }); if (t.characters === value) return; } catch (e) {} }
  t.characters = value;
}
await fsLoadFonts([...STYLES.map((s) => s.font), ...copy.findAll((n) => n.type === 'TEXT').flatMap(fsFontsIn)]);
for (const inst of copy.findAll((n) => n.type === 'INSTANCE')) {
  if (inst.removed) continue;
  let nested = false;
  for (let p = inst.parent; p && p !== copy; p = p.parent) if (p.type === 'INSTANCE') { nested = true; break; }
  if (nested) continue;
  const main = await mainName(inst);
  if (!main.startsWith('WF/')) continue;
  const piece = main.slice(3);
  // Los textos de la pieza, sin los iconos dibujados con símbolos (‹ › ? × ≡…): solo los que tienen letras o números.
  let texts = inst.findAll((n) => n.type === 'TEXT').map((t) => t.characters).filter(hasWords);
  const tid = targetId(piece, texts);
  const target = tid && await figma.getNodeByIdAsync(tid);
  if (!target) { bump(report.kept, piece); continue; }
  const parent = inst.parent;
  const ni = target.createInstance();
  // Huecos de texto a la vista; los de solo símbolos son iconos, salvo que no haya otros.
  let slots = ni.findAll((n) => n.type === 'TEXT' && shown(n, ni));
  if (slots.some((t) => hasWords(t.characters))) slots = slots.filter((t) => hasWords(t.characters) || !t.characters);
  // Un campo cuyo componente solo tiene el valor: la etiqueta va encima, en su propio texto.
  let put = ni;
  if (piece === 'Campo' && slots.length === 1 && texts.length > 1) {
    const label = inst.findOne((n) => n.type === 'TEXT' && hasWords(n.characters)).clone();
    put = figma.createFrame(); put.name = 'Campo · ' + texts[0]; put.fills = [];
    put.layoutMode = 'VERTICAL'; put.itemSpacing = 6; put.primaryAxisSizingMode = 'AUTO'; put.counterAxisSizingMode = 'AUTO';
    put.appendChild(label); put.appendChild(ni);
    texts = texts.slice(1);
  }
  parent.insertChild(parent.children.indexOf(inst), put);
  // Las imágenes y los avatares no tienen un tamaño propio: conservan el del wireframe.
  if (piece === 'Imagen' || piece === 'Avatar') { try { ni.resize(inst.width, inst.height); } catch (e) {} }
  if (parent.layoutMode && parent.layoutMode !== 'NONE') {
    try { if (inst.layoutSizingHorizontal === 'FILL') put.layoutSizingHorizontal = 'FILL'; } catch (e) {}
    try { if (inst.layoutGrow) put.layoutGrow = inst.layoutGrow; } catch (e) {}
  } else { put.x = inst.x; put.y = inst.y; }
  if (put !== ni) { try { ni.layoutSizingHorizontal = 'FILL'; } catch (e) {} }
  for (let i = 0; i < slots.length; i++) {
    try {
      if (i < texts.length) await setText(slots[i], texts[i]);
      // El hueco que sobra enseñaría el texto de ejemplo del componente ("Card description").
      else if (texts.length && hasWords(slots[i].characters)) { slots[i].visible = false; report.placeholdersHidden++; }
    } catch (e) { report.errors.push(piece + ': ' + e.message); }
  }
  for (const t of texts.slice(slots.length)) report.textsDropped.push(piece + ': ' + t);
  // Enlaces: los de la pieza y los de dentro (una pestaña, el texto de una fila), que van al elemento
  // con el mismo texto. Los que trae el componente (al pasar el ratón…) se conservan.
  const links = new Map();
  const give = (node, rs) => links.set(node, [...(links.get(node) || []), ...rs]);
  for (const n of [inst, ...inst.findAll((n) => n.reactions && n.reactions.length)]) {
    const rs = reactionsOf(n);
    if (!rs.length) continue;
    let dest = ni;
    if (n !== inst) {
      const own = n.type === 'TEXT' ? n : n.findOne && n.findOne((t) => t.type === 'TEXT' && hasWords(t.characters));
      const twin = own && ni.findOne((t) => t.type === 'TEXT' && t.characters === own.characters);
      for (let p = twin && twin.parent; p && p !== ni; p = p.parent) if (p.type === 'FRAME' || p.type === 'INSTANCE') { dest = p; break; }
    }
    give(dest, rs);
  }
  for (const [node, rs] of links) {
    const theirs = reactionsOf(node).filter((r) => r.trigger && !rs.some((x) => x.trigger && x.trigger.type === r.trigger.type));
    try { await node.setReactionsAsync([...theirs, ...rs]); } catch (e) { report.errors.push('enlace en ' + piece + ': ' + e.message); }
  }
  inst.remove();
  bump(report.swapped, piece);
}
report.linksLost = Math.max(0, linksBefore - navLinks(copy));

// ---- Grises del wireframe → variables; tamaños → estilos y tokens ----
const V = {};
for (const [role, v] of Object.entries(VARS)) V[role] = v && await figma.variables.getVariableByIdAsync(v.id);
const pick = (...roles) => roles.find((r) => V[r]);
const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
const kind = (c) => (c.r > 0.99 && c.g > 0.99 && c.b > 0.99 ? 'paper' : lum(c) > 0.75 ? 'soft' : 'ink');
const bindPaint = (p, role) => figma.variables.setBoundVariableForPaint({ ...p, opacity: 1 }, 'color', V[role]);
const nearest = (list, val, max) => { let best = null; for (const t of list) if (!best || Math.abs(t.value - val) < Math.abs(best.value - val)) best = t; return best && Math.abs(best.value - val) <= max ? best : null; };
const varCache = {};
const getVar = async (id) => (varCache[id] = varCache[id] || await figma.variables.getVariableByIdAsync(id));

async function restyle(node, isRoot) {
  // Las instancias del sistema traen su propio estilo; solo se tocan las piezas del kit que quedaron.
  if (node.type === 'INSTANCE' && !(await mainName(node)).startsWith('WF/')) return;
  const b = node.boundVariables || {};
  if (Array.isArray(node.fills) && node.fills.length) {
    const fills = [...node.fills]; let changed = false;
    for (let i = 0; i < fills.length; i++) {
      const p = fills[i];
      if (p.type !== 'SOLID' || p.visible === false || (b.fills || [])[i]) continue;
      const k = kind(p.color);
      const role = node.type === 'TEXT' ? ((p.opacity ?? 1) < 0.9 ? pick('mutedForeground', 'foreground') : pick('foreground'))
        : k === 'paper' ? (isRoot ? pick('background', 'card') : node.strokes && node.strokes.length ? pick('card', 'background') : pick('background', 'card'))
        : k === 'soft' ? pick('muted', 'card', 'background') : pick('foreground');
      if (!role) continue;
      fills[i] = bindPaint(p, role); changed = true; report.fills++;
    }
    if (changed) node.fills = fills;
  }
  if (Array.isArray(node.strokes) && node.strokes.length) {
    const strokes = [...node.strokes]; let changed = false;
    for (let i = 0; i < strokes.length; i++) {
      const p = strokes[i];
      if (p.type !== 'SOLID' || p.visible === false || (b.strokes || [])[i]) continue;
      const role = node.type === 'FRAME' || node.type === 'RECTANGLE' ? pick('border', 'mutedForeground') : pick('mutedForeground', 'border', 'foreground');
      if (!role) continue;
      strokes[i] = bindPaint(p, role); changed = true; report.strokes++;
    }
    if (changed) node.strokes = strokes;
  }
  if (node.type === 'TEXT' && STYLES.length && !node.textStyleId && node.fontSize !== figma.mixed) {
    let best = null;
    for (const s of STYLES) {
      const d = Math.abs(s.size - node.fontSize);
      if (!best || d < best.d || (d === best.d && node.fontSize >= 20 && /bold|semi/i.test(s.font.style))) best = { s, d };
    }
    try { await fsFont(best.s.font); await node.setTextStyleIdAsync(best.s.id); report.texts++; } catch (e) { report.errors.push('estilo ' + best.s.name + ': ' + e.message); }
  }
  if ('layoutMode' in node && node.layoutMode && node.layoutMode !== 'NONE') {
    for (const k of ['itemSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft']) {
      const val = node[k];
      if (!val || val <= 0 || b[k] || (k === 'itemSpacing' && node.primaryAxisAlignItems === 'SPACE_BETWEEN')) continue;
      const t = nearest(SPACING, val, 4);
      if (t) { node.setBoundVariable(k, await getVar(t.id)); report.spacing++; }
    }
  }
  if (typeof node.cornerRadius === 'number' && node.cornerRadius > 0 && !b.topLeftRadius && node.type !== 'TEXT') {
    const circle = Math.abs(node.width - node.height) < 1 && node.cornerRadius >= node.width / 2 - 0.5;
    const t = !circle && nearest(RADIUS, node.cornerRadius, 4);
    if (t) { const v = await getVar(t.id); for (const k of ['topLeftRadius', 'topRightRadius', 'bottomLeftRadius', 'bottomRightRadius']) node.setBoundVariable(k, v); report.radius++; }
  }
  if ('children' in node) for (const c of node.children) await restyle(c, false);
}
await restyle(copy, true);
// Terminada: ocupa el lugar de la copia anterior.
const placed = await fsSwap(copy, name, ${JSON.stringify(runId())});
figma.commitUndo();
JSON.stringify({ id: placed.node.id, ...report, backups: placed.backups })`;
}

// Fase 3: los enlaces entre pantallas apuntan a las copias, y el prototipo tiene su punto de inicio.
export function relinkCode(map) {
  return `
const MAP = ${JSON.stringify(map)};
const SUFFIX = ${JSON.stringify(SUFFIX)};
let relinked = 0;
let page = (await figma.getNodeByIdAsync(Object.values(MAP)[0]));
while (page && page.type !== 'PAGE') page = page.parent;
const mine = Object.values(MAP);
// Con --id solo se rehacen algunas: las copias que ya había también cuentan como destino.
for (const c of page ? page.children : []) {
  if (!c.name.endsWith(SUFFIX) || mine.includes(c.id)) continue;
  const from = page.children.find((s) => s.name + SUFFIX === c.name);
  if (from && !MAP[from.id]) MAP[from.id] = c.id;
}
for (const id of mine) {
  const c = await figma.getNodeByIdAsync(id);
  if (!c) continue;
  for (const n of [c, ...c.findAll((n) => n.reactions && n.reactions.length)]) {
    if (!n.reactions || !n.reactions.length) continue;
    let changed = false;
    const next = n.reactions.map((r) => ({ trigger: r.trigger, actions: (r.actions || (r.action ? [r.action] : [])).map((a) => {
      if (a && a.destinationId && MAP[a.destinationId]) { changed = true; return { ...a, destinationId: MAP[a.destinationId] }; }
      return a;
    }) }));
    if (changed) { await n.setReactionsAsync(next); relinked++; }
  }
};
if (page) {
  const sp = page.flowStartingPoints || [];
  const add = sp.filter((s) => MAP[s.nodeId]).map((s) => ({ nodeId: MAP[s.nodeId], name: s.name + SUFFIX }));
  // Sin repetir pantalla ni nombre: Figma pudo crear ya un "Flow N" en la copia al recibir sus enlaces.
  if (add.length) page.flowStartingPoints = [...sp.filter((s) => !add.some((a) => a.name === s.name || a.nodeId === s.nodeId)), ...add];
};
figma.commitUndo();
JSON.stringify({ relinked })`;
}

export async function hifi({ ids = [], all = false, map = {}, dryRun = false, createMissing = false, checks = true, log = () => {}, retry = {} } = {}) {
  if (!all && !ids.length) throw new Error('Indica las pantallas con --id "<id>" o usa --all para todas las de la página.');
  const run = (code) => withRetry(() => figmaRun(code), { ...retry, log });
  let plan = await run(planCode({ map, ids, all }));
  const hasSystem = Object.values(plan.kit).some((v) => v && v.id) || Object.values(plan.vars).some(Boolean) || plan.styles.length;
  if (!hasSystem) throw new Error('Este archivo no tiene design system (componentes, variables o estilos de texto). Cárgalo primero con la skill figma-design-system.');
  if (!plan.screens.length) throw new Error(all ? 'No hay pantallas de wireframe (con piezas del kit WF/) en la página actual.' : 'No encuentro esas pantallas.');

  // Piezas que usan las pantallas y no tienen componente (sin contar las que se dejaron con --map).
  const newTabs = (p) => Object.entries(p.tabLists).filter(([key]) => !p.tabs.some((t) => t.key === key)).map(([, labels]) => labels);
  const missingIn = (p) => Object.keys(p.used).filter((k) => !(k in map) && !p.kit[k] && (k !== 'Pestañas' || newTabs(p).length));
  let missing = missingIn(plan);
  const creatable = missing.filter((k) => CREATABLE.includes(k));
  let created = [];
  if (createMissing && creatable.length && !dryRun) {
    const lists = creatable.includes('Pestañas') ? newTabs(plan) : [];
    // Sin reintento a ciegas: si se cortó, el nuevo plan ve lo que sí llegó a crearse.
    ({ created } = await figmaRun(createCode({ plan, pieces: creatable, lists })));
    log(`✓ componentes nuevos: ${created.join(', ')}`);
    plan = await run(planCode({ map, ids, all }));
    missing = missingIn(plan);
  }
  const mapping = Object.fromEntries(Object.entries(plan.kit).map(([k, v]) => [k, v ? (v.error ? `✗ ${v.error}` : v.label + (v.tones ? ' (según el estado)' : v.exact ? '' : ' (sin la variante buscada)')) : null]));
  if (!mapping['Pestañas'] && plan.tabs.length && !('Pestañas' in map)) mapping['Pestañas'] = plan.tabs.map((t) => t.label).join(', ') + ' (según la pantalla)';
  const tokens = Object.fromEntries(Object.entries(plan.vars).map(([k, v]) => [k, v && v.name + (v.byValue ? ' (por valor)' : '')]));
  const summary = { mapping, missing, canCreate: missing.filter((k) => CREATABLE.includes(k)), created, tokens, textStyles: plan.styles.length, spacingTokens: plan.spacing.length, radiusTokens: plan.radius.length, screens: plan.screens.map((s) => s.name) };
  if (dryRun) return { dryRun: true, ...summary };

  const done = [];
  const failed = [];
  const backups = [];
  const idMap = {};
  for (const s of plan.screens) {
    log(`… ${s.name}`);
    try {
      const r = await run(screenCode({ id: s.id, plan }));
      idMap[s.id] = r.id;
      for (const b of r.backups) { backups.push(b.name); log(`  «${s.name + SUFFIX}» ${b.why}: la anterior queda guardada como «${b.name}»`); }
      done.push({ name: s.name + SUFFIX, ...r });
    } catch (e) {
      failed.push(s.name);
      log(`✗ ${s.name}: ${String(e.message).split('\n')[0]}`);
    }
  }
  // Lo que quedó a medias. La copia anterior, si la había, sigue en su sitio.
  if (failed.length) await figmaRun(cleanupCode(failed.map((n) => n + SUFFIX))).catch(() => {});
  const { relinked } = done.length ? await run(relinkCode(idMap)) : { relinked: 0 };
  // La conversión ya está hecha: si la revisión falla, se dice, pero no la echa a perder.
  let reviewed = null;
  if (checks && done.length) {
    log('… revisión');
    reviewed = await review({ ids: Object.values(idMap), retry, log }).catch((e) => ({ error: String(e.message).split('\n')[0] }));
  }
  return { ...summary, screens: done, failedScreens: failed, backups, prototypeLinks: relinked, linksLost: done.reduce((n, s) => n + s.linksLost, 0), review: reviewed };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = process.argv.slice(2);
  const all = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
  const mapArg = all('--map')[0];
  try {
    const map = mapArg ? JSON.parse(existsSync(mapArg) ? readFileSync(mapArg, 'utf8') : mapArg) : {};
    const r = await hifi({ ids: all('--id'), all: args.includes('--all'), map, dryRun: args.includes('--dry-run'), createMissing: args.includes('--create-missing'), checks: !args.includes('--no-review'), log: (m) => console.error(m) });
    console.log(JSON.stringify(r, null, 2));
    if (r.canCreate.length) console.error(`Tu design system no tiene: ${r.canCreate.join(', ')}. Con --create-missing se crean con tus variables.`);
    if (r.review) console.error(r.review.error ? `No se pudo hacer la revisión: ${r.review.error}` : reportText(r.review));
    if (!r.dryRun && (r.failedScreens.length || r.linksLost)) {
      console.error(`Atención: ${r.failedScreens.length ? 'no se pudieron convertir ' + r.failedScreens.join(', ') + '. ' : ''}${r.linksLost ? r.linksLost + ' enlaces del prototipo se perdieron.' : ''}`);
      process.exitCode = 1;
    }
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
