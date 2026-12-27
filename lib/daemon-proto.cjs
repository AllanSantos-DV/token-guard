'use strict';
/**
 * lib/daemon-proto.cjs — o que o cliente do daemon precisa saber sem carregar o servidor: versões do
 * protocolo e do pacote e o endpoint local. Cada hook é um processo frio; importar o servidor inteiro
 * (tela, bandeja, http) só para ler estas constantes custava mais que a decisão do hook.
 */

const fs = require('fs');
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

/**
 * O nome como o Windows o resolve: ponto, espaço e barra no fim e a caixa não distinguem um pipe de outro.
 * @param {string} name
 * @returns {string}
 */
function pipeName(name) {
  return String(name).replace(/[\\/. ]+$/, '').toLowerCase();
}

/**
 * O endpoint é o do usuário (o que o daemon real escuta) quando não há SID ou o SID é o estável dele.
 * @param {{sid?: string, user?: string, uid?: number|string}} [env]
 * @returns {boolean}
 */
function usesUserEndpoint(env) {
  const e = env || {};
  const sid = e.sid !== undefined ? e.sid : process.env.TOKEN_GUARD_SID;
  if (!sid) return true;
  const own = process.platform === 'win32' ? (e.user !== undefined ? e.user : defaultWindowsSid()) : String(e.uid !== undefined ? e.uid : process.uid);
  return process.platform === 'win32' ? pipeName(sid) === pipeName(own) : sid === own;
}

/**
 * O endpoint é o do daemon do usuário, decidido pelo nome e não pelo TOKEN_GUARD_SID deste processo.
 * @param {string} endpoint
 * @returns {boolean}
 */
function isUserEndpoint(endpoint) {
  return process.platform === 'win32'
    ? pipeName(endpoint).split(/[\\/]/).pop() === pipeName(`token-guard-${defaultWindowsSid()}`)
    : path.basename(String(endpoint)) === `token-guard-${process.uid}.sock`;
}

/**
 * Pasta temporária só se não for a raiz do disco nem a própria home: um TEMP apontado para lá faria qualquer
 * instalação parecer cópia temporária.
 * @param {string} dir
 * @returns {boolean}
 */
function isTempRoot(dir) {
  return dir !== path.parse(dir).root && dir !== realPath(os.homedir());
}

function realPath(p) {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}

/**
 * Cópia do programa numa pasta temporária (reprodução manual, teste de instalação) com o endpoint do usuário
 * abriria o pipe do daemon real; o daemon da cópia assumiria o lugar dele. Sem SID isolado, recusa em voz alta.
 * @param {{codeDir?: string, tmpDir?: string, endpoint?: string, sid?: string, user?: string, uid?: number|string}} [opts]
 *   com `endpoint`, vale o nome dele; sem, vale o SID
 * @returns {string|null} a mensagem de recusa, ou null se pode seguir
 */
function userEndpointRefusal(opts) {
  const o = opts || {};
  const code = realPath(o.codeDir || __dirname);
  const tmps = o.tmpDir ? [o.tmpDir] : [os.tmpdir(), ...(process.platform === 'win32' ? [] : ['/tmp', '/var/tmp'])];
  const inTmp = tmps.map(realPath).filter(isTempRoot).some((tmp) => code === tmp || code.startsWith(tmp.endsWith(path.sep) ? tmp : tmp + path.sep));
  if (!inTmp || !(o.endpoint ? isUserEndpoint(o.endpoint) : usesUserEndpoint(o))) return null;
  return `[hook-origin=token-guard] token-guard: recusado — este código roda de uma pasta temporária (${code}) e o endpoint é o do usuário, ` +
    'onde o daemon real escuta. Antes de rodar, defina TOKEN_GUARD_SID com um valor próprio (o teste faz isso em test/bootstrap.cjs) e não passe o endpoint do usuário por argumento.';
}

module.exports = { PROTOCOL_VERSION, PACKAGE_VERSION, defaultWindowsSid, defaultEndpoint, usesUserEndpoint, userEndpointRefusal };
