// wireframe.mjs y responsive.mjs: repetirlos no duplica ni pierde lo retocado a mano.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
// Carpeta de usuario y puerto falsos: la prueba no mira ni toca la conexión real.
const home = mkdtempSync(join(tmpdir(), 'fs-guard-'));
after(() => rmSync(home, { recursive: true, force: true }));
const env = { ...process.env, HOME: home, USERPROFILE: home, FIGMA_DAEMON_PORT: '1', FIGMA_CLI: `"${process.execPath}" "${at('./helpers/fake-cli.mjs')}"` };

for (const [script, args, name] of [
  ['figma-wireframe/scripts/wireframe.mjs', [], 'Panel · Wireframe (gris)'],
  ['figma-build-ui/scripts/responsive.mjs', ['--widths', '390'], 'Panel · Móvil 390'],
]) {
  test(`${script.split('/').pop()}: repetirlo rehace la versión y guarda la retocada`, async () => {
    const { stdout } = await run(process.execPath, [at(`../skills/${script}`), '--id', '1:1', ...args], { env });
    const r = [JSON.parse(stdout)].flat()[0];
    assert.deepEqual(r.test.second, []);
    assert.deepEqual(r.test.afterSecond, ['Panel', name]);
    assert.deepEqual(r.backups.map((b) => b.name), [`${name} · anterior`]);
    assert.deepEqual(r.test.after.sort(), ['Panel', name, `${name} · anterior`].sort());
  });
}
