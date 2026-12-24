#!/usr/bin/env node
// Revisión de pantallas terminadas, de solo lectura: no cambia nada en Figma. hifi.mjs la ejecuta
// sola al terminar; también se puede lanzar aparte:
//
//   node review.mjs --all                    las pantallas "… · Alta fidelidad" de la página actual
//   node review.mjs --id "12:34" [--id …]    esas pantallas, sean o no de hifi.mjs
//
// Qué mira:
//   - contraste de cada texto con lo que tiene detrás (WCAG AA: 4.5:1; 3:1 si es grande);
//   - tamaño de lo que se toca (elementos con enlace, botones, campos): 44 px en móvil y tableta,
//     24 px en escritorio (WCAG 2.2);
//   - textos de menos de 12 px y textos cortados por el borde de su marco;
//   - lo que quedó fuera del design system: colores sueltos, textos sin estilo, piezas de wireframe.
//
// Los avisos iguales se agrupan, con el componente donde se arreglan y la variable o la variante del
// propio archivo que lo resuelve, si existe. No mide el texto sobre fotos o degradados (unmeasured).
import { pathToFileURL } from 'node:url';
import { figmaRun, withRetry } from './lib.mjs';

const SUFFIX = ' · Alta fidelidad';
const BATCH = 5;

export function listCode() {
  return `
const SUFFIX = ${JSON.stringify(SUFFIX)};
JSON.stringify({ ids: figma.currentPage.children.filter((c) => c.name.endsWith(SUFFIX)).map((c) => c.id) })`;
}

export function reviewCode(ids) {
  return `
const IDS = ${JSON.stringify(ids)};
const SUFFIX = ${JSON.stringify(SUFFIX)};
const CONTROL = /\\b(button|bot[oó]n|btn|input|campo|text ?field|checkbox|switch|toggle|radio|select)\\b/i;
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
  const words = /[A-Za-z0-9\\u00C0-\\u024F]/.test(t.characters);
  const b = box(t);
  const label = t.characters.replace(/\\s+/g, ' ').slice(0, 40);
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
  const wire = inst && /^WF\\//.test(n.name);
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
JSON.stringify({ screens, unmeasured, findings: [...found.entries()].map(([key, g]) => ({ key, ...g })) })`;
}

const ORDER = ['contraste', 'texto cortado', 'zona táctil', 'texto pequeño', 'pieza de wireframe', 'color suelto', 'texto sin estilo'];

export async function review({ ids = [], all = false, retry = {}, log = () => {} } = {}) {
  const run = (code) => withRetry(() => figmaRun(code), { ...retry, log });
  const list = all ? (await run(listCode())).ids : ids;
  if (!list.length) throw new Error(all ? 'No hay pantallas "… · Alta fidelidad" en la página actual. Indica otras con --id "<id>".' : 'Indica las pantallas con --id "<id>" o usa --all.');
  const merged = new Map();
  let screens = 0;
  let unmeasured = 0;
  for (let i = 0; i < list.length; i += BATCH) {
    const r = await run(reviewCode(list.slice(i, i + BATCH)));
    screens += r.screens;
    unmeasured += r.unmeasured;
    for (const { key, ...f } of r.findings) {
      const g = merged.get(key);
      if (!g) { merged.set(key, f); continue; }
      g.count += f.count;
      g.screens = [...new Set([...g.screens, ...f.screens])];
      g.examples = [...new Set([...g.examples, ...f.examples])].slice(0, 3);
    }
  }
  if (!screens) throw new Error('No encuentro esas pantallas.');
  const rank = (f) => (f.level === 'alta' ? 0 : 10) + ORDER.indexOf(f.type);
  const findings = [...merged.values()].sort((a, b) => rank(a) - rank(b) || b.count - a.count);
  return { screens, high: findings.filter((f) => f.level === 'alta').length, medium: findings.filter((f) => f.level === 'media').length, unmeasured, findings };
}

// El informe en texto, para leerlo sin abrir el JSON.
export function reportText(r) {
  const lines = r.findings.map((f) => `  ${f.level === 'alta' ? '✗' : '!'} ${f.type}: ${f.problem}${f.component ? ` · ${f.component}` : ''} · ${f.examples.map((e) => `«${e}»`).join(', ')}${f.count > f.examples.length ? ` y ${f.count - f.examples.length} más` : ''}${f.fix ? `\n      → ${f.fix}` : ''}`);
  const head = r.findings.length ? `Revisión de ${r.screens} pantallas: ${r.high} avisos importantes y ${r.medium} menores.` : `Revisión de ${r.screens} pantallas: sin avisos.`;
  return [head, ...lines, ...(r.unmeasured ? [`  ${r.unmeasured} textos sobre fotos o degradados: revísalos a ojo.`] : [])].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = process.argv.slice(2);
  try {
    const r = await review({ ids: args.flatMap((a, i) => (a === '--id' ? [args[i + 1]] : [])), all: args.includes('--all'), log: (m) => console.error(m) });
    console.log(JSON.stringify(r, null, 2));
    console.error(reportText(r));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
