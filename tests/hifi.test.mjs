// De wireframe a alta fidelidad contra un Figma simulado.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createFigma, makeRunner, rgb, solid } from './helpers/figma-mock.mjs';
import { setRunner } from '../skills/figma-wireframe/scripts/lib.mjs';
import { hifi as convert, SUFFIX } from '../skills/figma-wireframe/scripts/hifi.mjs';

// Sin esperas entre reintentos. Un fallo inesperado se ve en la prueba, no se queda en el informe.
const hifi = async (o, { mayFail = false } = {}) => {
  const logs = [];
  const r = await convert({ retry: { attempts: 1, wait: 0 }, log: (m) => logs.push(m), ...o });
  if (!mayFail && r.failedScreens) assert.deepEqual(r.failedScreens, [], logs.join('\n'));
  return r;
};

const INK = '#4b5563';
const txt = (characters, size = 15, opacity = 1) => ({ type: 'TEXT', name: characters, characters, fontName: { family: 'Roboto', style: 'Regular' }, fontSize: size, fills: [solid(INK, opacity)] });
const kitPiece = (name, texts) => ({ type: 'COMPONENT', name: `WF/${name}`, fills: [solid('#ffffff')], strokes: [solid(INK)], layoutMode: 'HORIZONTAL', children: texts.map((t) => txt(t)) });
const wf = (name, texts, extra = {}) => ({ type: 'INSTANCE', of: `WF/${name}`, name: `WF/${name}`, fills: [solid('#ffffff')], strokes: [solid(INK)], layoutMode: 'HORIZONTAL', children: texts.map((t) => txt(t)), ...extra });
const variant = (name, label) => ({ type: 'COMPONENT', name, layoutMode: 'HORIZONTAL', children: [{ type: 'TEXT', name: 'label', characters: label, fontName: { family: 'Inter', style: 'Medium' }, fontSize: 14 }] });

function file({ system = true } = {}) {
  const fx = createFigma({
    pages: [
      {
        name: 'Wireframes',
        children: [
          { type: 'FRAME', name: 'Kit de wireframe', layoutMode: 'VERTICAL', children: [
            kitPiece('Botón principal', ['Acción principal']), kitPiece('Botón', ['Acción']), kitPiece('Imagen', []),
            kitPiece('Barra superior', ['‹', 'Título', '?']), kitPiece('Tarjeta', ['Título', 'Detalle']),
          ] },
          { id: '1:1', type: 'FRAME', name: '1 · Inicio', x: 0, y: 0, width: 390, height: 844, fills: [solid('#ffffff')], layoutMode: 'VERTICAL', itemSpacing: 16, paddingTop: 20, paddingBottom: 0, paddingLeft: 0, paddingRight: 0, children: [
            wf('Barra superior', ['‹', 'Asistencia', '?'], { layoutSizingHorizontal: 'FILL' }),
            txt('Hola, Ana', 24),
            txt('Turno de 8:00 a 17:00', 13, 0.65),
            wf('Botón principal', ['Marcar entrada'], { id: '1:10', layoutSizingHorizontal: 'FILL', reactions: [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: '2:1', navigation: 'NAVIGATE' }] }] }),
            wf('Botón', ['Ver historial']),
            { type: 'FRAME', name: 'tarjeta', fills: [solid('#ffffff')], strokes: [solid(INK)], cornerRadius: 10, width: 350, height: 80, layoutMode: 'VERTICAL', itemSpacing: 6, children: [txt('Sede Central')] },
            wf('Imagen', [], { fills: [solid('#f3f4f6')] }),
          ] },
          { id: '2:1', type: 'FRAME', name: '2 · Verificando', x: 550, y: 0, width: 390, height: 844, fills: [solid('#ffffff')], layoutMode: 'VERTICAL', children: [
            wf('Botón principal', ['Volver'], { reactions: [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: '1:1', navigation: 'NAVIGATE' }] }] }),
          ] },
        ],
      },
      {
        name: 'Componentes',
        children: system ? [
          { type: 'COMPONENT_SET', name: 'Button', children: [variant('Variant=Default, Size=Default', 'Button'), variant('Variant=Default, Size=Disabled', 'Button'), variant('Variant=Outline, Size=Default', 'Button')] },
          { type: 'COMPONENT', name: 'Button Group', children: [] },
          { type: 'COMPONENT', name: 'Icon/Button', children: [] },
          { type: 'COMPONENT', name: 'Card', children: [{ type: 'TEXT', name: 't', characters: 'Card title', fontName: { family: 'Inter', style: 'Semi Bold' }, fontSize: 16 }, { type: 'TEXT', name: 'd', characters: 'Card description', fontName: { family: 'Inter', style: 'Regular' }, fontSize: 14 }] },
        ] : [],
      },
    ],
    collections: system ? [{ id: 'C1', name: 'Tokens' }, { id: 'C2', name: 'Tokens · Dark' }] : [],
    variables: system ? [
      ...['background', 'card', 'muted', 'foreground', 'muted-foreground', 'border'].map((n, i) => ({ id: `V${i}`, name: `color/${n}`, resolvedType: 'COLOR', variableCollectionId: 'C1', valuesByMode: { m: rgb('#101010') } })),
      { id: 'VD', name: 'color/background', resolvedType: 'COLOR', variableCollectionId: 'C2', valuesByMode: { m: rgb('#000000') } },
      { id: 'S16', name: 'spacing/16', resolvedType: 'FLOAT', variableCollectionId: 'C1', valuesByMode: { m: 16 } },
      { id: 'S24', name: 'spacing/24', resolvedType: 'FLOAT', variableCollectionId: 'C1', valuesByMode: { m: 24 } },
      { id: 'R8', name: 'radius/md', resolvedType: 'FLOAT', variableCollectionId: 'C1', valuesByMode: { m: 8 } },
    ] : [],
    textStyles: system ? [
      { id: 'T1', name: 'Heading/H1', fontName: { family: 'Inter', style: 'Bold' }, fontSize: 24 },
      { id: 'T2', name: 'Body/Small', fontName: { family: 'Inter', style: 'Regular' }, fontSize: 13 },
      { id: 'T3', name: 'Body', fontName: { family: 'Inter', style: 'Regular' }, fontSize: 15 },
    ] : [],
  });
  fx.figma.root.children[0].flowStartingPoints = [{ nodeId: '1:1', name: 'Asistencia' }];
  return fx;
}

let fx;
const page = () => fx.figma.root.children[0];
const copyOf = (name) => page().children.find((c) => c.name === name + SUFFIX);
const main = async (n) => (await n.getMainComponentAsync()).name;
beforeEach(() => {
  fx = file();
  setRunner(makeRunner(fx.figma));
});

test('--dry-run enseña el plan sin tocar el archivo', async () => {
  const before = page().children.length;
  const r = await hifi({ all: true, dryRun: true });
  assert.equal(r.mapping['Botón principal'], 'Button (Variant=Default, Size=Default)');
  assert.equal(r.mapping['Botón'], 'Button (Variant=Outline, Size=Default)');
  assert.equal(r.mapping['Tarjeta'], 'Card');
  assert.equal(r.mapping['Imagen'], null);
  assert.equal(r.tokens.background, 'color/background');
  assert.equal(r.tokens.mutedForeground, 'color/muted-foreground');
  assert.deepEqual(r.screens, ['1 · Inicio', '2 · Verificando']);
  assert.equal(page().children.length, before);
});

test('crea la copia con componentes y tokens del sistema; la original no cambia', async () => {
  const r = await hifi({ all: true });
  assert.equal(r.screens.length, 2);
  const s1 = r.screens[0];
  assert.deepEqual(s1.swapped, { 'Botón principal': 1, 'Botón': 1 });
  assert.deepEqual(s1.kept, { 'Barra superior': 1, Imagen: 1 });
  assert.deepEqual(s1.errors, []);

  const orig = fx.byId.get('1:1');
  assert.equal(await main(orig.children[3]), 'WF/Botón principal', 'la original sigue en wireframe');
  const c = copyOf('1 · Inicio');
  assert.equal(c.y, 844 + 300, 'debajo de la original');

  // Mismo orden, mismo ancho, mismos textos.
  const btn = c.children[3];
  assert.equal(await main(btn), 'Variant=Default, Size=Default');
  assert.equal(btn.layoutSizingHorizontal, 'FILL');
  assert.equal(btn.children[0].characters, 'Marcar entrada');
  assert.equal(await main(c.children[4]), 'Variant=Outline, Size=Default');
  assert.equal(c.children[4].children[0].characters, 'Ver historial');

  // Colores, estilos, espaciado y radios.
  assert.deepEqual(c.boundVariables.fills, [{ type: 'VARIABLE_ALIAS', id: 'V0' }], 'fondo');
  assert.equal(c.children[1].textStyleId, 'T1');
  assert.deepEqual(c.children[1].boundVariables.fills, [{ type: 'VARIABLE_ALIAS', id: 'V3' }], 'texto');
  assert.equal(c.children[2].textStyleId, 'T2');
  assert.deepEqual(c.children[2].boundVariables.fills, [{ type: 'VARIABLE_ALIAS', id: 'V4' }], 'texto secundario');
  assert.equal(c.children[2].fills[0].opacity, 1);
  const card = c.children[5];
  assert.deepEqual(card.boundVariables.fills, [{ type: 'VARIABLE_ALIAS', id: 'V1' }], 'tarjeta');
  assert.deepEqual(card.boundVariables.strokes, [{ type: 'VARIABLE_ALIAS', id: 'V5' }], 'borde');
  assert.deepEqual(card.boundVariables.topLeftRadius, { type: 'VARIABLE_ALIAS', id: 'R8' });
  assert.equal(card.boundVariables.itemSpacing, undefined, '6 está a más de 4 px de la escala');
  assert.deepEqual(c.boundVariables.itemSpacing, { type: 'VARIABLE_ALIAS', id: 'S16' });
  assert.deepEqual(c.children[6].boundVariables.fills, [{ type: 'VARIABLE_ALIAS', id: 'V2' }], 'la imagen que queda usa "muted"');
});

test('los enlaces del prototipo pasan a las copias', async () => {
  const r = await hifi({ all: true });
  const c1 = copyOf('1 · Inicio');
  const c2 = copyOf('2 · Verificando');
  assert.equal(c1.children[3].reactions[0].actions[0].destinationId, c2.id);
  assert.equal(c2.children[0].reactions[0].actions[0].destinationId, c1.id);
  assert.equal(fx.byId.get('1:10').reactions[0].actions[0].destinationId, '2:1', 'la original sigue enlazada a la original');
  assert.equal(r.prototypeLinks, 2);
  assert.deepEqual(page().flowStartingPoints.map((f) => f.name), ['Asistencia', 'Asistencia' + SUFFIX]);
});

test('repetirlo rehace las copias sin duplicar', async () => {
  await hifi({ all: true });
  await hifi({ all: true });
  assert.equal(page().children.filter((c) => c.name.endsWith(SUFFIX)).length, 2);
  assert.equal(page().flowStartingPoints.length, 2);
});

test('--map elige a mano el componente o deja la pieza como está', async () => {
  const r = await hifi({ ids: ['1:1'], map: { 'Botón': 'Button[Variant=Default]', 'Botón principal': null, 'Tarjeta': 'No existe' } });
  assert.deepEqual(r.screens[0].swapped, { 'Botón': 1 });
  assert.equal(r.mapping['Botón'], 'Button (Variant=Default, Size=Default)');
  assert.equal(r.mapping['Tarjeta'], '✗ no encuentro No existe');
  assert.equal(await main(copyOf('1 · Inicio').children[3]), 'WF/Botón principal');
});

test('sin design system lo explica y no crea nada', async () => {
  fx = file({ system: false });
  setRunner(makeRunner(fx.figma));
  await assert.rejects(hifi({ all: true }), /no tiene design system/);
  assert.ok(!page().children.some((c) => c.name.endsWith(SUFFIX)));
});

test('con una paleta por escala (neutral/0…900) elige los grises por su valor', async () => {
  fx = file();
  // Sustituye las variables semánticas por una escala tipo Tailwind slate.
  fx.vars.length = 0;
  const scale = { 0: '#ffffff', 50: '#f8fafc', 100: '#f1f5f9', 300: '#cbd5e1', 600: '#475569', 900: '#0f172a' };
  for (const [k, hex] of Object.entries(scale)) fx.vars.push({ id: `N${k}`, name: `color/neutral/${k}`, resolvedType: 'COLOR', variableCollectionId: 'C1', valuesByMode: { m: rgb(hex) } });
  fx.vars.push({ id: 'P', name: 'color/primary/500', resolvedType: 'COLOR', variableCollectionId: 'C1', valuesByMode: { m: rgb('#e85d04') } });
  setRunner(makeRunner(fx.figma));
  const r = await hifi({ all: true, dryRun: true });
  assert.deepEqual(r.tokens, {
    background: 'color/neutral/0 (por valor)', card: 'color/neutral/0 (por valor)', muted: 'color/neutral/100 (por valor)',
    foreground: 'color/neutral/900 (por valor)', mutedForeground: 'color/neutral/600 (por valor)', border: 'color/neutral/300 (por valor)', primary: 'color/primary/500',
  });
});

test('los iconos hechos con símbolos no ocupan el hueco de un texto', async () => {
  const bar = fx.byId.get('1:1').children[0];
  bar.children[0].characters = '≡';
  // La barra se cambia por un componente con un solo hueco de texto: debe recibir "Asistencia", no "≡".
  const r = await hifi({ ids: ['1:1'], map: { 'Barra superior': 'Card' } });
  assert.equal(r.screens[0].swapped['Barra superior'], 1);
  assert.equal(copyOf('1 · Inicio').children[0].children[0].characters, 'Asistencia');
});

// ---- Proteger el trabajo hecho a mano ----
const copies = () => page().children.filter((c) => c.name.includes(SUFFIX)).map((c) => c.name).sort();

test('una copia retocada a mano no se pierde al repetirlo: queda como "· anterior"', async () => {
  await hifi({ all: true });
  const mine = copyOf('1 · Inicio');
  mine.children[1].characters = 'Hola, Ana María';
  const r = await hifi({ all: true });
  assert.deepEqual(r.backups, ['1 · Inicio' + SUFFIX + ' · anterior']);
  const kept = page().children.find((c) => c.name === r.backups[0]);
  assert.equal(kept.id, mine.id);
  assert.equal(kept.children[1].characters, 'Hola, Ana María');
  assert.equal(copyOf('1 · Inicio').children[1].characters, 'Hola, Ana', 'la nueva sale del wireframe');
  assert.ok(kept.y >= 844 * 2 + 300, 'debajo de todo, sin tapar nada');
  // La nueva está sin tocar: otra pasada no guarda más copias, y la anterior no se convierte.
  const again = await hifi({ all: true });
  assert.deepEqual(again.backups, []);
  assert.deepEqual(copies(), ['1 · Inicio' + SUFFIX, '1 · Inicio' + SUFFIX + ' · anterior', '2 · Verificando' + SUFFIX]);
});

test('cambiar el valor de una variable del sistema no cuenta como retoque', async () => {
  await hifi({ all: true });
  for (const v of fx.vars) if (v.resolvedType === 'COLOR') v.valuesByMode.m = rgb('#abcdef');
  assert.deepEqual((await hifi({ all: true })).backups, []);
});

test('un enlace añadido a mano también cuenta', async () => {
  await hifi({ all: true });
  await copyOf('1 · Inicio').children[1].setReactionsAsync([{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: '2:1', navigation: 'NAVIGATE' }] }]);
  assert.equal((await hifi({ all: true })).backups.length, 1);
});

test('si se corta a la mitad, la copia anterior sigue ahí y no quedan restos', async () => {
  await hifi({ all: true });
  const before = copyOf('1 · Inicio').id;
  const real = fx.figma.commitUndo;
  const run = makeRunner(fx.figma);
  setRunner(async (code) => {
    // Falla al terminar de dibujar la primera pantalla, antes de sustituir a la anterior.
    if (!code.includes('const ID = "1:1"')) return run(code);
    return run(code.replace('const placed = await fsSwap(copy', "throw new Error('timeout del plugin'); const placed = await fsSwap(copy"));
  });
  const r = await hifi({ all: true }, { mayFail: true });
  assert.deepEqual(r.failedScreens, ['1 · Inicio']);
  assert.equal(copyOf('1 · Inicio').id, before);
  assert.deepEqual(copies(), ['1 · Inicio' + SUFFIX, '2 · Verificando' + SUFFIX]);
  assert.equal(copyOf('1 · Inicio').children[3].reactions[0].actions[0].destinationId, copyOf('2 · Verificando').id, 'y enlazada a la nueva');
  assert.equal(real, fx.figma.commitUndo);
});

test('rehacer solo una pantalla mantiene los enlaces con las demás copias', async () => {
  await hifi({ all: true });
  await hifi({ ids: ['2:1'] });
  const [c1, c2] = [copyOf('1 · Inicio'), copyOf('2 · Verificando')];
  assert.equal(c1.children[3].reactions[0].actions[0].destinationId, c2.id);
  assert.equal(c2.children[0].reactions[0].actions[0].destinationId, c1.id);
});

// ---- Fidelidad ----
const addTo = (id, spec) => fx.add(id, spec);
const addKit = (spec) => fx.add(page().children[0].id, spec);
const addComponent = (spec) => addTo(fx.figma.root.children[1].id, spec);

test('cada chip toma la variante de su estado; un filtro queda neutro', async () => {
  addKit(kitPiece('Chip', ['Estado']));
  addComponent({ type: 'COMPONENT_SET', name: 'Badge', children: ['Success', 'Warning', 'Error', 'Neutral'].map((t) => variant(`Type=${t}`, 'Badge')) });
  const words = { 'Aprobado': 'Success', 'Sin marcar': 'Warning', 'Sin errores': 'Success', 'Rechazado': 'Error', 'Inactivo': 'Error', 'Activo': 'Success', 'Tardanza': 'Warning', 'Esta semana': 'Neutral', 'Noviembre': 'Neutral' };
  for (const w of Object.keys(words)) addTo('2:1', wf('Chip', [w]));
  const r = await hifi({ all: true });
  assert.match(r.mapping.Chip, /según el estado/);
  const got = {};
  for (const n of copyOf('2 · Verificando').children.slice(1)) got[n.children[0].characters] = (await main(n)).replace('Type=', '');
  assert.deepEqual(got, words);
});

test('con --map a una variante concreta, el chip no cambia de estado', async () => {
  addKit(kitPiece('Chip', ['Estado']));
  addComponent({ type: 'COMPONENT_SET', name: 'Badge', children: ['Success', 'Error'].map((t) => variant(`Type=${t}`, 'Badge')) });
  addTo('2:1', wf('Chip', ['Aprobado']));
  await hifi({ all: true, map: { Chip: 'Badge[Type=Error]' } });
  assert.equal(await main(copyOf('2 · Verificando').children[1]), 'Type=Error');
});

test('los textos van por la propiedad del componente, y el de ejemplo que sobra se oculta', async () => {
  const card = fx.figma.root.children[1].children.find((c) => c.name === 'Card');
  card.children[0].componentPropertyReferences = { characters: 'Title#1:0' };
  addTo('2:1', wf('Tarjeta', ['Sede Central']));
  const r = await hifi({ all: true });
  const c = copyOf('2 · Verificando').children[1];
  assert.equal(c.children[0].characters, 'Sede Central');
  assert.equal(c.children[0].viaProperty, true);
  assert.equal(c.children[1].visible, false, 'nada de "Card description"');
  assert.equal(r.screens[1].placeholdersHidden, 1);
});

test('un texto que no cabe en el componente se avisa', async () => {
  addTo('2:1', wf('Botón', ['Enviar', 'Ahora']));
  const r = await hifi({ all: true });
  assert.deepEqual(r.screens[1].textsDropped, ['Botón: Ahora']);
});

test('un campo sin hueco para la etiqueta la conserva encima', async () => {
  addKit(kitPiece('Campo', ['Etiqueta', 'Escribe aquí']));
  addComponent({ type: 'COMPONENT', name: 'Input', children: [{ type: 'TEXT', name: 'v', characters: 'Placeholder', fontName: { family: 'Inter', style: 'Regular' }, fontSize: 14 }] });
  addTo('2:1', wf('Campo', ['Motivo', 'Cita médica'], { layoutSizingHorizontal: 'FILL' }));
  const r = await hifi({ all: true });
  const f = copyOf('2 · Verificando').children[1];
  assert.equal(f.layoutSizingHorizontal, 'FILL');
  assert.equal(f.children[0].characters, 'Motivo');
  assert.equal(await main(f.children[1]), 'Input');
  assert.equal(f.children[1].children[0].characters, 'Cita médica');
  assert.deepEqual(r.screens[1].textsDropped, []);
});

test('un enlace dentro de la pieza (el texto de una fila) no se pierde', async () => {
  addKit(kitPiece('Fila', ['Título']));
  addComponent({ type: 'COMPONENT', name: 'List Item', children: [{ type: 'FRAME', name: 'textos', children: [{ type: 'TEXT', name: 't', characters: 'Item', fontName: { family: 'Inter', style: 'Regular' }, fontSize: 14 }] }] });
  const link = [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: '1:1', navigation: 'NAVIGATE' }] }];
  addTo('2:1', { ...wf('Fila', []), children: [{ type: 'FRAME', name: 'textos', reactions: link, children: [txt('3 de noviembre')] }] });
  const r = await hifi({ all: true });
  const row = copyOf('2 · Verificando').children[1];
  assert.equal(await main(row), 'List Item');
  assert.equal(row.children[0].reactions[0].actions[0].destinationId, copyOf('1 · Inicio').id);
  assert.equal(r.linksLost, 0);
});

// ---- Piezas que faltan ----
function withTabs() {
  const tab = (t, reactions = []) => ({ type: 'FRAME', name: 'pestaña', reactions, children: [{ type: 'ELLIPSE', name: 'icono' }, txt(t, 11)] });
  addKit({ ...kitPiece('Pestañas', []), children: [tab('Inicio'), tab('Verificando')] });
  addKit(kitPiece('Avatar', []));
  const link = [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: '1:1', navigation: 'NAVIGATE' }] }];
  addTo('2:1', { ...wf('Pestañas', []), children: [tab('Inicio', link), tab('Verificando')] });
  addTo('2:1', { ...wf('Avatar', []), width: 40, height: 40 });
}

test('sin --create-missing avisa de lo que falta y no crea componentes', async () => {
  withTabs();
  const r = await hifi({ all: true });
  assert.deepEqual(r.canCreate.sort(), ['Avatar', 'Imagen', 'Pestañas']);
  assert.deepEqual(r.created, []);
  assert.deepEqual(r.screens[1].kept, { 'Pestañas': 1, Avatar: 1 });
  assert.ok(!page().children.some((c) => c.name === 'Componentes nuevos'));
});

test('--create-missing crea pestañas con iconos, avatar e imagen, y los usa', async () => {
  withTabs();
  const r = await hifi({ all: true, createMissing: true });
  assert.deepEqual(r.created, ['Avatar', 'Image', 'Tab Bar']);
  assert.deepEqual(r.missing, ['Barra superior']);
  const c2 = copyOf('2 · Verificando');
  const bar = c2.children[1];
  assert.equal(await main(bar), 'Active=Verificando', 'la pestaña de esta pantalla');
  assert.match(bar.children[0].children[0].svg, /M15 21v-8/, 'el icono de Inicio es la casa de Lucide');
  assert.equal(bar.children[0].reactions[0].actions[0].destinationId, copyOf('1 · Inicio').id, 'el enlace de la pestaña sigue');
  assert.equal(r.linksLost, 0);
  const avatar = c2.children[2];
  assert.equal(await main(avatar), 'Avatar');
  assert.deepEqual([avatar.width, avatar.height], [40, 40]);
  assert.deepEqual(avatar.boundVariables.fills, [{ type: 'VARIABLE_ALIAS', id: 'V2' }], 'con las variables del archivo');
  // Repetirlo los reutiliza.
  const again = await hifi({ all: true, createMissing: true });
  assert.deepEqual(again.created, []);
  assert.deepEqual(again.backups, []);
  assert.equal(page().children.filter((c) => c.name === 'Componentes nuevos').length, 1);
});

test('una pieza dejada a propósito con --map null no se crea', async () => {
  withTabs();
  const r = await hifi({ all: true, createMissing: true, map: { Avatar: null, Imagen: null } });
  assert.deepEqual(r.created, ['Tab Bar']);
});

test('varias copias guardadas quedan en fila, no en escalera', async () => {
  await hifi({ all: true });
  copyOf('1 · Inicio').children[1].characters = 'x';
  copyOf('2 · Verificando').children[0].children[0].characters = 'y';
  const r = await hifi({ all: true });
  const ys = r.backups.map((n) => page().children.find((c) => c.name === n).y);
  assert.equal(ys.length, 2);
  assert.equal(ys[0], ys[1]);
});

test('figma-cli ejecuta dos veces el mismo código: mismo resultado, y el aviso no se pierde', async () => {
  withTabs();
  const run = makeRunner(fx.figma);
  setRunner(async (code) => { await run(code); return run(code); });
  const first = await hifi({ all: true, createMissing: true });
  assert.deepEqual(first.created, ['Avatar', 'Image', 'Tab Bar']);
  assert.equal(page().children.find((c) => c.name === 'Componentes nuevos').children.length, 3, 'componentes sin duplicar');
  copyOf('1 · Inicio').children[1].characters = 'Retocado';
  const r = await hifi({ all: true });
  assert.deepEqual(r.backups, ['1 · Inicio' + SUFFIX + ' · anterior']);
  assert.deepEqual(copies(), ['1 · Inicio' + SUFFIX, '1 · Inicio' + SUFFIX + ' · anterior', '2 · Verificando' + SUFFIX]);
  assert.equal(r.linksLost, 0);
  assert.equal(copyOf('2 · Verificando').children[0].reactions[0].actions[0].destinationId, copyOf('1 · Inicio').id);
});

test('cada fuente se pide una sola vez, aunque haya muchos textos', async () => {
  const asked = [];
  const load = fx.figma.loadFontAsync;
  fx.figma.loadFontAsync = async (f) => { asked.push(f.family + '/' + f.style); return load(f); };
  const run = makeRunner(fx.figma);
  const perRun = [];
  setRunner(async (code) => { asked.length = 0; const r = await run(code); perRun.push([...asked]); return r; });
  await hifi({ all: true });
  assert.ok(perRun.some((l) => l.length), 'se cargan fuentes');
  for (const list of perRun) assert.equal(new Set(list).size, list.length, 'fuentes repetidas: ' + list.join(', '));
});

test('al terminar revisa las copias; --no-review se la salta y un fallo de la revisión no estropea nada', async () => {
  const r = await hifi({ all: true });
  assert.equal(r.review.screens, 2);
  assert.ok(r.review.findings.some((f) => f.type === 'pieza de wireframe' && f.component === 'WF/Imagen'));
  assert.equal((await hifi({ all: true, checks: false })).review, null);
  const run = makeRunner(fx.figma);
  setRunner(async (code) => { if (code.includes('const CONTROL =')) throw new Error('corte del plugin'); return run(code); });
  const failed = await hifi({ all: true });
  assert.equal(failed.review.error, 'corte del plugin');
  assert.equal(failed.screens.length, 2);
  assert.deepEqual(failed.failedScreens, []);
});
