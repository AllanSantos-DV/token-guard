'use strict';
/**
 * dupread-partida-fria.test.cjs — a releitura não se perde na partida fria do daemon.
 *
 * Invariantes:
 *   · sem daemon, o pós-hook devolve o resultado intacto na hora (nunca bloqueia) e deixa o daemon subir;
 *   · a leitura registrada pelo caminho local vale para o daemon assim que ele está de pé (o estado é o mesmo arquivo);
 *   · daemon que recebeu o pedido e responde depois dos 200 ms de conectar não faz a chamada que muda estado perder a
 *     resposta; a chamada de decisão continua com o prazo curto e deixa o daemon lento em paz (sem subir outro).
 */

require('./bootstrap.cjs');

const { spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { createClient, connectOnce } = require('../lib/daemon-client.cjs');
const { defaultEndpoint } = require('../lib/daemon-proto.cjs');
const { encodeFrame, parseStream } = require('../lib/ipc-frame.cjs');

let pass = 0;
let fail = 0;
function check(label, ok, detail) {
  if (ok) { pass += 1; console.log(`  ok    ${label}`); }
  else { fail += 1; console.log(`  FALHA ${label}${detail ? `\n        ${detail}` : ''}`); }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-dup-fria-'));
const FILE = path.join(TMP, 'big.md');
const BODY = 'linha de conteudo estavel\n'.repeat(200);
const POST = path.join(__dirname, '..', 'adapters', 'post-hook.cjs');

function postRead(sessionId) {
  const payload = { cwd: TMP, session_id: sessionId, tool_name: 'Read', tool_input: { file_path: FILE }, tool_response: BODY };
  const t0 = Date.now();
  const res = spawnSync(process.execPath, [POST, '--hook-origin=token-guard'], { input: JSON.stringify(payload), encoding: 'utf8', timeout: 20000 });
  const out = (res.stdout || '').trim();
  let hso = null;
  try { hso = out ? JSON.parse(out).hookSpecificOutput || {} : null; } catch { hso = { __parseError: out }; }
  return { status: res.status, ms: Date.now() - t0, hso };
}
const isStub = (o) => Boolean(o && /\[dupRead\]/.test(`${o.additionalContext || ''}${typeof o.updatedToolOutput === 'string' ? o.updatedToolOutput : ''}`));

async function waitDaemon(endpoint, maxMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    const r = await connectOnce('hello', {}, { endpoint, timeoutMs: 300 });
    if (r.ok) return true;
    await new Promise((r2) => setTimeout(r2, 50));
  }
  return false;
}

function slowServer(replyAfterMs) {
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\tg-slow-${process.pid}` : path.join(TMP, 'slow.sock');
  const server = net.createServer((sock) => {
    const frames = parseStream(sock);
    frames.on('data', (msg) => {
      setTimeout(() => { try { sock.write(encodeFrame({ id: msg.id, result: { ok: true } })); } catch { /* cliente saiu */ } }, replyAfterMs);
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(endpoint, () => resolve({ server, endpoint })));
}

async function main() {
  console.log('\n  [partida fria · sem daemon]');
  const sid = `fria-${process.pid}`;
  const endpoint = defaultEndpoint();
  check('o daemon do teste ainda não existe', !(await connectOnce('hello', {}, { endpoint, timeoutMs: 300 })).ok);

  const first = postRead(sid);
  check('1ª leitura sem daemon: sai 0 e devolve o resultado intacto, sem bloqueio', first.status === 0 && !isStub(first.hso), JSON.stringify(first));
  check('o daemon sobe destacado a partir do hook', await waitDaemon(endpoint, 20000));

  const second = postRead(sid);
  check('releitura depois que o daemon subiu: o registro do caminho local vale, vira stub', isStub(second.hso), JSON.stringify(second));

  console.log('\n  [daemon que responde depois do prazo de conectar]');
  const slow = await slowServer(700);
  const params = { name: 'Read', input: { file_path: FILE }, result: BODY, root: TMP, sessionId: 'lento' };

  const curta = await connectOnce('postprocess', params, { endpoint: slow.endpoint, timeoutMs: 200 });
  check('sem prazo de resposta próprio, a resposta de 700 ms é perdida e o envio fica marcado', curta.ok === false && curta.sent === true, JSON.stringify(curta));

  const longa = await connectOnce('postprocess', params, { endpoint: slow.endpoint, timeoutMs: 200, replyTimeoutMs: 2000 });
  check('com replyTimeoutMs, a mesma resposta chega', longa.ok === true, JSON.stringify(longa));

  let spawned = 0;
  const client = createClient({ spawnFn: () => { spawned += 1; }, claimSpawnFn: () => true });
  const mudaEstado = await client.tryDaemon('postprocess', params, { endpoint: slow.endpoint, atMostOnce: true, bootInBackground: true });
  check('chamada que muda estado espera a resposta do daemon lento (não perde o stub)', mudaEstado.ok === true, JSON.stringify(mudaEstado));

  const t0 = Date.now();
  const decisao = await client.tryDaemon('check', { root: TMP, payload: { tool_name: 'Glob', tool_input: { pattern: '**' }, cwd: TMP }, target: 'claude' }, { endpoint: slow.endpoint, bootInBackground: true });
  const gasto = Date.now() - t0;
  check('chamada de decisão mantém o prazo curto: devolve a mão ao hook em vez de esperar o daemon lento', decisao.ok === false && gasto < 500, `${gasto} ms ${JSON.stringify(decisao)}`);
  check('daemon lento é deixado em paz: nenhum candidato sobe por cima dele', spawned === 0, `spawns ${spawned}`);

  await new Promise((r) => slow.server.close(r));
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* resto de tmp */ }
  console.log(`\n  dupread-partida-fria: ${pass} passaram · ${fail} falharam`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
