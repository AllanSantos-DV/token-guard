#!/usr/bin/env node
'use strict';
/**
 * session-start.cjs — hook SessionStart do Claude Code (A17).
 *
 * Um processo por SESSÃO (não por chamada) que deixa o daemon pronto antes da
 * primeira ferramenta:
 *   · sobe o daemon se ele não estiver de pé — a 1ª chamada da sessão não paga
 *     mais o bring-up (1,2-1,4 s medidos) e o hook http não cai em conexão
 *     recusada, que no Claude Code é fail-open (ferramenta passa sem guard);
 *   · aposenta daemon de versão antiga (handshake) e sobe o atual;
 *   · se há token de hook http no perfil mas o daemon de pé não abriu HTTP
 *     (subiu antes do install gravar o token), reinicia-o;
 *   · reaponta os hooks http do settings.json para a porta em que o daemon
 *     subiu de fato (daemon-http.json) — nada fica preso num endpoint antigo;
 *   · dispara o auto-update em segundo plano e relata o resultado do anterior.
 * Para o modelo não sai nada: o único stdout possível é `systemMessage`, que
 * vai ao usuário — usado só para falha (fail-loud) e para relatar o update.
 */

const path = require('path');
const { spawn } = require('child_process');
const P = require('../lib/payload.cjs');
const { tryDaemon, connectOnce } = require('../lib/daemon-client.cjs');
const { inspectCodex, registeredPorts } = require('../lib/daemon-status.cjs');
const { checkHandshake, daemonIsNewer } = require('../lib/daemon-lifecycle.cjs');
const AU = require('../lib/auto-update.cjs');
const DR = require('../lib/dupread.cjs');
const CT = require('../lib/contract.cjs');
const H = require('../lib/claude-hooks.cjs');
const TRAY = require('../lib/tray-probe.cjs');
const { PROTOCOL_VERSION, PACKAGE_VERSION } = require('../lib/daemon-proto.cjs');
const DH = require('./daemon-http.cjs');

const ATTEMPTS = 6;
const PAUSE_MS = 250;

/** ESTE daemon (token do dono) responde no health da porta registrada. */
async function httpListening(port, token) {
  return Boolean(await DH.probeHealth(port, token));
}

const SWAP_SCRIPT = path.join(__dirname, '..', 'lib', 'swap-daemon.cjs');

/**
 * Roda a troca em processo destacado. Ela pode levar mais que o prazo do hook e não pode ser cortada no meio
 * (o antigo já fora e o novo sem subir): se o hook sair antes, a troca segue sozinha.
 * @param {string} [script] só para teste
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
function detachedSwap(script = SWAP_SCRIPT) {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn(process.execPath, [script], { detached: true, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    } catch (err) { resolve({ ok: false, error: err.message }); return; }
    child.stdout.on('data', (c) => { out += c; });
    child.on('error', (err) => resolve({ ok: false, error: err.message }));
    child.on('close', () => {
      try { resolve(JSON.parse(out)); } catch { resolve({ ok: false, error: 'a troca do daemon terminou sem resultado' }); }
    });
    child.unref();
  });
}

/**
 * Garante daemon atual (e HTTP de pé, se há token). Devolve o problema, ou null. Daemon antigo que o
 * `shutdown` do cliente não tira do ar (anterior à 2.5.0, sem handshake) é trocado por swapDaemon, que
 * prova o pid pelo próprio daemon e o encerra.
 * @param {{swap?: Function}} [seams] só para teste
 */
async function ensureDaemon(seams) {
  const swap = (seams && seams.swap) || detachedSwap;
  const expected = { protocolVersion: PROTOCOL_VERSION, packageVersion: PACKAGE_VERSION };
  const token = DH.readToken();

  for (let i = 0; i < ATTEMPTS; i++) {
    const r = await tryDaemon('ping', {});
    // TOKEN_GUARD=off faz o cliente nem tentar o daemon (lib/daemon-client.cjs): não é falha.
    // Sem token não há hook http: o hook de comando avalia inline sem o daemon.
    if (!r.ok) return !token || /^(off|0|false)$/i.test(process.env.TOKEN_GUARD || '') ? null : 'o daemon não respondeu (cliente desarmado)';
    const current = checkHandshake(r.handshake, expected).ok || daemonIsNewer(r.handshake, expected);
    if (!current && i >= 1) {
      // Segunda volta e o daemon velho segue: o tryDaemon não o aposentou.
      const swapped = await swap();
      if (!swapped.ok) return `o daemon antigo não pôde ser trocado: ${swapped.error}`;
      continue;
    }
    if (current && !token) return null;
    if (current) {
      // O daemon grava a porta logo após o bind: dá uma volta para ela aparecer.
      for (let k = 0; k < 4; k++) {
        if (await httpListening(DH.httpPort(), token)) {
          const sync = DH.syncClaudeSettings(DH.httpPort());
          return sync.ok ? null : `settings.json do Claude Code não reapontado: ${sync.error}`;
        }
        await new Promise((res) => setTimeout(res, PAUSE_MS));
      }
      const ep = DH.readEndpoint();
      if (ep && ep.error) return `hook http desligado — ${ep.error}`;
      if (daemonIsNewer(r.handshake, expected)) {
        return `o daemon ${r.handshake.packageVersion} é mais novo que este cliente (${PACKAGE_VERSION}) e está sem http: atualize o token-guard deste alvo`;
      }
      // de pé, mas sem HTTP: o próximo nasce lendo o token
      const swapped = await swap();
      if (!swapped.ok) return `o daemon sem http não pôde ser reiniciado: ${swapped.error}`;
      continue;
    }
    await new Promise((res) => setTimeout(res, PAUSE_MS));
  }
  return 'o daemon não ficou pronto no início da sessão';
}

/**
 * O daemon estava fora do ar ao abrir a sessão? Conexão recusada é imediata; só o daemon lento (varredura de
 * antivírus, disco ocupado) estoura a primeira espera, por isso uma segunda, maior, antes de declará-lo fora do ar.
 * @param {Function} [connect] só para teste
 */
async function daemonWasDown(connect = connectOnce) {
  if ((await connect('hello', {}, { timeoutMs: 500 })).ok) return false;
  return !(await connect('hello', {}, { timeoutMs: 2500 })).ok;
}

/**
 * Porta do hook http, só se o daemon a atende de fato. `ensureDaemon` não sobe nada com TOKEN_GUARD=off nem sem token,
 * e o arquivo de porta de uma execução anterior continua no disco: sem a sonda, o aviso diria "religado" sem religar.
 * @returns {Promise<number|null>}
 */
async function revivedHttp() {
  if (/^(off|0|false)$/i.test(process.env.TOKEN_GUARD || '')) return null;
  const token = DH.readToken();
  const port = DH.httpPort();
  return token && port && (await httpListening(port, token)) ? port : null;
}

/**
 * Aviso ao usuário quando o Codex, instalado, ficou sem o servidor MCP do token-guard: o hook dele aponta para o vazio e
 * a chamada passa sem guard. Null quando está em ordem ou o Codex não é alvo.
 * @param {{codexHome?: string, installed: boolean}} opts
 * @returns {string|null}
 */
function codexNotice(opts) {
  const c = inspectCodex(opts);
  return c.ok ? null : `token-guard: Codex sem guard — ${c.verdict}.`;
}

/** Alvos de máquina registrados no install-state e o CODEX_HOME guardado no init. */
function installedCodex() {
  try {
    const state = AU.readInstallState();
    return { installed: Boolean(state && state.targets.includes('codex')), ...(state && typeof state.codexHome === 'string' && state.codexHome ? { codexHome: state.codexHome } : {}) };
  } catch { return { installed: false }; }
}

/** Auto-update em processo destacado e oculto: a sessão não espera rede nem npm. */
function launchAutoUpdate() {
  if (process.env.TOKEN_GUARD_UPDATE_CHECK === 'off') return;
  try {
    spawn(process.execPath, [path.join(__dirname, '..', 'lib', 'auto-update.cjs')], {
      detached: true, stdio: 'ignore', windowsHide: true,
    }).on('error', () => {}).unref();
  } catch { /* o próximo início de sessão tenta de novo */ }
}

/** Fatia do prazo do hook (15 s) que o início da sessão gasta esperando o daemon, contada desde a partida do processo. */
const DAEMON_BUDGET_MS = 8000;
const LATE = Symbol('daemon-atrasado');

/**
 * Mensagem ao usuário sobre o daemon (falha ou religação), ou null. A espera é limitada pelo orçamento: o daemon
 * que ainda sobe não tira o guard da sessão (o hook de comando decide local), só atrasa o aviso.
 * @returns {Promise<string|null>}
 */
async function daemonStartMessage() {
  const budget = Math.max(1000, DAEMON_BUDGET_MS - process.uptime() * 1000);
  const httpMode = () => registeredPorts(DH.claudeSettingsPath()).ports.length > 0;
  const run = (async () => {
    const wasDown = await daemonWasDown();
    const problem = await ensureDaemon();
    if (problem) {
      return httpMode()
        ? `token-guard: ${problem} — os hooks http vão falhar aberto (ferramentas sem guard) até o daemon subir.`
        : `token-guard: ${problem} — o hook de comando segue decidindo sem o daemon; o guard continua valendo.`;
    }
    if (!wasDown) return null;
    const port = await revivedHttp();
    return port ? `token-guard: o daemon estava fora do ar e foi religado (porta ${port}); o guard voltou a valer.` : null;
  })();
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(LATE), budget); });
  const outcome = await Promise.race([run, late]);
  clearTimeout(timer);
  if (outcome !== LATE) return outcome;
  const guard = httpMode() ? 'os hooks http falham aberto (ferramentas sem guard) até ele subir' : 'o guard de comando já vale';
  return `token-guard: o daemon ainda estava subindo no fim do prazo do hook; ${guard} e o daemon termina de subir sozinho.`;
}

async function main() {
  process.stdout.on('error', () => {});
  let payload = null;
  try { payload = await P.readPayload(); } catch { /* sem payload: nada a limpar */ }
  // Depois de compactar/limpar/retomar, a leitura anterior saiu da janela: o dedupe não pode apontar para ela.
  const sid = payload && (payload.session_id || payload.sessionId);
  if (sid && ['compact', 'clear', 'resume'].includes(payload.source)) DR.resetSession(payload.cwd || process.cwd(), sid);
  // O contrato injetado também saiu da janela (compact/clear); no resume o histórico volta com ele.
  const prompt = payload && ['compact', 'clear'].includes(payload.source) ? H.promptArgs(payload) : null;
  if (prompt) CT.resetInjected(prompt.root, prompt.sessionId, payload.source);

  // O que não depende do daemon sai primeiro: sob CPU cheia a espera dele pode consumir o prazo do hook.
  const codex = codexNotice(installedCodex());
  const tray = TRAY.unavailable();
  const report = AU.takeReport();
  const notice = AU.availableNotice(PACKAGE_VERSION);
  launchAutoUpdate();

  const messages = [];
  const daemonMessage = await daemonStartMessage();
  if (daemonMessage) messages.push(daemonMessage);
  if (codex) messages.push(codex);
  if (tray) messages.push(`token-guard: ${tray}`);
  if (report) messages.push(report);
  if (notice) messages.push(notice);

  const out = messages.length ? JSON.stringify({ systemMessage: messages.join('\n') }) : '';
  // A espera abandonada do daemon deixa timers vivos: sai assim que a saída foi entregue.
  process.stdout.write(out, () => process.exit(0));
}

if (require.main === module) main().catch(() => { /* nunca bloqueia o início da sessão */ });
module.exports = { ensureDaemon, detachedSwap, codexNotice, daemonWasDown };
