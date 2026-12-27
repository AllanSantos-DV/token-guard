#!/usr/bin/env node
'use strict';
/**
 * cursor-hook.cjs — adapter do Cursor (IDE e CLI).
 *
 * O Cursor não tem um evento genérico "antes de qualquer ferramenta". Ele tem
 * eventos NOMEADOS, cada um com o seu próprio formato. Este adapter existe para
 * traduzir esses eventos para o envelope que lib/decide.cjs já entende, e para
 * traduzir o veredito de volta ao contrato do Cursor.
 *
 * EVENTOS COBERTOS
 *   preToolUse             → envelope direto do harness      (todas as regras)
 *   beforeReadFile         → sintetiza uma chamada de leitura     (blindRead, noisePath)
 *   beforeShellExecution   → sintetiza uma chamada de shell       (shellDump)
 *   beforeMCPExecution     → repassa tool_name/tool_input direto  (todas as regras)
 *
 * COBERTURA REAL — leia antes de esperar paridade
 *   O Cursor passou a expor `preToolUse` genérico (matcher por tipo de
 *   ferramenta: Shell, Read, Write, Grep…), então broadScan DISPARA nas
 *   versões recentes. No Cursor CLI (`cursor-agent`) a entrega continua
 *   reduzida (só shell) — limitação do harness, não deste adapter.
 *   Veja docs/IDES.md.
 *
 * CONTRATO DE SAÍDA
 *   { "permission": "allow" | "deny" | "ask",
 *     "userMessage": string,     // aparece para a pessoa
 *     "agentMessage": string }   // é o que o agente lê — aqui vai a correção
 *
 * FAIL-OPEN EXPLÍCITO
 *   O Cursor trata hook quebrado como fail-CLOSED (nega). Isso é o oposto do
 *   princípio deste projeto, então nós SEMPRE escrevemos um veredito válido:
 *   qualquer erro interno vira `allow` explícito, nunca silêncio.
 */

const P = require('../lib/payload.cjs');
const { decide } = require('../lib/decide.cjs');
const { tryDaemon } = require('../lib/daemon-client.cjs');
const EV = require('../lib/events.cjs');

/** 'deny' corta a chamada e o motivo volta ao agente; nunca emitimos 'ask' (confirmação do usuário). */
const ALLOW = { permission: 'allow' };

function eventName(payload) {
  return P.firstString(payload?.hook_event_name, payload?.hookEventName, payload?.event);
}

function workspaceRoot(payload) {
  const roots = payload?.workspace_roots || payload?.workspaceRoots;
  if (Array.isArray(roots) && typeof roots[0] === 'string' && roots[0]) return roots[0];
  return P.cwd(payload);
}

/**
 * Traduz o evento do Cursor para o envelope canônico do token-guard.
 * @returns {object|null} payload normalizado, ou null se o evento não nos interessa
 */
function toCanonical(payload) {
  const evt = eventName(payload);
  const cwd = workspaceRoot(payload);

  // preToolUse genérico (Cursor recente): mesmo envelope do Claude Code.
  if (evt === 'preToolUse') {
    const name = P.firstString(payload?.tool_name, payload?.toolName);
    if (!name) return null;
    return { toolName: name, toolInput: payload?.tool_input || payload?.toolInput || {}, cwd };
  }

  if (evt === 'beforeReadFile') {
    const file = P.firstString(payload?.file_path, payload?.filePath, payload?.path);
    if (!file) return null;
    // O Cursor não informa faixa de linhas: para o núcleo, isto é leitura cega.
    return { toolName: 'read_file', toolInput: { path: file }, cwd };
  }

  if (evt === 'beforeShellExecution') {
    const command = P.firstString(payload?.command, payload?.cmd);
    if (!command) return null;
    return { toolName: 'bash', toolInput: { command }, cwd };
  }

  if (evt === 'beforeMCPExecution') {
    const name = P.firstString(payload?.tool_name, payload?.toolName);
    if (!name) return null;
    return { toolName: name, toolInput: payload?.tool_input || payload?.toolInput || {}, cwd };
  }

  return null; // afterFileEdit, stop, etc.: fora do escopo de economia de contexto
}

function respond(obj) {
  process.stdout.write(JSON.stringify(obj));
}

async function main() {
  let payload;
  try {
    payload = await P.readPayload();
  } catch {
    return respond(ALLOW);
  }

  let verdict = null;
  try {
    const canonical = toCanonical(payload);
    if (canonical) {
      // Mesmo bloco do hook-cmd: o daemon decide e registra; sem ele, decide e registra aqui. `sent`: o pedido
      // saiu e só a resposta se perdeu, então o daemon pode já ter gravado o bloqueio.
      const viaDaemon = await tryDaemon('check', { root: P.cwd(canonical), payload: canonical, target: 'cursor' }, { bootInBackground: true });
      verdict = viaDaemon.ok ? viaDaemon.result.verdict : decide(canonical, { target: 'cursor' });
      if (!viaDaemon.ok && !viaDaemon.sent) EV.recordDeny(verdict, 'cursor', canonical, P.cwd(canonical));
    }
  } catch {
    return respond(ALLOW); // fail-open, sempre
  }

  if (!verdict) return respond(ALLOW);

  respond({
    permission: 'deny',
    userMessage: `token-guard: chamada barata disponível (regra: ${verdict.rule}).`,
    agentMessage: verdict.reason,
  });
}

// Só executa quando invocado como hook. Quando importado pelos testes, exporta
// apenas a tradução — nada de consumir stdin nem escrever em stdout.
if (require.main === module) {
  main().catch(() => respond(ALLOW)).then(() => require('../lib/auto-update.cjs').launchIfDue()).then(P.finish);
}

module.exports = { toCanonical, eventName, workspaceRoot };
