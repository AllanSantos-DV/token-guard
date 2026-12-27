#!/usr/bin/env node
'use strict';
/**
 * tray-vida.test.cjs — a vida do ícone da bandeja com daemons e PowerShell reais (só Windows).
 *
 * Garantias:
 *   · depois da troca do daemon há exatamente um ícone, e é um processo novo (código novo);
 *   · o ícone continua vivo quando o daemon sai (é o que mostra "daemon fora");
 *   · `close()` (o que o uninstall chama) encerra o ícone.
 * SID e HOME próprios, ícone não exibido (TOKEN_GUARD_TRAY=hidden): nunca toca o ícone nem o daemon do usuário.
 */

require('./bootstrap.cjs');

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const DH = require('../adapters/daemon-http.cjs');
const DC = require('../lib/daemon-client.cjs');
const TRAY = require('../lib/tray.cjs');

if (process.platform !== 'win32') {
  console.log('\n  tray-vida: bandeja só existe no Windows; 0 passaram · 0 falharam');
  process.exit(0);
}

process.env.TOKEN_GUARD_TRAY = 'hidden';
process.env.TOKEN_GUARD_DAEMON_IDLE_MS = '120000';

const DAEMON = path.join(__dirname, '..', 'adapters', 'daemon-server.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MARK = `${TRAY.mutexName()} `.replace('Local\\', '');

let pass = 0;
let fail = 0;
function check(label, ok, detail) {
  if (ok) { pass += 1; console.log(`  ok    ${label}`); }
  else { fail += 1; console.log(`  FALHA ${label}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 600)}` : ''}`); }
}

/** PIDs dos PowerShell que rodam o ícone deste teste (o intermediário que solta o filho não conta). */
function trays() {
  const cmd = `Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.ProcessId -ne $PID -and ($_.CommandLine -replace '"', '') -like '*-MutexName *${MARK.trim()}*' -and $_.CommandLine -notlike '*-Detach*' } | ForEach-Object { $_.ProcessId }`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  if (r.status !== 0) throw new Error(`consulta de processos falhou: ${r.error ? r.error.message : r.stderr}`);
  return String(r.stdout).split(/\s+/).filter(Boolean).map(Number);
}

async function until(read, pred, ms) {
  const end = Date.now() + ms;
  let value = read();
  while (!pred(value) && Date.now() < end) { await sleep(500); value = read(); }
  return value;
}

async function daemonUp(notPid) {
  const token = DH.readToken();
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    const ep = DH.readEndpoint();
    const health = ep && token && ep.pid !== notPid && await DH.probeHealth(ep.port, token, 500);
    if (health) return ep.pid;
    await sleep(200);
  }
  return null;
}

(async () => {
  try {
    fs.mkdirSync(path.dirname(DH.httpTokenPath()), { recursive: true });
    fs.writeFileSync(DH.httpTokenPath(), 'tok-tray-vida\n');
    spawn(process.execPath, [DAEMON], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env }).unref();
    const first = await daemonUp();
    check('o daemon isolado subiu', Boolean(first));
    const before = await until(trays, (l) => l.length === 1, 30000);
    check('o daemon sobe um ícone', before.length === 1, before);
    await sleep(4000);

    const swap = await DC.swapDaemon({ expectedVersion: require('../package.json').version, daemonServerPath: DAEMON });
    const second = await daemonUp(first);
    check('a troca subiu outro daemon', Boolean(second) && second !== first, { swap, first, second });
    const after = await until(trays, (l) => l.length === 1 && l[0] !== before[0], 45000);
    check('depois da troca há exatamente um ícone', after.length === 1, after);
    check('o ícone depois da troca é um processo novo', after.length === 1 && after[0] !== before[0], { before, after });
    await sleep(3000);
    check('o ícone continua vivo depois que o daemon antigo saiu', trays().length === 1);

    await DC.shutdownDaemon();
    await sleep(4000);
    check('o ícone continua vivo sem daemon', trays().length === 1);

    const closed = TRAY.close();
    check('close() só confirma com o ícone já fora', closed.ok && trays().length === 0, closed);
  } catch (err) {
    check('o teste rodou até o fim', false, err.stack);
  } finally {
    await DC.shutdownDaemon().catch(() => {});
    for (const pid of trays()) { try { process.kill(pid); } catch { /* já saiu */ } }
    console.log(`\n  tray-vida: ${pass} passaram · ${fail} falharam`);
    process.exit(fail ? 1 : 0);
  }
})();
