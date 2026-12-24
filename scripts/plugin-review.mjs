// El plugin de Figma lleva dentro la misma revisión que review.mjs (es un solo archivo y no puede
// importarla). Tras cambiar review.mjs:  node scripts/plugin-review.mjs   (una prueba avisa si falta)
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { reviewCode } from '../skills/figma-wireframe/scripts/review.mjs';

export const PLUGIN = fileURLToPath(new URL('../figma-plugin/code.js', import.meta.url));
export const BLOCK = /\/\/ <revision>[^]*?\/\/ <\/revision>/;

export function pluginReview() {
  const code = reviewCode([]).trim().replace('const IDS = [];\n', '');
  const at = code.lastIndexOf('JSON.stringify(');
  return `// <revision> Generado con scripts/plugin-review.mjs a partir de review.mjs: no editar aquí.\nasync function iaReview(IDS) {\n${code.slice(0, at)}return (${code.slice(at + 'JSON.stringify('.length)};\n}\n// </revision>`;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const text = readFileSync(PLUGIN, 'utf8');
  if (!BLOCK.test(text)) throw new Error('Faltan las marcas <revision> en figma-plugin/code.js');
  writeFileSync(PLUGIN, text.replace(BLOCK, () => pluginReview()));
}
