'use strict';
/**
 * daemon-http-port.test.cjs — porta dinâmica do hook http (nada preso no endpoint antigo).
 *
 * Invariantes:
 *   · ordem de bind: última registrada → livre; fixada por env: só ela; sem registro nem env
 *     não há porta padrão (o sistema escolhe);
 *   · o daemon grava onde subiu (daemon-http.json) e reescreve os hooks http do
 *     token-guard no settings.json do Claude Code — só esses, só se a URL difere da canônica,
 *     que declara hook-origin=token-guard e o port-file;
 *   · daemon que volta com a porta anterior ocupada sobe em outra e o
 *     settings.json acompanha; o SessionStart corrige settings.json defasado;
 *   · porta fixa ocupada: HTTP desligado com motivo registrado e o SessionStart
 *     avisa o usuário (systemMessage), em vez de seguir calado.
 */

require('./bootstrap.cjs');

const { freePort } = require('./ports.cjs');

const fs = require('fs');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const { TMP, BIG } = require('./fixtures/cases.cjs');
const DH = require('../adapters/daemon-http.cjs');

const DAEMON = path.join(__dirname, '..', 'adapters', 'daemon-server.cjs');
const SESSION = path.join(__dirname, '..', 'adapters', 'session-start.cjs');

let pass = 0;
let fail = 0;
function check(label, cond, detail) {
  if (cond) { pass++; return; }
  fail++;
  console.error(`  ✗ ${label}${detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 300) : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Com timeout: uma porta que aceita e nunca responde (o bloqueador do teste) não pode travar a suíte.
function post(port, body, token, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const data = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, path: '/token-guard/pre', method: 'POST', timeout: timeoutMs,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'x-token-guard': token },
    }, (res) => {
      let out = '';
      res.on('data', (c) => { out += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: out }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }); });
    req.on('error', (e) => resolve({ status: 0, body: e.code }));
    req.end(data);
  });
}

/** Ocupa `port` (0 = qualquer); se já estiver ocupada por outro, devolve null — ocupada do mesmo jeito. */
function block(port) {
  return new Promise((resolve) => {
    const s = net.createServer((sock) => sock.on('error', () => {}));
    s.once('error', () => resolve(null));
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
}

/** Ocupa `port` assim que o dono anterior a soltar; lança se ela não ficar livre em 30 s. */
async function blockWhenFree(port) {
  for (let i = 0; i < 300; i++) {
    const s = await block(port);
    if (s) return s;
    await sleep(100);
  }
  throw new Error(`porta ${port} não ficou livre em 30 s: o daemon anterior não saiu`);
}

const claudeDeny = { tool_name: 'Read', tool_input: { file_path: BIG }, cwd: TMP, session_id: 'port-t' };
const settingsFile = DH.claudeSettingsPath();

function writeSettings(port) {
  const tg = (route) => ({ type: 'http', url: `http://127.0.0.1:${port}/token-guard/${route}`, headers: { 'X-Token-Guard': 'x' }, timeout: 10 });
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify({
    theme: 'dark',
    hooks: {
      PreToolUse: [{ matcher: 'Read', hooks: [tg('pre'), { type: 'http', url: `http://127.0.0.1:${port}/outro/pre` }] }],
      PostToolUse: [{ hooks: [tg('post')] }],
      UserPromptSubmit: [{ hooks: [tg('prompt'), { type: 'command', command: 'echo oi' }] }],
    },
  }, null, 2));
}

function tgUrls() {
  const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  return [s.hooks.PreToolUse[0].hooks[0].url, s.hooks.PostToolUse[0].hooks[0].url, s.hooks.UserPromptSubmit[0].hooks[0].url];
}

function tgPorts() {
  return tgUrls().map((u) => Number(/:(\d+)\//.exec(u)[1]));
}

// Teto largo: com a máquina carregada o daemon leva mais de 6 s para subir, e ler o endpoint antigo daria falso negativo.
async function waitEndpoint(pred) {
  for (let i = 0; i < 300; i++) {
    const e = DH.readEndpoint();
    if (e && pred(e)) return e;
    await sleep(100);
  }
  return DH.readEndpoint();
}

// O daemon grava o endpoint e só depois sincroniza o settings.json: espera a sincronia em vez de ler cedo.
async function waitPorts(port) {
  for (let i = 0; i < 300; i++) {
    try { if (tgPorts().every((p) => p === port)) break; } catch { /* settings em escrita */ }
    await sleep(100);
  }
  return tgPorts();
}

function startDaemon(sid, extraEnv) {
  return spawn(process.execPath, [DAEMON], { env: { ...process.env, TOKEN_GUARD_SID: sid, ...(extraEnv || {}) }, stdio: 'ignore' });
}

// Espera a saída de verdade: o passo seguinte ocupa a porta deste daemon, e ela só fica livre depois que ele morre.
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once('exit', r));
  try { child.kill(); } catch { /* já saiu */ }
  await Promise.race([exited, sleep(10000)]);
}

(async () => {
  console.log('\n  [daemon-http · porta dinâmica e reapontamento do Claude Code]');
  const savedFixed = process.env.TOKEN_GUARD_HTTP_PORT;
  delete process.env.TOKEN_GUARD_HTTP_PORT;

  // 1 · ordem de candidatos
  fs.rmSync(DH.endpointPath(), { force: true });
  check('sem registro nem env: nenhuma porta padrão, o sistema escolhe', JSON.stringify(DH.candidatePorts()) === '[0]', DH.candidatePorts());
  check('sem registro nem env: clientes não inventam porta', DH.httpPort() === null, DH.httpPort());
  DH.writeJsonAtomic(DH.endpointPath(), { port: 45678 });
  check('com registro: a registrada, depois livre',
    JSON.stringify(DH.candidatePorts()) === JSON.stringify([45678, 0]), DH.candidatePorts());
  check('clientes usam a porta registrada', DH.httpPort() === 45678, DH.httpPort());
  process.env.TOKEN_GUARD_HTTP_PORT = '45999';
  check('porta fixada: só ela', JSON.stringify(DH.candidatePorts()) === '[45999]' && DH.httpPort() === 45999, DH.candidatePorts());
  delete process.env.TOKEN_GUARD_HTTP_PORT;
  fs.rmSync(DH.endpointPath(), { force: true });

  // 2 · bind com fallback
  {
    const busy = await block(0);
    const busyPort = busy.address().port;
    const s1 = http.createServer();
    const got = await DH.listenFirstFree(s1, [busyPort, 0]);
    check('porta ocupada → cai na próxima candidata', got !== busyPort && got > 0, got);
    s1.close();
    const s2 = http.createServer();
    const err = await DH.listenFirstFree(s2, [busyPort]).then(() => null, (e) => e);
    check('só candidata ocupada → rejeita com EADDRINUSE', err && err.code === 'EADDRINUSE', err && err.code);
    busy.close();
  }

  // 3 · reapontamento do settings.json
  {
    writeSettings(41111);
    const r = DH.syncClaudeSettings(42222);
    const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    check('reaponta os 3 hooks http do token-guard', r.ok && r.changed === 3 && tgPorts().every((p) => p === 42222), { r, ports: tgPorts() });
    check('a URL reescrita declara a origem e o arquivo dono da porta', tgUrls().every((u, i) => u === DH.hookUrl(42222, ['pre', 'post', 'prompt'][i]) && /[?&]hook-origin=token-guard(&|$)/.test(u) && /[?&]port-file=~\/\.token-guard\/daemon-http\.json(&|$)/.test(u)), tgUrls());
    check('preserva hook http forasteiro, hook de comando e outras chaves',
      s.hooks.PreToolUse[0].hooks[1].url === 'http://127.0.0.1:41111/outro/pre' &&
      s.hooks.UserPromptSubmit[0].hooks[1].command === 'echo oi' && s.theme === 'dark', s);
    const before = fs.readFileSync(settingsFile, 'utf8');
    const again = DH.syncClaudeSettings(42222);
    check('URL já canônica → não regrava', again.ok && again.changed === 0 && fs.readFileSync(settingsFile, 'utf8') === before, again);
    writeSettings(42222);
    const legacy = DH.syncClaudeSettings(42222);
    check('mesma porta sem a origem na URL → reescreve com a origem', legacy.ok && legacy.changed === 3 && tgUrls().every((u) => /hook-origin=token-guard/.test(u)), { legacy, urls: tgUrls() });
    fs.writeFileSync(settingsFile, '{ quebrado');
    const bad = DH.syncClaudeSettings(43333);
    check('JSON inválido → erro explícito, arquivo intocado', !bad.ok && /JSON/.test(bad.error) && fs.readFileSync(settingsFile, 'utf8') === '{ quebrado', bad);
    fs.rmSync(settingsFile, { force: true });
    const none = DH.syncClaudeSettings(43333);
    check('sem settings.json → nada a fazer, sem criar arquivo', none.ok && none.changed === 0 && !fs.existsSync(settingsFile), none);
  }

  {
    const silent = await block(0);
    const r = await post(silent.address().port, claudeDeny, 'x', 500);
    check('porta que aceita e não responde vira timeout, não trava a suíte', r.status === 0 && r.body === 'timeout', r);
    silent.close();
  }

  // 4 · daemon real: troca de porta acompanhada pelo settings.json
  const token = 'tok-' + Math.random().toString(36).slice(2);
  fs.mkdirSync(path.dirname(DH.httpTokenPath()), { recursive: true });
  fs.writeFileSync(DH.httpTokenPath(), token);
  const sid = `http-port-${process.pid}`;
  const recorded = await freePort();
  DH.writeJsonAtomic(DH.endpointPath(), { port: recorded });
  writeSettings(await freePort());

  let d = startDaemon(sid);
  let ep = await waitEndpoint((e) => e.pid === d.pid);
  check('sobe na porta do arquivo de execução', ep && ep.port === recorded && !ep.error, ep);
  const p1 = await waitPorts(recorded);
  check('settings.json reapontado para a porta registrada', p1.every((p) => p === recorded), p1);
  check('ao subir, o daemon reescreve a URL com a origem declarada', tgUrls().every((u, i) => u === DH.hookUrl(recorded, ['pre', 'post', 'prompt'][i])), tgUrls());
  let res = await post(recorded, claudeDeny, token);
  check('hook http responde na porta nova', res.status === 200 && /"deny"/.test(res.body), res);
  await stop(d);

  // Com a máquina carregada o daemon parado ainda segura a porta: ocupar cedo falharia em silêncio e o próximo a herdaria.
  const recordedBlocker = await blockWhenFree(recorded);
  d = startDaemon(sid);
  ep = await waitEndpoint((e) => e.pid === d.pid);
  const moved = ep && ep.port;
  check('daemon volta com a porta anterior ocupada → sobe em outra livre', moved && moved !== recorded && !ep.error, ep);
  const p2 = await waitPorts(moved);
  check('settings.json acompanha a porta nova (sessão aberta segue o daemon)', p2.every((p) => p === moved), p2);
  res = await post(moved, claudeDeny, token);
  check('hook http responde depois da troca', res.status === 200 && /"deny"/.test(res.body), res);

  // SessionStart corrige settings.json defasado (ex.: atualização feita à mão)
  writeSettings(recorded);
  const ss = spawnSync(process.execPath, [SESSION], {
    input: JSON.stringify({ hook_event_name: 'SessionStart', cwd: TMP }),
    env: { ...process.env, TOKEN_GUARD_SID: sid }, encoding: 'utf8', timeout: 15000,
  });
  check('SessionStart sai limpo com o daemon de pé', ss.status === 0 && ss.stdout === '', { status: ss.status, out: ss.stdout, err: ss.stderr });
  check('SessionStart reaponta settings.json defasado', tgPorts().every((p) => p === moved), tgPorts());
  await stop(d);

  // 4b · saída limpa (ocioso): o arquivo de porta some, sem deixar porta velha para trás
  {
    const idle = startDaemon(`${sid}-idle`, { TOKEN_GUARD_DAEMON_IDLE_MS: '1500' });
    const own = await waitEndpoint((e) => e.pid === idle.pid);
    check('o daemon ocioso registra a porta antes de sair', own && own.pid === idle.pid, own);
    const exited = new Promise((r) => idle.once('exit', r));
    await Promise.race([exited, sleep(30000)]);
    check('saída limpa remove o arquivo de porta que era dele', idle.exitCode === 0 && !fs.existsSync(DH.endpointPath()), { code: idle.exitCode, file: fs.existsSync(DH.endpointPath()) });
    DH.writeJsonAtomic(DH.endpointPath(), { port: 41999, pid: 2147483000 });
    DH.removeEndpointIfOwned(process.pid);
    check('arquivo de porta de outro pid (sucessor) não é apagado', fs.existsSync(DH.endpointPath()));
    DH.writeJsonAtomic(DH.endpointPath(), { port: recorded });
  }

  // 5 · porta fixa ocupada: fail-loud
  {
    writeSettings(recorded);
    const fixedEnv = { TOKEN_GUARD_HTTP_PORT: String(recorded) };
    d = startDaemon(sid, fixedEnv);
    ep = await waitEndpoint((e) => e.pid === d.pid);
    check('porta fixa ocupada → HTTP desligado com o motivo registrado', ep && /porta fixa/.test(ep.error || ''), ep);
    const loud = spawnSync(process.execPath, [SESSION], {
      input: JSON.stringify({ hook_event_name: 'SessionStart', cwd: TMP }),
      env: { ...process.env, TOKEN_GUARD_SID: sid, ...fixedEnv }, encoding: 'utf8', timeout: 20000,
    });
    let msg = '';
    try { msg = JSON.parse(loud.stdout).systemMessage; } catch { /* checado abaixo */ }
    check('SessionStart avisa o usuário (systemMessage) em vez de calar', loud.status === 0 && /hook http desligado/.test(msg) && /porta fixa/.test(msg), loud.stdout);
    check('settings.json não é tocado quando o HTTP não subiu', tgPorts().every((p) => p === recorded), tgPorts());
    await stop(d);
  }

  // 6 · daemon fora do ar no início da sessão: o SessionStart o religa e diz ao usuário
  {
    writeSettings(recorded);
    const revived = spawnSync(process.execPath, [SESSION], {
      input: JSON.stringify({ hook_event_name: 'SessionStart', cwd: TMP }),
      env: { ...process.env, TOKEN_GUARD_SID: sid }, encoding: 'utf8', timeout: 30000,
    });
    let note = '';
    try { note = JSON.parse(revived.stdout).systemMessage; } catch { /* checado abaixo */ }
    check('SessionStart com o daemon fora do ar o religa e avisa o usuário', revived.status === 0 && /fora do ar e foi religado \(porta \d+\)/.test(note), { out: revived.stdout, err: revived.stderr });
    const ep2 = DH.readEndpoint();
    check('o daemon religado registra a porta e o settings.json a segue', ep2 && ep2.port && (await waitPorts(ep2.port)).every((p) => p === ep2.port), ep2);
  }

  // 7 · guard desligado de propósito com o arquivo de porta de uma execução anterior no disco: nada de "religado"
  {
    const stale = DH.readEndpoint();
    try { process.kill(stale.pid); } catch { /* já saiu */ }
    // A morte é assíncrona: com a máquina carregada a porta ainda responde logo após o kill.
    for (let i = 0; i < 100 && await DH.probeHealth(stale.port, DH.readToken()); i++) await sleep(100);
    fs.writeFileSync(DH.endpointPath(), JSON.stringify(stale));
    check('pré-condição: o arquivo de porta velho está no disco e o daemon não atende', DH.httpPort() === stale.port && !(await DH.probeHealth(stale.port, DH.readToken())), DH.readEndpoint());
    const off =spawnSync(process.execPath, [SESSION], {
      input: JSON.stringify({ hook_event_name: 'SessionStart', cwd: TMP }),
      env: { ...process.env, TOKEN_GUARD_SID: sid, TOKEN_GUARD: 'off' }, encoding: 'utf8', timeout: 30000,
    });
    check('TOKEN_GUARD=off com porta velha no disco: o início de sessão não diz que religou o daemon', off.status === 0 && !/religado|voltou a valer/.test(off.stdout), { out: off.stdout, err: off.stderr });
  }

  recordedBlocker && recordedBlocker.close();
  if (savedFixed !== undefined) process.env.TOKEN_GUARD_HTTP_PORT = savedFixed;

  console.log(`\n  daemon-http-port: ${pass} passaram · ${fail} falharam`);
  process.exit(fail ? 1 : 0);
})();
