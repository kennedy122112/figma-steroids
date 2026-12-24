// "Pedir a la IA" del plugin de Figma: las propuestas (code.js) y la conversación con cada proveedor
// (el bloque ia-core de ui.html), sin Figma ni proveedores reales.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { BLOCK, PLUGIN, pluginReview } from '../scripts/plugin-review.mjs';
import { fakeFigma } from './helpers/fake-figma.mjs';

function login() {
  const f = fakeFigma();
  const { Node, page } = f;
  const titulo = new Node('TEXT', { name: 'Titulo', characters: 'Hola' });
  const boton = new Node('FRAME', { name: 'Boton', layoutMode: 'HORIZONTAL', height: 40 }).add(new Node('TEXT', { name: 'Label', characters: 'Entrar' }));
  const original = new Node('FRAME', { name: 'Login', layoutMode: 'VERTICAL', width: 390, height: 844, x: 10, y: 20 }).add(titulo, boton);
  page.add(original);
  const kit = new Node('COMPONENT', { name: 'Chip', y: 2000, componentPropertyDefinitions: { 'Label#1:0': { type: 'TEXT' } }, instanceProps: { 'Label#1:0': { type: 'TEXT', value: 'x' } } });
  page.add(kit);
  page.selection = [original];
  return { ...f, original, titulo, boton };
}

describe('propuestas sobre una copia', () => {
  test('empezar copia lo seleccionado al lado y describe el diseño', async () => {
    const f = login();
    const r = await f.order('empezar');
    const copy = f.page.children.at(-1);
    assert.equal(copy.name, 'Login · propuesta');
    assert.ok(copy.x >= f.original.x + f.original.width);
    assert.match(r.arbol, /^n1 MARCO "Login · propuesta" 390x844/);
    assert.match(r.arbol, /n2 TEXTO "Titulo".*texto="Hola"/);
    assert.match(r.arbol, /n3 MARCO "Boton".*direccion=horizontal[^]*n4 TEXTO/);
    assert.match(r.archivo, /color\/primario #0000FF[^]*espacio\/md 16[^]*Titulo[^]*- Chip {Label: texto}/);
    assert.equal(f.original.name, 'Login');
  });

  test('los cambios solo tocan la copia; aplicar los repite en el original y conserva sus nodos', async () => {
    const f = login();
    await f.order('empezar');
    const r = await f.order('editar', { cambios: [
      { accion: 'cambiar', ref: 'n2', texto: 'Bienvenido', peso: 'semibold', tamano_texto: 24 },
      { accion: 'cambiar', ref: 'n3', alto: 48, color: 'color/primario', separacion: 'espacio/md', margen: [8, 16] },
      { accion: 'crear', id: 'caja', nombre: 'Aviso', posicion: 1, ancho: 'llenar' },
      { accion: 'crear', id: 'aviso', tipo: 'texto', padre: 'caja', texto: 'Olvidé mi clave' },
      { accion: 'instancia', componente: 'Chip', padre: 'caja', propiedades: { Label: 'Nuevo' } },
      { accion: 'duplicar', ref: 'n2', id: 'otro', texto: 'Segundo' },
      { accion: 'cambiar', ref: 'n4', visible: false },
    ] });
    assert.equal(r.hechos, 7, r.texto);
    assert.equal(f.titulo.characters, 'Hola');
    assert.equal(f.boton.height, 40);
    const copy = f.page.children.at(-1);
    assert.deepEqual(copy.children.map((c) => c.name), ['Titulo', 'Titulo', 'Aviso', 'Boton']);

    assert.match((await f.order('aplicar', {})).mensaje, /Aplicado/);
    assert.ok(copy.removed);
    assert.equal(f.original.removed, false);
    assert.equal(f.titulo.characters, 'Bienvenido');
    assert.equal(f.titulo.fontName.style, 'Semi Bold');
    assert.equal(f.boton.height, 48);
    assert.equal(f.boton.boundVars.itemSpacing, 'v2');
    assert.deepEqual([f.boton.paddingTop, f.boton.paddingRight, f.boton.paddingLeft], [8, 16, 16]);
    assert.equal(f.boton.fills[0].boundVariables.color.id, 'v1');
    assert.equal(f.boton.children[0].visible, false);
    assert.deepEqual(f.original.children.map((c) => c.name), ['Titulo', 'Titulo', 'Aviso', 'Boton']);
    const aviso = f.original.children[2];
    assert.equal(aviso.children[0].characters, 'Olvidé mi clave');
    assert.equal(aviso.children[1].componentProperties['Label#1:0'].value, 'Nuevo');
    assert.equal(f.original.name, 'Login');
    assert.deepEqual(f.undone, ['commit', 'commit', 'commit', 'commit']); // al empezar, y copia y cambios por separado
  });

  test('lo que se lee después (nodos nuevos) también se encuentra en el original', async () => {
    const f = login();
    await f.order('empezar');
    await f.order('editar', { cambios: [{ accion: 'duplicar', ref: 'n3', id: 'copia' }] });
    const { texto } = await f.order('leer', { ref: 'copia' });
    const ref = /(n\d+) TEXTO "Label"/.exec(texto)[1];
    await f.order('editar', { cambios: [{ accion: 'cambiar', ref, texto: 'Registrarme' }] });
    await f.order('aplicar', {});
    assert.deepEqual(f.original.children.slice(1).map((b) => b.children[0].characters), ['Entrar', 'Registrarme']);
  });

  test('cada fallo se explica y no impide lo demás', async () => {
    const f = login();
    await f.order('empezar');
    const { hechos, texto } = await f.order('editar', { cambios: [
      { accion: 'cambiar', ref: 'n2', color: 'color/inventado', texto: 'Sí' },
      { accion: 'cambiar', ref: 'n99', texto: 'x' },
      { accion: 'borrar', ref: 'n1' },
      { accion: 'crear', id: 'n50' },
      { accion: 'crear', tipo: 'svg', svg: '<svg><image href="http://x"/></svg>' },
      { accion: 'instancia', componente: 'No existe' },
      { accion: 'ejecutar', ref: 'n2' },
      null,
    ] });
    assert.equal(hechos, 1);
    for (const m of [/color\/inventado" no existe/, /no existe "n99"/, /principal no se puede/, /una palabra/, /svg no válido/, /no está en la lista/, /"ejecutar" no existe/]) assert.match(texto, m);
    assert.equal(f.page.children.at(-1).children[0].characters, 'Sí');
    assert.equal(f.page.children.length, 3); // original, kit y copia: nada suelto
  });

  test('avisa si la copia se retocó a mano, y pide confirmar', async () => {
    const f = login();
    await f.order('empezar');
    await f.order('editar', { cambios: [{ accion: 'cambiar', ref: 'n2', texto: 'Uno' }] });
    f.page.children.at(-1).children[0].characters = 'Mío';
    assert.match((await f.order('aplicar', {})).confirmar, /Retocaste la copia/);
    assert.equal(f.titulo.characters, 'Hola');
    await f.order('aplicar', { seguro: true });
    assert.equal(f.titulo.characters, 'Uno');
  });

  test('si no se puede aplicar entero, se deshace y se dice', async () => {
    const f = login();
    await f.order('empezar');
    await f.order('editar', { cambios: [{ accion: 'cambiar', ref: 'n4', texto: 'Uno' }] });
    f.boton.children[0].remove();
    await assert.rejects(f.order('aplicar', { seguro: true }), /original quedó como estaba/);
    assert.deepEqual(f.undone.slice(-3), ['commit', 'undo', 'undo']);
  });

  test('descartar y cerrar el plugin borran la copia y no tocan el original', async () => {
    for (const how of ['descartar', 'cerrar']) {
      const f = login();
      await f.order('empezar');
      await f.order('editar', { cambios: [{ accion: 'borrar', ref: 'n2' }] });
      if (how === 'cerrar') f.close(); else await f.order('descartar');
      assert.deepEqual(f.page.children.map((c) => c.name), ['Login', 'Chip']);
      assert.equal(f.original.children.length, 2);
    }
  });

  test('sin selección crea una pantalla nueva, y aplicar la conserva', async () => {
    const f = login();
    f.page.selection = [];
    assert.equal((await f.order('empezar')).nuevo, true);
    await f.order('editar', { cambios: [{ accion: 'cambiar', ref: 'n1', nombre: 'Registro', ancho: 1440 }] });
    await f.order('aplicar', {});
    f.close();
    const s = f.page.children.at(-1);
    assert.deepEqual([s.name, s.width], ['Registro', 1440]);
  });

  test('con la copia apagada cambia el propio elemento, y cerrar o descartar no lo borra', async () => {
    const f = login();
    const r = await f.order('empezar', { directo: true });
    assert.equal(r.copia, f.original.id);
    assert.equal(f.page.children.length, 2);
    await f.order('editar', { cambios: [{ accion: 'cambiar', ref: 'n2', texto: 'Directo' }] });
    await f.order('terminar');
    assert.equal(f.titulo.characters, 'Directo');
    assert.equal(f.undone.at(-1), 'commit');
    f.close();
    await f.order('descartar');
    assert.equal(f.original.removed, false);
  });

  test('duelo: una copia por modelo, sin mezclarse; elegir una quita las demás', async () => {
    const f = login();
    const a = await f.order('empezar', { id: f.original.id, etiqueta: 'Modelo A' });
    const b = await f.order('empezar', { id: f.original.id, etiqueta: 'Modelo B' });
    const [copyA, copyB] = f.page.children.slice(-2);
    assert.deepEqual([copyA.name, copyB.name], ['Login · Modelo A', 'Login · Modelo B']);
    assert.ok(copyB.x >= copyA.x + copyA.width);
    await Promise.all([
      f.order('editar', { p: a.p, cambios: [{ accion: 'cambiar', ref: 'n2', texto: 'A' }] }),
      f.order('editar', { p: b.p, cambios: [{ accion: 'cambiar', ref: 'n2', texto: 'B' }] }),
    ]);
    assert.deepEqual([copyA.children[0].characters, copyB.children[0].characters, f.titulo.characters], ['A', 'B', 'Hola']);
    await f.order('descartar', { p: a.p });
    assert.ok(copyA.removed && !copyB.removed);
    await assert.rejects(f.order('leer', { p: a.p }), /ya no está en el archivo/);
    await f.order('aplicar', { p: b.p });
    assert.equal(f.titulo.characters, 'B');
  });

  test('la revisión del plugin es la misma que la de los scripts, y no cambia nada', async () => {
    const code = readFileSync(PLUGIN, 'utf8').replace(/\r\n/g, '\n');
    assert.equal(BLOCK.exec(code)[0], pluginReview(), 'ejecuta: node scripts/plugin-review.mjs');
    const f = login();
    await f.order('empezar');
    await f.order('editar', { cambios: [{ accion: 'cambiar', ref: 'n2', color: '#EEEEEE', tamano_texto: 10 }] });
    const r = await f.order('revisar');
    assert.ok(r.altas >= 1 && r.menores >= 1);
    assert.match(r.avisos[0], /^contraste: 1\.\d+:1/);
    assert.match(r.avisos.join(), /texto pequeño: 10 px/);
  });

  test('en pausa no se cambia nada, y solo existen las órdenes previstas', async () => {
    const f = login();
    await f.order('empezar');
    await f.figma.ui.onmessage({ type: 'set-paused', paused: true });
    await assert.rejects(f.order('editar', { cambios: [{ accion: 'borrar', ref: 'n2' }] }), /Pausado/);
    await assert.rejects(f.order('constructor'), /Orden desconocida/);
  });
});

// ---- La conversación ----
const html = readFileSync(new URL('../figma-plugin/ui.html', import.meta.url), 'utf8');
const core = /<script id="ia-core">([^]*?)<\/script>/.exec(html)[1];
function load(replies) {
  const sent = [];
  const fetch = async (url, init) => {
    sent.push({ url, headers: init.headers, body: init.body && JSON.parse(init.body) });
    const r = replies.shift();
    const status = typeof r.status === 'number' ? r.status : 200;
    return { ok: status === 200, status, text: async () => JSON.stringify(r.json || r) };
  };
  const ctx = vm.createContext({ fetch, setTimeout, clearTimeout, DOMException, AbortController, console });
  vm.runInContext(core + '\n;globalThis.out = { iaRun, IA_PROVIDERS, IA_TOOLS };', ctx);
  return { ...ctx.out, sent };
}
const edit = { cambios: [{ accion: 'cambiar', ref: 'n2', texto: 'Hola' }] };
const model = { id: 'modelo', name: 'Modelo', image: true, price: [4, 20, 0.2] };
const FORMATS = {
  claude: {
    call: (id, name, args) => ({ content: [{ type: 'thinking', thinking: '', signature: 'abc' }, { type: 'tool_use', id, name, input: args }], stop_reason: 'tool_use', usage: { input_tokens: 1000, output_tokens: 100 } }),
    end: { content: [{ type: 'text', text: 'Hecho.' }], stop_reason: 'end_turn', usage: { input_tokens: 0, cache_read_input_tokens: 10000, output_tokens: 100 } },
    refusal: { content: [], stop_reason: 'refusal', usage: {} },
    cost: 2 * (0.004 + 0.002) + 0.002 + 0.002, // dos pasos y el final, con la entrada ya leída
  },
  openai: {
    call: (id, name, args) => ({ status: 'completed', output: [{ type: 'reasoning', id: 'rs', encrypted_content: 'abc', summary: [] }, { type: 'function_call', call_id: id, name, arguments: JSON.stringify(args) }], usage: { input_tokens: 1000, output_tokens: 100 } }),
    end: { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hecho.' }] }], usage: { input_tokens: 10000, input_tokens_details: { cached_tokens: 10000 }, output_tokens: 100 } },
    refusal: { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'no' }] }], usage: {} },
    cost: 2 * (0.004 + 0.002) + 0.002 + 0.002, // dos pasos y el final, con la entrada ya leída
  },
  openrouter: {
    call: (id, name, args) => ({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, reasoning_details: [{ x: 1 }], tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 1000, completion_tokens: 100, cost: 0.004 } }),
    end: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Hecho.' } }], usage: { prompt_tokens: 10000, completion_tokens: 100, cost: 0.006 } },
    refusal: { choices: [{ finish_reason: 'content_filter', message: { role: 'assistant', content: '' } }] },
    cost: 2 * 0.004 + 0.006,
  },
};

describe('conversación con el modelo', () => {
  for (const [provider, f] of Object.entries(FORMATS)) {
    const start = (api) => [api.IA_PROVIDERS[provider].user('Pedido', 'IMG')];

    test(`${provider}: hace las acciones, devuelve la imagen, solo añade al historial y suma el costo`, async () => {
      const api = load([f.call('a', 'editar', edit), f.call('b', 'ver', {}), f.end]);
      const orders = [];
      let cost = 0;
      const messages = start(api);
      const out = await api.iaRun({
        provider, key: 'CLAVE', model, messages, onStep: (s) => { cost += s.cost || 0; },
        figma: async (orden, datos) => { orders.push([orden, structuredClone(datos)]); return orden === 'ver' ? { imagen: 'PNG64' } : { hechos: 1, texto: '1 de 1' }; },
      });
      assert.equal(out.text, 'Hecho.');
      assert.equal(out.edits, 1);
      assert.deepEqual(orders, [['editar', edit], ['ver', {}]]);
      assert.equal(api.sent.length, 3);
      const history = api.sent.map((s) => s.body.messages || s.body.input);
      for (let i = 1; i < history.length; i++) assert.deepEqual(history[i].slice(0, history[i - 1].length), history[i - 1]);
      assert.match(JSON.stringify(history[2]), /"abc"|reasoning_details/); // el razonamiento vuelve tal cual
      assert.match(JSON.stringify(history[2]), /PNG64/);
      assert.ok(!JSON.stringify(api.sent.map((s) => s.body)).includes('CLAVE'));
      assert.ok(api.sent.every((s) => new URL(s.url).host === api.IA_PROVIDERS[provider].host));
      assert.ok(Math.abs(cost - (f.cost)) < 1e-9, String(cost));
    });

    test(`${provider}: un error de una acción vuelve al modelo; si se niega, se dice`, async () => {
      const api = load([f.call('a', 'editar', edit), f.refusal]);
      const messages = start(api);
      await assert.rejects(api.iaRun({ provider, key: 'k', model, messages, figma: async () => { throw new Error('no existe "n2"'); } }), /se negó/);
      assert.match(JSON.stringify(api.sent[1].body), /no existe \\"n2\\"/);
    });

    test(`${provider}: al detener, no hace más acciones y el historial queda completo`, async () => {
      const api = load([f.call('a', 'editar', edit), f.end]);
      const stop = new AbortController();
      const messages = start(api);
      await assert.rejects(api.iaRun({ provider, key: 'k', model, messages, signal: stop.signal, figma: async () => { stop.abort(); return { hechos: 1, texto: 'ok' }; } }), { name: 'AbortError' });
      assert.equal(api.sent.length, 1);
      assert.match(JSON.stringify(messages.at(-1)), /"a"/);
    });
  }

  test('claude: cabeceras para navegador, esfuerzo y modelo de respaldo solo donde existen', async () => {
    for (const [id, effort, fallback] of [['claude-opus-5-6', true, true], ['claude-haiku-5-5', true, false], ['claude-haiku-4-5-20251001', false, false]]) {
      const api = load([FORMATS.claude.end]);
      await api.iaRun({ provider: 'claude', key: 'k', model: { ...model, id }, messages: [], figma: null });
      const { headers, body } = api.sent[0];
      assert.equal(headers['anthropic-dangerous-direct-browser-access'], 'true');
      assert.equal(!!body.output_config, effort, id);
      assert.equal(!!body.fallbacks, fallback, id);
      assert.equal('temperature' in body, false);
    }
  });

  test('una respuesta cortada no ejecuta nada y pide pasos más pequeños', async () => {
    const cut = { ...FORMATS.claude.call('a', 'editar', edit), stop_reason: 'max_tokens' };
    const api = load([cut, FORMATS.claude.end]);
    let ran = 0;
    await api.iaRun({ provider: 'claude', key: 'k', model, messages: [], figma: async () => { ran++; } });
    assert.equal(ran, 0);
    assert.match(JSON.stringify(api.sent[1].body.messages), /listas más cortas/);
  });

  test('los errores se explican sin enseñar la clave, y solo se reintenta si el proveedor está ocupado', async () => {
    const cases = [[401, /no acepta esta clave/, 1], [402, /no tiene saldo/, 1], [400, /rechazó el pedido: mal •••/, 1], [429, /más despacio/, 2], [529, /saturado/, 2]];
    for (const [status, re, tries] of cases) {
      const bad = { status, json: { error: { message: 'mal sk-secreta' } } };
      const api = load([bad, bad]);
      await assert.rejects(api.iaRun({ provider: 'claude', key: 'sk-secreta', model, messages: [], retryMs: 1 }), (e) => re.test(e.message) && !e.message.includes('secreta'));
      assert.equal(api.sent.length, tries, String(status));
    }
  });

  test('sin visión no se ofrece "ver", y nunca pasa de 20 pasos', async () => {
    const api = load(Array.from({ length: 25 }, () => FORMATS.claude.call('a', 'leer', {})));
    const out = await api.iaRun({ provider: 'claude', key: 'k', model: { ...model, image: false }, messages: [], figma: async () => ({ texto: 'n1' }) });
    assert.equal(api.sent.length, 20);
    assert.deepEqual(api.sent[0].body.tools.map((t) => t.name), ['editar', 'leer']);
    assert.match(out.text, /muchos pasos/);
  });

  test('las listas de modelos: OpenRouter solo con acciones y OpenAI con precio de referencia', async () => {
    const list = { data: [
      { id: 'a/uno', name: 'Uno', supported_parameters: ['tools'], pricing: { prompt: '0.000002', completion: '0.00001' }, architecture: { input_modalities: ['text'] } },
      { id: 'a/uno:batch', supported_parameters: ['tools'], pricing: {} },
      { id: 'openai/gpt-6', name: 'GPT', supported_parameters: [], pricing: { prompt: '0.000001', completion: '0.000004' } },
    ] };
    const router = await load([{ data: {} }, list]).IA_PROVIDERS.openrouter.models('k');
    assert.equal(router.length, 1);
    assert.deepEqual([router[0].id, router[0].image, router[0].price[1]], ['a/uno', false, 10]);
    const openai = await load([{ data: [{ id: 'gpt-6', created: 2 }, { id: 'gpt-6-realtime', created: 3 }, { id: 'whisper-1', created: 1 }] }, list]).IA_PROVIDERS.openai.models('k');
    assert.equal(openai.length, 1);
    assert.equal(openai[0].price[1], 4);
  });
});

describe('el chat propone en una copia', () => {
  const on = async () => { const f = login(); await f.order('chat_encender', { on: true }); return f; };
  const EDIT = (id) => `const n = await figma.getNodeByIdAsync('${id}'); n.characters = 'Bienvenido'; JSON.stringify({ id: n.id, txt: n.characters, padre: n.parent.id, nombre: n.parent.name })`;

  test('apagado, el chat cambia el original como siempre', async () => {
    const f = login();
    await f.chat(EDIT(f.titulo.id));
    assert.equal(f.titulo.characters, 'Bienvenido');
    assert.deepEqual(f.copies(), []);
  });

  test('leer no crea copias; el primer cambio sí, y el chat sigue viendo los IDs y el nombre del original', async () => {
    const f = await on();
    assert.equal(await f.chat(`figma.currentPage.findAll((n) => n.type === 'TEXT').length`), 2);
    assert.equal(f.page.children.length, 2);
    const r = JSON.parse(await f.chat(EDIT(f.titulo.id)));
    assert.deepEqual(r, { id: f.titulo.id, txt: 'Bienvenido', padre: f.original.id, nombre: 'Login' });
    assert.equal(f.titulo.characters, 'Hola');
    const copy = f.page.children.at(-1);
    assert.equal(copy.name, 'Login · propuesta');
    assert.equal(copy.children[0].characters, 'Bienvenido');
    assert.deepEqual(f.copies().map((c) => [c.id, c.nombre, c.n, c.idea]), [[copy.id, 'Login', 1, '']]);
  });

  test('los comandos siguientes siguen en la misma copia, se llegue como se llegue al nodo', async () => {
    const f = await on();
    await f.chat(EDIT(f.titulo.id));
    await f.chat(`figma.currentPage.children.find((n) => n.name === 'Login').children[1].itemSpacing = 9; 1`);
    await f.chat(`figma.currentPage.selection[0].paddingTop = 12; 1`);
    await f.chat(`const b = figma.currentPage.findAll((n) => n.name === 'Label')[0]; b.characters = 'Iniciar'; 1`);
    await f.chat(`const t = figma.createText(); t.name = 'Nuevo'; const p = await figma.getNodeByIdAsync('${f.original.id}'); p.appendChild(t); 1`);
    const copy = f.page.children.find((n) => n.name === 'Login · propuesta');
    assert.equal(f.page.children.length, 3);
    assert.deepEqual([copy.paddingTop, copy.children[1].itemSpacing, copy.children[1].children[0].characters, copy.children[2].name], [12, 9, 'Iniciar', 'Nuevo']);
    assert.deepEqual([f.original.paddingTop, f.boton.itemSpacing, f.boton.children[0].characters, f.original.children.length], [0, 0, 'Entrar', 2]);
    // El chat ve una sola pantalla Login, no dos.
    assert.equal(await f.chat(`figma.currentPage.children.filter((n) => n.name.startsWith('Login')).length`), 1);
    assert.equal(await f.chat(`const p = figma.currentPage; const a = p.children[0]; a === (await figma.getNodeByIdAsync('${f.original.id}')) && a.children[0].parent === a`), true);
  });

  test('aplicar pasa el contenido al original, que sigue siendo el mismo, y los IDs del chat siguen valiendo', async () => {
    const f = await on();
    const otra = new f.Node('FRAME', { name: 'Inicio', x: 900, reactions: [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: f.original.id }] }, { trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: f.titulo.id }] }] });
    f.page.add(otra);
    await f.chat(EDIT(f.titulo.id));
    await f.chat(`const n = await figma.getNodeByIdAsync('${f.original.id}'); n.paddingTop = 40; n.name = 'Acceso'; n.children[1].remove(); 1`);
    const [{ id, nombre }] = f.copies();
    assert.equal(nombre, 'Acceso');
    assert.match((await f.order('chat_aplicar', { id })).mensaje, /Aplicado a «Acceso»/);
    assert.equal(f.original.removed, false);
    assert.deepEqual([f.original.name, f.original.x, f.original.paddingTop, f.original.children.length, f.original.children[0].characters], ['Acceso', 10, 40, 1, 'Bienvenido']);
    assert.deepEqual(f.page.children.map((n) => n.name), ['Acceso', 'Chip', 'Inicio']);
    assert.equal(otra.reactions[0].actions[0].destinationId, f.original.id);
    assert.equal(otra.reactions[1].actions[0].destinationId, f.original.children[0].id);
    assert.deepEqual(f.copies(), []);
    // Otro cambio con el ID de siempre: nueva copia, y el original aplicado no se toca.
    await f.chat(`const n = await figma.getNodeByIdAsync('${f.titulo.id}'); n.characters = 'Otra vez'; 1`);
    assert.equal(f.original.children[0].characters, 'Bienvenido');
    assert.equal(f.page.children.at(-1).children[0].characters, 'Otra vez');
    await f.order('chat_aplicar', { id: f.copies()[0].id });
    assert.equal(f.original.children[0].characters, 'Otra vez');
  });

  test('descartar deja todo como estaba y el chat vuelve a ver el original', async () => {
    const f = await on();
    await f.chat(EDIT(f.titulo.id));
    await f.order('chat_descartar', { id: f.copies()[0].id });
    assert.equal(f.page.children.length, 2);
    assert.equal(await f.chat(`(await figma.getNodeByIdAsync('${f.titulo.id}')).characters`), 'Hola');
  });

  test('avisa antes de aplicar si el original cambió después', async () => {
    const f = await on();
    await f.chat(EDIT(f.titulo.id));
    f.boton.itemSpacing = 5;
    const { id } = f.copies()[0];
    assert.match((await f.order('chat_aplicar', { id })).confirmar, /cambió después/);
    assert.match((await f.order('chat_aplicar', { id, seguro: true })).mensaje, /Aplicado/);
  });

  test('lo que crea el chat, los componentes y las secciones van directos; borrar pantallas no', async () => {
    const f = await on();
    await f.chat(`const a = figma.createFrame(); a.name = 'Nueva'; const b = figma.createText(); a.appendChild(b); 1`);
    await f.chat(`const a = figma.currentPage.children.find((n) => n.name === 'Nueva'); a.itemSpacing = 7; a.children[0].characters = 'x'; 1`);
    await f.chat(`const c = figma.currentPage.children.find((n) => n.type === 'COMPONENT'); c.itemSpacing = 3; const i = c.createInstance(); i.name = 'Uso'; 1`);
    assert.deepEqual(f.page.children.map((n) => n.name), ['Login', 'Chip', 'Nueva', 'Uso']);
    assert.deepEqual(f.copies(), []);
    await assert.rejects(f.chat(`const n = await figma.getNodeByIdAsync('${f.original.id}'); n.remove(); 1`), /no se borra «Login»/);
    await assert.rejects(f.chat(`figma.currentPage.remove(); 1`), /no se borra/);
    await f.chat(`figma.currentPage.children.find((n) => n.name === 'Nueva').remove(); 1`);
    assert.deepEqual(f.page.children.map((n) => n.name), ['Login', 'Chip', 'Uso']);
    f.original.add(new f.Node('COMPONENT', { name: 'Dentro' }));
    await assert.rejects(f.chat(EDIT(f.titulo.id)), /contiene componentes principales/);
    assert.equal(f.titulo.characters, 'Hola');
  });

  test('dentro de una sección se copia la pantalla, no la sección', async () => {
    const f = await on();
    const s = new f.Node('SECTION', { name: 'Flujo', width: 1000 });
    f.page.add(s);
    s.appendChild(f.original);
    await f.chat(EDIT(f.titulo.id));
    assert.equal(f.page.children.at(-1).name, 'Login · propuesta');
    await f.order('chat_aplicar', { id: f.copies()[0].id });
    assert.equal(s.children[0], f.original);
    assert.equal(f.original.children[0].characters, 'Bienvenido');
  });

  test('la propuesta se termina aunque se apague el interruptor, y lo demás ya va directo', async () => {
    const f = await on();
    await f.chat(EDIT(f.titulo.id));
    await f.order('chat_encender', { on: false });
    assert.equal(f.copies().length, 1);
    const otra = new f.Node('FRAME', { name: 'Otra' });
    f.page.add(otra);
    await f.chat(`(await figma.getNodeByIdAsync('${f.titulo.id}')).fontSize = 30; (await figma.getNodeByIdAsync('${otra.id}')).itemSpacing = 4; 1`);
    assert.equal(f.titulo.fontSize, 12);
    assert.equal(otra.itemSpacing, 4);
    assert.equal(f.copies().length, 1);
  });
});

describe('el chat hace varias propuestas', () => {
  const on = async (n = 3) => { const f = login(); await f.order('chat_encender', { on: true, propuestas: n }); return f; };
  const texto = (f, t) => `(await figma.getNodeByIdAsync('${f.titulo.id}')).characters = '${t}'; 1`;
  const tres = async (f) => { for (const n of [1, 2, 3]) { await f.chat(`figma.propuesta(${n}, 'Idea ${n}')`); await f.chat(texto(f, 'T' + n)); } };

  test('si el chat empieza sin decir la propuesta, se le explica y no cambia nada', async () => {
    const f = await on();
    assert.equal(await f.chat(`figma.currentPage.children.length`), 2);
    // Lo que es de todo el archivo sigue directo.
    await f.chat(`figma.currentPage.children.find((n) => n.type === 'COMPONENT').itemSpacing = 3; 1`);
    await assert.rejects(f.chat(texto(f, 'x')), /quiere 3 diseños distintos[\s\S]*figma\.propuesta\(1/);
    await assert.rejects(f.chat(`figma.createFrame(); 1`), /figma\.propuesta\(1/);
    assert.equal(f.page.children.length, 2);
    await assert.rejects(f.chat(`figma.propuesta(1)`), /Di también la idea/);
    await assert.rejects(f.chat(`figma.propuesta(4, 'x')`), /del 1 al 3/);
    // Hasta que lo diga, también las lecturas se lo recuerdan: algunos comandos tapan el mensaje.
    await assert.rejects(f.chat(`figma.root.name`), /figma\.propuesta\(1/);
    await assert.rejects(f.chat(`try { figma.createFrame(); } catch (e) { throw new Error('tapado'); } 1`), /figma\.propuesta\(1/);
    await f.chat(`figma.propuesta(1, 'A')`);
    assert.equal(await f.chat(`figma.root.name`), 'Archivo');
  });

  test('cada propuesta parte del original y se puede volver a una anterior', async () => {
    const f = await on();
    await f.chat(`figma.propuesta(1, 'Idea 1')`);
    await f.chat(texto(f, 'T1'));
    await f.chat(`figma.propuesta(2, 'Idea 2')`);
    assert.equal(await f.chat(`(await figma.getNodeByIdAsync('${f.titulo.id}')).characters`), 'Hola');
    await f.chat(`(await figma.getNodeByIdAsync('${f.original.id}')).paddingTop = 9; 1`);
    assert.match(await f.chat(`figma.propuesta(1)`), /Sigues sobre lo que ya hiciste/);
    assert.equal(await f.chat(`(await figma.getNodeByIdAsync('${f.titulo.id}')).characters`), 'T1');
    assert.deepEqual(f.copies().map((c) => [c.n, c.idea, c.de]), [[1, 'Idea 1', f.original.id], [2, 'Idea 2', f.original.id]]);
    assert.deepEqual(f.page.children.map((n) => n.name), ['Login', 'Chip', 'Login · propuesta 1', 'Login · propuesta 2']);
    assert.equal(f.titulo.characters, 'Hola');
    assert.equal(await f.chat(`figma.currentPage.children.length`), 2);
  });

  test('elegir una quita las demás, apaga la opción y los IDs del chat siguen valiendo', async () => {
    const f = await on();
    await tres(f);
    await f.order('chat_aplicar', { id: f.copies()[1].id });
    assert.deepEqual(f.page.children.map((n) => n.name), ['Login', 'Chip']);
    assert.equal(f.original.children[0].characters, 'T2');
    assert.ok(f.messages.some((m) => m.type === 'chat-elegida'));
    // Ya no pide tres: un cambio pequeño va a una sola copia.
    await f.chat(texto(f, 'Retoque'));
    assert.equal(f.original.children[0].characters, 'T2');
    assert.deepEqual(f.copies().map((c) => [c.n, c.idea]), [[1, '']]);
    assert.equal(f.page.children.at(-1).children[0].characters, 'Retoque');
    await assert.rejects(f.chat(`figma.propuesta(2, 'x')`), /no tiene encendido/);
  });

  test('descartar todas deja el original y vuelve a pedir la propuesta', async () => {
    const f = await on(2);
    await f.chat(`figma.propuesta(1, 'A')`); await f.chat(texto(f, 'a'));
    await f.chat(`figma.propuesta(2, 'B')`); await f.chat(texto(f, 'b'));
    await f.order('chat_descartar', { id: f.copies()[0].id, todas: true });
    assert.equal(f.page.children.length, 2);
    await assert.rejects(f.chat(texto(f, 'c')), /quiere 2 diseños/);
  });

  test('como máximo tres pantallas, y una sola propuesta si es enorme', async () => {
    const f = await on();
    const ids = [f.titulo.id];
    for (let i = 0; i < 3; i++) { const p = new f.Node('FRAME', { name: 'P' + i }); const t = new f.Node('TEXT', { characters: 'a' }); p.add(t); f.page.add(p); ids.push(t.id); }
    await f.chat(`figma.propuesta(1, 'A')`);
    for (const id of ids.slice(0, 3)) await f.chat(`(await figma.getNodeByIdAsync('${id}')).characters = 'z'; 1`);
    await assert.rejects(f.chat(`(await figma.getNodeByIdAsync('${ids[3]}')).characters = 'z'; 1`), /es el máximo a la vez/);
    assert.equal(f.copies().length, 3);

    const g = await on();
    for (let i = 0; i < 1000; i++) g.original.add(new g.Node('RECTANGLE'));
    await g.chat(`figma.propuesta(1, 'A')`); await g.chat(texto(g, 'a'));
    await g.chat(`figma.propuesta(2, 'B')`);
    await assert.rejects(g.chat(texto(g, 'b')), /solo se hace la propuesta 1/);
    assert.equal(g.copies().length, 1);
  });

  test('pantallas nuevas: se elige una propuesta entera y las otras se van', async () => {
    const f = await on(2);
    const crear = (nombre) => `const a = figma.createFrame(); a.name = '${nombre}'; a.appendChild(figma.createText()); 1`;
    await f.chat(`figma.propuesta(1, 'A')`); await f.chat(crear('Inicio')); await f.chat(crear('Detalle'));
    await f.chat(`figma.propuesta(2, 'B')`); await f.chat(crear('Inicio'));
    assert.deepEqual(f.copies().map((c) => [c.nombre, c.n, c.de]), [['Inicio', 1, 'nuevo'], ['Detalle', 1, 'nuevo'], ['Inicio', 2, 'nuevo']]);
    // Las tres se crearon en el mismo sitio: quedan sin taparse.
    const xs = f.page.children.filter((n) => / propuesta /.test(n.name)).map((n) => n.x);
    assert.equal(new Set(xs).size, 3);
    // Una pieza suelta que luego entra en una pantalla deja de contar como pantalla.
    await f.chat(`const p = figma.createFrame(); p.name = 'Pieza'; 1`);
    assert.equal(f.copies().length, 4);
    await f.chat(`const c = figma.currentPage.children; c.filter((n) => n.name === 'Inicio').at(-1).appendChild(c.find((n) => n.name === 'Pieza')); 1`);
    await f.chat(`1`);
    assert.equal(f.copies().length, 3);
    await f.order('chat_aplicar', { id: f.copies()[0].id });
    assert.deepEqual(f.page.children.map((n) => n.name), ['Login', 'Chip', 'Inicio', 'Detalle']);
  });

  test('una cuarta pantalla nueva en la misma propuesta no se queda', async () => {
    const f = await on();
    await f.chat(`figma.propuesta(1, 'A')`);
    await assert.rejects(f.chat(`for (const n of ['a', 'b', 'c', 'd']) figma.createFrame().name = n; 1`), /máximo 3 pantallas[\s\S]*«d»/);
    assert.equal(f.copies().length, 3);
    assert.equal(f.page.children.length, 5);
  });
});
