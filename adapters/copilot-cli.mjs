import { joinSession } from "@github/copilot-sdk/extension";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

/**
 * copilot-cli.mjs — adapter do GitHub Copilot CLI / Copilot App (modo PLUGIN).
 *
 * Roda a MESMA decisão do hook de comando, mas in-process: a extensão já está
 * viva, então não há spawn de Node a cada chamada de ferramenta. É a diferença
 * entre pagar ~300 ms por tool call e pagar praticamente zero.
 *
 * Dois momentos da mesma economia:
 *   · onPreToolUse  → barra a chamada cara ANTES (as quatro regras);
 *   · onPostToolUse → trunca resultado gigante DEPOIS, salvando o integral em
 *     disco e devolvendo stub + alternativa barata (regra bigResult). Aqui a
 *     substituição é REAL: o SDK aceita modifiedResult.
 *
 * Envelope de entrada: { toolName, toolArgs, workingDirectory }  (SDK do Copilot)
 * Contrato de saída:   { permissionDecision, permissionDecisionReason }
 *
 * Escopo: esta máquina, todos os repositórios. Para que o time inteiro herde a
 * economia ao clonar, instale também no repositório: `npx @allansantos-dev/token-guard init`.
 *
 * Este arquivo é APENAS tradução de envelope. Toda regra vive em lib/.
 */

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));

const { decide } = require("../lib/decide.cjs");
const CFG = require("../lib/config.cjs");
const EV = require("../lib/events.cjs");
const AUDIT = require("../lib/audit.cjs");
const CT = require("../lib/contract.cjs");
const { postProcess } = require("../lib/postresult.cjs");
const { dedupe, resetSession, isRead } = require("../lib/dupread.cjs");

/** Raízes onde o dedupe gravou mapa de leitura: o reset da janela apaga todas. */
const dupRoots = new Set();
function resetReads(sessionId) {
  for (const root of dupRoots) resetSession(root, sessionId || "plugin");
}

let blocked = 0;
let trimmed = 0;
const byRule = Object.create(null);

const session = await joinSession({
  tools: [
    {
      name: "token_audit",
      description:
        "Mede o custo de contexto de um repositório: arquivos, volume, tokens, " +
        "quantas janelas de contexto ele ocupa, quanto é ruído de build/dependência " +
        "e quanto custa apenas listar os nomes dos arquivos. Também grava o cache que " +
        "calibra os guardrails do token-guard. Use quando quiser saber por que uma " +
        "sessão está cara, antes de explorar um repositório desconhecido, ou para " +
        "comparar o antes e o depois de uma mudança de configuração.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Caminho do repositório a auditar. Padrão: o diretório de trabalho atual.",
          },
          format: {
            type: "string",
            enum: ["texto", "markdown", "json"],
            description: "Formato do relatório. Padrão: markdown (bom para colar em documento).",
          },
        },
      },
      handler: async (args) => {
        const root = args?.path ? path.resolve(args.path) : process.cwd();
        if (!fs.existsSync(root)) {
          return { textResultForLlm: `Caminho não encontrado: ${root}`, resultType: "failure" };
        }
        // In-process: dentro de um harness empacotado, process.execPath é o binário
        // do harness — não o Node — então subprocesso não seria confiável aqui.
        const cfg = CFG.load(root, "copilot");
        const result = AUDIT.scan(root, cfg, { top: 10 });
        AUDIT.writeCache(root, result);

        if (args?.format === "json") {
          return JSON.stringify({ ...result.stats, ...result.derived }, null, 2);
        }
        if (args?.format === "texto") {
          return AUDIT.renderText(result, cfg, { configSource: cfg._source });
        }
        return AUDIT.renderMarkdown(result, cfg);
      },
    },
    {
      name: "token_guard_status",
      description:
        "Mostra a configuração ativa do token-guard neste repositório (modo, regras " +
        "habilitadas, limites, origem do arquivo de config) e quantas chamadas de " +
        "ferramenta foram barradas nesta sessão, por regra. Use para descobrir por que " +
        "uma chamada foi bloqueada, ou para conferir se o guard está ligado.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Repositório a inspecionar. Padrão: o diretório de trabalho atual.",
          },
        },
      },
      handler: async (args) => {
        const { cfg, lines } = CFG.statusSummary(args?.path || process.cwd(), "copilot");
        lines.push("", `barrado nesta sessão: ${blocked}`);
        for (const [rule, n] of Object.entries(byRule)) lines.push(`  ${rule}: ${n}`);
        lines.push(`resultados truncados (bigResult): ${trimmed}`);
        if (cfg.mode === "off") {
          lines.push("", 'ATENÇÃO: o guard está DESLIGADO (mode "off" ou TOKEN_GUARD=off).');
        }
        return lines.join("\n");
      },
    },
  ],

  hooks: {
    /**
     * A decisão vive em lib/decide.cjs, compartilhada com o hook de comando.
     * Falha aqui NUNCA bloqueia: um guard de economia não pode derrubar a sessão.
     */
    onPreToolUse: async (input) => {
      try {
        const verdict = decide(input, { target: "copilot" });
        if (!verdict) return;
        EV.recordDeny(verdict, "copilot", input);
        blocked += 1;
        byRule[verdict.rule] = (byRule[verdict.rule] || 0) + 1;
        return {
          permissionDecision: verdict.decision,
          permissionDecisionReason: verdict.reason,
        };
      } catch {
        return; // fail-open, sempre
      }
    },

    /**
     * Injeção do contrato de saída (camada "sempre" + gatilhos por evidência
     * acumulada nos tool uses anteriores da mesma sessão). Estado compartilha
     * os mesmos arquivos do hook de comando do Claude Code. Nota: o CLI já
     * teve bugs ignorando additionalContext em lifecycle hooks (#2142) —
     * se isso voltar, o sintoma é contrato ausente, jamais bloqueio.
     */
    onSessionStart: async (input, invocation) => {
      try {
        dupRoots.add(input?.workingDirectory || process.cwd());
        resetReads(invocation?.sessionId);
      } catch { /* fail-open */ }
    },

    onUserPromptSubmitted: async (_input, invocation) => {
      try {
        const root = process.cwd();
        const cfg = CFG.load(root, "copilot");
        if (cfg.mode === "off") return null;
        const contract = CT.load(root);
        if (!contract.order.length) return null;

        const sid = invocation?.sessionId || "plugin";
        const state = CT.readState(root, sid);
        const touched = CT.readTouched(root, sid);
        const decision = CT.decide({ contract, touched, injected: state.injected });
        if (!decision.text) return null;

        CT.commitInjection(root, sid, state, decision, { target: "copilot" });
        return { additionalContext: decision.text };
      } catch {
        return null; // fail-open, sempre
      }
    },

    /**
     * Pós-execução (regra bigResult): resultado gigante vira stub com preview
     * + caminho da versão integral em .token-guard/results/. Aqui a troca é
     * real — o modelo nunca vê o corpo inteiro. Falha devolve null.
     */
    onPostToolUse: async (input, invocation) => {
      try {
        const root = input?.workingDirectory || process.cwd();
        const cfg = CFG.load(root, "copilot");
        // Guard desligado (global ou só no Copilot): nem corta, nem registra.
        if (cfg.mode === "off") return null;

        // Evidência para o contrato (gatilhos codigo/teste/docs).
        CT.noteTouched(root, invocation?.sessionId || "plugin", input?.toolArgs);

        const sid = invocation?.sessionId || "plugin";
        const call = { name: input?.toolName, input: input?.toolArgs || {}, result: input?.toolResult, root, cfg };
        const ctx = { root, target: "copilot", name: call.name, input: input?.toolArgs, charsPerToken: cfg.charsPerToken };
        let out = postProcess({ ...call, target: "copilot", sessionId: sid });
        if (out) {
          EV.recordTrim(ctx, out);
        } else if (isRead(call.name)) {
          out = dedupe({ ...call, sessionId: sid });
          dupRoots.add(root);
          if (out) EV.recordSaving(ctx, "dup", "dupRead", out.savedChars);
        }
        if (!out) return null;
        trimmed += 1;
        return {
          modifiedResult: out.modifiedResult,
          additionalContext: out.additionalContext,
        };
      } catch {
        return null; // fail-open, sempre
      }
    },
  },
});

const WINDOW_LOST = new Set(["session.compaction_complete", "session.truncation", "session.snapshot_rewind"]);
try {
  session.on((event) => {
    if (WINDOW_LOST.has(event?.type)) {
      try { resetReads(session.sessionId); } catch { /* fail-open */ }
    }
  });
} catch { /* sem assinatura de eventos o stub só perde o reset, nunca derruba */ }

try {
  const cfg = CFG.load(process.cwd(), "copilot");
  if (cfg.mode !== "off") {
    await session.log(`token-guard ativo (modo: ${cfg.mode})`, { ephemeral: true });
  }
} catch { /* log é cortesia, não requisito */ }

try {
  const AU = require("../lib/auto-update.cjs");
  const notice = AU.userNotice(require("../package.json").version, "copilot");
  if (notice) await session.log(notice);
  AU.launchIfDue();
} catch { /* atualização nunca derruba a sessão */ }
