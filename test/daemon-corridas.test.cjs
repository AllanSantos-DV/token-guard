'use strict';
/**
 * daemon-corridas.test.cjs — subida do daemon sob concorrência e prazos do hook.
 *
 * Invariantes:
 *   · a marca de subida é criada de forma exclusiva: só um chamador ganha, marca que não grava não dá direito;
 *   · daemon vivo e lento não recebe um candidato por cima;
 *   · a troca do daemon no início da sessão só começa se cabe no prazo do hook;
 *   · a recusa de cópia temporária não pega TEMP na raiz do disco nem na home;
 *   · o SID é comparado sem diferenciar caixa no Windows;
 *   · `sent` só vale depois que o socket aceitou o pedido;
 *   · o hook sai assim que entrega a saída, mesmo com um pedido pendente que prenderia o processo.
 */

require('./bootstrap.cjs');

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { createClient, claimSpawn, connectOnce } = require('../lib/daemon-client.cjs');
const { userEndpointRefusal, usesUserEndpoint } = require('../lib/daemon-proto.cjs');
const { runSwap } = require('../adapters/session-start.cjs');
const { spawnSync } = require('child_process');

let pass = 0;
let fail = 0;
function check(label, ok, detail) {
  if (ok) { pass += 1; console.log(`  ok    ${label}`); }
  else { fail += 1; console.log(`  FALHA ${label}${detail ? `\n        ${detail}` : ''}`); }
}

async function main() {
  const ep = `endpoint-corridas-${process.pid}-${Date.now()}`;
  check('primeiro chamador ganha a marca', claimSpawn(ep, 60000) === true);
  check('segundo chamador, dentro da janela, não sobe', claimSpawn(ep, 60000) === false);
  check('marca vencida é substituída por um só chamador', claimSpawn(ep, 0) === true && claimSpawn(ep, 60000) === false);

  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
  const missing = path.join(os.tmpdir(), `inexistente-${process.pid}`, 'x');
  process.env.TEMP = missing; process.env.TMP = missing; process.env.TMPDIR = missing;
  const unwritable = claimSpawn(`${ep}-sem-marca`, 60000);
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  check('marca que não grava não dá direito de subir', unwritable === false);

  let spawns = 0;
  let calls = 0;
  const slow = createClient({
    spawnFn: () => { spawns += 1; },
    claimSpawnFn: () => true,
    sleepFn: () => Promise.resolve(),
    connectFn: async (method) => {
      calls += 1;
      if (method === 'hello') return { ok: true, result: {} };
      return calls === 1 ? { ok: false } : { ok: true, result: { verdict: 'ok' } };
    },
    bootTimeoutMs: 100,
    pollIntervalMs: 5,
  });
  const res = await slow.tryDaemon('check', {});
  check('daemon vivo e lento: atendido sem subir candidato por cima', res.ok === true && spawns === 0, `spawns=${spawns} ok=${res.ok}`);

  let swaps = 0;
  const noTime = await runSwap(async () => { swaps += 1; return { ok: true }; }, () => false);
  check('sem prazo no hook a troca nem começa', noTime.ok === false && swaps === 0 && /próximo/.test(noTime.error), JSON.stringify(noTime));
  const withTime = await runSwap(async () => { swaps += 1; return { ok: true }; }, () => true);
  check('com prazo a troca roda', withTime.ok === true && swaps === 1);

  const codeInTmp = path.join(os.tmpdir(), 'tg-x', 'code');
  fs.mkdirSync(codeInTmp, { recursive: true });
  const driveRoot = path.parse(os.tmpdir()).root;
  check('TEMP na raiz do disco não torna tudo temporário', userEndpointRefusal({ codeDir: codeInTmp, tmpDir: driveRoot, sid: '' }) === null);
  check('TEMP igual à home não torna tudo temporário', userEndpointRefusal({ codeDir: codeInTmp, tmpDir: os.homedir(), sid: '' }) === null);
  check('cópia dentro de TEMP segue recusada', userEndpointRefusal({ codeDir: codeInTmp, tmpDir: os.tmpdir(), sid: '' }) !== null);
  try { fs.rmSync(path.join(os.tmpdir(), 'tg-x'), { recursive: true, force: true }); } catch { /* resto de tmp */ }

  if (process.platform === 'win32') {
    check('SID do usuário com outra caixa continua sendo o do usuário', usesUserEndpoint({ sid: 'ALLAN', user: 'allan' }) === true);
  }

  const ep2 = process.platform === 'win32' ? `\\\\.\\pipe\\tg-corridas-${process.pid}` : path.join(os.tmpdir(), `tg-corridas-${process.pid}.sock`);
  const open = [];
  const silent = net.createServer((c) => { open.push(c); });
  await new Promise((r) => silent.listen(ep2, r));
  const lost = await connectOnce('check', {}, { endpoint: ep2, timeoutMs: 500, replyTimeoutMs: 200 });
  check('pedido entregue sem resposta: sent verdadeiro', lost.ok === false && lost.sent === true, JSON.stringify(lost));
  const refused = await connectOnce('check', {}, { endpoint: `${ep2}-nada`, timeoutMs: 200 });
  check('sem daemon: sent não é marcado', refused.ok === false && !refused.sent && refused.down === true, JSON.stringify(refused));
  open.forEach((c) => c.destroy());
  await new Promise((r) => silent.close(r));

  const stuck = `const P = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'payload.cjs'))});
    setInterval(() => {}, 60000); process.stdout.write('saida'); P.finish();`;
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ['-e', stuck], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  check('hook com handle pendente sai logo após a saída, com a saída entregue', r.status === 0 && r.stdout === 'saida' && Date.now() - t0 < 10000, JSON.stringify({ s: r.status, o: r.stdout, ms: Date.now() - t0 }));

  console.log(`\n  daemon-corridas: ${pass} passaram · ${fail} falharam`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
