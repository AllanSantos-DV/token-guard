'use strict';
/**
 * lib/daemon-proto.cjs — o que o cliente do daemon precisa saber sem carregar o servidor: versões do
 * protocolo e do pacote e o endpoint local. Cada hook é um processo frio; importar o servidor inteiro
 * (tela, bandeja, http) só para ler estas constantes custava mais que a decisão do hook.
 */

const os = require('os');
const path = require('path');

const PROTOCOL_VERSION = 1;
const PACKAGE_VERSION = (() => {
  try { return require('../package.json').version; } catch { return '0.0.0'; }
})();

/**
 * Fallback do SID no Windows: estável por usuário, equivalente ao
 * `process.uid` do ramo POSIX abaixo.
 * INVARIANTE: precisa render o MESMO valor que `stableWindowsSid()` de
 * install.cjs (que grava `TOKEN_GUARD_SID` via setx) — sanitização e teto de
 * 64 caracteres inclusive. Se as duas divergirem, o hook e o daemon do logon
 * calculam pipes diferentes e o daemon nunca fica quente. install.cjs é
 * deliberadamente zero-require do projeto, por isso a regra é duplicada.
 */
function defaultWindowsSid() {
  try {
    const username = os.userInfo().username;
    if (username) return username.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64);
  } catch { /* ambiente sem userInfo (raro) */ }
  return 'default';
}

function defaultEndpoint() {
  if (process.platform === 'win32') {
    const sid = process.env.TOKEN_GUARD_SID || defaultWindowsSid();
    return `\\\\.\\pipe\\token-guard-${sid}`;
  }
  const dir = process.env.XDG_RUNTIME_DIR || '/tmp';
  const sid = process.env.TOKEN_GUARD_SID || process.uid;
  return path.join(dir, `token-guard-${sid}.sock`);
}

module.exports = { PROTOCOL_VERSION, PACKAGE_VERSION, defaultWindowsSid, defaultEndpoint };
