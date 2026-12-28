#!/usr/bin/env node
'use strict';
/**
 * hook-sem-espera.test.cjs — o hook é um processo frio com prazo fixo do harness; sob CPU cheia ele não pode
 * perder a função esperando o daemon nem pagando carga que a decisão não usa.
 *
 * Invariantes:
 *   · nenhum hook carrega o servidor do daemon (tela, bandeja, http) só para ler constantes;
 *   · daemon lento (conectou, não respondeu) não é daemon fora do ar: o hook decide local na hora, sem subir candidato;
 *   · daemon fora do ar: o hook decide local na hora e o daemon sobe destacado, uma vez só entre sessões simultâneas;
 *   · a resposta do hook é a mesma com o daemon de pé, lento e ausente.
 */

require('./bootstrap.cjs');

const { spawnSync, spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { createClient, connectOnce, shutdownDaemon } = require('../lib/daemon-client.cjs');
const { defaultEndpoint } = require('../lib/daemon-proto.cjs');

const ROOT = path.join(__dirname, '..');
let pass = 0;
let fail = 0;
function check(label, ok, detail) {
  if (ok) { pass += 1; return; }
  fail += 1;
  console.log(`  FALHA ${label}${detail !== undefined ? `\n        ${JSON.stringify(detail).slice(0, 300)}` : ''}`);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-sem-espera-'));
const preload = path.join(work, 'preload.cjs');
fs.writeFileSync(preload, `process.on('exit', () => { process.stderr.write('\\nMODS ' + Object.keys(require.cache).map((f) => f.replace(/\\\\/g, '/')).join('|') + '\\n'); });`);

function runHook(script, payload, env, extra) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [...(extra || []), path.join(ROOT, 'adapters', script), '--hook-origin=token-guard'], {
    input: JSON.stringify(payload), encoding: 'utf8', env, cwd: ROOT, timeout: 30000, windowsHide: true,
  });
  return { ...r, ms: Date.now() - t0 };
}

const sidEnv = (sid) => ({ ...process.env, TOKEN_GUARD_SID: sid, TOKEN_GUARD_UPDATE_CHECK: 'off', TOKEN_GUARD_DAEMON_IDLE_MS: '4000' });

async function main() {
  console.log('\n  [partida fria: nenhum hook carrega o servidor do daemon]');
  const SERVER_ONLY = ['adapters/daemon-server.cjs', 'adapters/daemon-ui.cjs', 'lib/tray.cjs'];
  const bareEnv = sidEnv(`tg-frio-${process.pid}`);
  for (const h of ['hook-cmd.cjs', 'post-hook.cjs', 'prompt-hook.cjs', 'session-start.cjs', 'subagent-start.cjs']) {
    const r = runHook(h, { cwd: work, session_id: 'frio' }, { ...bareEnv, TOKEN_GUARD: 'off' }, ['-r', preload]);
    const mods = ((r.stderr.match(/MODS (.*)/) || [])[1] || '').split('|');
    const loaded = SERVER_ONLY.filter((m) => mods.some((x) => x.endsWith(m)));
    check(`${h}: não carrega ${SERVER_ONLY.join(', ')}`, mods.length > 3 && loaded.length === 0, loaded);
  }

  console.log('\n  [cliente: lento não é fora do ar]');
  const never = () => { throw new Error('não podia esperar'); };
  let spawned = 0;
  let calls = 0;
  const slow = createClient({
    connectFn: async () => { calls += 1; return { ok: false, sent: true }; },
    spawnFn: () => { spawned += 1; }, claimSpawnFn: () => true, sleepFn: never,
  });
  const rs = await slow.tryDaemon('check', {}, { bootInBackground: true });
  check('daemon lento: devolve na hora, sem esperar', rs.ok === false && rs.sent === true, rs);
  check('daemon lento: não sobe candidato nem repete o pedido', spawned === 0 && calls === 1, { spawned, calls });

  console.log('\n  [cliente: fora do ar sobe destacado e responde local]');
  spawned = 0; calls = 0;
  const down = createClient({
    connectFn: async () => { calls += 1; return { ok: false, down: true }; },
    spawnFn: () => { spawned += 1; }, claimSpawnFn: () => true, sleepFn: never, nowFn: never,
  });
  const rd = await down.tryDaemon('check', {}, { bootInBackground: true });
  check('daemon fora: devolve na hora, sem esperar o boot', rd.ok === false, rd);
  check('daemon fora: sobe um candidato, sem polling', spawned === 1 && calls === 1, { spawned, calls });

  spawned = 0;
  const taken = createClient({
    connectFn: async () => ({ ok: false, down: true }),
    spawnFn: () => { spawned += 1; }, claimSpawnFn: () => false, sleepFn: never,
  });
  await taken.tryDaemon('check', {}, { bootInBackground: true });
  check('subida já reivindicada por outra sessão: não sobe de novo', spawned === 0, spawned);

  const refused = await connectOnce('hello', {}, { endpoint: defaultEndpoint().replace(/token-guard-.*/, `token-guard-ninguem-${process.pid}`), timeoutMs: 500 });
  check('connectOnce marca endpoint sem ninguém como fora do ar', refused.ok === false && refused.down === true, refused);

  console.log('\n  [mesma resposta com o daemon ausente, lento e de pé]');
  const denyPre = { hook_event_name: 'PreToolUse', session_id: 'par-1', cwd: work, tool_name: 'Glob', tool_input: { pattern: '**' } };
  const bigText = 'linha de saída\n'.repeat(4000);
  const post = { hook_event_name: 'PostToolUse', session_id: 'par-1', cwd: work, tool_name: 'Bash', tool_input: { command: 'cat x' }, tool_response: { stdout: bigText } };
  const norm = (s) => s.replace(/[A-Za-z]:[\\/][^"\s]*/g, '<p>').replace(/\d{6,}/g, '<n>');

  const sidAbs = `tg-ausente-${process.pid}`;
  // A ociosidade precisa sobreviver aos hooks que rodam antes de o teste procurar o daemon.
  const envAbs = { ...sidEnv(sidAbs), TOKEN_GUARD_DAEMON_IDLE_MS: '120000' };
  const aus = runHook('hook-cmd.cjs', denyPre, envAbs);
  const ausPost = runHook('post-hook.cjs', post, envAbs);
  check('ausente: hook-cmd nega local', /"permissionDecision":"deny"/.test(aus.stdout), aus.stdout);
  check('ausente: pós-hook corta o resultado grande', ausPost.stdout.length > 0, ausPost.stdout);
  check('ausente: responde sem esperar o boot do daemon', aus.ms < 4000 && ausPost.ms < 4000, [aus.ms, ausPost.ms]);

  const sidSlow = `tg-lento-${process.pid}`;
  const pipe = defaultEndpoint().replace(/token-guard-.*/, `token-guard-${sidSlow}`);
  const stub = net.createServer((s) => { s.on('data', () => {}); s.on('error', () => {}); });
  await new Promise((res, rej) => { stub.once('error', rej); stub.listen(pipe, res); });
  const envSlow = sidEnv(sidSlow);
  const lento = runHook('hook-cmd.cjs', denyPre, envSlow);
  const lentoPost = runHook('post-hook.cjs', post, envSlow);
  check('lento: hook-cmd nega local, igual ao ausente', norm(lento.stdout) === norm(aus.stdout), [lento.stdout, aus.stdout]);
  check('lento: pós-hook corta o resultado grande, igual ao ausente', norm(lentoPost.stdout) === norm(ausPost.stdout), [lentoPost.stdout, ausPost.stdout]);
  check('lento: responde dentro do orçamento do hook (sem espera de boot)', lento.ms < 6000 && lentoPost.ms < 6000, [lento.ms, lentoPost.ms]);
  await new Promise((res) => stub.close(res));

  let up = false;
  for (let i = 0; i < 200 && !up; i++) {
    up = (await connectOnce('hello', {}, { endpoint: defaultEndpoint().replace(/token-guard-.*/, `token-guard-${sidAbs}`), timeoutMs: 300 })).ok;
    if (!up) await new Promise((res) => setTimeout(res, 150));
  }
  check('o daemon destacado subiu sozinho depois do hook', up);
  if (up) {
    const de = runHook('hook-cmd.cjs', denyPre, envAbs);
    const dePost = runHook('post-hook.cjs', post, envAbs);
    check('de pé: hook-cmd nega, igual ao ausente', norm(de.stdout) === norm(aus.stdout), [de.stdout, aus.stdout]);
    check('de pé: pós-hook corta, igual ao ausente', norm(dePost.stdout) === norm(ausPost.stdout), [dePost.stdout, ausPost.stdout]);
    await shutdownDaemon(defaultEndpoint().replace(/token-guard-.*/, `token-guard-${sidAbs}`));
  }

  console.log('\n  [início de sessão: o daemon que não responde não consome o prazo do hook]');
  const sidSs = `tg-sessao-${process.pid}`;
  const pipeSs = defaultEndpoint().replace(/token-guard-.*/, `token-guard-${sidSs}`);
  const stubSs = net.createServer((sock) => { sock.on('data', () => {}); sock.on('error', () => {}); });
  await new Promise((res, rej) => { stubSs.once('error', rej); stubSs.listen(pipeSs, res); });
  // A espera pelo daemon mudo dura quase o orçamento inteiro: a partida lenta garante que o prazo vence antes.
  const slowStart = path.join(work, 'partida-lenta.cjs');
  fs.writeFileSync(slowStart, 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);');
  const t0 = Date.now();
  const ss = await new Promise((resolve) => {
    const child = spawn(process.execPath, ['-r', slowStart, path.join(ROOT, 'adapters', 'session-start.cjs'), '--hook-origin=token-guard'], {
      env: sidEnv(sidSs), cwd: ROOT, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    const killer = setTimeout(() => { child.kill(); }, 14000);
    child.on('close', (code) => { clearTimeout(killer); resolve({ code, out }); });
    child.stdin.end(JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'ss-1', cwd: work }));
  });
  const ssMs = Date.now() - t0;
  check('sessão: sai 0 dentro do prazo de 15 s do hook', ss.code === 0 && ssMs < 13000, { code: ss.code, ssMs });
  check('sessão: diz ao usuário que o daemon ainda sobe e que o guard vale', /ainda estava subindo/.test(ss.out) && /guard de comando já vale/.test(ss.out), ss.out);
  await new Promise((res) => stubSs.close(res));

  try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* daemon de teste ainda segura a pasta */ }
  console.log(`  hook-sem-espera: ${pass} passaram · ${fail} falharam`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.log('  ERRO', e && e.stack || e); process.exit(1); });
