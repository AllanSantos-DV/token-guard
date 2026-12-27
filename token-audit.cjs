#!/usr/bin/env node
'use strict';
/**
 * token-audit.cjs — CLI da auditoria de contexto.
 *
 *   node token-audit.cjs [caminho] [--json] [--md] [--no-cache] [--top N]
 *
 * A lógica vive em lib/audit.cjs, para que a extensão possa chamá-la in-process.
 * Este arquivo é só o parser de argumentos e a saída.
 */

const fs = require('fs');
const path = require('path');
const CFG = require('./lib/config.cjs');
const AUDIT = require('./lib/audit.cjs');
const { stateDir } = require('./lib/statedir.cjs');

// `--opção=valor` vale o mesmo que `--opção valor`: a forma ignorada desligaria o gate de CI sem avisar.
const argv = process.argv.slice(2).flatMap((a) => {
  const m = /^(--top|--max-tokens)=(.*)$/.exec(a);
  return m ? [m[1], m[2]] : [a];
});
const flag = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const positional = argv.filter((a, i) => !a.startsWith('--') && !['--top', '--max-tokens'].includes(argv[i - 1]));
const ROOT = path.resolve(positional[0] || process.cwd());
const TOP = Math.max(1, parseInt(opt('--top', '10'), 10) || 10);

if (!fs.existsSync(ROOT)) {
  console.error(`token-audit: caminho não encontrado: ${ROOT}`);
  process.exit(1);
}

const MAX_TOKENS = flag('--max-tokens') ? Number(opt('--max-tokens', NaN)) : null;
if (MAX_TOKENS !== null && !(MAX_TOKENS > 0)) {
  console.error('token-audit: --max-tokens pede um número maior que zero.');
  process.exit(2);
}

const cfg = CFG.load(ROOT);
const result = AUDIT.scan(ROOT, cfg, { top: TOP });

let cachePath = null;
if (!flag('--no-cache') && AUDIT.writeCache(ROOT, result)) {
  cachePath = path.join(stateDir(ROOT), 'repo-stats.json');
}

if (flag('--json')) {
  console.log(JSON.stringify({ ...result.stats, ...result.derived, topExt: result.topExt, topDir: result.topDir }, null, 2));
} else if (flag('--md')) {
  console.log(AUDIT.renderMarkdown(result, cfg));
} else {
  console.log(AUDIT.renderText(result, cfg, { configSource: cfg._source, cachePath }));
}

if (MAX_TOKENS !== null && result.derived.cleanTokens > MAX_TOKENS) {
  console.error(`token-audit: ${result.derived.cleanTokens} tokens (sem build e dependências) passam do limite de ${MAX_TOKENS}.`);
  process.exitCode = 1;
}
