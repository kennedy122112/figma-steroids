// Reconexión con Figma: un daemon falso en un puerto libre y una carpeta de usuario temporal, para no
// tocar la conexión real de quien ejecuta las pruebas.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const SKILLS = at('../skills');
const CLI = new URL('../skills/figma-wireframe/scripts/cli.mjs', import.meta.url).href;

// knows: la clave que el daemon acepta antes de reiniciarse. up: si está en marcha antes de reiniciarse.
async function scenario({ file = 'vieja', knows = 'vieja', plugin = true, up = true, pid = true, fail = '', lose = '', times = 1 }) {
  const home = mkdtempSync(join(tmpdir(), 'fs-cli-'));
  mkdirSync(join(home, '.figma-ds-cli'));
  writeFileSync(join(home, '.figma-ds-cli', '.daemon-token'), file);
  if (pid) writeFileSync(join(home, '.figma-cli-daemon.pid'), '1');
  const log = join(home, 'calls.log');
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  const restarted = () => calls().includes('daemon restart');
  const server = createServer((req, res) => {
    if (!up && !restarted()) return req.socket.destroy();
    const ok = req.headers['x-daemon-token'] === (restarted() ? 'nueva' : knows);
    res.writeHead(ok ? 200 : 403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(ok ? { status: 'ok', plugin: plugin || restarted(), cdp: false } : { error: 'Unauthorized: Invalid or missing token' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  // Apagado de verdad: nadie escucha en el puerto hasta que se reinicia.
  let timer;
  if (!up) {
    await new Promise((r) => server.close(r));
    timer = setInterval(() => { if (restarted()) { clearInterval(timer); server.listen(port, '127.0.0.1'); } }, 30);
  }
  const code = `import(${JSON.stringify(CLI)}).then(({ figmaCli }) => { for (let i = 0; i < ${times}; i++) console.log(figmaCli('eval -f x.js').trim()); }).catch((e) => { console.log('FALLO ' + (e.stdout || '') + (e.stderr || '')); })`;
  try {
    const out = await new Promise((resolve, reject) => execFile(process.execPath, ['-e', code], {
      env: { ...process.env, HOME: home, USERPROFILE: home, FIGMA_DAEMON_PORT: String(port), FAKE_FAIL: fail, FAKE_LOSE: lose, FIGMA_CLI: `"${process.execPath}" "${at('./helpers/fake-daemon-cli.mjs')}"` },
    }, (e, stdout, stderr) => (e ? reject(e) : resolve({ stdout, stderr }))));
    return { ...out, calls: calls() };
  } finally {
    clearInterval(timer);
    server.closeAllConnections();
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
}
const EVAL = 'eval -f x.js';

// Cada escenario tiene su puerto y su carpeta: pueden ir a la vez.
describe('conexión con Figma', { concurrency: 4 }, () => {
test('con la conexión bien, no reinicia nada', async () => {
  const r = await scenario({ times: 2 });
  assert.deepEqual(r.calls, [EVAL, EVAL]);
  assert.equal(r.stderr, '');
});

test('si la clave no coincide, reinicia, espera al plugin y ejecuta el comando una sola vez', async () => {
  const r = await scenario({ file: 'otra' });
  assert.deepEqual(r.calls, ['daemon restart', EVAL]);
  assert.match(r.stdout, /"hecho":true/);
  assert.match(r.stderr, /Reconectado/);
});

test('si la clave cambia a mitad, reconecta y repite solo el comando que no llegó', async () => {
  const r = await scenario({ lose: '1', times: 2 });
  assert.deepEqual(r.calls, [EVAL, 'daemon restart', EVAL, EVAL]);
  assert.equal(r.stdout.match(/"hecho":true/g).length, 2);
});

test('si el daemon se apagó por inactividad, lo enciende antes del primer comando', async () => {
  const r = await scenario({ up: false });
  assert.deepEqual(r.calls, ['daemon restart', EVAL]);
  assert.match(r.stdout, /"hecho":true/);
});

test('si nunca se conectó, no arranca nada por su cuenta y dice qué hacer', async () => {
  const r = await scenario({ up: false, pid: false });
  assert.deepEqual(r.calls, [EVAL]);
  assert.match(r.stdout, /FALLO figma-cli no está en marcha/);
});

test('con el plugin cerrado no reinicia: pide abrirlo', async () => {
  const r = await scenario({ plugin: false });
  assert.deepEqual(r.calls, [EVAL]);
  assert.match(r.stdout, /FALLO El plugin no está abierto en Figma/);
});

test('un fallo con la conexión bien no se repite: el comando pudo ejecutarse', async () => {
  for (const fail of ['✗ Not connected to Figma', 'TypeError: x is not a function']) {
    const r = await scenario({ fail });
    assert.deepEqual(r.calls, [EVAL]);
    assert.ok(r.stdout.includes('FALLO ' + fail));
  }
});

test('la copia de cli.mjs es idéntica en todas las skills, y ningún script llama a figma-cli sin ella', () => {
  const first = readFileSync(join(SKILLS, 'figma-wireframe/scripts/cli.mjs'), 'utf8');
  for (const skill of readdirSync(SKILLS)) {
    const dir = join(SKILLS, skill, 'scripts');
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.mjs'))) {
      const text = readFileSync(join(dir, f), 'utf8');
      if (f === 'cli.mjs') assert.equal(text, first, skill);
      else assert.ok(!/execSync\(`\$\{cli/.test(text), `${skill}/${f}`);
      if (text.includes("from './cli.mjs'")) assert.ok(existsSync(join(dir, 'cli.mjs')), skill);
    }
  }
});
});
