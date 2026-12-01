#!/usr/bin/env node
'use strict';
/**
 * hook-daemon-fora.test.cjs — os hooks de comando do Claude Code nunca falam, nem bloqueiam, com o daemon fora
 * do ar ou com o arquivo de porta velho: saem 0, sem stdout nem stderr, e nenhum deles lê porta alguma.
 */

require('./bootstrap.cjs');

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let pass = 0;
let fail = 0;
function check(label, ok, detail) {
  if (ok) { pass += 1; return; }
  fail += 1;
  console.log(`  FALHA ${label}${detail ? `\n        ${JSON.stringify(detail).slice(0, 300)}` : ''}`);
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-fora-home-'));
fs.mkdirSync(path.join(home, '.token-guard'), { recursive: true });
fs.writeFileSync(path.join(home, '.token-guard', 'daemon-http.json'), JSON.stringify({ port: 1, url: 'http://127.0.0.1:1/token-guard', pid: 2147483000, version: '0.0.0' }));
const env = { ...process.env, HOME: home, USERPROFILE: home, TOKEN_GUARD_SID: `tg-fora-${process.pid}`, TOKEN_GUARD_NO_AUTOSTART: '1', TOKEN_GUARD_UPDATE_CHECK: 'off' };

function run(script, payload) {
  return spawnSync(process.execPath, [path.join(ROOT, 'adapters', script), '--hook-origin=token-guard'], {
    input: JSON.stringify(payload), encoding: 'utf8', env, cwd: ROOT, timeout: 30000, windowsHide: true,
  });
}

console.log('\n  [hooks de comando com o daemon fora e a porta velha]');
const base = { session_id: 'fora-1', cwd: home };
const cases = [
  ['hook-cmd.cjs', { ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo oi' } }],
  ['post-hook.cjs', { ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'echo oi' }, tool_response: { stdout: 'oi' } }],
  ['prompt-hook.cjs', { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'oi' }],
];
for (const [script, payload] of cases) {
  const r = run(script, payload);
  check(`${script}: sai 0`, r.status === 0, { status: r.status, stderr: r.stderr });
  check(`${script}: nenhuma mensagem de erro (stderr vazio)`, r.stderr === '', r.stderr);
  check(`${script}: não menciona porta nem conexão recusada`, !/ECONNREFUSED|127\.0\.0\.1|44448/.test(r.stdout + r.stderr), r.stdout + r.stderr);
}
const pre = run(...cases[0]);
check('hook-cmd.cjs: chamada inofensiva é liberada em silêncio (stdout vazio)', pre.stdout === '', pre.stdout);

try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* o daemon de teste ainda segura a pasta; a suíte limpa o temp */ }
console.log(`  hook-daemon-fora: ${pass} passaram · ${fail} falharam`);
process.exit(fail ? 1 : 0);
