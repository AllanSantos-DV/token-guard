'use strict';
/**
 * daemon-corridas.test.cjs — subida do daemon sob concorrência e prazos do hook.
 *
 * Invariantes:
 *   · a marca de subida é criada de forma exclusiva: só um chamador ganha, marca que não grava não dá direito;
 *   · a marca vive numa pasta estável por versão nos dados do usuário e uma segunda subida não cria arquivo novo;
 *   · daemon vivo e lento não recebe um candidato por cima, nem quando não responde nem ao hello;
 *   · uma marca vencida renovada por outro processo no meio da disputa continua dele;
 *   · a recusa de cópia temporária não pega TEMP na raiz do disco nem na home;
 *   · o SID é comparado sem diferenciar caixa no Windows;
 *   · `sent` vale a partir do envio e só é desfeito por erro de escrita.
 */

require('./bootstrap.cjs');

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { createClient, claimSpawn, connectOnce } = require('../lib/daemon-client.cjs');
const { userEndpointRefusal, usesUserEndpoint, PACKAGE_VERSION } = require('../lib/daemon-proto.cjs');
const { dataHome } = require('../lib/statedir.cjs');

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

  const markDir = path.join(dataHome(), 'tmp', PACKAGE_VERSION);
  const listMarks = () => { try { return fs.readdirSync(markDir).sort(); } catch { return []; } };
  const before = listMarks();
  check('a marca fica na pasta da versão, nos dados do usuário', before.length === 1 && /^spawn-[0-9a-f]{12}$/.test(before[0]), `${markDir}: ${before}`);
  claimSpawn(ep, 0);
  claimSpawn(ep, 0);
  check('subir de novo reusa o mesmo arquivo: zero arquivos novos', listMarks().join() === before.join(), listMarks().join());

  const saved = { LOCALAPPDATA: process.env.LOCALAPPDATA, XDG_STATE_HOME: process.env.XDG_STATE_HOME };
  const blocker = path.join(os.homedir(), `arquivo-no-caminho-${process.pid}`);
  fs.writeFileSync(blocker, '');
  process.env.LOCALAPPDATA = blocker; process.env.XDG_STATE_HOME = blocker;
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

  let stillSlow = 0;
  const busy = createClient({
    spawnFn: () => { stillSlow += 1; },
    claimSpawnFn: () => true,
    sleepFn: () => Promise.resolve(),
    connectFn: async (method) => (method === 'hello' ? { ok: true, result: {} } : { ok: false }),
    bootTimeoutMs: 100,
    pollIntervalMs: 5,
  });
  await busy.tryDaemon('check', {});
  check('daemon vivo que segue lento não recebe candidato nas repetições', stillSlow === 0, `spawns=${stillSlow}`);

  let overBusy = 0;
  const mute = createClient({
    spawnFn: () => { overBusy += 1; },
    claimSpawnFn: () => true,
    sleepFn: () => Promise.resolve(),
    connectFn: async () => ({ ok: false }),
    bootTimeoutMs: 20,
    pollIntervalMs: 5,
  });
  await mute.tryDaemon('ping', {});
  check('daemon que aceita a conexão e não responde nem ao hello não recebe candidato', overBusy === 0, `spawns=${overBusy}`);

  const ep3 = `${ep}-disputa`;
  claimSpawn(ep3, 60000);
  const mark = path.join(markDir, listMarks().find((name) => !before.includes(name)));
  const old = new Date(Date.now() - 120000);
  fs.utimesSync(mark, old, old);
  const realStat = fs.statSync;
  let rival = true;
  fs.statSync = (p, ...rest) => {
    const stat = realStat(p, ...rest);
    if (rival && p === mark) { rival = false; fs.unlinkSync(mark); fs.writeFileSync(mark, 'rival'); }
    return stat;
  };
  let won;
  try { won = claimSpawn(ep3, 60000); } finally { fs.statSync = realStat; }
  check('a marca renovada por outro fica com ele e não sobra arquivo', won === false && fs.readFileSync(mark, 'utf8') === 'rival' && listMarks().length === before.length + 1,
    `won=${won} marcas=${listMarks()}`);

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
  const slowWrite = await connectOnce('check', { blob: 'x'.repeat(4 * 1024 * 1024) }, { endpoint: ep2, timeoutMs: 100 });
  check('pedido ainda escoando quando o prazo acaba conta como enviado', slowWrite.sent === true, JSON.stringify(slowWrite));
  open.forEach((c) => c.destroy());
  await new Promise((r) => silent.close(r));

  console.log(`\n  daemon-corridas: ${pass} passaram · ${fail} falharam`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
