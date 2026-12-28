'use strict';
/**
 * endpoint-real-protegido.test.cjs — uma cópia temporária do programa nunca abre o pipe do daemon real.
 *
 * Invariantes:
 *   · código rodando de pasta temporária com o endpoint do usuário é recusado em voz alta: o servidor sai com 2 e o
 *     hook avisa em stderr sem conectar nem subir daemon. Sem argumento, o endpoint é o do usuário quando não há SID
 *     ou o SID é o estável dele; por argumento, vale o nome do pipe, com qualquer SID;
 *   · com SID isolado a mesma cópia funciona;
 *   · código fora de pasta temporária (a instalação) nunca é recusado.
 */

require('./bootstrap.cjs');

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { userEndpointRefusal, usesUserEndpoint, defaultWindowsSid } = require('../lib/daemon-proto.cjs');
const { connectOnce } = require('../lib/daemon-client.cjs');

let pass = 0;
let fail = 0;
function check(label, ok, detail) {
  if (ok) { pass += 1; console.log(`  ok    ${label}`); }
  else { fail += 1; console.log(`  FALHA ${label}${detail ? `\n        ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const COPY = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-copia-'));
for (const d of ['lib', 'adapters']) fs.cpSync(path.join(ROOT, d), path.join(COPY, d), { recursive: true });
for (const f of ['package.json', 'config.default.json', 'contract.default.md']) {
  try { fs.copyFileSync(path.join(ROOT, f), path.join(COPY, f)); } catch { /* opcional */ }
}

// Os servidores da cópia veem um usuário inventado: se a recusa falhar, o que abre é um pipe de ninguém.
const FAKE_USER = `tg-ninguem-${process.pid}`;
const fakeUser = path.join(COPY, 'usuario-falso.cjs');
fs.writeFileSync(fakeUser, `require('os').userInfo = () => ({ username: ${JSON.stringify(FAKE_USER)} });\n`);
const user = process.platform === 'win32' ? defaultWindowsSid() : String(process.getuid ? process.getuid() : 0);
const serverUser = process.platform === 'win32' ? FAKE_USER : user;
const baseEnv = { ...process.env, TOKEN_GUARD_TRAY: 'off', TOKEN_GUARD_DAEMON_IDLE_MS: '4000', XDG_RUNTIME_DIR: COPY };
const envWithout = () => { const e = { ...baseEnv }; delete e.TOKEN_GUARD_SID; return e; };

console.log('\n  [a regra]');
check('pasta temporária + sem SID → recusa', Boolean(userEndpointRefusal({ codeDir: COPY, sid: '' })));
check('pasta temporária + SID estável do usuário → recusa', Boolean(userEndpointRefusal({ codeDir: COPY, sid: user, user, uid: user })));
check('pasta temporária + SID próprio → segue', userEndpointRefusal({ codeDir: COPY, sid: 'teste-isolado', user, uid: user }) === null);
check('fora de pasta temporária → nunca recusa, mesmo no endpoint do usuário', userEndpointRefusal({ codeDir: ROOT, tmpDir: path.join(os.tmpdir(), 'outra'), sid: '' }) === null);
check('o SID do usuário é reconhecido como o do usuário', usesUserEndpoint({ sid: user, user, uid: user }) && !usesUserEndpoint({ sid: 'x', user, uid: user }));
if (process.platform === 'win32') {
  check('o SID do usuário com ponto no fim é o do usuário', usesUserEndpoint({ sid: `${user}.`, user }));
  check('um SID que só termina no nome do usuário é outro pipe', !usesUserEndpoint({ sid: `teste\\${user}`, user }));
}

console.log('\n  [servidor da cópia]');
const runServer = (args, env) => spawnSync(process.execPath, ['-r', fakeUser, path.join(COPY, 'adapters', 'daemon-server.cjs'), ...args], { env, encoding: 'utf8', timeout: 20000, windowsHide: true });
const userEndpoint = process.platform === 'win32' ? `\\\\.\\pipe\\token-guard-${FAKE_USER}` : path.join(COPY, `token-guard-${user}.sock`);
const server = runServer([], envWithout());
check('sem SID: sai com 2', server.status === 2, `status ${server.status} ${server.stderr}`);
check('sem SID: diz por quê e como corrigir', /recusado/.test(server.stderr || '') && /TOKEN_GUARD_SID/.test(server.stderr || ''), server.stderr);

const sameUser = runServer([], { ...envWithout(), TOKEN_GUARD_SID: serverUser });
check('com o SID estável do usuário: também sai com 2', sameUser.status === 2, `status ${sameUser.status} ${sameUser.stderr}`);

const byArgument = runServer([userEndpoint], envWithout());
check('endpoint do usuário passado como argumento: também sai com 2', byArgument.status === 2 && /recusado/.test(byArgument.stderr || ''), `status ${byArgument.status} ${byArgument.stderr}`);

const otherSid = runServer([userEndpoint], { ...envWithout(), TOKEN_GUARD_SID: `outro-${process.pid}` });
check('argumento com o endpoint do usuário e outro SID no ambiente: também sai com 2', otherSid.status === 2, `status ${otherSid.status} ${otherSid.stderr}`);

if (process.platform === 'win32') {
  const upper = runServer([userEndpoint.toUpperCase()], envWithout());
  check('o mesmo pipe escrito em outra caixa: também sai com 2', upper.status === 2, `status ${upper.status} ${upper.stderr}`);
  for (const suffix of ['.', ' ', '\\.']) {
    const same = runServer([userEndpoint + suffix], envWithout());
    check(`o mesmo pipe com ${JSON.stringify(suffix)} no fim: também sai com 2`, same.status === 2, `status ${same.status} ${same.stderr}`);
  }
  const dotted = runServer([], { ...envWithout(), TOKEN_GUARD_SID: `${serverUser}.` });
  check('o SID do usuário com ponto no fim: também sai com 2', dotted.status === 2, `status ${dotted.status} ${dotted.stderr}`);
}

console.log('\n  [troca do daemon pela cópia]');
// Todas as dependências são falsas e o usuário é inventado: mesmo sem a recusa, nada real é tocado.
const swapScript = path.join(COPY, 'troca.cjs');
fs.writeFileSync(swapScript, `let calls = 0;
const no = () => { calls += 1; return null; };
const DC = require('./lib/daemon-client.cjs');
const endpoint = process.argv[2] || undefined;
const client = DC.createClient({ connectFn: async () => { calls += 1; return { ok: false }; }, spawnFn: no, claimSpawnFn: () => false });
const run = process.argv[3] === 'client' ? client.tryDaemon('ping', {}, { endpoint }) : DC.swapDaemon({
  ...(endpoint ? { endpoint } : {}),
  token: 'x', stopTimeoutMs: 1, bootTimeoutMs: 1, handoverTimeoutMs: 1, killWaitMs: 1,
  connectFn: async () => { calls += 1; return { ok: false }; },
  healthFn: async () => no(), readEndpointFn: no, readEndpointRecordFn: no,
  spawnFn: no, isAliveFn: () => false, killFn: no, sleepFn: async () => {},
});
run.then((r) => process.stdout.write(JSON.stringify({ ok: r.ok, error: r.error, calls })));`);
const runScript = (args, env) => {
  const r = spawnSync(process.execPath, ['-r', fakeUser, swapScript, ...args], { env, encoding: 'utf8', timeout: 20000, windowsHide: true });
  let out = {};
  try { out = JSON.parse(r.stdout); } catch { /* a asserção mostra a saída */ }
  return { ...out, said: `${out.error || ''}${r.stderr || ''}`, raw: `${r.stdout} ${r.stderr}` };
};
const refused = (r) => r.ok === false && r.calls === 0 && /recusado/.test(r.said);
const swapped = runScript([], envWithout());
check('sem SID: a troca é recusada sem falar com o daemon', refused(swapped), swapped.raw);
const otherEnv = { ...envWithout(), TOKEN_GUARD_SID: `outro-${process.pid}` };
const swappedByName = runScript([userEndpoint], otherEnv);
check('troca com o endpoint do usuário explícito: recusada sem falar com o daemon', refused(swappedByName), swappedByName.raw);
const calledByName = runScript([userEndpoint, 'client'], otherEnv);
check('cliente com o endpoint do usuário explícito: recusado sem falar com o daemon', refused(calledByName), calledByName.raw);

console.log('\n  [hook da cópia]');
const payload = { hook_event_name: 'PostToolUse', session_id: 's', cwd: COPY, tool_name: 'Bash', tool_input: { command: 'echo' }, tool_response: { stdout: 'x' } };
const hook = spawnSync(process.execPath, [path.join(COPY, 'adapters', 'post-hook.cjs'), '--hook-origin=token-guard'], { input: JSON.stringify(payload), env: envWithout(), encoding: 'utf8', timeout: 20000, windowsHide: true });
check('sem SID: o hook libera (fail-open) e avisa em voz alta', hook.status === 0 && /recusado/.test(hook.stderr || ''), `status ${hook.status} ${hook.stderr}`);

async function main() {
  console.log('\n  [cópia com SID isolado]');
  const sid = `copia-${process.pid}`;
  const iso = spawn(process.execPath, [path.join(COPY, 'adapters', 'daemon-server.cjs')], { env: { ...baseEnv, TOKEN_GUARD_SID: sid }, stdio: 'ignore', windowsHide: true });
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\token-guard-${sid}` : path.join(process.env.XDG_RUNTIME_DIR || '/tmp', `token-guard-${sid}.sock`);
  let up = false;
  for (let i = 0; i < 100 && !up; i++) {
    up = (await connectOnce('hello', {}, { endpoint, timeoutMs: 300 })).ok;
    if (!up) await new Promise((r) => setTimeout(r, 100));
  }
  check('com SID isolado o daemon da cópia sobe e responde', up);
  try { iso.kill(); } catch { /* já saiu */ }

  try { fs.rmSync(COPY, { recursive: true, force: true }); } catch { /* resto de tmp */ }
  console.log(`\n  endpoint-real-protegido: ${pass} passaram · ${fail} falharam`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
