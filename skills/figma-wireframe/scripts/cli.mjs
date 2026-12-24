// Llama a figma-cli y recupera la conexión si se perdió.
//
// figma-cli habla con Figma a través de un proceso local (el daemon, en el puerto 3456) protegido con
// una clave. Con la computadora muy cargada, figma-cli puede darlo por muerto y generar otra clave: el
// daemon sigue vivo con la antigua y desde ahí falla todo, con "Not connected to Figma". Aquí se
// detecta (el daemon contesta 403), se reinicia, se espera a que el plugin vuelva y se repite el
// comando. Es seguro: con un 403 el comando no llegó a ejecutarse. Cualquier otro fallo no se repite
// aquí, porque quizá sí se ejecutó.
//
// Hay una copia idéntica en cada skill que la usa (se instalan por separado).
import { execSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = Number(process.env.FIGMA_DAEMON_PORT) || 3456; // cambiarlo solo sirve para las pruebas
const LOST = /Not connected to Figma|Plugin not connected|fetch failed|Unauthorized/i;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Estado del daemon: 'ok', 'sin-plugin', 'clave' (no reconoce la clave), 'apagado' o 'ocupado'.
const PROBE = `
const { readFileSync } = require('fs'), { join } = require('path'), { homedir } = require('os');
let token = ''; try { token = readFileSync(join(homedir(), '.figma-ds-cli', '.daemon-token'), 'utf8').trim(); } catch {}
const say = (s) => { process.stdout.write(s); process.exit(0); };
const req = require('http').get({ host: '127.0.0.1', port: ${PORT}, path: '/health', headers: { 'X-Daemon-Token': token }, timeout: 8000 }, (res) => {
  let body = ''; res.on('data', (d) => { body += d; }); res.on('end', () => {
    if (res.statusCode === 403 && /Unauthorized/.test(body)) say('clave');
    try { const h = JSON.parse(body); say(h.plugin || h.cdp ? 'ok' : 'sin-plugin'); } catch { say('ocupado'); }
  });
});
req.on('timeout', () => say('ocupado'));
req.on('error', (e) => say(e.code === 'ECONNREFUSED' ? 'apagado' : 'ocupado'));`;
export function daemonState() {
  return spawnSync(process.execPath, ['-e', PROBE], { encoding: 'utf8', timeout: 12000, windowsHide: true }).stdout || 'ocupado';
}

// Espera a que el plugin se conecte solo (lo intenta cada pocas décimas de segundo).
function waitForPlugin(seconds) {
  let state = daemonState();
  for (const end = Date.now() + seconds * 1000; state !== 'ok' && Date.now() < end; state = daemonState()) sleep(400);
  return state;
}

function restart(cli) {
  // Desde una carpeta temporal: figma-cli puede dejar archivos donde se ejecuta.
  try { execSync(`${cli} daemon restart`, { cwd: tmpdir(), stdio: 'ignore', timeout: 40000 }); } catch { /* lo dice el estado */ }
  return waitForPlugin(15);
}

// true si la conexión estaba rota y se recuperó.
function recover(cli, state = daemonState()) {
  if (state === 'clave') { sleep(700); state = daemonState(); } // otro figma-cli puede estar arrancándolo
  if (state !== 'clave') return false;
  console.error('La conexión con Figma se perdió (la clave de figma-cli cambió). Reconectando…');
  state = restart(cli);
  console.error(state === 'ok' ? 'Reconectado: se sigue donde estaba.' : 'No se pudo reconectar solo.');
  return state === 'ok';
}

let checked = false;
// Como execSync(`figma-cli ${args}`): devuelve la salida o lanza un error con stdout y stderr.
export function figmaCli(args) {
  const cli = process.env.FIGMA_CLI || 'figma-cli';
  // Antes del primer comando: si el daemon se apagó por inactividad, encenderlo y esperar al plugin.
  // (Solo si ya se había conectado alguna vez: entonces existe su archivo .pid.)
  if (!checked) {
    checked = true;
    const state = daemonState();
    if (state === 'apagado' && existsSync(join(homedir(), '.figma-cli-daemon.pid'))) restart(cli);
    else recover(cli, state);
  }
  const run = () => execSync(`${cli} ${args}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
  try {
    return run();
  } catch (e) {
    if (!LOST.test(`${e.stdout || ''}${e.stderr || ''}`)) throw e;
    if (recover(cli)) return run();
    const why = { 'sin-plugin': 'El plugin no está abierto en Figma. Ábrelo en Plugins → Development → figma-steroids (o FigCli) y déjalo abierto.', apagado: 'figma-cli no está en marcha. Conéctalo con la skill figma-connect.', clave: 'La clave de figma-cli no coincide. Prueba: figma-cli daemon restart' }[daemonState()];
    if (why) { e.stdout = `${why}\n${e.stdout || ''}`; e.message = `${why}\n${e.message}`; }
    throw e;
  }
}
