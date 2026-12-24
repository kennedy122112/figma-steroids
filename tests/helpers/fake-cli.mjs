// Hace de `figma-cli eval -f <archivo>` para los scripts que lo llaman directamente. Ejecuta el
// código dos veces seguidas y una tercera tras un retoque a mano, sobre un Figma simulado, y
// devuelve el último resultado más el estado de la página (en "test").
import { readFileSync } from 'node:fs';
import { createFigma, makeRunner, solid } from './figma-mock.mjs';

const code = readFileSync(process.argv[process.argv.indexOf('-f') + 1], 'utf8');
const { figma } = createFigma({
  pages: [{ name: 'p', children: [
    { id: '1:1', type: 'FRAME', name: 'Panel', x: 0, y: 0, width: 1440, height: 900, layoutMode: 'VERTICAL', fills: [solid('#0f172a')], children: [
      { type: 'TEXT', name: 'título', characters: 'Hola', fontName: { family: 'Inter', style: 'Bold' }, fontSize: 24, fills: [solid('#ffffff')] },
    ] },
  ] }],
});
const page = figma.root.children[0];
// Cada pasada es una ejecución distinta del script: lleva su propio identificador (runId).
let pass = 0;
const runner = makeRunner(figma);
const run = (c) => { pass++; return runner(c.replace(/(await fsSwap\(\w+, name, ")[^"]+/, `$1pasada-${pass}`)); };
const names = () => page.children.map((c) => c.name);
await run(code);
const second = JSON.parse(await run(code));
const afterSecond = names();
page.children.at(-1).children[0].characters = 'Retocado';
const third = JSON.parse(await run(code));
console.log(JSON.stringify({ ...third, test: { afterSecond, second: second.backups, after: names() } }));
