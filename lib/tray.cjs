'use strict';
/**
 * tray.cjs — sobe o ícone da bandeja do token-guard (Windows).
 *
 * O ícone é um helper PowerShell 5.1 (adapters/tray.ps1, System.Windows.Forms.NotifyIcon): zero
 * dependências, nada para instalar. Nasce do daemon, mas vive solto dele (`-Detach`): o daemon que sai
 * não leva o ícone. O script se trava num mutex, então subir duas vezes não duplica o ícone.
 *
 * O stdin é um pipe e não NUL: o `conhost --headless` não executa o filho quando recebe o stdin
 * fechado (`stdio: 'ignore'`), e o ícone simplesmente não nasce.
 *
 * Nunca pisca janela: o PowerShell roda sob `conhost.exe --headless` (o `-WindowStyle Hidden`
 * não basta: o Windows desenha o console antes). Fail-open: qualquer falha aqui só deixa o
 * daemon sem ícone, e diz por quê.
 *
 * Silêncio garantido nos testes e onde não cabe: TOKEN_GUARD_TRAY=off, config `ui.tray: false`,
 * e fora do Windows (macOS/Linux não têm helper de bandeja; a tela abre por `token-guard setup`).
 */

const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { usesUserEndpoint } = require('./daemon-proto.cjs');
const { disabledByEnv, gate, unavailable } = require('./tray-probe.cjs');

const SCRIPT = path.join(__dirname, '..', 'adapters', 'tray.ps1');

/** Mutex do ícone único; só um SID isolado (testes) ganha o seu: o do próprio usuário disputa o mesmo ícone. */
function mutexName() {
  return usesUserEndpoint() ? 'Local\\TokenGuardTray' : `Local\\TokenGuardTray-${process.env.TOKEN_GUARD_SID}`;
}

/** Argumentos do `tray.ps1` comuns a subir e fechar o ícone. */
function scriptArgs(extra) {
  return ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-MutexName', mutexName(), ...extra];
}

/**
 * Sobe o ícone. Com `replace`, o ícone em execução sai e este assume (o daemon que acabou de partir traz o
 * código novo); sem ele, um ícone já de pé fica como está.
 * @param {{replace?:boolean, spawnFn?:Function, platform?:string, cfg?:object, path?:string}} [deps] `spawnFn`,
 *   `platform`, `cfg` e `path` são seams de teste
 * @returns {{started:boolean, skipped?:string, reason?:string}}
 */
function ensure(deps = {}) {
  const blocked = gate(deps);
  if (blocked) return { started: false, ...blocked };
  try {
    const extra = ['-Detach'];
    if (deps.replace) extra.push('-Replace');
    if (process.env.TOKEN_GUARD_TRAY === 'hidden') extra.push('-NoIcon');
    const child = (deps.spawnFn || spawn)('conhost.exe', ['--headless', 'powershell.exe', ...scriptArgs(extra)],
      { detached: true, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    if (child && child.on) {
      child.on('error', (err) => require('./daemon-lifecycle.cjs').logLifecycle('tray-off', { reason: err.message }));
    }
    if (child && child.unref) child.unref();
    return { started: true };
  } catch (err) {
    return { started: false, reason: err.message };
  }
}

/**
 * Pede ao ícone em execução que saia; sem ícone, não faz nada.
 * @returns {{ok:boolean, reason?:string}}
 */
function close() {
  if (process.platform !== 'win32') return { ok: true };
  const r = spawnSync('powershell.exe', scriptArgs(['-Quit']), { windowsHide: true, stdio: 'ignore', timeout: 30000 });
  if (r.status === 0) return { ok: true };
  return { ok: false, reason: r.error ? r.error.message : `powershell saiu com ${r.status}` };
}

module.exports = { ensure, unavailable, close, SCRIPT, disabledByEnv, mutexName };
