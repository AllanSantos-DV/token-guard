'use strict';
/**
 * daemon-http.cjs — hook http do Claude Code servido pelo daemon (A16).
 *
 * No hook de comando o harness abre um processo Node por chamada; numa máquina
 * com antivírus que inspeciona cada processo novo, é isso — não a decisão —
 * que custa (~500 ms medidos). O Claude Code também aceita hook `type: "http"`:
 * ele faz POST do mesmo JSON de entrada e lê a resposta no mesmo formato de
 * saída. Aqui o daemon, que já está de pé, responde direto — sem processo.
 *
 * Segurança: escuta só em 127.0.0.1 e exige o token do usuário no header
 * `X-Token-Guard` (arquivo no perfil, gravado pelo install e copiado para o
 * settings.json). Sem o arquivo de token, o listener nem sobe.
 */

const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const P = require('../lib/payload.cjs');
const CT = require('../lib/contract.cjs');
const H = require('../lib/claude-hooks.cjs');
const CW = require('../lib/ctxwatch.cjs');

const MAX_BODY_BYTES = 64 * 1024 * 1024; // PostToolUse traz o resultado inteiro
const ROUTES = { '/token-guard/pre': 'pre', '/token-guard/post': 'post', '/token-guard/prompt': 'prompt' };
const MCP_ROUTE = '/token-guard/mcp';
const HEALTH = '/token-guard/health';
const ORIGIN_TAG = '[hook-origin=token-guard]';

/** Porta fixada por env: sem fallback — ocupada, o HTTP não sobe (e avisa alto). */
function fixedPort() {
  const override = Number(process.env.TOKEN_GUARD_HTTP_PORT);
  return Number.isInteger(override) && override > 0 && override < 65536 ? override : null;
}

/** Onde o daemon registra a porta em que o HTTP subiu de fato. */
function endpointPath() {
  return path.join(os.homedir(), '.token-guard', 'daemon-http.json');
}

function readEndpoint() {
  try {
    const e = JSON.parse(fs.readFileSync(endpointPath(), 'utf8'));
    return e && Number.isInteger(e.port) && e.port > 0 && e.port < 65536 ? e : null;
  } catch { return null; }
}

/** Registro cru do daemon, com ou sem porta: o motivo de o HTTP não ter subido (`error`) pode ser a única coisa nele. */
function readEndpointRecord() {
  try { return JSON.parse(fs.readFileSync(endpointPath(), 'utf8')); } catch { return null; }
}

/** Apaga o arquivo de porta se ele ainda é deste processo: um sucessor que já o reescreveu fica com ele. */
function removeEndpointIfOwned(pid) {
  try {
    const e = JSON.parse(fs.readFileSync(endpointPath(), 'utf8'));
    if (e && e.pid === pid) fs.unlinkSync(endpointPath());
  } catch { /* sem arquivo ou ilegível: nada a limpar */ }
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tg-tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  renameOverReaders(tmp, file);
}

const RENAME_RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_TRIES = 200;

/**
 * Igual a `writeJsonAtomic`, mas as repetições do rename esperam com timer: o daemon que já serve
 * HTTP não fica com o loop de eventos parado enquanto um leitor segura o arquivo.
 */
async function writeJsonAtomicAsync(file, obj) {
  const fsp = fs.promises;
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tg-tmp-${process.pid}`;
  await fsp.writeFile(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  for (let i = 1; ; i++) {
    try { await fsp.rename(tmp, file); return; } catch (err) {
      if (!RENAME_RETRYABLE.has(err.code) || i >= RENAME_TRIES) {
        await fsp.unlink(tmp).catch(() => {});
        throw err;
      }
      await new Promise((r) => setTimeout(r, 5));
    }
  }
}

/**
 * Renomeia por cima de `file`. No Windows a troca falha com EPERM enquanto outro processo está
 * lendo o destino, e o daemon e os clientes leem o endpoint a cada 100 ms: sem repetir, o registro
 * da porta (ou do motivo de o HTTP não ter subido) se perde. Esgotadas as tentativas, lança.
 */
function renameOverReaders(from, to, { tries = RENAME_TRIES, pauseMs = 5 } = {}) {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 1; ; i++) {
    try { fs.renameSync(from, to); return; } catch (err) {
      if (!RENAME_RETRYABLE.has(err.code) || i >= tries) {
        try { fs.unlinkSync(from); } catch { /* temporário já sumiu */ }
        throw err;
      }
      Atomics.wait(pause, 0, 0, pauseMs);
    }
  }
}

/** Porta que os clientes devem usar: a fixada, senão a registrada pelo daemon; null = nenhum daemon subiu o http ainda. */
function httpPort() {
  const rec = readEndpoint();
  return fixedPort() || (rec && rec.port) || null;
}

/** Ordem de bind: a última registrada, depois qualquer livre (0). Fixada: só ela. */
function candidatePorts() {
  const fixed = fixedPort();
  if (fixed) return [fixed];
  const rec = readEndpoint();
  return rec ? [rec.port, 0] : [0];
}

/**
 * Sobe `server` na primeira porta livre de `ports` (127.0.0.1). Resolve a
 * porta escolhida; rejeita com o último erro se nenhuma serviu.
 */
function listenFirstFree(server, ports) {
  return new Promise((resolve, reject) => {
    let i = 0;
    const attempt = () => {
      const port = ports[i];
      const onError = (err) => {
        server.removeListener('listening', onListening);
        if (err && err.code === 'EADDRINUSE' && ++i < ports.length) return attempt();
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve(server.address().port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    };
    attempt();
  });
}

function claudeSettingsPath() {
  return path.join(os.homedir(), '.claude', 'settings.json');
}

const TG_URL_RE = /^http:\/\/127\.0\.0\.1:(\d+)\/token-guard\/([a-z]+)(?:\?[^#]*)?$/;

/**
 * URL do hook http: a origem declarada (`hook-origin`) e o arquivo de execução que é dono da porta
 * (`port-file`, relativo ao perfil) vão na query, que o roteador ignora. Porta 0 = ainda sem daemon;
 * o daemon reescreve a URL com a porta em que subiu.
 */
function hookUrl(port, route) {
  return `http://127.0.0.1:${port || 0}/token-guard/${route}?hook-origin=token-guard&port-file=~/.token-guard/daemon-http.json`;
}

/**
 * Reaponta os hooks http do token-guard no settings.json do Claude Code para
 * `port` — só esses, só se a URL difere da canônica, gravação atômica. O watcher do
 * Claude Code relê hooks alterados no arquivo, então a sessão aberta segue o
 * daemon que voltou em outra porta.
 * @returns {{ok:true, changed:number} | {ok:false, error:string}}
 */
function syncClaudeSettings(port, file = claudeSettingsPath()) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (err) {
    return err.code === 'ENOENT' ? { ok: true, changed: 0 } : { ok: false, error: `${file}: ${err.message}` };
  }
  let settings;
  try { settings = JSON.parse(raw); } catch (err) { return { ok: false, error: `${file} não é JSON válido: ${err.message}` }; }
  let changed = 0;
  for (const entries of Object.values((settings && settings.hooks) || {})) {
    for (const entry of Array.isArray(entries) ? entries : []) {
      for (const h of Array.isArray(entry && entry.hooks) ? entry.hooks : []) {
        const m = h && h.type === 'http' && typeof h.url === 'string' ? TG_URL_RE.exec(h.url) : null;
        if (m && h.url !== hookUrl(port, m[2])) { h.url = hookUrl(port, m[2]); changed++; }
      }
    }
  }
  if (!changed) return { ok: true, changed: 0 };
  try { writeJsonAtomic(file, settings); } catch (err) { return { ok: false, error: `${file}: ${err.message}` }; }
  return { ok: true, changed };
}

const TG_MCP_URL_RE = /(url\s*=\s*")http:\/\/127\.0\.0\.1:\d+(\/token-guard\/mcp")/g;

function codexConfigPath() {
  return path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml');
}

/** URL do servidor MCP do Codex: o daemon atende o hook mcp_tool na mesma porta do hook http. */
function mcpUrl(port) {
  return `http://127.0.0.1:${port || 0}${MCP_ROUTE}`;
}

/**
 * Reaponta a entrada `url` do token-guard no config.toml do Codex para `port`. Só essa URL,
 * só se difere, gravação atômica. O Codex relê o arquivo ao abrir cada conversa.
 * @returns {{ok:true, changed:number} | {ok:false, error:string}}
 */
function syncCodexConfig(port, file = codexConfigPath()) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (err) {
    return err.code === 'ENOENT' ? { ok: true, changed: 0 } : { ok: false, error: `${file}: ${err.message}` };
  }
  const next = raw.replace(TG_MCP_URL_RE, `$1http://127.0.0.1:${port}$2`);
  if (next === raw) return { ok: true, changed: 0 };
  try {
    const tmp = `${file}.tg-tmp-${process.pid}`;
    fs.writeFileSync(tmp, next, 'utf8');
    renameOverReaders(tmp, file);
  } catch (err) { return { ok: false, error: `${file}: ${err.message}` }; }
  return { ok: true, changed: 1 };
}

function httpTokenPath() {
  return path.join(os.homedir(), '.token-guard', 'daemon-http.token');
}

function readToken() {
  try {
    const t = fs.readFileSync(httpTokenPath(), 'utf8').trim();
    return t || null;
  } catch { return null; }
}

/** Cria o token do dono se ainda não existe, legível só por ele. @returns {{token:string, created:boolean}} */
function ensureToken() {
  const existing = readToken();
  if (existing) return { token: existing, created: false };
  const token = require('crypto').randomBytes(32).toString('hex');
  const file = httpTokenPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, token + '\n', { encoding: 'utf8', mode: 0o600 });
  return { token, created: true };
}

function sameToken(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Atende uma mensagem JSON-RPC do MCP (Streamable HTTP, sem sessão): o mesmo despacho do stdio.
 * @returns {object|object[]|null} resposta; null quando só havia notificações.
 */
function answerMcp(payload) {
  const MCP = require('./mcp-server.cjs');
  const one = (m) => (m && typeof m === 'object' ? MCP.handle(m) : MCP.fail(1, -32600, 'Requisição inválida'));
  if (!Array.isArray(payload)) return one(payload);
  const outs = payload.map(one).filter(Boolean);
  return outs.length ? outs : null;
}

/** Decide um evento com o mesmo roteamento do RPC (cache de veredito incluso). */
function answer(kind, payload, handle) {
  if (kind === 'pre') {
    const r = handle({ id: 1, method: 'check', params: { root: P.cwd(payload), payload } });
    return H.preEnvelope(r && r.result && r.result.verdict);
  }
  if (kind === 'post') {
    const r = handle({ id: 1, method: 'postprocess', params: H.postArgs(payload) });
    return H.postEnvelope(r && r.result && r.result.trimmed);
  }
  const args = H.promptArgs(payload);
  if (!args) return null;
  const state = CT.readState(args.root, args.sessionId);
  const r = handle({ id: 1, method: 'contract', params: args });
  const decision = (r && r.result) || {};
  const out = H.promptEnvelope(decision.text, CW.check(args));
  if (decision.text) CT.commitInjection(args.root, args.sessionId, state, decision);
  return out;
}

/**
 * @param {{token:string, handle:(msg:object)=>object, onActivity?:()=>void, ui?:{handle:Function}}} opts
 *        handle = handleMessage do daemon, já ligado ao contexto dele.
 *        ui = tela de setup (adapters/daemon-ui.cjs): atende /token-guard/ui* e /token-guard/stream
 *        com a própria autenticação (bilhete+cookie; token do dono para o ícone).
 */
function createHttpServer({ token, handle, onActivity, ui, version }) {
  const server = http.createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json', ...(server.draining ? { connection: 'close' } : {}) });
      res.end(body);
    };
    const route = String(req.url || '').split('?')[0];
    try {
      if (ui && ui.handle(req, res, route)) return;
    } catch (err) {
      // A tela nunca derruba o daemon que carrega os hooks de todo mundo (fail-open).
      if (!res.headersSent) return send(500, JSON.stringify({ error: `tela: ${err && err.message}` }));
      res.end();
      return;
    }
    const kind = route === MCP_ROUTE ? 'mcp' : ROUTES[route];
    const health = req.method === 'GET' && route === HEALTH;
    if (!health && (!kind || (kind !== 'mcp' && req.method !== 'POST'))) return send(404, JSON.stringify({ error: `${ORIGIN_TAG} rota desconhecida` }));
    if (!sameToken(req.headers['x-token-guard'], token)) return send(401, JSON.stringify({ error: `${ORIGIN_TAG} token ausente ou invalido` }));
    // Prova de que quem responde na porta é ESTE daemon (com o token do dono), não um forasteiro.
    // A versão deixa quem trocou os arquivos provar que o processo que responde é o novo, não o antigo.
    if (health) return send(200, JSON.stringify({ ok: true, pid: process.pid, version: version || null }));
    if (kind === 'mcp' && req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST', 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: `${ORIGIN_TAG} só POST` }));
    }

    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) { send(413, JSON.stringify({ error: `${ORIGIN_TAG} payload grande demais` })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (res.writableEnded) return;
      if (onActivity) onActivity();
      let payload;
      try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(400, JSON.stringify({ error: `${ORIGIN_TAG} JSON invalido` })); }
      if (kind === 'mcp') {
        try {
          const out = answerMcp(payload);
          if (out === null) { res.writeHead(202); return res.end(); }
          return send(200, JSON.stringify(out));
        } catch (err) {
          return send(500, JSON.stringify({ error: `${ORIGIN_TAG} token-guard: ${err && err.message}` }));
        }
      }
      try {
        send(200, JSON.stringify(answer(kind, payload, handle) || {}));
      } catch (err) {
        // Fail-loud: o Claude Code mostra o erro (não bloqueante) em vez de
        // seguir como se o guard tivesse aprovado em silêncio.
        send(500, JSON.stringify({ error: `${ORIGIN_TAG} token-guard: ${err && err.message}` }));
      }
    });
  });
  return server;
}

/**
 * Pergunta ao health da porta quem responde. Resolve `{pid, version}` (version null num daemon antigo,
 * que não a informava) ou null se ninguém do token do dono atendeu.
 */
function probeHealth(port, token, timeoutMs = 500) {
  return new Promise((resolve) => {
    if (!port) return resolve(null);
    const req = http.request({
      host: '127.0.0.1', port, path: HEALTH, method: 'GET', timeout: timeoutMs,
      headers: { 'x-token-guard': token },
    }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) return resolve(null);
        try {
          const j = JSON.parse(body);
          resolve(j && j.ok ? { pid: j.pid, version: j.version || null } : null);
        } catch { resolve(null); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.end();
  });
}

module.exports = {
  probeHealth, createHttpServer, httpPort, httpTokenPath, readToken, ensureToken, renameOverReaders, sameToken,
  fixedPort, candidatePorts, hookUrl, listenFirstFree,
  answer, answerMcp, mcpUrl, codexConfigPath, syncCodexConfig, endpointPath, readEndpoint, readEndpointRecord, removeEndpointIfOwned, writeJsonAtomic, writeJsonAtomicAsync, claudeSettingsPath, syncClaudeSettings, HEALTH,
};
