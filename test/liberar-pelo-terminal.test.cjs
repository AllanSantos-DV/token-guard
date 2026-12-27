#!/usr/bin/env node
'use strict';
/**
 * liberar-pelo-terminal.test.cjs — `token-guard rule`/`allow` e a sugestão do `status`.
 *
 * Invariantes:
 *   · `rule <id> on|off` e `allow <caminho>` gravam na config do usuário sem perder o resto do arquivo;
 *   · regra desconhecida, estado inválido ou trecho curto demais não gravam nada e saem 1;
 *   · o `status` sugere `allow` para o arquivo barrado 3 vezes pelas regras que a allowlist alcança, e só para ele;
 *   · a linha sugerida nunca leva o que um shell expandiria, nem um caminho que não é o do arquivo no disco.
 */

require('./bootstrap.cjs');

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

let pass = 0;
let fail = 0;
function check(label, ok, detail) {
  if (ok) { pass += 1; console.log(`  ok    ${label}`); }
  else { fail += 1; console.log(`  FALHA ${label}${detail !== undefined ? `\n        ${String(detail).slice(-600)}` : ''}`); }
}

const CLI = path.join(__dirname, '..', 'cli.cjs');

function newHome(config, events) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-allow-home-'));
  fs.mkdirSync(path.join(home, '.token-guard'), { recursive: true });
  if (config !== undefined) fs.writeFileSync(path.join(home, '.token-guard', 'token-guard.config.json'), config);
  if (events) fs.writeFileSync(path.join(home, '.token-guard', 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return home;
}

const run = (home, ...args) => spawnSync(process.execPath, [CLI, ...args], {
  cwd: home, encoding: 'utf8', windowsHide: true, timeout: 60000,
  env: { ...process.env, HOME: home, USERPROFILE: home, TOKEN_GUARD_UPDATE_CHECK: 'off' },
});

const configOf = (home) => fs.readFileSync(path.join(home, '.token-guard', 'token-guard.config.json'), 'utf8');

console.log('\n  [rule e allow]');
{
  const home = newHome(JSON.stringify({ limits: { readBytesWithoutRange: 1234 }, allowlist: ['vendor/lib'] }));
  const off = run(home, 'rule', 'noisePath', 'off');
  check('rule off grava a regra e mantém o resto', off.status === 0 && JSON.parse(configOf(home)).rules.noisePath === false
    && JSON.parse(configOf(home)).limits.readBytesWithoutRange === 1234, off.stderr + off.stdout);
  run(home, 'rule', 'noisePath', 'on');
  check('rule on religa', JSON.parse(configOf(home)).rules.noisePath === true);
  const allow = run(home, 'allow', 'node_modules/@meu/tipos');
  run(home, 'allow', 'node_modules/@meu/tipos');
  check('allow acrescenta uma vez, sem tirar as entradas que já havia', allow.status === 0
    && JSON.stringify(JSON.parse(configOf(home)).allowlist) === JSON.stringify(['vendor/lib', 'node_modules/@meu/tipos']), configOf(home));

  const before = configOf(home);
  for (const [label, args] of [
    ['regra desconhecida', ['rule', 'naoExiste', 'off']],
    ['estado que não é on nem off', ['rule', 'noisePath', 'talvez']],
    ['allow sem caminho', ['allow']],
    ['allow curto demais', ['allow', './a']],
  ]) {
    const r = run(home, ...args);
    check(`${label}: sai 1, explica e não grava`, r.status === 1 && r.stderr.trim() && configOf(home) === before, r.stderr + r.stdout);
  }

  const broken = newHome('{ isto não é json');
  const r = run(broken, 'allow', 'qualquer/caminho');
  check('config ilegível não é sobrescrita', r.status === 1 && configOf(broken) === '{ isto não é json', r.stderr);
}

console.log('\n  [sugestão no status]');
{
  const t = Date.now();
  const deny = (rule, tool, detail) => ({ t, kind: 'deny', rule, target: 'claude', tool, detail, altered: false, tokens: null });
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-allow-repo-')).replace(/\\/g, '/');
  const file = (rel) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), '');
    return `${repo}/${rel}`;
  };
  const big = file('dados/grande.json');
  const events = [
    ...[1, 2, 3].map(() => deny('blindRead', 'Read', big)),
    ...[1, 2].map(() => deny('blindRead', 'Read', file('dados/duas-vezes.json'))),
    ...[1, 2, 3].map(() => deny('broadScan', 'Glob', '**/*')),
    ...[1, 2, 3].map(() => deny('blindRead', 'Bash', `cat ${file('dados/shell.log')}`)),
    ...[1, 2, 3].map(() => deny('noisePath', 'Read', file('liberado/x.js'))),
  ];
  const hostile = [
    ...[1, 2, 3].map(() => deny('blindRead', 'Read', file('dados/$(echo x).json'))),
    ...[1, 2, 3].map(() => deny('blindRead', 'Read', file('dados/x\u201d; echo y; \u201cz.json'))),
    ...[1, 2, 3].map(() => deny('blindRead', 'Read', big)),
  ];
  const home = newHome(JSON.stringify({ allowlist: ['liberado/'] }), events);
  const st = run(home, 'status', home);
  check('o arquivo barrado 3 vezes ganha o comando pronto', st.stdout.includes(`token-guard allow "${big}"`), st.stdout + st.stderr);
  check('menos de 3, varredura, comando de shell e caminho já liberado não geram sugestão', (st.stdout.match(/token-guard allow /g) || []).length === 1, st.stdout);
  const json = run(home, 'status', home, '--json');
  check('o --json traz as mesmas sugestões', JSON.stringify(JSON.parse(json.stdout).allowSuggestions) === JSON.stringify([{ path: big, rule: 'blindRead', count: 3 }]), json.stdout.slice(-800));
  const unsafe = run(newHome(undefined, hostile), 'status');
  check('nome com expansão ou aspas de shell não vira comando, e o arquivo comum da mesma leva vira',
    unsafe.status === 0 && unsafe.stdout.includes(`token-guard allow "${big}"`) && (unsafe.stdout.match(/token-guard allow /g) || []).length === 1, unsafe.stdout + unsafe.stderr);

  const altered = newHome();
  const doubled = file('dados/meu  arquivo.json');
  file('dados/meu arquivo.json');
  const record = `const EV = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'events.cjs'))});`
    + `for (let i = 0; i < 3; i++) EV.record({ kind: 'deny', rule: 'blindRead', tool: 'Read', detail: ${JSON.stringify(doubled)} });`;
  spawnSync(process.execPath, ['-e', record], { windowsHide: true, env: { ...process.env, HOME: altered, USERPROFILE: altered } });
  const collapsed = run(altered, 'status');
  check('caminho que o registro alterou não vira comando, mesmo havendo um arquivo com o nome alterado',
    collapsed.status === 0 && /blindRead/.test(collapsed.stdout) && !/token-guard allow /.test(collapsed.stdout), collapsed.stdout + collapsed.stderr);
  const doubledSlash = `${repo}${String.fromCharCode(92, 92)}dados/grande.json`;
  const unmarked = [1, 2, 3].map(() => ({ ...deny('blindRead', 'Read', big), altered: undefined }));
  const trailingSlash = `${big}${String.fromCharCode(92)}`;
  // Fora do Windows a barra invertida faz parte do nome: sem o arquivo, a checagem de existência esconderia o caso.
  for (const file of [doubledSlash, trailingSlash]) {
    if (fs.existsSync(file)) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'x');
  }
  for (const [label, list] of [
    ['barra invertida dobrada, que o bash reduz a uma', [1, 2, 3].map(() => deny('blindRead', 'Read', doubledSlash))],
    ['evento sem a marca, que pode ter o caminho alterado', unmarked],
    ['barra invertida no fim, que no bash deixa a aspa aberta', [1, 2, 3].map(() => deny('blindRead', 'Read', trailingSlash))],
  ]) {
    const r = run(newHome(undefined, list), 'status');
    check(`${label}: não vira comando`, r.status === 0 && /blindRead/.test(r.stdout) && !/token-guard allow /.test(r.stdout), r.stdout + r.stderr);
  }
  const quiet = run(newHome(undefined, events.slice(3, 5)), 'status');
  check('sem arquivo repetido o status não ganha linha nova', !/liberar\?/.test(quiet.stdout), quiet.stdout);
  fs.rmSync(repo, { recursive: true, force: true });
  // Fora do Windows este caminho é um irmão do repositório, não um filho.
  fs.rmSync(path.dirname(doubledSlash), { recursive: true, force: true });
}

console.log(`\n  liberar-pelo-terminal: ${pass} passaram · ${fail} falharam`);
process.exit(fail ? 1 : 0);
