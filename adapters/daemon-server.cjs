#!/usr/bin/env node
'use strict';

const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { decide } = require('../lib/decide.cjs');
const RULES = require('../lib/rules.cjs');
const { stateDir } = require('../lib/statedir.cjs');
const { parseStream, writeFrame } = require('../lib/ipc-frame.cjs');
const CFG = require('../lib/config.cjs');
const CT = require('../lib/contract.cjs');
const { dedupe, isRead } = require('../lib/dupread.cjs');
const SCOUT = require('../lib/scout.cjs');
const { windowKey } = require('../lib/claude-hooks.cjs');
const { postProcess } = require('../lib/postresult.cjs');
const P = require('../lib/payload.cjs');
const EV = require('../lib/events.cjs');
const TRAY = require('../lib/tray.cjs');
const UI = require('./daemon-ui.cjs');
const DL = require('../lib/daemon-lifecycle.cjs');
const DH = require('./daemon-http.cjs');
const SA = require('../lib/sessions-alive.cjs');
const { PROTOCOL_VERSION, PACKAGE_VERSION, defaultWindowsSid, defaultEndpoint } = require('../lib/daemon-proto.cjs');

/** Daemon sem requisição por este tempo se autoencerra (0 desativa; ausente ou inválido = 10 min). */
function idleTimeoutFromEnv(raw) {
  const n = Number(raw);
  return raw != null && String(raw).trim() !== '' && Number.isFinite(n) ? n : 10 * 60 * 1000;
}
const IDLE_TIMEOUT_MS = idleTimeoutFromEnv(process.env.TOKEN_GUARD_DAEMON_IDLE_MS);

/**
 * Ociosidade efetiva. Com o hook http o daemon é o único caminho dos hooks (conexão recusada é fail-open),
 * então ele só sai por ociosidade se o env pedir um valor explícito, como a suíte de testes faz.
 */
function idleTimeoutFor(raw, http) {
  const explicit = raw != null && String(raw).trim() !== '' && Number.isFinite(Number(raw));
  return http && !explicit ? 0 : idleTimeoutFromEnv(raw);
}

/**
 * Caminho do lock-record (pid+versão, F4). POSIX: o socket já tem um path de
 * fs real, então o lock vive ao lado (`<socket>.lock`). Windows: named pipe
 * não tem backing de filesystem, então o lock vai num diretório próprio sob
 * o temp dir, nomeado a partir do próprio endpoint (mesmo SID/pid usado nele).
 */
function defaultLockPath(endpointOverride) {
  const endpoint = endpointOverride || defaultEndpoint();
  if (process.platform === 'win32') {
    const name = endpoint.replace(/^\\\\\.\\pipe\\/, '');
    return path.join(os.tmpdir(), 'token-guard-locks', `${name}.lock`);
  }
  return `${endpoint}.lock`;
}

function ruleSetHash(root) {
  let h = '';
  for (const rel of ['lib/config.cjs', 'lib/rules.cjs', 'lib/mcp-cost.cjs']) {
    try { h += fs.readFileSync(path.join(__dirname, '..', rel)); } catch { /* noop */ }
  }
  // A config global (`~/.claude|.copilot|.cursor|.token-guard/`) e a config de
  // um ancestral do workspace decidem tanto quanto a do root — se não entrarem
  // na chave, o daemon serve para sempre o veredito que cacheou antes da edição.
  const stateFiles = new Set([
    path.join(root, CFG.CONFIG_NAME),
    path.join(root, '.token-guard', 'config.json'),
    path.join(stateDir(root), 'repo-stats.json'),
    ...CFG.configFilesInEffect(root),
  ]);
  for (const p of stateFiles) {
    try { h += fs.readFileSync(p); } catch { /* noop */ }
  }
  // A dica de documento depende de o Smart Tool estar registrado como servidor MCP: instalar ou
  // remover o Smart Tool com o daemon de pé tem de valer na próxima chamada (stat, não conteúdo:
  // o config do harness pode ter megabytes).
  try {
    for (const p of RULES.smartToolConfigFiles(root)) {
      try { const st = fs.statSync(p); h += `${p}:${st.mtimeMs}:${st.size};`; } catch { /* ausente */ }
    }
  } catch { /* noop */ }
  return crypto.createHash('sha256').update(h).digest('hex').slice(0, 16);
}

/**
 * Estado em disco dos arquivos que a chamada nomeia. O veredito de leitura depende do tamanho do
 * alvo (e de ele existir): sem isto, o arquivo que passou pequeno seguiria liberado depois de crescer.
 */
function targetState(root, payload) {
  try {
    const input = P.toolInput(payload || {});
    const paths = [P.inputPath(input), ...P.inputPaths(input)].filter((p) => typeof p === 'string' && p);
    let out = '';
    for (const p of paths) {
      const abs = path.isAbsolute(p) ? p : path.resolve(root, p);
      try { const st = fs.statSync(abs); out += `${abs}:${st.size}:${st.mtimeMs};`; } catch { out += `${abs}:-;`; }
    }
    return out;
  } catch { return ''; }
}

/** IDE de quem pediu: o que o cliente declarou, senão o que o envelope entrega. */
function targetOf(params, payload) {
  return (params && typeof params.target === 'string' && params.target) || P.harnessOf(payload);
}

function dispatch(params) {
  const payload = params && params.payload ? params.payload : {};
  try {
    const verdict = decide(payload, { target: targetOf(params, payload) });
    return { ok: true, verdict };
  } catch {
    return { ok: true, verdict: null };
  }
}

/** Replica prompt-hook.cjs:42-52 — leitura+decisão do contrato, sem persistir estado. */
function dispatchContract(params) {
  const root = params && params.root;
  const sessionId = params && params.sessionId;
  try {
    const cfg = CFG.load(root, (params && params.target) || 'claude');
    if (cfg.mode === 'off') return { ok: true, triggers: [], text: '' };
    const contract = CT.load(root);
    if (!contract.order.length) return { ok: true, triggers: [], text: '' };
    const state = CT.readState(root, sessionId);
    const touched = CT.readTouched(root, sessionId);
    const decision = CT.decide({ contract, touched, injected: state.injected });
    return { ok: true, triggers: decision.triggers, text: decision.text };
  } catch {
    return { ok: true, triggers: [], text: '' };
  }
}

/** Replica post-hook.cjs — evidência do contrato + bigResult + dupRead, cfg carregado quente no daemon. */
function dispatchPostprocess(params) {
  const { name, input, result, root, sessionId, agentId } = params || {};
  const target = (params && params.target) || 'claude';
  try {
    CT.noteTouched(root, sessionId, input);
    const cfg = CFG.load(root, target);
    // Guard desligado (global ou só para este IDE): nem corta, nem registra, nem sugere.
    if (cfg.mode === 'off') return { ok: true, trimmed: null };
    const win = windowKey(sessionId, agentId);
    const note = (kind, rule, chars) => EV.recordSaving({ root, target, name, input, charsPerToken: cfg.charsPerToken }, kind, rule, chars);
    let trimmed = postProcess({ name, input, result, root, cfg, target, sessionId });
    if (trimmed) EV.recordTrim({ root, target, name, input, charsPerToken: cfg.charsPerToken }, trimmed);
    if (!trimmed && sessionId && isRead(name)) {
      try {
        trimmed = dedupe({ name, input, result, root, sessionId: win, cfg });
        if (trimmed) note('dup', 'dupRead', trimmed.savedChars);
      } catch { /* evidência */ }
    }
    const before = trimmed;
    trimmed = SCOUT.withBurst(trimmed, { name, input, root, sessionId: win, cfg });
    if (trimmed !== before) note('scout', 'scout', 0);
    return { ok: true, trimmed };
  } catch {
    return { ok: true, trimmed: null };
  }
}

/** Anexado a toda resposta (sucesso ou erro) — permite ao cliente detectar um daemon desatualizado sem pagar um roundtrip 'hello' extra. */
const HANDSHAKE = { protocolVersion: PROTOCOL_VERSION, packageVersion: PACKAGE_VERSION };

/** Quantas chaves de pedido o daemon lembra: o reenvio do cliente chega segundos depois, nunca muitos pedidos depois. */
const SEEN_MAX = 512;

/**
 * true na primeira vez que a chave do pedido aparece. Sem chave (cliente antigo) conta sempre como primeira.
 * O cliente reenvia o mesmo pedido, com a mesma chave, quando estoura o timeout depois de enviar.
 */
function firstDelivery(ctx, key) {
  if (typeof key !== 'string' || !key) return true;
  const seen = ctx.seen || (ctx.seen = new Set());
  if (seen.has(key)) return false;
  seen.add(key);
  if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value);
  return true;
}

function handleMessage(msg, ctx) {
  const reply = routeMessage(msg, ctx);
  if (reply) reply.handshake = HANDSHAKE;
  return reply;
}

function routeMessage(msg, ctx) {
  // `!msg.id` rejeitava id===0 (falsy mas um id válido) — trata só
  // ausência/tipo errado como mensagem sem id endereçável.
  if (!msg || typeof msg !== 'object' || msg.id === undefined || msg.id === null) return null;
  const method = msg.method;

  try {
  if (method === 'hello') {
    return { id: msg.id, result: { protocolVersion: PROTOCOL_VERSION, packageVersion: PACKAGE_VERSION } };
  }

  if (method === 'ping') {
    return { id: msg.id, result: { pong: true } };
  }

  // Introspecção do próprio processo: o RSS medido de fora (`tasklist`/`ps`)
  // custa um spawn, e spawn no Windows bloqueia o event loop de quem mede —
  // o que contamina justamente a latência que o benchmark quer medir.
  if (method === 'stats') {
    return {
      id: msg.id,
      result: {
        pid: process.pid,
        rssBytes: process.memoryUsage().rss,
        uptimeMs: Math.round(process.uptime() * 1000),
        cacheEntries: ctx.cache.size,
        hits: ctx.hits,
        misses: ctx.misses,
      },
    };
  }

  if (method === 'shutdown') {
    if (typeof ctx.requestShutdown === 'function') setImmediate(ctx.requestShutdown);
    return { id: msg.id, result: { ok: true } };
  }

  if (method === 'handover') {
    if (typeof ctx.handover !== 'function') return { id: msg.id, error: { code: -32001, message: 'troca sem queda indisponível neste daemon' } };
    const r = ctx.handover(msg.params || {});
    return r.ok ? { id: msg.id, result: r } : { id: msg.id, error: { code: -32002, message: r.error } };
  }

  if (method === 'check') {
    const params = msg.params || {};
    const root = typeof params.root === 'string' && params.root ? params.root : process.cwd();
    const hash = ruleSetHash(root);
    const target = targetOf(params, params.payload);
    const key = `${root}\u0000${hash}\u0000${target}\u0000${targetState(root, params.payload)}\u0000${JSON.stringify(params.payload || {})}`;
    const first = firstDelivery(ctx, msg.requestKey);
    const cached = ctx.cache.get(key);
    if (cached !== undefined) {
      if (first) { ctx.hits++; EV.recordDeny(cached, target, params.payload, params.root); }
      return { id: msg.id, result: { ok: true, verdict: cached, cached: true } };
    }
    const out = dispatch(params);
    if (out.ok) {
      ctx.cache.set(key, out.verdict);
      if (first) { ctx.misses++; EV.recordDeny(out.verdict, target, params.payload, params.root); }
    }
    return { id: msg.id, result: out };
  }

  if (method === 'contract') {
    return { id: msg.id, result: dispatchContract(msg.params || {}) };
  }

  if (method === 'postprocess') {
    return { id: msg.id, result: dispatchPostprocess(msg.params || {}) };
  }

  return { id: msg.id, error: { code: -32601, message: `Método não suportado: ${method}` } };
  } catch (err) {
    // Fail-loud pro cliente (erro visível na resposta RPC), fail-open pro processo:
    // uma requisição malformada nunca pode derrubar o daemon compartilhado.
    return { id: msg.id, error: { code: -32000, message: `Erro interno: ${err && err.message}` } };
  }
}

function createServer(ctxOverride) {
  const ctx = ctxOverride || {
    cache: new Map(),
    hits: 0,
    misses: 0,
    lastActivity: Date.now(),
  };
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    const frames = parseStream(socket);
    frames.on('data', (msg) => {
      ctx.lastActivity = Date.now();
      const reply = handleMessage(msg, ctx);
      if (reply) writeFrame(socket, reply);
    });
    frames.on('error', () => socket.destroy());
    frames.on('end', () => socket.end());
  });
  server.ctx = ctx;
  return server;
}

/**
 * Um único timer, reagendado para o instante exato em que a ociosidade venceria: o daemon acorda uma vez por
 * janela de atividade, não a cada minuto. Sem `.unref()` de propósito: é ele que mantém o daemon vivo até decidir morrer.
 */
function scheduleIdleShutdown(server, lockFile, idleTimeoutMs, depsOverride) {
  const deps = {
    nowFn: Date.now,
    setTimeoutFn: setTimeout,
    unlinkFn: (p) => { try { fs.unlinkSync(p); } catch { /* best-effort */ } },
    exitFn: (code) => process.exit(code),
    liveSessionsFn: () => SA.liveSessions().total,
    ...depsOverride,
  };
  if (!(idleTimeoutMs > 0)) return null;
  const arm = (waitMs) => deps.setTimeoutFn(() => {
    const idleFor = deps.nowFn() - server.ctx.lastActivity;
    if (idleFor < idleTimeoutMs) { arm(idleTimeoutMs - idleFor); return; }
    let live = 0;
    try { live = deps.liveSessionsFn(); } catch { /* sem leitura das sessões: vale a ociosidade */ }
    if (live > 0) { arm(idleTimeoutMs); return; }
    process.stderr.write(`token-guard daemon ocioso por ${idleTimeoutMs}ms — encerrando.\n`);
    DL.noteExitReason(`ocioso por ${idleTimeoutMs}ms`);
    deps.unlinkFn(lockFile);
    DH.removeEndpointIfOwned(process.pid);
    server.close(() => deps.exitFn(0));
  }, waitMs);
  return arm(idleTimeoutMs - (deps.nowFn() - server.ctx.lastActivity));
}

/**
 * Reivindica o mutex de reclaim de socket órfão. Caminho livre: `wx` puro
 * (O_EXCL do SO) — atômico, nunca disputado incorretamente.
 *
 * Caminho de dono morto — histórico (rodadas 4-7 de revisão independente
 * F4): unlink+recreate simples (r4, TOCTOU sem revalidação) → releitura de
 * confirmação antes do unlink (r5, janela residual estreita mas real) →
 * rename-to-destino-fixo+releitura (r6, PROVADO incorreto por prova lógica:
 * rename-para-destino-fixo nunca falha por já existir, não é CAS) → arbiter
 * em duas camadas cujo self-heal reintroduzia o mesmo unlink+recreate um
 * nível abaixo (r7, reproduzido empiricamente 15/15 pelo revisor) →
 * rename-from-source (fix da r7) — que um stress test empírico desta sessão
 * (8 processos reais concorrentes × 15 trials, script descartável, não
 * versionado) provou AINDA correr: um processo atrasado pode renomear o
 * lock que outro processo JÁ recriou como vivo, porque a decisão "dono
 * morto" (leitura) e a ação de roubo (rename) não são atômicas juntas — o
 * primitivo de rename em si é exclusivo, mas não valida que o conteúdo
 * ainda é o mesmo que justificou a decisão de roubar. Uma correção
 * genuinamente livre desta corrida exigiria um protocolo de
 * settling/backoff (ex.: bakery algorithm) — desproporcional pro que este
 * mutex de fato protege.
 *
 * DECISÃO DE DESIGN (limite reconhecido, não bug pendente): este mutex é
 * uma OTIMIZAÇÃO pra evitar que dois processos façam unlink+listen
 * redundante no MESMO socket órfão ao mesmo tempo. A garantia real de
 * singleton não depende dele — vem do `server.listen()` mais abaixo, cujo
 * `EADDRINUSE` é arbitrado pelo próprio SO (duas camadas de defesa:
 * lock-record como pré-checagem rápida, bind real como autoridade final).
 * Se este mutex correr, o pior caso é dois processos tentando unlink+listen
 * no mesmo socket quase ao mesmo tempo — autocorrigido, porque o bind
 * exclusivo do SO ainda garante que só um processo fica de pé escutando.
 * Best-effort aqui é suficiente; perseguir exclusão perfeita neste nível
 * não muda a invariante que realmente importa (nunca dois daemons vivos
 * escutando o mesmo endpoint).
 *
 * Roubo do mutex de dono morto (desde a 2.8.2): rename para um nome único +
 * releitura + devolução por `link` quando o arquivo tirado não é o morto. Fecha
 * a corrida de dois ladrões que media 4 em 400 duplos vencedores em Linux real
 * (0 em 800 depois); só falharia com um TERCEIRO processo entrando na janela
 * entre o rename e a devolução.
 *
 * Nuance validada na rodada 8 de revisão independente F4 (reprodução
 * empírica fresca, 16/16 trials em POSIX real): se o processo B "rouba" e
 * apaga o arquivo de socket bem na janela transitória em que o processo A
 * está ELE MESMO no meio do próprio unlink→listen (não um daemon A já
 * estável — esse caso o `probe` abaixo detecta de forma confiável), o
 * arquivo pode sumir debaixo de A. A não perde o fd que já tem nem aceita
 * conexão de mais ninguém no mesmo bind, mas fica inalcançável via o path
 * até sua própria tentativa de retry falhar com EADDRINUSE de novo e
 * desistir via `giveUp()` — autolimitado, nunca viola "dois processos
 * aceitando conexão no mesmo path simultaneamente".
 */
function claimOrphanMutex(mutexPath) {
  const token = `${process.pid}:${crypto.randomBytes(8).toString('hex')}`;
  try {
    fs.writeFileSync(mutexPath, token, { flag: 'wx' });
    return true;
  } catch (err) {
    if (err.code !== 'EEXIST') return false;
  }
  let observed;
  try { observed = fs.readFileSync(mutexPath, 'utf8'); } catch { return false; }
  const ownerPid = parseInt(observed, 10);
  if (!Number.isInteger(ownerPid) || ownerPid <= 0 || DL.REAL_DEPS.isAlive(ownerPid)) return false;
  // Roubo em duas etapas: o rename tira o arquivo do lugar (atômico — de dois
  // ladrões do MESMO arquivo morto só um consegue; o outro toma ENOENT e
  // desiste) e a releitura confirma que o que saiu é o arquivo morto que
  // justificou o roubo. Se um concorrente já tinha recriado o mutex como vivo,
  // o arquivo dele é devolvido por `link` (falha com EEXIST em vez de
  // sobrescrever) e este processo desiste — nunca dois donos do mesmo reclaim.
  const aside = `${mutexPath}.stale.${token.replace(':', '-')}`;
  try { fs.renameSync(mutexPath, aside); } catch { return false; }
  let moved = null;
  try { moved = fs.readFileSync(aside, 'utf8'); } catch { /* sem leitura: trata como não confirmado */ }
  if (moved !== observed) {
    try { fs.linkSync(aside, mutexPath); } catch { /* já recriado por outro: ele segue dono */ }
    try { fs.unlinkSync(aside); } catch { /* best-effort */ }
    return false;
  }
  try { fs.unlinkSync(aside); } catch { /* best-effort */ }
  try {
    fs.writeFileSync(mutexPath, token, { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

/**
 * A18: daemon morto por kill/reboot não passa pelo shutdown e deixa o lock
 * para trás — um por SID de teste/bench, sem ninguém para coletar. Ao subir,
 * apaga os locks de token-guard cujo pid está morto (os de pid vivo ficam:
 * podem ser de outro daemon de pé).
 */
function sweepStaleLocks(dir, ownLock) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (!/^token-guard-.*\.lock$/.test(name)) continue;
    const file = path.join(dir, name);
    if (file === ownLock) continue;
    const rec = DL.readLockRecord(file);
    if (rec && !DL.REAL_DEPS.isAlive(rec.pid)) {
      try { fs.unlinkSync(file); } catch { /* em uso: fica para a próxima */ }
    }
  }
}

const HANDOVER_STEP_TIMEOUT_MS = 15000;
const HANDOVER_DRAIN_MS = 5000;
const HANDOVER_GRACE_MS = 1000;

/** `script` é o daemon-server.cjs de uma instalação do token-guard (o pipe é do usuário, mas não executa caminho qualquer). */
function isDaemonScript(script) {
  if (typeof script !== 'string' || path.basename(script) !== 'daemon-server.cjs') return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(script), '..', 'package.json'), 'utf8'));
    return typeof pkg.name === 'string' && /token-guard$/.test(pkg.name);
  } catch { return false; }
}

/**
 * Sobe o sucessor com um canal IPC e lhe entrega o socket de escuta do HTTP: os dois processos aceitam
 * conexões na MESMA porta (o Windows não deixa dois binds), então nenhuma chamada de hook encontra a porta
 * fechada. Resolve `{ok:true, pid, port}` quando o sucessor confirma que escuta, ou `{ok:false, error}`
 * (o sucessor é encerrado e o daemon atual segue servindo).
 */
function launchSuccessor(script, endpoint, httpServer) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(process.execPath, [script, endpoint], {
        detached: true,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        windowsHide: true,
        env: { ...process.env, TOKEN_GUARD_TAKEOVER_FROM: String(process.pid) },
      });
    } catch (err) { return resolve({ ok: false, error: `não consegui iniciar o sucessor: ${err.message}` }); }
    let settled = false;
    const finish = (out) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!out.ok) { try { child.kill(); } catch { /* já saiu */ } }
      resolve(out);
    };
    const timer = setTimeout(() => finish({ ok: false, error: `o sucessor não assumiu o HTTP em ${HANDOVER_STEP_TIMEOUT_MS} ms` }), HANDOVER_STEP_TIMEOUT_MS);
    child.once('error', (err) => finish({ ok: false, error: `sucessor: ${err.message}` }));
    child.once('exit', (code) => finish({ ok: false, error: `o sucessor saiu (código ${code}) antes de assumir o HTTP` }));
    child.on('message', (m) => {
      if (!m) return;
      if (m.type === 'ready') {
        child.send({ type: 'http-handle' }, httpServer, (err) => { if (err) finish({ ok: false, error: `não passei o socket ao sucessor: ${err.message}` }); });
      } else if (m.type === 'http-listening') {
        if (!m.port) return finish({ ok: false, error: 'o sucessor não abriu o HTTP (sem token no perfil)' });
        child.removeAllListeners('exit');
        try { child.disconnect(); } catch { /* canal já fechado */ }
        child.unref();
        finish({ ok: true, pid: child.pid, port: m.port });
      }
    });
  });
}

/**
 * Sobe o daemon: toma o lock, escuta o pipe e serve o hook http. Como sucessor de uma troca, recebe do daemon
 * anterior o socket de escuta do HTTP antes de assumir o pipe.
 *
 * @param {string} [endpointOverride] pipe ou socket a escutar; sem ele, o do usuário.
 * @returns {import('net').Server} o servidor do pipe.
 */
function start(endpointOverride) {
  const endpoint = endpointOverride || defaultEndpoint();
  const lockFile = defaultLockPath(endpoint);
  // Variável de ambiente só serve a este processo: não pode vazar para o que ele spawna (ícone, auto-update).
  const takeoverFrom = Number(process.env.TOKEN_GUARD_TAKEOVER_FROM) || 0;
  delete process.env.TOKEN_GUARD_TAKEOVER_FROM;
  const successor = takeoverFrom > 0 && typeof process.send === 'function';
  DL.hookProcess();

  // F4 (D4/D5): antes de tentar o listen, decide via lock-record se já existe
  // outro daemon vivo neste endpoint. Isto é só a primeira linha de defesa —
  // a autoridade real é o próprio `listen()` abaixo (EADDRINUSE), que cobre a
  // janela de corrida entre este check e o listen.
  const lockResult = DL.acquireLock({
    lockFile, pid: process.pid, protocolVersion: PROTOCOL_VERSION, packageVersion: PACKAGE_VERSION,
  });
  // A18: pid vivo no lock NÃO prova daemon vivo — depois de kill/reboot o SO
  // reusa pids (comum no Windows) e o lock órfão travava o daemon fora para
  // sempre, em silêncio. O lock é só pista; quem decide é o listen() abaixo
  // (EADDRINUSE/probe), que já cobre o daemon de verdade.
  if (!lockResult.acquired) {
    process.stderr.write(`token-guard daemon: lock aponta pid ${lockResult.existing.pid} vivo — conferindo pelo endpoint\n`);
  }
  // Lock reclamado de um daemon anterior que morreu sem limpar: no POSIX o
  // arquivo de socket pode ter sobrevivido ao processo morto e bloquear o
  // listen() com EADDRINUSE mesmo sem ninguém escutando — remove antes.
  if (lockResult.acquired && lockResult.reclaimedStale && process.platform !== 'win32' && !successor) {
    try { fs.unlinkSync(endpoint); } catch { /* pode já não existir */ }
  }

  const server = createServer();
  server.ctx.requestShutdown = () => {
    // Com a troca em curso este processo já vai sair; sair agora fecharia a porta antes de o sucessor assumi-la.
    if (handingOver) return;
    process.stderr.write('token-guard daemon: shutdown solicitado (versão desatualizada) — encerrando.\n');
    DL.noteExitReason('shutdown solicitado');
    try { fs.unlinkSync(lockFile); } catch { /* best-effort */ }
    server.close(() => process.exit(0));
  };

  let httpServer = null;
  let httpStarted = false;

  /**
   * Com o token do usuário no perfil, serve também o hook http do Claude Code. `listen` recebe o servidor e
   * resolve a porta (porta dinâmica, ou o socket herdado do daemon anterior). Resolve a porta, ou null se o
   * HTTP não subiu (sem token ou sem porta), com o motivo no daemon.log.
   */
  const startHttp = (listen) => {
    httpStarted = true;
    const token = DH.readToken();
    if (!token) return Promise.resolve(null);
    EV.trim();
    let httpPort = 0;
    const ui = UI.create({
      token, version: PACKAGE_VERSION, getPort: () => httpPort,
      onSaved: (patch) => { if (patch && patch.ui && patch.ui.tray) TRAY.ensure(); },
    });
    httpServer = DH.createHttpServer({
      token,
      version: PACKAGE_VERSION,
      handle: (msg) => handleMessage(msg, server.ctx),
      onActivity: () => { server.ctx.lastActivity = Date.now(); },
      ui,
    });
    server.once('close', () => { ui.close(); httpServer.close(); });
    // Onde subiu vai para ~/.token-guard/daemon-http.json e para o settings.json do Claude Code:
    // a URL nunca fica presa no endpoint de um daemon anterior.
    return listen(httpServer).then(async (port) => {
      httpPort = port;
      process.stderr.write(`token-guard daemon: hook http em 127.0.0.1:${port}\n`);
      // O daemon roda destacado e o stderr dele não é lido: o daemon.log é o único rastro de para onde os hooks foram.
      const on = { port };
      if (successor) on.handoverFrom = takeoverFrom;
      try {
        await DH.writeJsonAtomicAsync(DH.endpointPath(), { port, url: `http://127.0.0.1:${port}/token-guard`, pid: process.pid, version: PACKAGE_VERSION });
      } catch (err) {
        on.endpointError = err.message;
        process.stderr.write(`token-guard daemon: não gravou ${DH.endpointPath()} (${err.message})\n`);
      }
      const sync = DH.syncClaudeSettings(port);
      if (sync.ok) on.hooksRepointed = sync.changed;
      else on.hooksError = sync.error;
      const codexSync = DH.syncCodexConfig(port);
      if (codexSync.ok) on.codexRepointed = codexSync.changed;
      else on.codexError = codexSync.error;
      DL.logLifecycle('http-on', on);
      if (!sync.ok) process.stderr.write(`token-guard daemon: settings.json do Claude Code NÃO reapontado para a porta ${port}: ${sync.error}\n`);
      else if (sync.changed) process.stderr.write(`token-guard daemon: ${sync.changed} hook(s) http do Claude Code reapontado(s) para a porta ${port}\n`);
      // Ícone na bandeja: um por usuário; o que sobrou do daemon anterior dá lugar ao deste código.
      const tray = TRAY.ensure({ replace: true });
      if (!tray.started && tray.reason) {
        process.stderr.write(`token-guard daemon: ícone da bandeja não iniciado (${tray.reason})\n`);
        DL.logLifecycle('tray-off', { reason: tray.reason });
      }
      return port;
    }, (err) => {
      // Fail-loud: sem HTTP, o hook do Claude Code cai em conexão recusada
      // (fail-open). Registra o motivo para o SessionStart avisar o usuário.
      const why = DH.fixedPort()
        ? `porta fixa ${DH.fixedPort()} (TOKEN_GUARD_HTTP_PORT) ocupada ou recusada: ${err.code || err.message}`
        : `nenhuma porta disponível: ${err.code || err.message}`;
      process.stderr.write(`token-guard daemon: hook http DESLIGADO — ${why}\n`);
      DL.logLifecycle('http-off', { reason: why });
      try { DH.writeJsonAtomic(DH.endpointPath(), { ...(DH.readEndpoint() || {}), error: why, pid: process.pid, version: PACKAGE_VERSION }); } catch { /* o stderr acima já registrou */ }
      return null;
    });
  };

  // Sucessor: recebe o socket de escuta do HTTP do daemon anterior e começa a aceitar nele antes de ter o pipe.
  if (successor) {
    process.on('message', (msg, handle) => {
      if (!msg || msg.type !== 'http-handle' || !handle || httpStarted) return;
      startHttp((s) => new Promise((resolve, reject) => {
        s.once('error', reject);
        s.listen(handle, () => resolve(s.address().port));
      })).then((port) => { try { process.send({ type: 'http-listening', port }); } catch { /* o daemon anterior saiu */ } });
    });
  }

  let handingOver = false;
  /**
   * Entrega o HTTP ao sucessor e só então solta o pipe e sai; falhando, segue servindo. O sucessor só é criado
   * depois que a resposta saiu: criar o processo segura o laço de eventos (até 1,5 s medido no Windows).
   *
   * @param {{daemonServerPath?: string}} params daemon-server.cjs da instalação que assume.
   * @returns {{ok: true, started: true}|{ok: false, error: string}} troca iniciada, ou o motivo da recusa.
   */
  server.ctx.handover = (params) => {
    const script = params && params.daemonServerPath;
    if (handingOver) return { ok: false, error: 'já há uma troca em andamento' };
    if (!httpServer || !httpServer.listening) return { ok: false, error: 'sem hook http no ar para passar ao sucessor' };
    if (!isDaemonScript(script)) return { ok: false, error: `não é o daemon-server.cjs de uma instalação do token-guard: ${script}` };
    handingOver = true;
    const settle = (r) => {
      if (!r.ok) {
        handingOver = false;
        DL.logLifecycle('handover-failed', { error: r.error });
        process.stderr.write(`token-guard daemon: troca sem queda falhou (${r.error}) — sigo servindo.\n`);
        return;
      }
      DL.noteExitReason(`troca sem queda: o pid ${r.pid} assumiu o HTTP`);
      try { fs.unlinkSync(lockFile); } catch { /* best-effort */ }
      // Respostas com `Connection: close` fazem os clientes largarem as conexões persistentes por conta própria;
      // só depois o antigo fecha o que sobrou, para o reset não pegar um pedido em voo.
      httpServer.draining = true;
      setTimeout(() => {
        let open = 2;
        const closed = () => { if (--open === 0) process.exit(0); };
        httpServer.close(closed);
        server.close(closed);
        setInterval(() => { if (httpServer.closeIdleConnections) httpServer.closeIdleConnections(); }, 100).unref();
      }, HANDOVER_GRACE_MS);
      setTimeout(() => process.exit(0), HANDOVER_GRACE_MS + HANDOVER_DRAIN_MS);
    };
    setImmediate(() => launchSuccessor(script, endpoint, httpServer).then(settle));
    return { ok: true, started: true };
  };

  // Mutex de arquivo (create exclusivo `wx` — atômico no POSIX) pro trecho
  // crítico de reclaim de socket órfão abaixo. Sem isto, dois daemons
  // concorrentes reclamando o MESMO socket órfão simultaneamente podiam
  // ambos "vencer" (um deles apaga o socket que o outro acabou de vincular)
  // e ficar dois processos vivos ao mesmo tempo — achado da rodada 2 de
  // revisão independente F4, sobre o fix do achado CRITICAL da rodada 1.
  let orphanMutexPath = null;
  const releaseOrphanMutex = () => {
    if (!orphanMutexPath) return;
    try { fs.unlinkSync(orphanMutexPath); } catch { /* best-effort */ }
    orphanMutexPath = null;
  };

  const onListening = () => {
    releaseOrphanMutex();
    // D5: restringe o socket POSIX ao dono (equivalente Windows — DACL do
    // named pipe — não é exposto pela API pública do Node; verificação fica
    // no script manual scripts/verify-daemon-security.ps1, não fingida aqui).
    if (process.platform !== 'win32') {
      try { fs.chmodSync(endpoint, 0o700); } catch { /* best-effort */ }
    }
    process.stderr.write(`token-guard daemon pronto em ${endpoint} (${PACKAGE_VERSION})\n`);
    DL.recordStart({ version: PACKAGE_VERSION, endpoint, idleMs: IDLE_TIMEOUT_MS }, undefined, takeoverFrom);
    // Escutando = somos o dono: o lock passa a apontar para nós (cobre o caso
    // em que acquireLock recusou por um pid reusado).
    DL.writeLockRecord(lockFile, { pid: process.pid, protocolVersion: PROTOCOL_VERSION, packageVersion: PACKAGE_VERSION });
    sweepStaleLocks(path.dirname(lockFile), lockFile);
    if (!httpStarted) startHttp((s) => DH.listenFirstFree(s, DH.candidatePorts()));
    scheduleIdleShutdown(server, lockFile, idleTimeoutFor(process.env.TOKEN_GUARD_DAEMON_IDLE_MS, Boolean(DH.readToken())));
  };
  // Já retried o listen uma vez após remover um socket órfão? Cobre o caso em
  // que o lock-record está ausente/corrompido (então `acquireLock` não marcou
  // `reclaimedStale`) mas o arquivo de socket de um daemon anterior morto
  // sobreviveu no disco — sem isto, esse cenário derrubava o daemon novo pra
  // sempre com um falso "já em execução" (achado de revisão independente F4).
  let retriedOrphanUnlink = false;
  // Windows: named pipes não têm backing de arquivo — o kernel libera o
  // handle quando o processo dono termina, mesmo abruptamente, então não
  // existe "arquivo de socket órfão" pra fazer unlink (a lógica acima é
  // POSIX-only por natureza, não por lacuna). Mas um EADDRINUSE pode ainda
  // ocorrer numa janela curta entre a morte do processo dono e a liberação
  // efetiva do handle pelo kernel — sem retry, esse caso caía direto em
  // "já em execução" permanente mesmo com o lock-record confirmando dono
  // morto (achado do backlog A4). Retry com backoff curto (sem unlink, que
  // não se aplica) cobre essa janela.
  const WIN32_RETRY_DELAY_MS = 50;
  // O sucessor espera o antigo soltar o pipe (ele só o solta depois de passar o HTTP): janela de segundos, não de milissegundos.
  const WIN32_MAX_RETRIES = successor ? 200 : 3;
  let win32RetryCount = 0;
  // Guarda o timer pendente pra poder cancelar: sem isto, um `close()`
  // chamado durante a janela de retry (até 150ms) é desfeito silenciosamente
  // — o timer ainda dispara `server.listen()` depois do close, reabrindo o
  // servidor num bind novo mesmo tendo sido "fechado" (achado de revisão
  // independente, reproduzido: `listen()` pós-`close()` reabre com sucesso,
  // não lança). Esse caminho é exercitado em test/daemon-singleton.test.cjs
  // ("win32 close() durante janela de retry"), que prova o cancelamento.
  let win32RetryTimer = null;
  server.once('close', () => {
    if (win32RetryTimer) { clearTimeout(win32RetryTimer); win32RetryTimer = null; }
  });
  const giveUp = () => {
    releaseOrphanMutex();
    process.stderr.write(`token-guard daemon já em execução em ${endpoint} — encerrando (singleton)\n`);
    process.exit(0);
  };
  server.once('listening', onListening);
  server.on('error', (err) => {
    releaseOrphanMutex();
    if (DL.isSingletonConflict(err)) {
      if (process.platform === 'win32' || successor) {
        if (win32RetryCount < WIN32_MAX_RETRIES) {
          win32RetryCount++;
          win32RetryTimer = setTimeout(() => {
            win32RetryTimer = null;
            server.listen(endpoint);
          }, WIN32_RETRY_DELAY_MS);
          return;
        }
        giveUp();
        return;
      }
      if (!retriedOrphanUnlink) {
        retriedOrphanUnlink = true;
        orphanMutexPath = `${endpoint}.reclaim`;
        if (!claimOrphanMutex(orphanMutexPath)) {
          // outro processo já está no meio de um reclaim deste MESMO
          // endpoint agora (e está vivo) — não corre junto (exatamente a
          // race encontrada na revisão F4); desiste nesta tentativa,
          // fail-open pro caminho ephemeral do cliente (lib/daemon-client.cjs).
          orphanMutexPath = null;
          giveUp();
          return;
        }
        // EADDRINUSE aqui pode ser um socket de verdade (daemon vivo cujo
        // lock-record sumiu por fora — ex.: apagado manualmente) OU um
        // arquivo de socket órfão de um processo morto. Sonda com uma
        // conexão real antes de decidir: conectou = tem alguém do outro
        // lado, desiste; recusado/sem ninguém = órfão, remove e tenta de novo.
        const probe = net.connect(endpoint);
        probe.once('connect', () => { probe.destroy(); giveUp(); });
        probe.once('error', (probeErr) => {
          if (!probeErr || (probeErr.code !== 'ECONNREFUSED' && probeErr.code !== 'ENOENT')) { giveUp(); return; }
          try {
            fs.unlinkSync(endpoint);
            server.listen(endpoint);
          } catch {
            giveUp();
          }
        });
        return;
      }
      giveUp();
      return;
    }
    process.stderr.write(`token-guard daemon falhou: ${err.message}\n`);
    DL.noteExitReason(`listen falhou: ${err.code || err.message}`);
    process.exit(1);
  });
  server.listen(endpoint);
  if (successor) process.send({ type: 'ready' });
  return server;
}

if (require.main === module) {
  const given = process.argv[2];
  const refusal = require('../lib/daemon-proto.cjs').userEndpointRefusal({ endpoint: given || defaultEndpoint() });
  if (refusal) {
    process.stderr.write(`${refusal}\n`);
    process.exit(2);
  }
  start(given || undefined);
}

module.exports = {
  createServer, dispatch, dispatchContract, dispatchPostprocess, handleMessage, start,
  scheduleIdleShutdown,
  defaultEndpoint, defaultWindowsSid, defaultLockPath, ruleSetHash, PROTOCOL_VERSION, PACKAGE_VERSION,
  IDLE_TIMEOUT_MS, idleTimeoutFromEnv, idleTimeoutFor,
};
