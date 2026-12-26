#!/usr/bin/env node
'use strict';
/**
 * prompt-hook.cjs — adapter de INJEÇÃO do contrato de saída
 * (Claude Code UserPromptSubmit).
 *
 * Fecha o circuito que estava aberto: lib/contract.cjs existia com parsing,
 * gatilho por evidência e estado por sessão — mas nada o invocava em runtime.
 * Este adapter injeta as regras da camada "sempre" UMA VEZ por sessão,
 * direto no contexto, na primeira submissão de prompt.
 *
 * Os gatilhos por evidência (codigo/teste/docs) entram no prompt seguinte ao
 * toque: o PostToolUse registra o arquivo (CT.noteTouched) e este hook lê.
 * O bloco `subagente` não passa por aqui: o SubagentStart (subagent-start.cjs) o injeta no scout.
 *
 * Fail-open absoluto: qualquer erro = silêncio. Um hook de prompt jamais
 * pode bloquear ou poluir a sessão.
 */

const path = require('path');
const CFG = require('../lib/config.cjs');
const CT = require('../lib/contract.cjs');
const { tryDaemon } = require('../lib/daemon-client.cjs');
const H = require('../lib/claude-hooks.cjs');
const CW = require('../lib/ctxwatch.cjs');

/** Caminho local (sem daemon) — leitura+decisão idêntica ao RPC `contract`. */
function decideLocal(root, sessionId, state) {
  const cfg = CFG.load(root, 'claude');
  if (cfg.mode === 'off') return { triggers: [], text: '' };

  const contract = CT.load(root);
  if (!contract.order.length) return { triggers: [], text: '' };

  // Evidência acumulada pelo post-hook: arquivos tocados viram gatilhos
  // (codigo/teste/docs) — o contrato passa a refletir o TIPO de sessão.
  const touched = CT.readTouched(root, sessionId);
  return CT.decide({ contract, touched, injected: state.injected });
}

async function main() {
  const P = require('../lib/payload.cjs');
  // EPIPE (harness fechou o pipe cedo) é evento de stream, não exceção:
  // sem isto o processo morre com stack — violando o silêncio do fail-open.
  process.stdout.on('error', () => {});
  const payload = await P.readPayload();

  // Sem cwd do harness não há contexto válido: operar sobre process.cwd()
  // gravaria estado no diretório errado (ex.: o próprio kit). Silêncio.
  const args = H.promptArgs(payload);
  if (!args) return;
  const { root, sessionId } = args;

  // Estado da sessão (injected) fica sempre local — o daemon nunca persiste.
  const state = CT.readState(root, sessionId);

  const viaDaemon = await tryDaemon('contract', { root, sessionId }, { bootInBackground: true });
  const decision = viaDaemon.ok
    ? { triggers: viaDaemon.result.triggers, text: viaDaemon.result.text }
    : decideLocal(root, sessionId, state);
  const warning = CW.check(args);
  if (!decision.text && !warning) return;

  // EMITE antes de persistir: se a entrega falhar (pipe fechado), o estado
  // continua limpo e a próxima submissão reinjeta — nunca perder o contrato.
  process.stdout.write(JSON.stringify(H.promptEnvelope(decision.text, warning)));
  if (!decision.text) return;

  CT.commitInjection(root, sessionId, state, decision);
}

if (require.main === module) {
  main().catch(() => { /* fail-open, sempre */ }).then(require('../lib/payload.cjs').finish);
}

module.exports = {};
