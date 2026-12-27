#!/usr/bin/env node
'use strict';
/**
 * install.test.cjs — o instalador contra o sistema de arquivos real.
 *
 * Três garantias que só um teste de integração prova:
 *   1. Idempotência: rodar de novo não duplica registro.
 *   2. Reparo: registro apontando para script morto é reinstalado, nunca
 *      mascarado como "já registrado" (o guard ficaria desligado em silêncio).
 *   3. Preservação: agente/skill personalizados pelo usuário sobrevivem à
 *      reinstalação; e a config global escrita no home do alvo É lida depois.
 *
 * Node puro, sem framework. O instalador roda como processo filho com
 * HOME/USERPROFILE redirecionados para um home falso — nada toca a máquina real.
 */

require('./bootstrap.cjs');

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HERE = __dirname;
const ROOT = path.join(HERE, '..');
const INSTALL = path.join(ROOT, 'install.cjs');

let pass = 0;
let fail = 0;

function check(label, ok, detail) {
  if (ok) {
    pass += 1;
    console.log(`  ok    ${label}`);
  } else {
    fail += 1;
    console.log(`  FALHA ${label}${detail ? `\n        ${detail}` : ''}`);
  }
}

const SPY = { NODE_OPTIONS: `--require ${path.join(HERE, 'spy-system.cjs').replace(/\\/g, '/')}`, SPY_LOG: path.join(os.tmpdir(), `tg-spy-${process.pid}.log`) };

function mkrepo(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `tg-inst-${name}-`));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, private: true }), 'utf8');
  return dir;
}

function runInstall(args, envExtra) {
  // Windows ignora a caixa do nome: sobrescrever "ProgramFiles" sem tirar
  // "PROGRAMFILES" herdado deixaria o valor herdado vencer.
  const over = envExtra || {};
  const wanted = new Set(Object.keys(over).map((k) => k.toLowerCase()));
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !wanted.has(k.toLowerCase())));
  return spawnSync(process.execPath, [INSTALL, ...args], {
    encoding: 'utf8',
    env: { ...base, ...over },
    timeout: 60000,
  });
}

console.log('\n  [repo] idempotência e reparo');
{
  const repo = mkrepo('repo');

  const first = runInstall(['--target', 'repo', repo]);
  check('primeira instalação sai 0', first.status === 0, first.stderr);
  const hooksFile = path.join(repo, '.github', 'hooks', 'hooks.json');
  check('hooks.json criado com o shim', fs.existsSync(hooksFile) &&
    /token-guard\.cjs/.test(fs.readFileSync(hooksFile, 'utf8')));

  const second = runInstall(['--target', 'repo', repo]);
  check('segunda instalação é idempotente',
    second.status === 0 && second.stdout.includes('ja registrado'), second.stdout);

  // Registro obsoleto: comando aponta para script que não existe mais.
  const hooks = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
  const entry = hooks.hooks.PreToolUse.find((h) => String(h.command).includes('token-guard'));
  entry.command = 'node .github/token-guard/token-guard-GONE.cjs';
  fs.rmSync(path.join(repo, '.github', 'token-guard'), { recursive: true, force: true });
  fs.writeFileSync(hooksFile, JSON.stringify(hooks, null, 2));

  const third = runInstall(['--target', 'repo', repo]);
  const repaired = third.status === 0 && /obsoleto reparado/i.test(third.stdout);
  const hooksAfter = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
  const cmds = hooksAfter.hooks.PreToolUse.map((h) => h.command).filter((c) => c.includes('token-guard'));
  check('registro obsoleto é reparado, não mascarado', repaired && cmds.length >= 1,
    third.stdout);
  check('shim reparado existe no disco',
    fs.existsSync(path.join(repo, '.github', 'token-guard', 'token-guard.cjs')) &&
    cmds.every((c) => !c.includes('GONE')), cmds.join(' | '));

  // cli.cjs da cópia roteia para estes scripts; sem eles o comando quebra na cópia.
  const guardDir = path.join(repo, '.github', 'token-guard');
  const missing = ['mcp-cost.cjs', 'contract.cjs', 'cost.cjs', 'contract.default.md']
    .filter((f) => !fs.existsSync(path.join(guardDir, f)));
  check('cópia do repo traz os scripts que o cli.cjs roteia', missing.length === 0, missing.join(', '));
  const selftest = spawnSync(process.execPath, [path.join(guardDir, 'cli.cjs'), 'test'],
    { encoding: 'utf8', timeout: 300000, windowsHide: true });
  check('`cli.cjs test` roda na cópia instalada (fixtures e bootstrap copiados)', selftest.status === 0,
    (selftest.stderr || selftest.stdout || '').slice(-400));

  fs.rmSync(repo, { recursive: true, force: true });
}

console.log('\n  [manifesto] versão');
check('plugin.json acompanha a versão do package.json',
  require(path.join(ROOT, 'plugin.json')).version === require(path.join(ROOT, 'package.json')).version);

console.log('\n  [máquina] preservação de assets do usuário');
{
  const repo = mkrepo('host');   // cwd irrelevante para alvo de máquina
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-home-'));
  const FAKE_ENV = { HOME: home, USERPROFILE: home };

  // Personalização prévia do usuário num home já "instalado".
  const agentPath = path.join(home, '.claude', 'token-guard', 'agents', 'scout.agent.md');
  fs.mkdirSync(path.dirname(agentPath), { recursive: true });
  fs.writeFileSync(agentPath, '# minha versão personalizada do scout\n', 'utf8');

  // Registros obsoletos dos TRÊS eventos (layout antigo, script morto) +
  // uma entrada FORASTEIRA (sem "token-guard" no comando), que deve ser
  // preservada intacta — o instalador só mexe no que é dele.
  const settingsPath = path.join(home, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify({
    hooks: {
      PreToolUse: [
        { hooks: [{ type: 'command', command: 'node "C:/tg-v1/dead/token-guard-hook.cjs"' }] },
        { hooks: [{ type: 'command', command: 'node "C:/outro-projeto/meu-guardiao.cjs"' }] },
      ],
      PostToolUse: [{ hooks: [{ type: 'command', command: 'node "C:/tg-v1/dead/token-guard-post.cjs"' }] }],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "C:/tg-v1/dead/token-guard-prompt.cjs"' }] }],
    },
  }), 'utf8');

  const r = runInstall(['--target', 'claude', '--mode', 'off', '--command-hooks', repo], FAKE_ENV);
  check('instalação claude em home falso sai 0', r.status === 0, r.stderr);
  check('agente personalizado é PRESERVADO na reinstalação',
    fs.readFileSync(agentPath, 'utf8').includes('personalizada'),
    fs.readFileSync(agentPath, 'utf8'));

  const after = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const countTg = (entries) => (entries || [])
    .filter((e) => JSON.stringify(e).includes('token-guard')).length;
  check('PreToolUse: obsoleto reparado, exatamente 1 entrada viva',
    countTg(after.hooks.PreToolUse) === 1 &&
    !JSON.stringify(after.hooks.PreToolUse).includes('dead'),
    JSON.stringify(after.hooks.PreToolUse));
  check('PostToolUse: obsoleto reparado, exatamente 1 entrada viva',
    countTg(after.hooks.PostToolUse) === 1 &&
    !JSON.stringify(after.hooks.PostToolUse).includes('dead'),
    JSON.stringify(after.hooks.PostToolUse));
  check('UserPromptSubmit: obsoleto reparado, exatamente 1 entrada viva',
    countTg(after.hooks.UserPromptSubmit) === 1 &&
    !JSON.stringify(after.hooks.UserPromptSubmit).includes('dead'),
    JSON.stringify(after.hooks.UserPromptSubmit));
  check('entrada forasteira (sem token-guard) é preservada',
    JSON.stringify(after.hooks.PreToolUse).includes('meu-guardiao.cjs'));

  /* liveOther: registro VIVO em layout antigo não pode coexistir com o novo
     (dois guards disparando por evento, para sempre). */
  const liveOld = path.join(home, 'legacy', 'token-guard', 'hook-cmd.cjs');
  fs.mkdirSync(path.dirname(liveOld), { recursive: true });
  fs.writeFileSync(liveOld, '// v1 ainda vivo\n');
  const s2 = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  s2.hooks.PreToolUse.push({ matcher: 'Read|Grep|Bash',
    hooks: [{ type: 'command', command: `node "${liveOld.replace(/\\/g, '/')}"`, timeout: 10 }] });
  // dedup hooks[1]: canônico vivo escondido depois de um hook forasteiro
  s2.hooks.PostToolUse = [{ hooks: [
    { type: 'command', command: 'node "C:/outro/pacote.cjs"' },
    { type: 'command', command: `node "${path.join(home, '.claude', 'token-guard', 'adapters', 'post-hook.cjs').replace(/\\/g, '/')}"` },
  ] }];
  fs.writeFileSync(settingsPath, JSON.stringify(s2));

  runInstall(['--target', 'claude', '--mode', 'off', '--command-hooks', repo], FAKE_ENV);
  const s3 = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const tgPre3 = s3.hooks.PreToolUse.filter((e) => JSON.stringify(e).includes('token-guard'));
  check('liveOther: layout antigo vivo é SUBSTITUÍDO, não duplicado',
    tgPre3.length === 1 && !JSON.stringify(tgPre3).includes('legacy'),
    JSON.stringify(tgPre3));
  check('matcher drift é atualizado para a cobertura atual',
    tgPre3[0]?.matcher === 'Read|Grep|Glob|Bash|PowerShell|LS|NotebookRead|Search',
    tgPre3[0]?.matcher);
  const tgPost3 = s3.hooks.PostToolUse.filter((e) => JSON.stringify(e).includes('token-guard'));
  check('dedup enxerga TODOS os hooks da entrada (não só hooks[0])',
    tgPost3.length === 1,
    JSON.stringify(s3.hooks.PostToolUse));

  // A config global gravada no home do ALVO tem que ser lida pelo loader.
  const cfgWritten = path.join(home, '.claude', 'token-guard.config.json');
  check('--mode off grava config no home do alvo',
    fs.existsSync(cfgWritten) && JSON.parse(fs.readFileSync(cfgWritten, 'utf8')).mode === 'off');

  const emptyRepo = mkrepo('empty');
  const prevHome = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete require.cache[require.resolve(path.join(ROOT, 'lib', 'config.cjs'))];
  const CFG = require(path.join(ROOT, 'lib', 'config.cjs'));
  const loaded = CFG.load(emptyRepo);
  process.env.HOME = prevHome;
  process.env.USERPROFILE = prevProfile;
  check('loader lê a config global do home do alvo (~/.claude)',
    loaded.mode === 'off' && /\.claude/.test(loaded._source),
    `mode=${loaded.mode} source=${loaded._source}`);

  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(emptyRepo, { recursive: true, force: true });
}

console.log('\n  [claude] hook http opt-in (--http-hooks) + SessionStart');
{
  const repo = mkrepo('host-http');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-home-http-'));
  const ENV = { HOME: home, USERPROFILE: home };
  const settingsPath = path.join(home, '.claude', 'settings.json');
  const tokenPath = path.join(home, '.token-guard', 'daemon-http.token');
  const live = (n) => `node "${path.join(home, '.claude', 'token-guard', 'adapters', n).replace(/\\/g, '/')}"`;
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  // Instalação anterior em modo comando + forasteiros nos mesmos eventos.
  fs.writeFileSync(settingsPath, JSON.stringify({ hooks: {
    PreToolUse: [
      { matcher: 'Read', hooks: [{ type: 'command', command: live('hook-cmd.cjs'), timeout: 10 }] },
      { matcher: 'Grep', hooks: [{ type: 'http', url: 'http://127.0.0.1:8765/hooks/pretool' }] },
    ],
    PostToolUse: [{ hooks: [{ type: 'command', command: 'node "C:/outro/pos.cjs"' }, { type: 'command', command: live('post-hook.cjs') }] }],
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: live('prompt-hook.cjs') }] }],
  } }), 'utf8');

  const r = runInstall(['--target', 'claude', '--http-hooks', repo], ENV);
  check('instalação http sai 0', r.status === 0, r.stderr);
  const st = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const token = fs.existsSync(tokenPath) ? fs.readFileSync(tokenPath, 'utf8').trim() : '';
  check('token do hook http gerado no perfil', token.length >= 32, token);
  const tg = (ev) => (st.hooks[ev] || []).flatMap((e) => e.hooks || []).filter((h) => JSON.stringify(h).includes('token-guard'));
  for (const [ev, route] of [['PreToolUse', 'pre'], ['PostToolUse', 'post'], ['UserPromptSubmit', 'prompt']]) {
    const hs = tg(ev);
    check(`${ev}: exatamente 1 hook do token-guard, tipo http na rota /token-guard/${route}`,
      hs.length === 1 && hs[0].type === 'http' && /^http:\/\/127\.0\.0\.1:\d+\/token-guard\//.test(hs[0].url) &&
      new URL(hs[0].url).pathname === `/token-guard/${route}`, hs);
    check(`${ev}: a URL declara hook-origin=token-guard e o arquivo dono da porta`,
      Boolean(hs[0]) && new URL(hs[0].url).searchParams.get('hook-origin') === 'token-guard' &&
      new URL(hs[0].url).searchParams.get('port-file') === '~/.token-guard/daemon-http.json', hs[0]);
    check(`${ev}: header X-Token-Guard igual ao token do perfil`, Boolean(hs[0] && hs[0].headers && hs[0].headers['X-Token-Guard'] === token), hs[0]);
  }
  const preEntry = st.hooks.PreToolUse.find((e) => JSON.stringify(e).includes('/token-guard/pre'));
  check('PreToolUse http mantém o matcher de cobertura', Boolean(preEntry && preEntry.matcher === 'Read|Grep|Glob|Bash|PowerShell|LS|NotebookRead|Search'), preEntry);
  const ss = tg('SessionStart');
  check('SessionStart: 1 hook de comando para o session-start.cjs', ss.length === 1 && ss[0].type === 'command' && /session-start\.cjs/.test(ss[0].command), ss);
  check('forasteiros preservados (http de outro projeto, comando irmão na mesma entrada)',
    JSON.stringify(st.hooks.PreToolUse).includes('8765/hooks/pretool') && JSON.stringify(st.hooks.PostToolUse).includes('outro/pos.cjs'),
    JSON.stringify(st.hooks));

  const before = fs.readFileSync(settingsPath, 'utf8');
  runInstall(['--target', 'claude', '--http-hooks', repo], ENV);
  check('reinstalação http é idempotente (settings.json idêntico, token mantido)',
    fs.readFileSync(settingsPath, 'utf8') === before && fs.readFileSync(tokenPath, 'utf8').trim() === token);

  runInstall(['--target', 'claude', repo], ENV);
  const back = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const all = JSON.stringify(back.hooks);
  check('padrão é o hook de comando: sem http nem porta do token-guard em lugar nenhum do settings.json',
    !/\/token-guard\/(pre|post|prompt)/.test(all) && !/127\.0\.0\.1:\d+\/token-guard/.test(JSON.stringify(back)) &&
    all.includes('hook-cmd.cjs') && all.includes('post-hook.cjs') && all.includes('prompt-hook.cjs'), all);
  const cmds = ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'SessionStart'].flatMap((ev) => (back.hooks[ev] || []).flatMap((e) => e.hooks || []))
    .filter((h) => h.type === 'command' && /token-guard/.test(h.command));
  check('todo hook de comando do token-guard declara --hook-origin=token-guard', cmds.length >= 4 && cmds.every((h) => /--hook-origin=token-guard\s*$/.test(h.command)), cmds);
  check('o SessionStart (auto-update e aviso visível) segue registrado no modo comando',
    /session-start\.cjs/.test(JSON.stringify(back.hooks.SessionStart || [])), back.hooks.SessionStart);
  check('forasteiros preservados na volta ao modo comando', JSON.stringify(back.hooks.PreToolUse).includes('8765/hooks/pretool') && all.includes('outro/pos.cjs'), all);
  const stateFile = JSON.parse(fs.readFileSync(path.join(home, '.token-guard', 'install-state.json'), 'utf8'));
  check('install-state guarda que o modo http não foi pedido', stateFile.httpHooks === false, stateFile);
}

console.log('\n  [codex] config.toml lido por outro processo durante a instalação');
{
  const repo = mkrepo('host-codex-busy');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-home-codex-busy-'));
  const busy = path.join(home, 'ocupado.cjs');
  fs.writeFileSync(busy, `const fs = require('fs'); const real = fs.renameSync; let left = 3;
fs.renameSync = (a, b) => { if (String(b).endsWith('config.toml') && left-- > 0) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); return real(a, b); };\n`);
  const r = runInstall(['--target', 'codex', repo], {
    HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex'), NODE_OPTIONS: `--require ${busy.replace(/\\/g, '/')}`,
  });
  const cfg = path.join(home, '.codex', 'config.toml');
  check('rename do config.toml repetido até o leitor soltar', r.status === 0 && fs.existsSync(cfg) && /\[mcp_servers\.token-guard\]/.test(fs.readFileSync(cfg, 'utf8')), (r.stderr || r.stdout || '').slice(-300));
  fs.rmSync(home, { recursive: true, force: true });
}

console.log('\n  [codex] ponte mcp_tool -> servidor MCP do token-guard');
{
  const repo = mkrepo('host-codex');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-home-codex-'));
  const codexHome = path.join(home, '.codex');
  const ENV = { HOME: home, USERPROFILE: home, CODEX_HOME: codexHome };
  fs.mkdirSync(codexHome, { recursive: true });
  const cfgPath = path.join(codexHome, 'config.toml');
  const hooksPath = path.join(codexHome, 'hooks.json');
  const cfgBefore = 'model = "gpt-x"\r\n\r\n[mcp_servers.smart-tool]\r\nurl = "http://127.0.0.1:8765/mcp"\r\n\r\n[hooks.state."C:\\\\h.json:pre_tool_use:0:0"]\r\ntrusted_hash = "sha256:abc"\r\n';
  fs.writeFileSync(cfgPath, cfgBefore, 'utf8');
  fs.writeFileSync(hooksPath, JSON.stringify({ description: 'meus hooks', hooks: {
    PreToolUse: [{ matcher: 'Bash|apply_patch', hooks: [{ type: 'command', command: 'python router.py', timeout: 15 }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'node stop.mjs' }] }],
  } }, null, 2), 'utf8');

  const r = runInstall(['--target', 'codex', repo], ENV);
  check('instalação codex sai 0', r.status === 0, r.stderr || r.stdout);
  const server = path.join(codexHome, 'token-guard', 'adapters', 'mcp-server.cjs');
  check('runtime copiado para ~/.codex/token-guard', fs.existsSync(server), server);
  check('runtime traz a tela de setup e o ícone da bandeja (setup.html, tray.ps1, run-daemon.cmd)',
    ['ui/setup.html', 'tray.ps1', 'run-daemon.cmd'].every((f) => fs.existsSync(path.join(codexHome, 'token-guard', 'adapters', f))));
  const cfg = fs.readFileSync(cfgPath, 'utf8');
  check('config.toml: o que já existia fica intacto (byte a byte, CRLF incluso)', cfg.startsWith(cfgBefore), JSON.stringify(cfg.slice(0, 160)));
  const tokenOnDisk = fs.readFileSync(path.join(home, '.token-guard', 'daemon-http.token'), 'utf8').trim();
  check('config.toml: [mcp_servers.token-guard] por url do daemon, com o token do dono e sem command',
    cfg.includes(`[mcp_servers.token-guard]\r\nurl = "http://127.0.0.1:0/token-guard/mcp"\r\nhttp_headers = { "X-Token-Guard" = "${tokenOnDisk}" }`) &&
    !/command\s*=/.test(cfg.slice(cfg.indexOf('[mcp_servers.token-guard]'))), cfg);
  const hk = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
  const pre = hk.hooks.PreToolUse;
  check('hooks.json: hook do Codex existente continua na posição 0 (aprovação por índice preservada)',
    pre[0] && pre[0].hooks[0].command === 'python router.py', pre[0]);
  const tg = pre.flatMap((e) => e.hooks).filter((h) => h.type === 'mcp_tool' && h.server === 'token-guard');
  check('hooks.json: 1 hook mcp_tool -> token-guard/token_guard_hook com o evento nos templates',
    tg.length === 1 && tg[0].tool === 'token_guard_hook' && tg[0].input.tool_name === '${tool_name}' &&
    tg[0].input.tool_input === '${tool_input}' && tg[0].input.cwd === '${cwd}', tg);
  check('hooks.json: matcher Bash e o resto preservado (description, Stop)',
    pre[pre.length - 1].matcher === 'Bash' && hk.description === 'meus hooks' && hk.hooks.Stop.length === 1, hk);
  check('aviso: aprovar o hook em /hooks', /\/hooks/.test(r.stdout), r.stdout.slice(-400));

  const cfg1 = fs.readFileSync(cfgPath, 'utf8');
  const hk1 = fs.readFileSync(hooksPath, 'utf8');
  runInstall(['--target', 'codex', repo], ENV);
  check('reinstalação codex é idempotente (config.toml e hooks.json idênticos)',
    fs.readFileSync(cfgPath, 'utf8') === cfg1 && fs.readFileSync(hooksPath, 'utf8') === hk1);

  // Nossa entrada no meio, com hooks de terceiros depois dela: reinstalar não
  // pode deslocar ninguém (a confiança do Codex é por posição).
  const mid = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
  const stale = { ...mid.hooks.PreToolUse[1], hooks: [{ ...mid.hooks.PreToolUse[1].hooks[0], timeout: 99 }] };
  mid.hooks.PreToolUse = [mid.hooks.PreToolUse[0], stale,
    { matcher: 'Bash', hooks: [{ type: 'command', command: 'python depois.py' }, { type: 'command', command: 'python depois2.py' }] }];
  fs.writeFileSync(hooksPath, JSON.stringify(mid, null, 2), 'utf8');
  runInstall(['--target', 'codex', repo], ENV);
  const after = JSON.parse(fs.readFileSync(hooksPath, 'utf8')).hooks.PreToolUse;
  check('hooks.json: hooks depois da nossa entrada mantêm índice e ordem; nossa entrada é atualizada no lugar',
    after.length === 3 && after[0].hooks[0].command === 'python router.py' &&
    after[1].hooks[0].server === 'token-guard' && after[1].hooks[0].timeout === 10 &&
    after[2].hooks[0].command === 'python depois.py' && after[2].hooks[1].command === 'python depois2.py', JSON.stringify(after));
  const hk2 = fs.readFileSync(hooksPath, 'utf8');
  runInstall(['--target', 'codex', repo], ENV);
  check('hooks.json: reinstalar de novo não muda nada', fs.readFileSync(hooksPath, 'utf8') === hk2);

  // Tabela antiga (outro caminho, com subtabela) no MEIO do arquivo: é
  // substituída inteira, sem duplicar e sem engolir a tabela seguinte.
  fs.writeFileSync(cfgPath, cfgBefore + '\r\n[mcp_servers.token-guard]\r\ncommand = "node"\r\nargs = ["C:/velho/mcp-server.cjs"]\r\n\r\n[mcp_servers.token-guard.env]\r\nX = "1"\r\n\r\n[profiles.fim]\r\nmodel = "y"\r\n', 'utf8');
  runInstall(['--target', 'codex', repo], ENV);
  const cfg2 = fs.readFileSync(cfgPath, 'utf8');
  check('tabela antiga substituída: 1 só, caminho novo, subtabela velha removida, tabela seguinte intacta',
    (cfg2.match(/\[mcp_servers\.token-guard\]/g) || []).length === 1 && !cfg2.includes('C:/velho') &&
    !cfg2.includes('token-guard.env') && cfg2.includes('[profiles.fim]\r\nmodel = "y"') && cfg2.startsWith(cfgBefore), cfg2);

  // Bloco gerenciado de terceiro colado na nossa tabela: o comentário de abertura
  // é dele e sobrevive a toda reinstalação.
  const foreign = '# >>> client-harness (gerenciado; não edite) >>>\r\n[mcp_servers.client-harness]\r\nurl = "http://127.0.0.1:1/mcp"\r\n# <<< client-harness <<<\r\n';
  fs.writeFileSync(cfgPath, cfgBefore + '\r\n[mcp_servers.token-guard]\r\ncommand = "node"\r\nargs = ["C:/velho/mcp-server.cjs"]\r\n' + foreign, 'utf8');
  runInstall(['--target', 'codex', repo], ENV);
  runInstall(['--target', 'codex', repo], ENV);
  const cfg3 = fs.readFileSync(cfgPath, 'utf8');
  check('bloco de terceiro colado na tabela: byte a byte após reinstalar duas vezes',
    cfg3.endsWith(foreign) && (cfg3.match(/\[mcp_servers\.token-guard\]/g) || []).length === 1 && !cfg3.includes('C:/velho'), cfg3);

  // --mode: ~/.codex não é home de config — vai para ~/.token-guard, que o loader lê.
  runInstall(['--target', 'codex', '--mode', 'off', repo], ENV);
  const tgCfg = path.join(home, '.token-guard', 'token-guard.config.json');
  check('codex --mode off grava config num home que o loader lê',
    fs.existsSync(tgCfg) && JSON.parse(fs.readFileSync(tgCfg, 'utf8')).mode === 'off', tgCfg);
}

console.log('\n  [--mode warn aposentado]');
{
  const repo = mkrepo('host-mode-warn');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-home-warn-'));
  const r = runInstall(['--target', 'mcp', '--mode', 'warn', repo], { HOME: home, USERPROFILE: home });
  const tgCfg = path.join(home, '.token-guard', 'token-guard.config.json');
  check('--mode warn grava "block" e avisa que foi aposentado',
    r.status === 0 && fs.existsSync(tgCfg) && JSON.parse(fs.readFileSync(tgCfg, 'utf8')).mode === 'block' && /aposentado/.test(r.stdout),
    r.stderr || r.stdout);
}

console.log('\n  [mcp] --mode');
{
  const repo = mkrepo('host-mcp-mode');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-home-mcp-'));
  const r = runInstall(['--target', 'mcp', '--mode', 'off', repo], { HOME: home, USERPROFILE: home });
  const tgCfg = path.join(home, '.token-guard', 'token-guard.config.json');
  check('mcp --mode off grava ~/.token-guard/token-guard.config.json',
    r.status === 0 && fs.existsSync(tgCfg) && JSON.parse(fs.readFileSync(tgCfg, 'utf8')).mode === 'off',
    r.stderr || tgCfg);
}

console.log('\n  [claude] autostart do daemon (F7)');
{
  // Windows: SÓ dry-run — schtasks/setx real mutaria a máquina do dev/CI de
  // verdade (Task Scheduler + registro HKCU), então o caminho não-dry-run do
  // ramo win32 nunca é exercitado por este teste. TOKEN_GUARD_FORCE_PLATFORM
  // força o ramo win32 mesmo rodando em CI Linux/macOS (mesmo seam usado
  // pelos testes POSIX abaixo) — sem ele, o teste só passava por acidente
  // quando executado numa máquina Windows de verdade.
  const repo = mkrepo('daemon-win-dry');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-home-daemon-win-'));
  const r = runInstall(['--target', 'claude', '--autostart', '--dry-run', repo],
    { HOME: home, USERPROFILE: home, TOKEN_GUARD_FORCE_PLATFORM: 'win32' });
  check('dry-run win32 sai 0', r.status === 0, r.stderr);
  check('dry-run win32 anuncia TOKEN_GUARD_SID (setx)',
    /\[dry-run\].*TOKEN_GUARD_SID=/.test(r.stdout), r.stdout);
  check('dry-run win32 anuncia a task ONLOGON',
    /\[dry-run\].*Task Scheduler "TokenGuardDaemon".*ONLOGON/.test(r.stdout), r.stdout);
  check('dry-run win32 não anuncia vigia repetitivo', !/TokenGuardDaemonWatch/.test(r.stdout), r.stdout);
  check('tasks do daemon rodam ocultas (conhost --headless), sem piscar console',
    (r.stdout.match(/conhost\.exe --headless/g) || []).length === 1, r.stdout);
  check('tasks nao gravam o caminho do node (apontam para o launcher)',
    !r.stdout.includes(process.execPath) && (r.stdout.match(/run-daemon\.cmd/g) || []).length >= 2, r.stdout);
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
}

if (process.platform === 'win32') {
  // Launcher da tarefa (adapters/run-daemon.cmd): acha o node na hora, com o node "em outro caminho".
  const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-launcher-'));
  const launcher = path.join(ROOT, 'adapters', 'run-daemon.cmd');
  const run = (env) => spawnSync('cmd.exe', ['/d', '/c', launcher], { encoding: 'utf8', env, timeout: 30000 });
  const baseEnv = { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec };

  console.log('\n  [claude] launcher do daemon resolve o node na hora (node em outro caminho)');
  // 1) node so no PATH, numa pasta qualquer (shim que registra o argumento)
  const bin = path.join(tmp, 'novo lugar');
  fs.mkdirSync(bin);
  const log = path.join(tmp, 'chamado.txt');
  fs.writeFileSync(path.join(bin, 'node.cmd'), `@echo %~1>"${log}"\r\n`, 'utf8');
  const r1 = run({ ...baseEnv, PATH: `${bin};${sys32}` });
  check('launcher usa o node do PATH, qualquer que seja a pasta',
    r1.status === 0 && fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes('daemon-server.cjs'), r1.stderr);

  // 2) sem node no PATH: cai em local conhecido (ProgramFiles apontado para pasta falsa)
  const pf = path.join(tmp, 'pf');
  fs.mkdirSync(path.join(pf, 'nodejs'), { recursive: true });
  const fake = path.join(pf, 'nodejs', 'node.exe');
  fs.copyFileSync(path.join(sys32, 'cmd.exe'), fake); // exe qualquer como node.exe: sem ele o launcher sairia 1 com a mensagem (caso 3)
  const r2 = run({ ...baseEnv, PATH: sys32, ProgramFiles: pf });
  check('sem node no PATH, launcher cai no local conhecido (exe invocado)', r2.status !== 1 && !/node nao encontrado/.test(r2.stderr), `${r2.status} ${r2.stdout} ${r2.stderr}`);

  // 3) node em lugar nenhum: falha alto, nao silencioso
  const r3 = run({ ...baseEnv, PATH: sys32, ProgramFiles: path.join(tmp, 'vazio') });
  check('sem node em lugar nenhum, launcher falha com mensagem (exit 1)',
    r3.status === 1 && /node nao encontrado/.test(r3.stderr), `${r3.status} ${r3.stderr}`);
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('\n  [codex] entrada stdio antiga migra para a url do daemon');
{
  const repo = mkrepo('codex-stdio-migration');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-home-codexnode-'));
  const codexHome = path.join(home, '.codex');
  fs.mkdirSync(codexHome, { recursive: true });
  const cfgPath = path.join(codexHome, 'config.toml');
  const ENV = { HOME: home, USERPROFILE: home, CODEX_HOME: codexHome };
  fs.writeFileSync(cfgPath, '[mcp_servers.token-guard]\ncommand = "C:/node-velho/node.exe"\nargs = ["C:/x/mcp-server.cjs"]\n', 'utf8');
  const r = runInstall(['--target', 'codex', repo], ENV);
  const cfg = fs.readFileSync(cfgPath, 'utf8');
  check('entrada stdio antiga vira url: sem command, sem args, sem caminho de node',
    r.status === 0 && /url = "http:\/\/127\.0\.0\.1:\d+\/token-guard\/mcp"/.test(cfg) && !/command|args|node-velho|mcp-server/.test(cfg), cfg);
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
}

{
  // POSIX (systemd --user), via seam de teste TOKEN_GUARD_FORCE_PLATFORM:
  // exercita o caminho real (não-dry-run) com segurança nesta máquina
  // Windows — systemctl não existe aqui, então a chamada dá ENOENT e é
  // engolida por runQuiet(); o arquivo de unidade é escrito só sob o HOME
  // falso, nunca toca ~/.config real.
  const repo = mkrepo('daemon-systemd');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-home-systemd-'));
  const envForce = { HOME: home, USERPROFILE: home, TOKEN_GUARD_FORCE_PLATFORM: 'linux', ...SPY };

  const first = runInstall(['--target', 'claude', '--autostart', repo], envForce);
  check('primeira instalacao systemd sai 0', first.status === 0, first.stderr);
  const unitPath = path.join(home, '.config', 'systemd', 'user', 'token-guard-daemon.service');
  check('unit systemd criada', fs.existsSync(unitPath));
  const unitContent = fs.existsSync(unitPath) ? fs.readFileSync(unitPath, 'utf8') : '';
  check('unit systemd referencia node + daemon-server.cjs',
    unitContent.includes('daemon-server.cjs') && /ExecStart=/.test(unitContent), unitContent);

  const second = runInstall(['--target', 'claude', '--autostart', repo], envForce);
  check('segunda instalacao systemd e idempotente (conteudo identico, skip)',
    second.status === 0 && second.stdout.includes('ja registrado') &&
    fs.readFileSync(unitPath, 'utf8') === unitContent, second.stdout);

  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
}

{
  // POSIX (launchd/macOS), mesmo seam de teste.
  const repo = mkrepo('daemon-launchd');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-home-launchd-'));
  const envForce = { HOME: home, USERPROFILE: home, TOKEN_GUARD_FORCE_PLATFORM: 'darwin', ...SPY };

  const first = runInstall(['--target', 'claude', '--autostart', repo], envForce);
  check('primeira instalacao launchd sai 0', first.status === 0, first.stderr);
  const plistPath = path.join(home, 'Library', 'LaunchAgents', 'com.token-guard.daemon.plist');
  check('plist launchd criado', fs.existsSync(plistPath));
  const plistContent = fs.existsSync(plistPath) ? fs.readFileSync(plistPath, 'utf8') : '';
  check('plist launchd referencia node + daemon-server.cjs',
    plistContent.includes('daemon-server.cjs') && plistContent.includes('RunAtLoad'), plistContent);
  check('plist launchd não repete a partida por intervalo', !/StartInterval/.test(plistContent), plistContent);

  const second = runInstall(['--target', 'claude', '--autostart', repo], envForce);
  check('segunda instalacao launchd e idempotente (conteudo identico, skip)',
    second.status === 0 && second.stdout.includes('ja registrado') &&
    fs.readFileSync(plistPath, 'utf8') === plistContent, second.stdout);

  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
}

console.log('');
console.log(`  ${pass} passaram · ${fail} falharam`);
process.exit(fail ? 1 : 0);
