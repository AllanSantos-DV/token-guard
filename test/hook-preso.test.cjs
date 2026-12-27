'use strict';
/**
 * hook-preso.test.cjs — o hook é um processo frio com prazo do harness: nada pode prendê-lo nem fazê-lo decidir
 * sobre um payload que ainda não leu.
 *
 * Invariantes:
 *   · cada adapter de comando que fala com o daemon sai assim que entrega a saída, mesmo com um handle pendente;
 *   · saída maior que o buffer do pipe chega inteira;
 *   · processo sem CPU por mais que a espera do stdin ainda lê o payload;
 *   · o adapter do Cursor responde sem esperar o daemon subir;
 *   · a troca do daemon não segura o início da sessão e termina mesmo depois de o hook sair.
 */

require('./bootstrap.cjs');

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-preso-'));
const preload = path.join(work, 'handle-pendente.cjs');
fs.writeFileSync(preload, 'setInterval(() => {}, 60000);\n');

let pass = 0;
let fail = 0;
function check(label, ok, detail) {
  if (ok) { pass += 1; console.log(`  ok    ${label}`); }
  else { fail += 1; console.log(`  FALHA ${label}${detail ? `\n        ${detail}` : ''}`); }
}

function node(args, input, env) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, args, {
    input, encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, ...env },
  });
  return { status: r.status, out: r.stdout || '', ms: Date.now() - t0 };
}

const adapters = {
  'hook-cmd': { hook_event_name: 'PreToolUse', session_id: 's', cwd: work, tool_name: 'Bash', tool_input: { command: 'git status' } },
  'post-hook': { hook_event_name: 'PostToolUse', session_id: 's', cwd: work, tool_name: 'Bash', tool_input: { command: 'git status' }, tool_response: { stdout: 'ok' } },
  'prompt-hook': { hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: work, prompt: 'oi' },
  'cursor-hook': { hook_event_name: 'beforeShellExecution', command: 'git status', workspace_roots: [work] },
};

for (const [name, payload] of Object.entries(adapters)) {
  const r = node(['-r', preload, path.join(ROOT, 'adapters', `${name}.cjs`)], JSON.stringify(payload), { TOKEN_GUARD: 'off' });
  check(`${name} sai com um handle pendente`, r.status === 0 && r.ms < 10000, JSON.stringify({ status: r.status, ms: r.ms }));
  if (name === 'cursor-hook') check('cursor-hook entrega o veredito antes de sair', r.out === '{"permission":"allow"}', r.out);
}

const lib = (f) => JSON.stringify(path.join(ROOT, 'lib', f));
const big = 1 << 20;
const bigOut = node(['-e', `const P = require(${lib('payload.cjs')}); setInterval(() => {}, 60000);
  process.stdout.write('x'.repeat(${big})); P.finish();`]);
check('saída de 1 MiB chega inteira antes de o processo sair', bigOut.status === 0 && bigOut.out.length === big, JSON.stringify({ status: bigOut.status, len: bigOut.out.length }));

const starved = node(['-e', `const P = require(${lib('payload.cjs')});
  const read = P.readPayload();
  const end = Date.now() + 2500; while (Date.now() < end) {}
  read.then((v) => process.stdout.write(JSON.stringify(v)));`], '{"tool_name":"Bash"}');
check('processo sem CPU por 2,5 s ainda lê o payload', starved.out === '{"tool_name":"Bash"}', starved.out);

const noBoot = path.join(work, 'daemon-nunca-sobe.cjs');
fs.writeFileSync(noBoot, "require('child_process').spawn = () => ({ unref() {}, on() {} });\n");
const waiting = spawnSync(process.execPath, ['-r', noBoot, path.join(ROOT, 'adapters', 'cursor-hook.cjs')], {
  input: JSON.stringify(adapters['cursor-hook']), encoding: 'utf8', windowsHide: true, timeout: 30000,
  env: { ...process.env, TOKEN_GUARD: '', TOKEN_GUARD_SID: `tg-preso-${process.pid}` },
});
check('cursor-hook responde sem esperar o daemon subir', waiting.stdout === '{"permission":"allow"}' && !/desarmado/.test(waiting.stderr), JSON.stringify({ out: waiting.stdout, err: waiting.stderr.slice(0, 200) }));

const slowSwap = path.join(work, 'troca-lenta.cjs');
fs.writeFileSync(slowSwap, `const DC = require(${lib('daemon-client.cjs')});
DC.tryDaemon = async () => ({ ok: true, result: {}, handshake: { protocolVersion: require(${lib('daemon-proto.cjs')}).PROTOCOL_VERSION, packageVersion: '0.0.1' } });
DC.swapDaemon = () => new Promise((r) => setTimeout(() => r({ ok: true }), 20000));
`);
const sid = `tg-preso-troca-${process.pid}`;
const mute = path.join(work, 'daemon-mudo.cjs');
fs.writeFileSync(mute, `require(${lib('daemon-client.cjs')}).tryDaemon = () => new Promise((r) => setTimeout(() => r({ ok: false }), 20000));\n`);
const slowStart = (settings, stub = slowSwap) => {
  const home = fs.mkdtempSync(path.join(work, 'home-'));
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify(settings));
  return spawnSync(process.execPath, ['-r', stub, path.join(ROOT, 'adapters', 'session-start.cjs')], {
    input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd: work }), encoding: 'utf8', windowsHide: true, timeout: 40000,
    env: { ...process.env, HOME: home, USERPROFILE: home, TOKEN_GUARD: '', TOKEN_GUARD_SID: sid, TOKEN_GUARD_UPDATE_CHECK: 'off', TOKEN_GUARD_DAEMON_IDLE_MS: '4000' },
  });
};
const t0 = Date.now();
const session = slowStart({});
const took = Date.now() - t0;
check('troca demorada do daemon não segura o início da sessão além do prazo do hook', session.status === 0 && took < 12000, JSON.stringify({ status: session.status, ms: took, out: session.stdout.slice(0, 200) }));
const late = slowStart({}, mute);
check('aviso de atraso com hooks de comando diz que o guard de comando já vale', /guard de comando já vale/.test(late.stdout), late.stdout.slice(0, 200));
const overHttp = slowStart({ hooks: { PreToolUse: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:1/token-guard/pre' }] }] } }, mute);
check('aviso de atraso com hooks http diz que eles falham aberto até o daemon subir', /hooks http falham aberto/.test(overHttp.stdout) && !/guard de comando/.test(overHttp.stdout), overHttp.stdout.slice(0, 200));

const marker = path.join(work, 'troca-concluida');
const swapScript = path.join(work, 'troca.cjs');
fs.writeFileSync(swapScript, `setTimeout(() => { require('fs').writeFileSync(${JSON.stringify(marker)}, 'ok'); process.stdout.on('error', () => {}); process.stdout.write('{"ok":true}'); }, 2000);\n`);
node(['-e', `require(${JSON.stringify(path.join(ROOT, 'adapters', 'session-start.cjs'))}).detachedSwap(${JSON.stringify(swapScript)});
  setTimeout(() => process.exit(0), 200);`]);
const waitUntil = Date.now() + 15000;
while (!fs.existsSync(marker) && Date.now() < waitUntil) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
check('a troca termina mesmo depois de o hook sair', fs.existsSync(marker));

try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* resto de tmp */ }
console.log(`\n  hook-preso: ${pass} passaram · ${fail} falharam`);
process.exit(fail ? 1 : 0);
