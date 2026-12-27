#!/usr/bin/env node
'use strict';
/**
 * mcp-server.cjs — adapter MCP (Model Context Protocol), transporte stdio.
 *
 * POR QUE ESTE ADAPTER EXISTE
 *   Nem todo harness expõe hook pré-ferramenta. VS Code Copilot Chat, Windsurf,
 *   Zed e os plugins de JetBrains, hoje, não expõem. Nesses ambientes é
 *   impossível BARRAR uma chamada cara — mas ainda é possível dar ao agente as
 *   ferramentas para ele mesmo evitar o desperdício, e um veredito consultável.
 *
 *   Ou seja: aqui a economia é POR ORIENTAÇÃO, não por imposição. É uma
 *   degradação honesta, e está documentada como tal em docs/IDES.md. Onde houver
 *   hook nativo (Copilot, Claude Code, Cursor), use o hook — é enforcement real.
 *
 * FERRAMENTAS EXPOSTAS
 *   token_audit          mede o custo de contexto do repositório e calibra o cache
 *   token_guard_status   mostra config ativa, regras e limites
 *   token_guard_check    avalia uma chamada PLANEJADA e devolve a alternativa barata
 *
 * PROTOCOLO
 *   JSON-RPC 2.0, uma mensagem por linha (transporte stdio do MCP).
 *   Zero dependências: nada de SDK, porque o projeto precisa rodar em máquina
 *   corporativa sem `npm install`.
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const CFG = require('../lib/config.cjs');
const EV = require('../lib/events.cjs');
const AUDIT = require('../lib/audit.cjs');
const AU = require('../lib/auto-update.cjs');
const { decide } = require('../lib/decide.cjs');
const H = require('../lib/claude-hooks.cjs');

const PROTOCOL_VERSION = '2024-11-05';
const SERVER = { name: 'token-guard', version: require('../package.json').version };

let checked = 0;
const byRule = Object.create(null);

/* ------------------------------------------------------------------ */
/* Definição das ferramentas                                          */
/* ------------------------------------------------------------------ */

const TOOLS = [
  {
    name: 'token_audit',
    description:
      'Mede o custo de contexto de um repositório: arquivos, volume, tokens, quantas ' +
      'janelas de contexto ele ocupa, quanto é ruído de build/dependência e quanto custa ' +
      'apenas listar os nomes dos arquivos. Também grava o cache que calibra os guardrails ' +
      'do token-guard. Use antes de explorar um repositório desconhecido.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Caminho do repositório. Padrão: diretório atual.' },
        format: { type: 'string', enum: ['texto', 'markdown', 'json'], description: 'Padrão: markdown.' },
      },
    },
    handler: (args) => {
      const root = args?.path ? path.resolve(args.path) : process.cwd();
      if (!fs.existsSync(root)) return { text: `Caminho não encontrado: ${root}`, isError: true };
      const cfg = CFG.load(root);
      const result = AUDIT.scan(root, cfg, { top: 10 });
      AUDIT.writeCache(root, result);
      if (args?.format === 'json') return { text: JSON.stringify({ ...result.stats, ...result.derived }, null, 2) };
      if (args?.format === 'texto') return { text: AUDIT.renderText(result, cfg, { configSource: cfg._source }) };
      return { text: AUDIT.renderMarkdown(result, cfg) };
    },
  },

  {
    name: 'token_guard_status',
    description:
      'Mostra a configuração ativa do token-guard (modo, regras habilitadas, limites, ' +
      'origem do arquivo de config) e quantas chamadas foram avaliadas nesta sessão.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Repositório a inspecionar. Padrão: diretório atual.' },
      },
    },
    handler: (args) => {
      const { cfg, lines } = CFG.statusSummary(args?.path || process.cwd(), 'mcp');
      lines.splice(1, 0, 'transporte: MCP (bloqueia onde o harness chama token_guard_hook, como o Codex; nos demais, orienta)');
      lines.push('', `chamadas avaliadas nesta sessão: ${checked}`);
      for (const [rule, n] of Object.entries(byRule)) lines.push(`  ${rule}: ${n}`);
      if (cfg.mode === 'off') lines.push('', 'ATENÇÃO: o guard está DESLIGADO (mode "off" ou TOKEN_GUARD=off).');
      const notice = AU.userNotice(SERVER.version, 'mcp');
      if (notice) lines.push('', notice);
      return { text: lines.join('\n') };
    },
  },

  {
    name: 'token_guard_check',
    description:
      'Avalia uma chamada de ferramenta ANTES de executá-la e diz se ela desperdiça ' +
      'contexto. Se desperdiçar, devolve a alternativa barata pronta para reexecutar. ' +
      'Use quando for varrer o repositório, ler um arquivo grande inteiro ou rodar um ' +
      'comando de shell que despeja árvore de diretórios.',
    inputSchema: {
      type: 'object',
      properties: {
        tool: { type: 'string', description: 'Nome da ferramenta que você pretende chamar (ex: grep, view, bash).' },
        input: { type: 'object', description: 'Os argumentos que você passaria para ela.' },
        path: { type: 'string', description: 'Raiz do repositório. Padrão: diretório atual.' },
      },
      required: ['tool'],
    },
    handler: (args) => {
      const root = args?.path ? path.resolve(args.path) : process.cwd();
      checked += 1;
      const verdict = decide({ toolName: args?.tool, toolInput: args?.input || {}, cwd: root }, { target: 'mcp' });
      EV.recordDeny(verdict, 'mcp', { toolName: args?.tool, toolInput: args?.input || {}, cwd: root });
      if (!verdict) return { text: `OK — \`${args?.tool}\` com esses argumentos não desperdiça contexto. Pode executar.` };
      byRule[verdict.rule] = (byRule[verdict.rule] || 0) + 1;
      return {
        text:
          `EVITE esta chamada (regra: ${verdict.rule}, veredito: ${verdict.decision}).\n\n` +
          verdict.reason,
      };
    },
  },
];

// Codex: o hook `mcp_tool` chama esta ferramenta no servidor que já está de
// pé na sessão (sem processo por chamada) e lê a resposta no MESMO contrato
// do hook de comando. Mesma decide() de todos os harnesses — só a ponte muda.
const NOTICE_EVERY_MS = 24 * 60 * 60 * 1000;
let shown = { notice: null, at: 0 };
TOOLS.push({
  name: 'token_guard_hook',
  description:
    'Uso interno do hook PreToolUse do Codex (type "mcp_tool"): recebe o evento e devolve o veredito ' +
    'no formato de hook. Para avaliar uma chamada planejada, use token_guard_check.',
  inputSchema: {
    type: 'object',
    properties: {
      tool_name: { type: 'string' },
      tool_input: { type: 'object' },
      cwd: { type: 'string' },
    },
    required: ['tool_name'],
  },
  handler: (args) => {
    if (!args?.tool_name) throw new Error('token_guard_hook: evento sem tool_name');
    const hookPayload = { tool_name: args.tool_name, tool_input: args?.tool_input || {}, cwd: args?.cwd || process.cwd() };
    const verdict = decide(hookPayload, { target: 'codex' });
    EV.recordDeny(verdict, 'codex', hookPayload);
    checked += 1;
    if (verdict) byRule[verdict.rule] = (byRule[verdict.rule] || 0) + 1;
    const out = H.preEnvelope(verdict) || {};
    // O Codex usa o MCP do daemon, que não passa por start(): o auto-update dele parte daqui.
    AU.launchIfDue();
    // O Codex mostra `systemMessage` como aviso ao usuário. O daemon vive dias, então repete 1× por dia.
    const notice = AU.userNotice(SERVER.version, 'codex');
    if (notice && (notice !== shown.notice || Date.now() - shown.at > NOTICE_EVERY_MS)) {
      shown = { notice, at: Date.now() };
      out.systemMessage = notice;
    }
    return { text: JSON.stringify(out), structured: out };
  },
});

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/* ------------------------------------------------------------------ */
/* JSON-RPC 2.0: o mesmo despacho serve o stdio e a rota HTTP do daemon */
/* ------------------------------------------------------------------ */

const ok = (id, result) => (id === undefined || id === null ? null : { jsonrpc: '2.0', id, result });
const fail = (id, code, message) => (id === undefined || id === null ? null : { jsonrpc: '2.0', id, error: { code, message } });

/**
 * Despacha uma mensagem JSON-RPC.
 * @returns {object|null} a resposta; null para notificação (não se responde).
 */
function handle(msg) {
  const { id, method, params } = msg;

  switch (method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER,
      });

    case 'notifications/initialized':
    case 'initialized':
      return null;

    case 'ping':
      return ok(id, {});

    case 'tools/list':
      return ok(id, {
        tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      });

    case 'tools/call': {
      const tool = TOOL_BY_NAME.get(params?.name);
      if (!tool) return fail(id, -32602, `Ferramenta desconhecida: ${params?.name}`);
      try {
        const out = tool.handler(params?.arguments || {});
        const result = { content: [{ type: 'text', text: String(out.text) }], isError: Boolean(out.isError) };
        if (out.structured !== undefined) result.structuredContent = out.structured;
        return ok(id, result);
      } catch (err) {
        // Fail-open também aqui: o erro vira conteúdo, não derruba a sessão. O hook mcp_tool não tem linha
        // de comando, então a origem vai no começo da saída de erro, onde a mensagem de falha a procura.
        const origin = tool.name === 'token_guard_hook' ? '[hook-origin=token-guard] ' : '';
        return ok(id, {
          content: [{ type: 'text', text: `${origin}token-guard falhou: ${err && err.message ? err.message : err}` }],
          isError: true,
        });
      }
    }

    case 'resources/list':
      return ok(id, { resources: [] });

    case 'prompts/list':
      return ok(id, { prompts: [] });

    default:
      return fail(id, -32601, `Método não suportado: ${method}`);
  }
}

/** Transporte stdio: uma mensagem JSON por linha. */
function start() {
  AU.launchIfDue();
  const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const raw = line.trim();
    if (!raw) return;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return; // lixo na linha: ignora em silêncio, não derruba o servidor
    }
    try {
      const out = handle(msg);
      if (out) send(out);
    } catch {
      const out = fail(msg?.id, -32603, 'Erro interno do token-guard');
      if (out) send(out);
    }
  });
  rl.on('close', () => process.exit(0));
}

if (require.main === module) start();

module.exports = { TOOLS, handle, fail, start, PROTOCOL_VERSION };
