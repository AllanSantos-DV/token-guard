'use strict';
/**
 * auto-update.cjs — atualiza a instalação de máquina quando sai versão nova.
 *
 * Disparado num processo destacado e oculto (a sessão não espera rede nem npm), pelo
 * SessionStart do Claude Code e, nos outros harnesses, por launchIfDue. Reaproveita a checagem de versão do
 * `status` (lib/update-check.cjs, cache de 24 h) e, havendo versão nova,
 * reexecuta o instalador DA VERSÃO NOVA com os mesmos alvos da última
 * instalação (~/.token-guard/install-state.json, gravado pelo install.cjs):
 * runtime, hooks/MCP do Claude Code e demais alvos saem atualizados juntos.
 *
 * Fail-loud: o resultado (ok ou falha, com o log) fica em
 * ~/.token-guard/auto-update.json e o próximo SessionStart o mostra ao
 * usuário (systemMessage) uma vez. Desliga com TOKEN_GUARD_AUTO_UPDATE=off
 * (ou TOKEN_GUARD_UPDATE_CHECK=off, que já desliga a checagem).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const PKG = '@allansantos-dev/token-guard';
const MACHINE_TARGETS = ['copilot', 'claude', 'codex', 'cursor', 'mcp'];
const RETRY_AFTER_FAILURE_MS = 24 * 60 * 60 * 1000;
const LOCK_STALE_MS = 15 * 60 * 1000;
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;
/** A varredura do cache custa ~0,8 ms por bucket do _cacache (medido): no máximo uma por dia, fora do hook síncrono. */
const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000;

const dir = () => path.join(os.homedir(), '.token-guard');
const launchMarkPath = () => path.join(dir(), 'auto-update.launch');
const installStatePath = () => path.join(dir(), 'install-state.json');
const resultPath = () => path.join(dir(), 'auto-update.json');
const logPath = () => path.join(dir(), 'auto-update.log');
const lockPath = () => path.join(dir(), 'auto-update.lock');
const pruneStatePath = () => path.join(dir(), 'prune-state.json');

function enabled() {
  return process.env.TOKEN_GUARD_AUTO_UPDATE !== 'off' && process.env.TOKEN_GUARD_UPDATE_CHECK !== 'off';
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** Escrita atômica do servidor http, carregada tarde: o hook do Cursor carrega este módulo a cada evento. */
const writeJson = (file, value) => require('../adapters/daemon-http.cjs').writeJsonAtomic(file, value);

/** Alvos de máquina da última instalação; null = nunca instalado pelo install.cjs. */
function readInstallState() {
  const s = readJson(installStatePath());
  const targets = s && Array.isArray(s.targets) ? s.targets.filter((t) => MACHINE_TARGETS.includes(t)) : [];
  if (!targets.length) return null;
  const state = { targets, httpHooks: s.httpHooks === true };
  if (typeof s.codexHome === 'string' && s.codexHome) state.codexHome = s.codexHome;
  return state;
}

/**
 * Chamado pelo install.cjs: soma os alvos de máquina desta execução aos já registrados. Guarda o
 * CODEX_HOME resolvido no init porque o auto-update roda no ambiente do SessionStart do Claude Code,
 * onde ele pode não existir; sem isso a cópia real do Codex ficaria velha e nasceria outra em ~/.codex.
 */
function recordInstall({ targets, httpHooks, version }) {
  const prev = readInstallState() || { targets: [], httpHooks: false };
  const machine = targets.filter((t) => MACHINE_TARGETS.includes(t));
  if (!machine.length) return;
  const codexHome = machine.includes('codex') ? (process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) : prev.codexHome;
  writeJson(installStatePath(), {
    targets: MACHINE_TARGETS.filter((t) => prev.targets.includes(t) || machine.includes(t)),
    httpHooks: machine.includes('claude') ? Boolean(httpHooks) : prev.httpHooks,
    ...(codexHome ? { codexHome } : {}),
    version,
  });
}

/** Pasta em que o install.cjs copia o pacote para cada alvo de máquina. */
function targetRuntimeDir(target, state) {
  const home = os.homedir();
  return {
    copilot: path.join(home, '.copilot', 'extensions', 'token-guard'),
    claude: path.join(home, '.claude', 'token-guard'),
    codex: path.join((state && state.codexHome) || process.env.CODEX_HOME || path.join(home, '.codex'), 'token-guard'),
    cursor: path.join(home, '.cursor', 'token-guard'),
    mcp: path.join(home, '.token-guard', 'runtime'),
  }[target];
}

/**
 * Cópia mais antiga entre as dos alvos registrados (`target` null quando é a que roda este processo).
 * A checagem não pode olhar só a cópia que roda: com ela em dia, a de outro alvo (o servidor MCP do
 * Codex, por exemplo) ficava parada na versão em que foi instalada. Cópia ausente não conta (alvo
 * removido à mão).
 * @returns {{version:string, target:string|null}}
 */
function oldestInstalledCopy(state, runningVersion) {
  const { compareVersions } = require('./update-check.cjs');
  let oldest = { version: runningVersion, target: null };
  for (const t of state.targets) {
    const v = (readJson(path.join(targetRuntimeDir(t, state), 'package.json')) || {}).version;
    if (typeof v === 'string' && compareVersions(v, oldest.version) < 0) oldest = { version: v, target: t };
  }
  return oldest;
}

/** Cópias instaladas cuja versão é anterior à que roda. Cópia ausente não conta (alvo removido à mão). */
function outdatedCopies(state, runningVersion) {
  const { compareVersions } = require('./update-check.cjs');
  return state.targets.flatMap((target) => {
    const version = (readJson(path.join(targetRuntimeDir(target, state), 'package.json')) || {}).version;
    return typeof version === 'string' && compareVersions(version, runningVersion) < 0 ? [{ target, version }] : [];
  });
}

/** Comando do instalador da versão nova. Só entra versão semver e alvo conhecido (vai a um shell no Windows). */
function buildCommand(version, state) {
  const { SEMVER_RE } = require('./update-check.cjs');
  if (!SEMVER_RE.test(String(version))) throw new Error(`versão inválida: ${version}`);
  if (!state || !state.targets.length || state.targets.some((t) => !MACHINE_TARGETS.includes(t))) {
    throw new Error(`alvos inválidos: ${JSON.stringify(state && state.targets)}`);
  }
  const args = ['--yes', `${PKG}@${version}`, 'init', '--target', state.targets.join(',')];
  if (state.httpHooks) args.push('--http-hooks');
  return state.codexHome ? { cmd: 'npx', args, env: { CODEX_HOME: state.codexHome } } : { cmd: 'npx', args };
}

/**
 * Comando para atualizar à mão: os mesmos alvos da última instalação, porque `init` sem `--target`
 * cai no alvo `repo` e copiaria `.github/` para a pasta atual em vez de atualizar a máquina.
 */
function manualCommand(version, fallbackTarget) {
  const state = readInstallState();
  const target = state ? state.targets.join(',') + (state.httpHooks ? ' --http-hooks' : '') : fallbackTarget;
  return `npx --yes ${PKG}@${version} init --target ${target}`;
}

/** Não insiste na mesma versão que acabou de falhar (no máximo uma tentativa por dia). */
function shouldAttempt(last, latest, now) {
  if (!last || last.to !== latest || last.status !== 'failed') return true;
  return now - (last.at || 0) >= RETRY_AFTER_FAILURE_MS;
}

/**
 * Poda do cache do npm também quando não há versão nova: quem atualizou antes da poda existir, ou rodou
 * `npx pacote@X` à mão, acumula pasta e tarball até a próxima atualização. No máximo uma vez por dia; o
 * horário é gravado antes da varredura, então uma falha não a repete a cada sessão.
 */
function pruneIfDue(deps, keepVersion, now) {
  const last = readJson(pruneStatePath());
  if (last && Number.isFinite(last.at) && now - last.at < PRUNE_EVERY_MS) return false;
  if (!acquireLock(now)) return false;
  try {
    writeJson(pruneStatePath(), { at: now, keep: keepVersion });
    deps.pruneOldVersions(keepVersion);
    return true;
  } catch { return false; /* limpeza é melhor esforço */ } finally {
    try { fs.rmSync(lockPath(), { force: true }); } catch { /* lock velho expira sozinho */ }
  }
}

/** Mensagem do último resultado ainda não mostrado ao usuário (marca como mostrado). */
function takeReport() {
  const r = readJson(resultPath());
  if (!r || r.reported) return null;
  try { writeJson(resultPath(), { ...r, reported: true }); } catch { /* sem marcar, repete no próximo início — melhor que calar */ }
  if (r.status === 'ok') return `token-guard atualizado automaticamente: ${r.from} → ${r.to} (vale nas próximas sessões). Novidades: ${require('./update-check.cjs').SITE_URL}`;
  return `token-guard: o auto-update ${r.from} → ${r.to} FALHOU: ${r.error}. ` +
    `Log: ${logPath()}. Atualize à mão: npx ${(r.command || []).join(' ')}`;
}

const updateCachePath = () => path.join(dir(), 'update-check.json');

/**
 * Aviso de versão nova no npm, lido só do cache (sem rede: roda no hook síncrono
 * do SessionStart). O cache é renovado pelo processo destacado do auto-update.
 * Não depende de o auto-update estar ligado: com ele desligado, é o único sinal.
 */
function availableNotice(localVersion, target = 'claude') {
  if (process.env.TOKEN_GUARD_UPDATE_CHECK === 'off') return null;
  const UC = require('./update-check.cjs');
  const cache = UC.REAL_DEPS.readCache(updateCachePath());
  if (!cache || UC.compareVersions(localVersion, cache.latestVersion) >= 0) return null;
  const manual = manualCommand(cache.latestVersion, target);
  let how;
  if (!enabled()) how = `auto-update desligado — atualize à mão: ${manual}`;
  else if (!readInstallState()) how = `esta cópia não tem registro de instalação, então não se atualiza sozinha — rode uma vez: ${manual}`;
  else how = 'atualizando em segundo plano (vale nas próximas sessões).';
  return `token-guard ${cache.latestVersion} disponível no npm (você usa ${localVersion}): ${how} Novidades: ${UC.SITE_URL}`;
}

/**
 * O resultado da última atualização ainda não mostrado e a versão nova disponível, numa mensagem só.
 * @returns {string|null}
 */
function userNotice(localVersion, target) {
  return [takeReport(), availableNotice(localVersion, target)].filter(Boolean).join('\n') || null;
}

/**
 * Dispara o auto-update em processo solto e oculto, para os harnesses sem o início de sessão do Claude Code.
 * Só com registro de instalação (há o que atualizar) e uma vez por dia, porque há quem chame a cada ferramenta.
 * @param {{execPath?:string, now?:number, spawnFn?:Function}} [deps] seams de teste
 * @returns {boolean} se disparou
 */
function launchIfDue(deps = {}) {
  try {
    if (process.env.TOKEN_GUARD_UPDATE_CHECK === 'off') return false;
    const now = deps.now || Date.now();
    try { if (now - fs.statSync(launchMarkPath()).mtimeMs < PRUNE_EVERY_MS) return false; } catch { /* nunca disparou */ }
    if (!readInstallState()) return false;
    const own = deps.execPath || process.execPath;
    // Num host que embute o Node, o executável é o próprio host: lançá-lo abriria outra sessão dele.
    const execPath = /^node(\.exe)?$/i.test(path.basename(own)) ? own : 'node';
    fs.writeFileSync(launchMarkPath(), '');
    const child = (deps.spawnFn || spawn)(execPath, [__filename], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function acquireLock(now) {
  fs.mkdirSync(dir(), { recursive: true });
  try {
    fs.writeFileSync(lockPath(), String(process.pid), { flag: 'wx' });
    return true;
  } catch {
    try {
      if (now - fs.statSync(lockPath()).mtimeMs < LOCK_STALE_MS) return false;
      fs.rmSync(lockPath(), { force: true });
      fs.writeFileSync(lockPath(), String(process.pid), { flag: 'wx' });
      return true;
    } catch { return false; }
  }
}

/**
 * Pergunta ao próprio npm onde fica o cache, do mesmo diretório em que o instalador roda: assim valem
 * `cache=` do .npmrc do usuário, do global e do embutido, que um palpite por plataforma não enxerga.
 * @returns {string|null} caminho absoluto, ou null se o npm não respondeu
 */
function askNpmCache() {
  try {
    // No Windows o npm é npm.cmd e só roda via shell; comando numa string só, sem args (DEP0190).
    const opts = { cwd: os.homedir(), encoding: 'utf8', timeout: 20000, windowsHide: true };
    const r = process.platform === 'win32'
      ? spawnSync('npm config get cache', { ...opts, shell: true })
      : spawnSync('npm', ['config', 'get', 'cache'], opts);
    const out = r.status === 0 ? String(r.stdout || '').trim().split(/\r?\n/).pop().trim() : '';
    return out && path.isAbsolute(out) ? out : null;
  } catch { return null; }
}

/** Pasta de cache do npm (onde o npx guarda cada versão baixada em _npx/<hash>). */
function npmCacheDir(ask = askNpmCache) {
  const fromEnv = process.env.npm_config_cache || process.env.NPM_CONFIG_CACHE;
  if (fromEnv) return fromEnv;
  const fromNpm = ask();
  if (fromNpm) return fromNpm;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, 'npm-cache');
  return path.join(os.homedir(), '.npm');
}

/**
 * Cada `npx --yes pkg@X.Y.Z` deixa uma pasta própria em _npx/ que o npm nunca limpa: sem isto, cada
 * auto-update acumula mais uma cópia do pacote. Remove as pastas do token-guard de outras versões.
 * Só toca pasta cujo único pacote pedido é o nosso (cache de outro pacote nunca é apagado) e nunca a
 * versão `keepVersion`. Melhor esforço: erro aqui não invalida a atualização já feita.
 * @returns {string[]} pastas removidas
 */
const NPX_BARE_MIN_AGE_MS = 7 * 24 * 3600 * 1000;

function pruneOldNpxVersions(keepVersion, cacheDir = npmCacheDir(), now = Date.now()) {
  const root = path.join(cacheDir, '_npx');
  const removed = [];
  let entries;
  try { entries = fs.readdirSync(root); } catch { return removed; }
  for (const name of entries) {
    const base = path.join(root, name);
    try {
      const pj = readJson(path.join(base, 'package.json'));
      const wanted = pj && pj._npx && Array.isArray(pj._npx.packages) ? pj._npx.packages : [];
      // `pkg@X` (versão fixa ou tag) e `pkg` sem versão: os dois são pedidos só do token-guard.
      if (wanted.length !== 1 || !(wanted[0] === PKG || wanted[0].startsWith(`${PKG}@`))) continue;
      const installed = readJson(path.join(base, 'node_modules', ...PKG.split('/'), 'package.json'));
      if (installed && installed.version === keepVersion) continue;
      if (wanted[0] === PKG) {
        // Pedido sem versão (`npx pkg`, a forma curta do README no `command` do servidor MCP) pode ser de um
        // processo vivo que ainda carrega módulos. A idade é só heurística (mtime da pasta não é último uso);
        // o rename é o teste de uso onde ele existe (no Windows falha com arquivo aberto) e tira a pasta do
        // caminho de uma vez, então nunca sobra pasta pela metade onde o npx a encontra.
        if (now - fs.statSync(base).mtimeMs < NPX_BARE_MIN_AGE_MS) continue;
        const aside = `${base}.poda-${process.pid}`;
        fs.renameSync(base, aside);
        fs.rmSync(aside, { recursive: true, force: true });
      } else {
        fs.rmSync(base, { recursive: true, force: true });
      }
      removed.push(base);
    } catch { /* pasta em uso ou sem permissão: fica para a próxima atualização */ }
  }
  return removed;
}

/** Chave do cacache para o tarball do nosso pacote: o grupo 1 é a versão. */
const TARBALL_KEY = /\/@allansantos-dev\/token-guard\/-\/token-guard-(\d[^/]*?)\.tgz$/;

/** Caminho do conteúdo de uma integridade `sha512-<base64>` no cacache (content-v2). */
function cacacheContentPath(cacheDir, integrity) {
  const m = /^sha512-([A-Za-z0-9+/=]+)$/.exec(String(integrity || ''));
  if (!m) return null;
  const hex = Buffer.from(m[1], 'base64').toString('hex');
  return hex.length > 4 ? path.join(cacheDir, '_cacache', 'content-v2', 'sha512', hex.slice(0, 2), hex.slice(2, 4), hex.slice(4)) : null;
}

/**
 * O npx também deixa em _cacache/ o tarball de cada versão baixada (centenas de KB por versão). Remove
 * os tarballs do token-guard de outras versões: o conteúdo e a linha do índice que aponta para ele.
 * Só toca entrada cuja chave é o tarball do nosso pacote; o resto do cache nunca é apagado.
 * @returns {string[]} conteúdos removidos
 */
function pruneOldCacache(keepVersion, cacheDir = npmCacheDir()) {
  const removed = [];
  const index = path.join(cacheDir, '_cacache', 'index-v5');
  const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
  for (const a of ls(index)) {
    for (const b of ls(path.join(index, a))) {
      for (const name of ls(path.join(index, a, b))) {
        const file = path.join(index, a, b, name);
        try {
          const raw = fs.readFileSync(file, 'utf8');
          if (!raw.includes(PKG)) continue;
          // 1ª passada: decide o que sai. Linha sem conteúdo localizável (integridade que não é sha512) fica.
          const items = [];
          for (const line of raw.split('\n')) {
            if (!line) continue;
            const tab = line.indexOf('\t');
            let entry = null;
            if (tab > 0) { try { entry = JSON.parse(line.slice(tab + 1)); } catch { /* linha ilegível: fica como está */ } }
            const m = entry && typeof entry.key === 'string' ? TARBALL_KEY.exec(entry.key) : null;
            const content = m && m[1] !== keepVersion ? cacacheContentPath(cacheDir, entry.integrity) : null;
            items.push({ line, content });
          }
          if (!items.some((i) => i.content)) continue;
          // O npm pode ter gravado neste bucket durante a poda: se mudou, nada é apagado (próxima atualização).
          if (fs.readFileSync(file, 'utf8') !== raw) continue;
          const kept = [];
          for (const { line, content } of items) {
            if (!content) { kept.push(line); continue; }
            // Conteúdo que não saiu (em uso) mantém a linha: sem ela o tarball viraria órfão que o npm não enxerga.
            try { fs.rmSync(content, { force: true }); removed.push(content); } catch { kept.push(line); }
          }
          if (kept.length) fs.writeFileSync(file, '\n' + kept.join('\n'), 'utf8'); else fs.rmSync(file, { force: true });
        } catch { /* arquivo em uso ou sem permissão: fica para a próxima atualização */ }
      }
    }
  }
  return removed;
}

const REAL_DEPS = {
  pruneOldVersions: (keepVersion) => {
    const cacheDir = npmCacheDir();
    pruneOldNpxVersions(keepVersion, cacheDir);
    pruneOldCacache(keepVersion, cacheDir);
  },
  checkForUpdate: (localVersion) => require('./update-check.cjs').checkForUpdate({
    localVersion, cacheFile: path.join(dir(), 'update-check.json'),
  }),
  runInstaller: ({ cmd, args, env }) => spawnSync(cmd, args, {
    cwd: os.homedir(),
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: INSTALL_TIMEOUT_MS,
    windowsHide: true,
    // npx é npx.cmd no Windows: desde o Node 18.20/20.12 um .cmd só roda via shell.
    shell: process.platform === 'win32',
  }),
  now: () => Date.now(),
};

/** Última linha não vazia do stderr do instalador, para o motivo (ex.: o daemon que não subiu) chegar ao aviso. */
function lastLine(stderr) {
  const l = String(stderr || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).pop();
  return l ? ` — ${l.slice(0, 300)}` : '';
}

/**
 * Uma rodada: checa, instala se preciso, registra o resultado.
 * @returns {Promise<{status:'skipped', reason:string} | {status:'ok'|'failed', from:string, to:string}>}
 */
async function run(depsOverride) {
  const deps = { ...REAL_DEPS, ...depsOverride };
  if (!enabled()) {
    // Só o auto-update desligado: segue checando, para o aviso de versão nova continuar valendo.
    if (process.env.TOKEN_GUARD_UPDATE_CHECK !== 'off') {
      try { await deps.checkForUpdate(require('../package.json').version); } catch { /* sem rede: o aviso usa o cache anterior */ }
    }
    return { status: 'skipped', reason: 'desligado' };
  }
  const runningVersion = require('../package.json').version;
  const state = readInstallState();
  if (!state) {
    // Sem registro de instalação não há o que reinstalar, mas o aviso de versão nova precisa do cache.
    try { await deps.checkForUpdate(runningVersion); } catch { /* sem rede: o aviso usa o cache anterior */ }
    return { status: 'skipped', reason: 'sem install-state' };
  }
  const oldest = oldestInstalledCopy(state, runningVersion);
  const localVersion = oldest.version;
  const check = await deps.checkForUpdate(localVersion);
  if (!check || !check.checked || !check.updateAvailable) {
    pruneIfDue(deps, runningVersion, deps.now());
    return { status: 'skipped', reason: 'em dia ou offline' };
  }
  const now = deps.now();
  const last = readJson(resultPath());
  if (last && last.status === 'ok' && last.to === check.latestVersion) {
    // Instalou "com sucesso" e a versão local não mudou: reinstalar a cada sessão esconderia isso.
    const behind = oldest.target ? `a cópia do alvo ${oldest.target} (${targetRuntimeDir(oldest.target, state)})` : 'a versão em uso';
    const result = { ...last, status: 'failed', at: now, reported: false, error: `instalou ${last.to}, mas ${behind} continua ${localVersion}` };
    writeJson(resultPath(), result);
    return result;
  }
  if (!shouldAttempt(last, check.latestVersion, now)) return { status: 'skipped', reason: 'falhou há pouco' };
  if (!acquireLock(now)) return { status: 'skipped', reason: 'outra sessão já está atualizando' };
  try {
    const command = buildCommand(check.latestVersion, state);
    const r = deps.runInstaller(command);
    const ok = r && r.status === 0 && !r.error;
    try { fs.writeFileSync(logPath(), `$ ${command.cmd} ${command.args.join(' ')}\n${r.stdout || ''}\n${r.stderr || ''}`, 'utf8'); } catch { /* o resultado abaixo ainda registra */ }
    // Só depois de instalar com sucesso: instalação que falhou nunca apaga o que funciona.
    if (ok) { try { deps.pruneOldVersions(check.latestVersion); } catch { /* limpeza é melhor esforço */ } }
    const result = {
      status: ok ? 'ok' : 'failed',
      from: localVersion,
      to: check.latestVersion,
      at: now,
      command: command.args,
      error: ok ? undefined : (r && r.error ? r.error.message : `instalador saiu com ${r && r.status}${lastLine(r && r.stderr)}`),
    };
    writeJson(resultPath(), result);
    return result;
  } finally {
    try { fs.rmSync(lockPath(), { force: true }); } catch { /* lock velho expira sozinho */ }
  }
}

if (require.main === module) {
  run().catch((err) => {
    try { writeJson(resultPath(), { status: 'failed', from: require('../package.json').version, to: '?', at: Date.now(), error: err.message }); } catch { /* nada a fazer */ }
  });
}

module.exports = {
  enabled, readInstallState, recordInstall, buildCommand, manualCommand, shouldAttempt, takeReport, availableNotice, userNotice, launchIfDue, outdatedCopies, run, pruneOldNpxVersions, pruneOldCacache, npmCacheDir, pruneIfDue, pruneStatePath,
  installStatePath, resultPath, logPath, lockPath, MACHINE_TARGETS,
};
