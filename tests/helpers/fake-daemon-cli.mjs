// Hace de figma-cli en las pruebas de reconexión: apunta cada llamada en calls.log y se comporta como
// el de verdad con la clave (en la carpeta de usuario de la prueba, nunca en la real).
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const home = homedir();
const args = process.argv.slice(2).join(' ');
appendFileSync(join(home, 'calls.log'), args + '\n');
const lost = () => { console.error('✗ fetch failed\n\n✗ Not connected to Figma'); process.exit(1); };
const tokenFile = join(home, '.figma-ds-cli', '.daemon-token');
if (args === 'daemon restart') {
  writeFileSync(tokenFile, 'nueva');
  process.exit(0);
}
// Como figma-cli cuando cree muerto al daemon: genera otra clave y falla.
if (process.env.FAKE_LOSE && readFileSync(tokenFile, 'utf8') === 'vieja') { writeFileSync(tokenFile, 'otra'); lost(); }
if (process.env.FAKE_FAIL) { console.error(process.env.FAKE_FAIL); process.exit(1); }
const res = await fetch(`http://127.0.0.1:${process.env.FIGMA_DAEMON_PORT}/health`, { headers: { 'X-Daemon-Token': readFileSync(tokenFile, 'utf8') } }).catch(lost);
if (res.status !== 200 || !(await res.json()).plugin) lost();
console.log('{"hecho":true}');
