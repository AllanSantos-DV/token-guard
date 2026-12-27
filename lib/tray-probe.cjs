'use strict';
/**
 * tray-probe.cjs — se o ícone da bandeja pode existir nesta máquina. Separado de `tray.cjs` para o hook de início de
 * sessão avisar sem carregar quem sobe o ícone.
 */

const fs = require('fs');
const path = require('path');
const CFG = require('./config.cjs');

/** true quando `TOKEN_GUARD_TRAY` desliga o ícone. */
function disabledByEnv() {
  const v = String(process.env.TOKEN_GUARD_TRAY || '').toLowerCase();
  return v === 'off' || v === '0' || v === 'false';
}

/**
 * Binários do Windows de que o ícone depende e que não estão no PATH (imagens reduzidas, políticas que os retiram).
 * @param {string} [searchPath]
 * @returns {string[]}
 */
function missingBinaries(searchPath = process.env.PATH || '') {
  const dirs = searchPath.split(path.delimiter).filter(Boolean);
  return ['conhost.exe', 'powershell.exe'].filter((name) => !dirs.some((dir) => fs.existsSync(path.join(dir, name))));
}

/** O que impede o ícone de subir: `skipped` é escolha ou plataforma, `reason` é defeito a avisar; null libera. */
function gate(deps) {
  const platform = deps.platform || process.platform;
  if (platform !== 'win32') return { skipped: 'bandeja só existe no Windows' };
  if (disabledByEnv()) return { skipped: 'TOKEN_GUARD_TRAY=off' };
  let cfg;
  try { cfg = deps.cfg || CFG.load(require('os').homedir()); } catch (err) { return { reason: err.message }; }
  if (!cfg.ui || cfg.ui.tray === false) return { skipped: 'ui.tray desligado na config' };
  const missing = missingBinaries(deps.path);
  if (!missing.length) return null;
  return { reason: `falta ${missing.join(' e ')} neste Windows: sem ícone na bandeja. O guard segue valendo e a tela abre com \`token-guard setup\`.` };
}

/**
 * Motivo para avisar o usuário de que a bandeja não pode existir nesta máquina, ou null.
 * @param {{platform?:string, cfg?:object, path?:string}} [deps]
 * @returns {string|null}
 */
function unavailable(deps = {}) {
  const blocked = gate(deps);
  return (blocked && blocked.reason) || null;
}

module.exports = { disabledByEnv, gate, unavailable };
