#!/usr/bin/env node
'use strict';
/**
 * bench/hook-load.cjs — latência dos cinco hooks do Claude Code em repouso, com todos os núcleos ocupados e com
 * 8 sessões ao mesmo tempo, num HOME isolado, contra uma árvore do token-guard (`--root`).
 *
 * Uso: node bench/hook-load.cjs --root <pasta> [--daemon up|absent] [--runs 10] [--busy-ms 90000] [--out arquivo.json]
 * Cada cenário imprime p50, p95, máximo e quantos estouraram o prazo do hook (10 s; 15 s no início de sessão).
 * Limites duros: cada hook tem timeout de 30 s no harness do teste, os ocupantes de CPU saem sozinhos em `--busy-ms`.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const ROOT = path.resolve(arg('root', path.join(__dirname, '..')));
const DAEMON = arg('daemon', 'up');
const RUNS = Number(arg('runs', 10));
const BUSY_MS = Number(arg('busy-ms', 90000));
const OUT = arg('out', '');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-hook-load-'));
const work = path.join(home, 'repo');
fs.mkdirSync(work, { recursive: true });
const sid = `tg-load-${process.pid}`;
const env = {
  ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
  TOKEN_GUARD_SID: sid, TOKEN_GUARD_UPDATE_CHECK: 'off', TOKEN_GUARD_TRAY: 'off', TOKEN_GUARD_DAEMON_IDLE_MS: '900000',
};
delete env.TOKEN_GUARD;
const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\token-guard-${sid}` : path.join(os.tmpdir(), `token-guard-${sid}.sock`);

const big = 'linha de saída\n'.repeat(4000);
const HOOKS = {
  'PreToolUse': ['hook-cmd.cjs', { hook_event_name: 'PreToolUse', session_id: 's', cwd: work, tool_name: 'Glob', tool_input: { pattern: '**' } }, 10000],
  'PostToolUse': ['post-hook.cjs', { hook_event_name: 'PostToolUse', session_id: 's', cwd: work, tool_name: 'Bash', tool_input: { command: 'cat x' }, tool_response: { stdout: big } }, 10000],
  'UserPromptSubmit': ['prompt-hook.cjs', { hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: work, prompt: 'oi' }, 10000],
  'SessionStart': ['session-start.cjs', { hook_event_name: 'SessionStart', source: 'startup', session_id: 's', cwd: work }, 15000],
  'SubagentStart': ['subagent-start.cjs', { hook_event_name: 'SubagentStart', agent_type: 'scout', session_id: 's', cwd: work }, 10000],
};

function once(script, payload) {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const c = spawn(process.execPath, [path.join(ROOT, 'adapters', script), '--hook-origin=token-guard'], { env, cwd: ROOT, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    const killer = setTimeout(() => c.kill(), 30000);
    c.on('close', () => { clearTimeout(killer); resolve(Number(process.hrtime.bigint() - t0) / 1e6); });
    c.stdin.end(JSON.stringify(payload));
  });
}

const floor = () => new Promise((resolve) => {
  const t0 = process.hrtime.bigint();
  const c = spawn(process.execPath, ['-e', '0'], { env, windowsHide: true, stdio: 'ignore' });
  c.on('close', () => resolve(Number(process.hrtime.bigint() - t0) / 1e6));
});

const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; };
const stat = (a, limit) => ({ n: a.length, p50: Math.round(pct(a, 0.5)), p95: Math.round(pct(a, 0.95)), max: Math.round(Math.max(...a)), cut: a.filter((x) => x >= limit).length });

async function sequential(runs, fn) { const out = []; for (let i = 0; i < runs; i++) out.push(await fn()); return out; }

async function scenario(name, concurrency) {
  const res = { floor: stat(await sequential(RUNS, floor), 1e9) };
  for (const [event, [script, payload, limit]] of Object.entries(HOOKS)) {
    await once(script, payload);
    const samples = [];
    for (let i = 0; i < RUNS; i += concurrency) {
      const batch = await Promise.all(Array.from({ length: concurrency }, () => once(script, payload)));
      samples.push(...batch);
    }
    res[event] = stat(samples, limit);
  }
  console.log(`\n== ${name} (daemon ${DAEMON}, raiz ${path.basename(ROOT)})`);
  for (const [k, v] of Object.entries(res)) console.log(`${k.padEnd(18)} p50 ${String(v.p50).padStart(6)}  p95 ${String(v.p95).padStart(6)}  max ${String(v.max).padStart(6)}  cortados ${v.cut}/${v.n}`);
  return res;
}

function startBurners() {
  const code = `setTimeout(()=>process.exit(0),${BUSY_MS});for(;;){}`;
  return Array.from({ length: os.cpus().length }, () => spawn(process.execPath, ['-e', code], { windowsHide: true, stdio: 'ignore' }));
}

async function main() {
  let daemon = null;
  if (DAEMON === 'up') {
    daemon = spawn(process.execPath, [path.join(ROOT, 'adapters', 'daemon-server.cjs'), endpoint], { env, windowsHide: true, stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 2500));
  }
  const out = { root: ROOT, daemon: DAEMON, cpus: os.cpus().length, node: process.version };
  out.repouso = await scenario('repouso', 1);
  out.oito_sessoes = await scenario('8 sessões ao mesmo tempo', 8);
  const burners = startBurners();
  await new Promise((r) => setTimeout(r, 1500));
  try { out.cpu_cheia = await scenario('todos os núcleos ocupados', 1); } finally { burners.forEach((b) => { try { b.kill(); } catch { /* já saiu */ } }); }
  const burners2 = startBurners();
  await new Promise((r) => setTimeout(r, 1500));
  try { out.cpu_cheia_8_sessoes = await scenario('núcleos ocupados + 8 sessões', 8); } finally { burners2.forEach((b) => { try { b.kill(); } catch { /* já saiu */ } }); }
  if (daemon) { try { daemon.kill(); } catch { /* já saiu */ } }
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* melhor esforço */ }
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
