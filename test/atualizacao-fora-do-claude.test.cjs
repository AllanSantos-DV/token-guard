#!/usr/bin/env node
'use strict';
/**
 * atualizacao-fora-do-claude.test.cjs — quem não usa o Claude Code também se atualiza e fica sabendo.
 *
 * Garantias:
 *   · o disparo do auto-update exige registro de instalação, acontece uma vez por dia e só com um Node de verdade;
 *   · o aviso de versão nova chega pelo `token_guard_status` e, uma vez por servidor, pelo hook do Codex;
 *   · `status` diz qual cópia instalada ficou para trás;
 *   · `token-audit --max-tokens` falha quando o repositório passa do limite.
 * HOME temporário (bootstrap): nada de rede nem do registro real.
 */

require('./bootstrap.cjs');

const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const { EventEmitter } = require('events');
const { spawnSync } = cp;
// Trocado antes dos requires, que guardam a referência: o caminho do daemon do Codex não recebe seam.
const spawned = [];
cp.spawn = (cmd, args) => { spawned.push({ cmd, args }); return { on() {}, unref() {} }; };
const AU = require('../lib/auto-update.cjs');
const MCP = require('../adapters/mcp-server.cjs');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(os.homedir(), '.token-guard');

let pass = 0;
let fail = 0;
function check(label, ok, detail) {
  if (ok) { pass += 1; console.log(`  ok    ${label}`); }
  else { fail += 1; console.log(`  FALHA ${label}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`); }
}

const calls = [];
const spawnFn = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { on() {}, unref() {} }; };
const hook = () => call('token_guard_hook', { tool_name: 'Read', tool_input: {}, cwd: os.tmpdir() }).structuredContent;
const mark = path.join(DIR, 'auto-update.launch');
const node = { execPath: 'node', spawnFn };
const call = (name, args) => MCP.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }).result;

fs.mkdirSync(DIR, { recursive: true });
delete process.env.TOKEN_GUARD_UPDATE_CHECK;

check('sem registro de instalação não dispara', AU.launchIfDue(node) === false && !calls.length);
fs.writeFileSync(AU.installStatePath(), JSON.stringify({ targets: ['codex'] }));
check('host que embute o Node: usa o node do PATH, nunca o próprio host', AU.launchIfDue({ execPath: '/x/copilot', spawnFn }) === true
  && calls[0]?.cmd === 'node', calls);
fs.rmSync(mark, { force: true });
calls.length = 0;
check('com registro dispara, oculto e solto', AU.launchIfDue(node) === true && calls.length === 1
  && calls[0].opts.windowsHide === true && calls[0].opts.detached === true, calls);
check('no mesmo dia não dispara de novo', AU.launchIfDue(node) === false && calls.length === 1);
check('no dia seguinte dispara', AU.launchIfDue({ ...node, now: Date.now() + 25 * 60 * 60 * 1000 }) === true && calls.length === 2);

fs.rmSync(mark, { force: true });
const child = new EventEmitter();
child.unref = () => {};
AU.launchIfDue({ execPath: 'node', spawnFn: () => child });
let thrown = null;
try { child.emit('error', new Error('EPERM')); } catch (e) { thrown = e.message; }
check('falha assíncrona ao lançar não derruba quem chamou', thrown === null, thrown);

fs.rmSync(mark, { force: true });
spawned.length = 0;
const before = hook();
check('o hook do Codex, atendido pelo daemon, dispara o auto-update', spawned.length === 1 && /auto-update\.cjs$/.test(spawned[0].args[0]), spawned);

fs.writeFileSync(path.join(DIR, 'update-check.json'), JSON.stringify({ checkedAt: Date.now(), latestVersion: '99.0.0' }));
const status = call('token_guard_status', {}).content[0].text;
check('token_guard_status avisa a versão nova', /99\.0\.0 disponível/.test(status), status.slice(-300));
const first = hook();
const second = hook();
check('versão que aparece depois da primeira chamada ainda é avisada no Codex, uma vez no dia',
  !before.systemMessage && /99\.0\.0/.test(first.systemMessage || '') && !second.systemMessage, { before, first, second });

const preload = path.join(os.homedir(), 'preload.cjs');
const spawnLog = path.join(os.homedir(), 'spawn.log');
fs.writeFileSync(preload, "const cp = require('child_process'); cp.spawn = (c, a) => { require('fs').appendFileSync(process.env.TG_SPAWN_LOG, a.join(' ') + '\\n'); return { on() {}, unref() {} }; };");
const launchedBy = (adapter, input) => {
  fs.rmSync(mark, { force: true });
  fs.rmSync(spawnLog, { force: true });
  spawnSync(process.execPath, ['-r', preload, path.join(ROOT, 'adapters', adapter)], { input, encoding: 'utf8', windowsHide: true, env: { ...process.env, TG_SPAWN_LOG: spawnLog } });
  return fs.existsSync(spawnLog) && /auto-update\.cjs/.test(fs.readFileSync(spawnLog, 'utf8'));
};
check('o servidor MCP por stdio dispara ao subir', launchedBy('mcp-server.cjs', ''));
check('o hook do Cursor dispara', launchedBy('cursor-hook.cjs', '{}'));

const loaded = spawnSync(process.execPath, ['-e', "require('./lib/auto-update.cjs'); process.stdout.write(String(Object.keys(require.cache).some((k) => /daemon-http/.test(k))))"], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).stdout;
check('carregar o auto-update não carrega o daemon http', loaded === 'false', loaded);

const copy = path.join(os.homedir(), '.cursor', 'token-guard');
fs.mkdirSync(copy, { recursive: true });
fs.writeFileSync(path.join(copy, 'package.json'), JSON.stringify({ version: '1.0.0' }));
fs.writeFileSync(AU.installStatePath(), JSON.stringify({ targets: ['cursor'] }));
const out = spawnSync(process.execPath, [path.join(ROOT, 'cli.cjs'), 'status'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, TOKEN_GUARD_UPDATE_CHECK: 'off' } }).stdout;
check('status aponta a cópia desatualizada', /cursor \(cópia na 1\.0\.0, desatualizada\)/.test(out), out);

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-limite-'));
fs.writeFileSync(path.join(repo, 'a.js'), 'x'.repeat(4000));
const audit = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'token-audit.cjs'), ...args, repo, '--no-cache'], { encoding: 'utf8', windowsHide: true });
const over = audit('--max-tokens', '10');
check('acima do limite sai 1 e diz por quê', over.status === 1 && /passam do limite de 10/.test(over.stderr), over.stderr);
check('dentro do limite sai 0', audit('--max-tokens', '100000').status === 0);
fs.mkdirSync(path.join(repo, 'node_modules'));
fs.writeFileSync(path.join(repo, 'node_modules', 'dep.js'), 'x'.repeat(800000));
check('dependência não conta para o limite', audit('--max-tokens', '100000').status === 0);
check('limite inválido sai 2', audit('--max-tokens', 'muito').status === 2);
check('a forma --max-tokens=N vale o mesmo gate', audit('--max-tokens=10').status === 1 && audit('--max-tokens=1000000').status === 0);
check('--max-tokens= sem número sai 2', audit('--max-tokens=').status === 2);
fs.rmSync(repo, { recursive: true, force: true });

console.log(`\n  atualizacao-fora-do-claude: ${pass} passaram · ${fail} falharam`);
process.exit(fail ? 1 : 0);
