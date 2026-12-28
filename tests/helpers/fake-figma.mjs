// Un Figma mínimo para probar figma-plugin/code.js: árbol de nodos, copias, variables y deshacer.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

export function fakeFigma() {
  let seq = 0;
  const nodes = new Map();
  const mixed = Symbol('mixed');
  const stored = {};
  const handlers = {};
  const messages = [];
  const undone = [];
  const shared = new Map();

  class Node {
    constructor(type, props = {}) {
      Object.assign(this, { id: `1:${++seq}`, type, name: type, parent: null, removed: false, visible: true, opacity: 1, x: 0, y: 0, width: 100, height: 100, boundVars: {}, reactions: [], data: {} });
      if (['FRAME', 'COMPONENT', 'INSTANCE', 'PAGE', 'GROUP', 'COMPONENT_SET', 'SECTION'].includes(type)) this.children = [];
      if (['FRAME', 'COMPONENT', 'INSTANCE'].includes(type)) {
        Object.assign(this, { layoutMode: 'NONE', itemSpacing: 0, paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0, primaryAxisAlignItems: 'MIN', counterAxisAlignItems: 'MIN' });
      }
      if (type !== 'PAGE' && type !== 'GROUP') Object.assign(this, { fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }], strokes: [], strokeWeight: 1, cornerRadius: 0, layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' });
      if (type === 'TEXT') Object.assign(this, { characters: '', fontName: { family: 'Inter', style: 'Regular' }, fontSize: 12, textAutoResize: 'WIDTH_AND_HEIGHT' });
      Object.assign(this, props);
      nodes.set(this.id, this);
    }
    add(...kids) { for (const k of kids) this.insertChild(this.children.length, k); return this; }
    appendChild(k) { this.insertChild(this.children.length, k); }
    insertChild(i, k) {
      if (k.parent) k.parent.children.splice(k.parent.children.indexOf(k), 1);
      this.children.splice(i, 0, k);
      k.parent = this;
    }
    remove() {
      for (const k of [...(this.children || [])]) k.remove();
      if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
      this.parent = null;
      this.removed = true;
      nodes.delete(this.id);
    }
    clone() {
      const { id, parent, children, ...rest } = this;
      const c = new Node(this.type, structuredClone(rest));
      if (children) c.children = [];
      page.appendChild(c);
      for (const k of children || []) c.appendChild(k.clone());
      return c;
    }
    findAll(f) { return (this.children || []).flatMap((c) => [...(f(c) ? [c] : []), ...c.findAll(f)]); }
    findAllWithCriteria({ types }) { return this.findAll((n) => types.includes(n.type)); }
    resize(w, h) { this.width = w; this.height = h; }
    getRangeAllFontNames() { return [this.fontName]; }
    setBoundVariable(p, v) { this.boundVars[p] = v.id; this[p] = Object.values(v.valuesByMode)[0]; }
    async setTextStyleIdAsync(id) { this.textStyleId = id; }
    createInstance() { const i = new Node('INSTANCE', { name: this.name, mainId: this.id, componentProperties: structuredClone(this.instanceProps || {}) }); page.appendChild(i); for (const k of this.children) i.appendChild(k.clone()); return i; }
    async getMainComponentAsync() { return nodes.get(this.mainId) || null; }
    async getPublishStatusAsync() { return this.published ? 'CURRENT' : 'UNPUBLISHED'; }
    async loadAsync() { this.loaded = true; }
    setProperties(p) { for (const [k, v] of Object.entries(p)) this.componentProperties[k].value = v; }
    async exportAsync() { return new Uint8Array([1, 2, 3]); }
    getPluginData(k) { return this.data[k] || ''; }
    setPluginData(k, v) { this.data[k] = v; }
    async setReactionsAsync(r) { this.reactions = r; }
    on(e, f) { handlers[e] = f; }
    off() {}
  }

  const page = new Node('PAGE', { name: 'Página', selection: [] });
  const variables = [
    { id: 'v1', name: 'color/primario', resolvedType: 'COLOR', valuesByMode: { a: { r: 0, g: 0, b: 1 } } },
    { id: 'v2', name: 'espacio/md', resolvedType: 'FLOAT', valuesByMode: { a: 16 } },
  ];
  const make = (type) => () => { const n = new Node(type); page.appendChild(n); return n; };
  const figma = {
    mixed, currentPage: page, root: { name: 'Archivo', children: [page] }, fonts: [],
    showUI() {}, notify() {}, on(e, f) { handlers[e] = f; },
    ui: { postMessage: (m) => messages.push(m), resize() {} },
    viewport: { center: { x: 0, y: 0 }, scrollAndZoomIntoView() {} },
    clientStorage: { getAsync: async (k) => stored[k], setAsync: async (k, v) => { stored[k] = v; }, deleteAsync: async (k) => { delete stored[k]; } },
    variables: {
      getLocalVariablesAsync: async () => variables,
      getVariableByIdAsync: async (id) => shared.get(id) || null,
      getLocalVariableCollectionsAsync: async () => [],
      setBoundVariableForPaint: (p, f, v) => ({ ...p, color: Object.values(v.valuesByMode)[0], boundVariables: { color: { id: v.id } } }),
    },
    getLocalTextStylesAsync: async () => [{ id: 's1', name: 'Titulo', fontName: { family: 'Inter', style: 'Bold' }, fontSize: 24 }],
    loadFontAsync: async (f) => { figma.fonts.push(`${f.family} ${f.style}`); if (f.style === 'SemiBold') throw new Error('no'); },
    // Lo publicado por una librería: clave -> componente que se trae al archivo.
    importComponentByKeyAsync: async (k) => { if (!shared.has(k)) throw new Error('not found'); return shared.get(k); },
    importComponentSetByKeyAsync: async (k) => { if (!shared.has(k)) throw new Error('not found'); return shared.get(k); },
    getNodeByIdAsync: async (id) => nodes.get(id) || null,
    createFrame: make('FRAME'), createText: make('TEXT'), createRectangle: make('RECTANGLE'), createEllipse: make('ELLIPSE'),
    createNodeFromSvg: () => { const f = make('FRAME')(); f.resize(24, 24); f.add(new Node('VECTOR')); return f; },
    base64Encode: () => 'AQID',
    commitUndo: () => undone.push('commit'), triggerUndo: () => undone.push('undo'),
  };
  const ctx = vm.createContext({ figma, __html__: '', console, setTimeout, clearTimeout, structuredClone });
  vm.runInContext(readFileSync(new URL('../../figma-plugin/code.js', import.meta.url), 'utf8'), ctx);
  let id = 0;
  let last; // la última propuesta abierta, salvo que se indique otra
  // Igual que la interfaz: una orden, y su resultado o su error.
  const order = async (orden, d) => {
    const datos = { p: last, ...d };
    await figma.ui.onmessage({ type: 'ia', id: ++id, orden, datos });
    const r = messages.find((m) => m.type === 'ia-respuesta' && m.id === id);
    if (r.error) throw new Error(r.error);
    if (orden === 'empezar') last = r.datos.p;
    return structuredClone(r.datos);
  };
  // Un comando del chat conectado, como lo manda figma-cli.
  const chat = async (code) => {
    await figma.ui.onmessage({ type: 'eval', id: ++id, code });
    const r = messages.find((m) => m.type === 'result' && m.id === id);
    if (r.error) throw new Error(r.error);
    return structuredClone(r.result);
  };
  const copies = () => structuredClone(messages.filter((m) => m.type === 'chat-copias').at(-1)?.lista || []);
  return { shared, chat, copies, figma, page, Node, order, undone, stored, messages, close: () => handlers.close() };
}
