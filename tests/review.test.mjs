// La revisión de pantallas terminadas, contra un Figma simulado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFigma, makeRunner, rgb, solid } from './helpers/figma-mock.mjs';
import { setRunner } from '../skills/figma-wireframe/scripts/lib.mjs';
import { review as run, reportText } from '../skills/figma-wireframe/scripts/review.mjs';

const at = (x, y, width, height) => ({ width, height, absoluteBoundingBox: { x, y, width, height } });
const bound = (hex) => ({ ...solid(hex), boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'V1' } } });
const text = (characters, color, extra = {}) => ({ type: 'TEXT', name: characters, characters, fontName: { family: 'Inter', style: 'Regular' }, fontSize: 16, textStyleId: 'T1', fills: [bound(color)], ...at(20, 20, 100, 20), ...extra });
const button = (name, height) => ({ type: 'COMPONENT', name, height, children: [] });
const click = [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'BACK' }] }];
const VARS = [['color/primary', '#1447d4'], ['color/muted', '#64748b'], ['color/faint', '#cbd5e1'], ['color/white', '#ffffff']];

async function review(children, screen = {}, opts = {}) {
  const fx = createFigma({
    pages: [{ name: 'P', children: [
      { type: 'FRAME', name: '1 · Inicio · Alta fidelidad', id: '1:1', layoutMode: 'VERTICAL', fills: [bound('#ffffff')], ...at(0, 0, 390, 844), children, ...screen },
      { type: 'FRAME', name: 'Otra cosa', children: [text('no se mira', '#fefefe')] },
      { type: 'COMPONENT_SET', name: 'Button', children: [button('Type=Primary, Size=M, State=Default', 40), button('Type=Primary, Size=XL, State=Default', 56), button('Type=Primary, Size=L, State=Default', 48), button('Type=Ghost, Size=L, State=Default', 44), button('Type=Primary, Size=M, State=Disabled', 40)] },
    ] }],
    collections: [{ id: 'C1', name: 'Tokens' }],
    variables: VARS.map(([name, hex], i) => ({ id: `V${i}`, name, resolvedType: 'COLOR', variableCollectionId: 'C1', valuesByMode: { m: rgb(hex) } })),
  });
  const before = JSON.stringify([...fx.byId.values()].map((n) => [n.id, n.name, n.width, n.characters, n.fills]));
  setRunner(makeRunner(fx.figma));
  const r = await run({ all: true, retry: { attempts: 1, wait: 0 }, ...opts });
  assert.equal(JSON.stringify([...fx.byId.values()].map((n) => [n.id, n.name, n.width, n.characters, n.fills])), before, 'la revisión no cambia nada');
  return r;
}
const types = (r) => r.findings.map((f) => f.type);

test('una pantalla correcta no da avisos', async () => {
  const r = await review([text('Hola', '#0f172a')]);
  assert.deepEqual(r.findings, []);
  assert.equal(r.screens, 1);
  assert.match(reportText(r), /sin avisos/);
});

test('contraste: mide, agrupa los iguales y propone la variable que sí se lee', async () => {
  const r = await review([text('Uno', '#cbd5e1'), text('Dos', '#cbd5e1')]);
  assert.deepEqual(types(r), ['contraste']);
  const [f] = r.findings;
  assert.equal(f.count, 2);
  assert.deepEqual(f.examples, ['Uno', 'Dos']);
  assert.equal(f.problem, '1.48:1 (mínimo 4.5:1), #cbd5e1 sobre #ffffff');
  assert.equal(f.fix, 'texto con la variable color/muted (4.75:1)', 'se redondea hacia abajo: 4.759');
  assert.deepEqual(f.screens, ['1 · Inicio']);
});

test('contraste: el texto grande pide 3:1 y cuenta la opacidad de la capa', async () => {
  // #8a8a8a sobre blanco: 3.45:1
  assert.deepEqual(types(await review([text('Grande', '#8a8a8a', { fontSize: 24 })])), []);
  assert.deepEqual(types(await review([text('Normal', '#8a8a8a')])), ['contraste']);
  assert.deepEqual(types(await review([text('Apagado', '#0f172a', { opacity: 0.4 })])), ['contraste']);
});

test('contraste: el fondo es lo que hay detrás, también una caja hermana', async () => {
  const card = (kids) => ({ type: 'FRAME', name: 'azul', layoutMode: 'VERTICAL', fills: [bound('#1447d4')], ...at(0, 0, 390, 200), children: kids });
  assert.deepEqual(types(await review([card([text('Blanco sobre azul', '#ffffff')])])), []);
  const loose = (x) => ({ type: 'FRAME', name: 'suelto', fills: [], ...at(0, 0, 390, 200), children: [{ type: 'RECTANGLE', name: 'caja', fills: [bound('#1447d4')], ...at(x, 0, 150, 200) }, text('Encima', '#ffffff')] });
  assert.deepEqual(types(await review([loose(0)])), [], 'la caja está detrás');
  assert.deepEqual(types(await review([loose(200)])), ['contraste'], 'la caja está al lado');
});

test('sobre una foto no se inventa un contraste; lo desactivado y lo oculto no cuentan', async () => {
  const photo = await review([{ type: 'FRAME', name: 'foto', layoutMode: 'VERTICAL', fills: [{ type: 'IMAGE', visible: true, boundVariables: {} }], ...at(0, 0, 390, 200), children: [text('Sobre foto', '#ffffff')] }]);
  assert.deepEqual(photo.findings, []);
  assert.equal(photo.unmeasured, 1);
  assert.deepEqual(types(await review([text('Oculto', '#ffffff', { visible: false })])), []);
  const off = { type: 'INSTANCE', of: 'Type=Primary, Size=M, State=Disabled', name: 'Button', ...at(0, 0, 350, 40), children: [text('Enviar', '#cbd5e1')] };
  assert.deepEqual(types(await review([off])), []);
});

test('un texto con varios colores se mide por partes', async () => {
  const fontName = { family: 'Inter', style: 'Regular' };
  const mixed = text('Total 20', '#0f172a', { segments: [{ characters: 'Total ', fills: [solid('#0f172a')], fontSize: 16, fontName }, { characters: '20', fills: [solid('#cbd5e1')], fontSize: 16, fontName }] });
  const fx = createFigma({ pages: [{ name: 'P', children: [{ type: 'FRAME', id: '1:1', name: 'A', layoutMode: 'VERTICAL', fills: [bound('#ffffff')], ...at(0, 0, 390, 844), children: [mixed] }] }] });
  const t = fx.figma.root.children[0].children[0].children[0];
  Object.defineProperty(t, 'fontSize', { value: fx.figma.mixed });
  setRunner(makeRunner(fx.figma));
  const r = await run({ ids: ['1:1'], retry: { attempts: 1, wait: 0 } });
  assert.deepEqual(types(r), ['contraste']);
  assert.equal(r.findings[0].fix, null, 'sin variables no hay propuesta');
});

test('zona táctil: propone la talla más pequeña que cumple, con el mismo tipo y estado', async () => {
  const b = (extra = {}) => ({ type: 'INSTANCE', of: 'Type=Primary, Size=M, State=Default', name: 'Button', reactions: click, ...at(0, 0, 350, 40), children: [text('Guardar', '#0f172a')], ...extra });
  const r = await review([b(), b()]);
  assert.deepEqual(types(r), ['zona táctil']);
  assert.equal(r.findings[0].count, 2, 'el texto del botón no cuenta aparte');
  assert.equal(r.findings[0].problem, '40 px de alto (mínimo 44)');
  assert.equal(r.findings[0].fix, 'variante Size=L (48 px)');
  assert.equal(r.findings[0].level, 'media');
  assert.deepEqual(types(await review([b()], at(0, 0, 1440, 900))), [], 'en escritorio basta con 24 px');
  const tiny = await review([{ type: 'FRAME', name: 'cerrar', layoutMode: 'VERTICAL', fills: [], reactions: click, ...at(0, 0, 16, 16), children: [] }]);
  assert.equal(tiny.findings[0].level, 'alta');
  assert.equal(tiny.findings[0].problem, '16×16 px (mínimo 44)');
  const timer = [{ trigger: { type: 'AFTER_TIMEOUT' }, actions: [] }];
  assert.deepEqual(types(await review([{ type: 'FRAME', name: 'espera', layoutMode: 'VERTICAL', fills: [], reactions: timer, ...at(0, 0, 16, 16), children: [] }])), [], 'un temporizador no se toca');
});

test('textos pequeños y cortados; en una zona con desplazamiento no están cortados', async () => {
  assert.deepEqual(types(await review([text('Mini', '#0f172a', { fontSize: 10 })])), ['texto pequeño']);
  const long = text('Muy largo', '#0f172a', at(300, 20, 200, 20));
  assert.deepEqual(types(await review([long], { clipsContent: true })), ['texto cortado']);
  assert.deepEqual(types(await review([long], { clipsContent: true, overflowDirection: 'HORIZONTAL' })), []);
});

test('fuera del sistema: color suelto, texto sin estilo y pieza de wireframe; lo de dentro de un componente no', async () => {
  const r = await review([
    text('Suelto', '#0f172a', { fills: [solid('#0f172a')], textStyleId: '' }),
    { type: 'INSTANCE', name: 'WF/Imagen', ...at(0, 0, 100, 100), children: [] },
    { type: 'INSTANCE', name: 'Card', ...at(0, 0, 300, 100), children: [text('Dentro', '#0f172a', { fills: [solid('#0f172a')], textStyleId: '' })] },
  ]);
  assert.deepEqual(types(r), ['pieza de wireframe', 'color suelto', 'texto sin estilo']);
  assert.deepEqual(r.findings.map((f) => f.count), [1, 1, 1]);
});

test('sin pantallas que revisar, lo dice', async () => {
  await assert.rejects(review([], {}, { all: false, ids: ['99:9'] }), /No encuentro/);
  await assert.rejects(review([], {}, { all: false }), /--id/);
});
