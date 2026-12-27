# Backlog — melhorias anotadas fora de escopo

> Política do dono: ponto óbvio de melhoria encontrado DURANTE qualquer trabalho,
> mesmo fora do escopo, não é implementado na hora — entra aqui e no Brain, e é
> atacado assim que o escopo corrente fechar. Cada item traz origem e esforço
> estimado (S < 1h · M ~1 sessão · L multi-sessão).

## Aberto

Limite conhecido da 2.20.3, **Decidido (Jarvis, 27/12):** com a CPU saturada a ponto de o próprio `node` não partir dentro do prazo do host, um hook de comando ainda pode ser cortado. O caso depende do desenho dos hooks, retido em 25/12, e não é defeito desta versão. Medição: [hooks sob carga](research/hooks-sob-carga-antes-e-depois-2026-12-27.md).

Fechado na 2.20.3: a bandeja sem `conhost.exe`/`powershell.exe` falhava em silêncio (`test/tray.test.cjs`) e a marca de subida do daemon ficava solta no `%TEMP%` (`test/daemon-corridas.test.cjs`).

Fechado na 2.20.3: B12, o ícone da bandeja sumia depois da troca do daemon (desde a 2.19.5). O ícone passou a viver solto do daemon e é substituído pelo do código novo; o estado "daemon fora" passa a existir de fato. Prova: `test/tray-vida.test.cjs` (3 passavam e 5 falhavam antes; 8/0 depois). Na instalação real, após a troca do daemon há um único ícone, conferido em captura.

Fechado na 2.19.1:
- O daemon de teste com http não se encerrava por ociosidade, e um `npm test` abortado deixava o processo vivo. Os dois órfãos de 08/11 vieram de `test/daemon-http-port.test.cjs`. Agora o daemon com http honra `TOKEN_GUARD_DAEMON_IDLE_MS` explícito, e `test/bootstrap.cjs` o define.
- O `hook-audit` do orchestrador passou a ler `hook-origin` e `port-file` da URL do hook http.

Fechado na 2.19.2: L15, o dupRead no plugin do Copilot CLI/App (paridade técnica; zera a janela no início da sessão, em compactação, truncamento e rewind).

Decisão do dono (muda como o usuário usa o produto; não entra sem ele):

| # | Item | Esforço |
|---|------|---------|
| B5 | **Decidido (Jarvis, 03/11):** o aviso, na sessão seguinte, de que existe uma instalação global antiga do token-guard (`npm i -g`) que o auto-update não gere é feature nova visível ao usuário e espera o dono. **Item de negócio, nada técnico aberto:** a parte técnica (a cópia global velha nesta máquina, trazida à versão candidata) está corrigida | S |

Ideias da lente irmã da 2.19.1 (L16 a L20), estacionadas:

- L16: **Decidido (Jarvis, 10/11/2026):** não construir agora; ideia da lente irmã, sem mudança de uso; reavaliar se o dono pedir. `token_guard_status` (MCP) com bloqueios e tokens poupados; Quem só usa o MCP (VS Code, Windsurf, Zed, JetBrains, Claude Desktop) vê a poupança. Recomendação: sim: maior ganho por esforço.
- L17: **Decidido (Jarvis, 10/11/2026):** não construir agora; ideia da lente irmã, sem mudança de uso; reavaliar se o dono pedir. `status` (CLI) com bloqueios por regra e por IDE; Ver quais regras trabalham sem abrir a tela. Recomendação: sim: dados já em `summary().byRule`/`byTarget`.
- L18: **Decidido (Jarvis, 10/11/2026):** não construir agora; ideia da lente irmã, sem mudança de uso; reavaliar se o dono pedir. `token-guard check <ferramenta> '<json>'`; Testar o veredito e a reescrita de uma chamada no terminal. Recomendação: talvez: duplica o `token_guard_check` do MCP.
- L19: **Decidido (Jarvis, 10/11/2026):** não construir agora; ideia da lente irmã, sem mudança de uso; reavaliar se o dono pedir. `token-guard replay` sobre os transcripts do usuário; Mostra o que o guard teria barrado, por regra, e os candidatos a falso positivo. Recomendação: depois: estimativa heurística.
- L20: **Decidido (Jarvis, 10/11/2026):** não construir agora; ideia da lente irmã, sem mudança de uso; reavaliar se o dono pedir. `audit` com a variação em relação à medição anterior; Mostra o crescimento do custo de varredura entre execuções. Recomendação: talvez: só ajuda monorrepos.

Lente irmã da 2.19.5. L21 a L24 são itens de negócio (mudam como o usuário usa o produto) e esperam o dono; L25 é técnico e foi construído em develop:

- L21: **Decidido (Jarvis, 15/11/2026):** não construído agora; muda como o usuário usa o produto, então aguarda o dono. **Item de negócio, nada técnico aberto.** Contrato automático no Codex, por hooks de comando `UserPromptSubmit` e `SessionStart` (hoje é manual); o hook novo precisa de aprovação no Codex. Ganho alto; esforço médio; reaproveita `adapters/prompt-hook.cjs`, `lib/contract.cjs`, `lib/ctxwatch.cjs`, `lib/claude-hooks.cjs`, `installCodex`.
- L22: **Decidido (Jarvis, 15/11/2026):** não construído agora; muda como o usuário usa o produto, então aguarda o dono. **Item de negócio, nada técnico aberto.** Linha do preâmbulo MCP no `status`, lendo a última medição de `mcp-cost` (só lê o cache, nunca executa servidor; mostra a data). Ganho alto; esforço baixo; reaproveita `lib/mcp-cost.cjs`, `mcp-cost.cjs`, `cli.cjs status`, `lib/statedir.cjs`.
- L23: **Decidido (Jarvis, 15/11/2026):** não construído agora; muda como o usuário usa o produto, então aguarda o dono. **Item de negócio, nada técnico aberto.** `statusLine` do Claude Code com a janela de contexto e a economia; o instalador faz merge sem sobrescrever um `statusLine` existente e o `uninstall` o remove. Ganho alto em visibilidade; esforço médio; reaproveita `lib/events.cjs`, `lib/cost.cjs`, o merge de settings do `install.cjs`, `lib/uninstall.cjs`.
- L24: **Decidido (Jarvis, 15/11/2026):** não construído agora; muda como o usuário usa o produto, então aguarda o dono. **Item de negócio, nada técnico aberto.** Resumo da economia local desde a última sessão, no `SessionStart`, calculado de arquivos que já estão na máquina e só quando há o que mostrar. Ganho médio; esforço baixo; reaproveita `adapters/session-start.cjs`, `lib/events.cjs` (L11).
- L25: sugerir `noiseDirsExtra` a partir do `audit`, só como texto impresso, sem mudar o comportamento. Ganho médio; esforço baixo a médio; reaproveita `lib/audit.cjs`, `lib/config.cjs`. Fechado em develop (test/audit-noise-suggest.test.cjs); nenhum item técnico aberto.

Lente irmã da 2.20.3 (só código e docs). Os três candidatos eram aditivos e foram construídos: receita de CI para `--max-tokens` (README), `rule`/`allow` no terminal e a sugestão de `allow` no `status` (`test/liberar-pelo-terminal.test.cjs`). Nenhum substitutivo.

- **Decidido (Jarvis, 27/12):** não construir agora o comando de custo para as sessões do Codex: exigiria um leitor do formato de sessão do Codex ainda não verificado e uma tabela de preços GPT.

Lente irmã da 2.20.1. Os quatro candidatos aditivos foram construídos (poupança por repositório e `--sessao`/`--ultima` no `cost`; últimos bloqueios e contrato visível no `status`). Os três substitutivos não foram construídos:

- L30: **Decidido (Jarvis, 27/11/2026):** não construir. Estimativa de tokens evitados nos bloqueios mudaria o número "tokens poupados" que o usuário vê e contradiz a regra de `lib/events.cjs` de que nada ali inventa economia.
- L31: **Decidido (Jarvis, 27/11/2026):** não construir. Bloquear a releitura antes da execução com `checkRepeat` rende pouco sobre o stub atual e exige cuidado com contexto compactado.
- L32: **Decidido (Jarvis, 27/11/2026):** não construir. `cost` filtrar por repositório por padrão mudaria a saída que scripts leem; o `--here` já dá o ganho.

Decidido pelo dono (2.19.0): poupança por repositório e `token-guard uninstall --dry-run` entram; zerar o contador de bloqueios e poupança (antigo B8) não entra, porque apagaria o histórico que a tela e o `status` mostram e o `trim` já limita o arquivo.

Decidido (Jarvis, 2026-11-03): `contract.skip` (2.17.0) fica opt-in e não habilitado; o ganho de ~184 tokens por sessão não compensa mudar o que as regras do dono entregam. Nenhum item técnico aberto.

Propostas opcionais da tela de setup, desligadas e a decidir pelo dono (docs/SDD-tela-setup-bandeja.md, seção 8): pausar/retomar no menu do ícone; regras diferentes por IDE; modo "só avisar".

## Candidatos da lente irmã (pós-2.15.1)

Nenhum é item técnico em aberto. L2, L3 e L4 foram feitos na 2.15.1 (tabela abaixo); L1 e L5 são decisões de negócio e ficam como decididas.

| # | Candidato | Decisão |
|---|-----------|---------|
| L1 | Reenvio de `postprocess` devolvendo a mesma resposta guardada por `requestKey` | **Decidido (Jarvis, 03/11):** não feito. O contrato da 2.15.1 é entregar o `postprocess` no máximo uma vez por pedido; repetir uma resposta guardada mudaria o que o usuário vê |
| L5 | `token_guard_check` (MCP) não gravar `deny` para consulta que não bloqueia | **Decidido (Jarvis, 03/11):** não feito agora. O check do MCP continua gravando como hoje e a contagem que o usuário vê não muda |

## Decidido (Jarvis, 2026-11-08)

Candidatos da lente irmã da 2.18.2, aprovados pelo dono (pergunta 674497) e construídos na mesma versão; a tela de setup mostra os mesmos dados que a CLI. Base da decisão: board `boards/backlog-l6-l7-l8.html` (gerado por `boards/backlog-l6-l7-l8.gen.mjs`).

| # | Candidato | Resolução |
|---|-----------|-----------|
| L6 | `token-guard status` mostrar bloqueios e tokens poupados (hoje e total), que só apareciam na tela de setup e no ícone | `cli.cjs` lê `lib/events.cjs:summary` e imprime as linhas "barrados" e "tokens poupados"; `test/status.test.cjs` falha sem a mudança |
| L7 | `token-guard cost --here`: custo só das sessões cujo `cwd` está dentro do repositório atual | `lib/cost.cjs`: `repoRoot` (pasta com `.git` acima do diretório atual) e `analyze({within})` filtra por `isWithin`; `test/cost.test.cjs` falha sem a mudança |
| L8 | Tokens poupados também em US$ estimados na tela de setup e no `status` (tokens × preço de entrada de `cost.prices`); o texto precisa dizer que é estimativa sobre estimativa | `lib/cost.cjs`: `pricesFrom` (uma só leitura de `cost.prices`, reusada por `cost.cjs` e `ctxwatch`) e `savingsUsd` (preço de entrada do primeiro modelo da tabela, marcado `approximate`); `status` imprime a conta e a fonte, o estado da tela traz `savings`; `test/status.test.cjs` e `test/setup-ui.test.cjs` falham sem a mudança |
| P1 | Paridade da tela de setup com L6/L7/L8: o daemon expõe os dados (estado com `savings`, rota de custo por repositório) e a tela integra o desenho da Smart Design | `adapters/daemon-ui.cjs` (`savings` no estado, `GET /ui/api/cost`, `cost.cjs --repos`) e `adapters/ui/setup.html` (dólar com a conta, custo por repositório com seletor, estados calculando, erro, aviso e vazio); `test/setup-ui.test.cjs` falha sem a mudança |

Lente irmã da 2.19.0 (sem mudar o uso; construídos na mesma versão):

| # | Candidato | Resolução |
|---|-----------|-----------|
| L10 | `token-guard cost` em texto mostrar o custo por repositório (só saía em JSON por `--repos`) | `renderText` lista os repositórios mais caros com `byRepo`; `test/cost.test.cjs` falha sem a mudança |
| L11 | `cost` mostrar o que o guard poupou na mesma janela (`--since`) | `events.savedSince(since)` + linha "guard na mesma janela" com a conta; `--json` traz `saved`; `test/cost.test.cjs` e `test/status.test.cjs` falham sem a mudança |
| L12 | `token-guard status --json` (os outros comandos já têm) | `cli.cjs` `status` monta o objeto com os mesmos dados do texto; `test/status.test.cjs` falha sem a mudança |
| L13 | `token-audit` mostrar o preço de entrada da lista de nomes de arquivo | `COST.inputUsdText` (preço de entrada do primeiro modelo, conta e fonte); `test/cost.test.cjs` falha sem a mudança |
| L14 | `mcp-cost` mostrar o preço de entrada do preâmbulo dos servidores | mesma `COST.inputUsdText`; `test/cost.test.cjs` falha sem a mudança |
| D1 | Duplicata exata `sameToken` em `daemon-http.cjs` e `daemon-ui.cjs` (`project_manage duplicates`) | `daemon-ui` importa a de `daemon-http`; `test/setup-ui.test.cjs` cobre o token nas duas rotas |

## Fechado na release 2.19.0

| # | Item | Resolução |
|---|------|-----------|
| C7 | Reinstalar no Codex movia a entrada do token-guard em `hooks.json` para o fim e deslocava a aprovação posicional dos hooks de terceiros | entrada atualizada no lugar; `test/install.test.cjs` falha sem a correção |
| C8 | Reinstalar no Codex engolia o comentário colado abaixo de `[mcp_servers.token-guard]` (marcador de bloco gerenciado de terceiro) | comentários finais ficam com o bloco seguinte; `test/install.test.cjs` falha sem a correção |
| L9 | Lente irmã: `ctxwatch` tinha tabela de preços própria e ignorava `cost.prices` | usa `COST.priceOf` × fator de leitura de cache; `test/ctxwatch.test.cjs` falha sem a correção |
| B6 | Poupança por repositório (decisão do dono) | evento novo grava `root` (raiz do repositório); `byRepo`/`forRepo` em `lib/events.cjs`; cartão na tela e linha no `status`; o histórico sem raiz não é repartido; `test/repo-savings.test.cjs` |
| B7 | `token-guard uninstall [--dry-run]` (decisão do dono) | `lib/uninstall.cjs`: só remove o reconhecidamente do token-guard, deixa cópia `.token-guard-uninstall.bak`, falha alto em JSON ilegível; `test/uninstall.test.cjs` em home falso |
| L10 | Lente irmã: o corte do bigResult no plugin do Copilot e o corte, o dupRead e o scout do hook sem daemon não gravavam evento | `recordSaving`/`recordTrim` em `lib/events.cjs`, usados pelo daemon, pelo `post-hook.cjs` e pelo `copilot-cli.mjs`; `test/repo-savings.test.cjs` |
| L11 | Lente irmã: o `uninstall` não reconhecia hook de layout antigo (pasta `token-guard/adapters` fora do runtime atual), não listava as configs por harness que ficam, não avisava do bloco MCP colado em IDE nem do token na cópia, e encerrava o daemon antes de remover os hooks | predicado alinhado ao do install, avisos ao final, daemon encerrado depois dos hooks e do autostart; `test/uninstall.test.cjs` |
| C9 | Metadados com nome pessoal (`author`, copyright da licença) | "token-guard contributors" |
| C10 | Tabela padrão de preços desatualizada (opus 5/25, sonnet 3/15, haiku 1/5 e cache lido 0,1× para todos); afetava `token-guard cost` e o custo do aviso de contexto. Achado ao montar o board de L6/L7/L8 | tabela da página oficial (https://platform.claude.com/docs/en/about-claude/pricing, lida em 2026-11-08) com `cacheRead` e faixa `long` por modelo; o aviso de contexto reusa `COST.callCost`; `test/cost.test.cjs` e `test/ctxwatch.test.cjs` falham sem a correção |
| C11 | Lente irmã: `token-guard cost` ignorava os transcripts de subagente (`<sessão>/subagents/*.jsonl`) e subcontava o custo das sessões que delegam. Ao exercitar a correção apareceu o defeito maior: o Claude Code recente não grava `requestId` (grava `requestRef`), cada linha do streaming virava uma chamada e o custo saía perto do dobro (sessão real: 558 linhas para 266 respostas) | `listTranscripts` lê também `subagents/`, a chave de dedup cai para `message.id` sem `requestId` e `analyze` soma por `sessionId`; `test/cost.test.cjs` falha sem a correção |
| C12 | `test/daemon-http-port.test.cjs` instável com a máquina carregada: ocupava a porta do daemon recém-parado antes de ele soltá-la, `block` devolvia `null` em silêncio e o daemon seguinte herdava a porta (6 falhas em cascata no gate do `npm test`) | `blockWhenFree` espera a porta soltar e lança após 30 s em vez de seguir sem bloqueio |

## Fechado na release 2.17.1

Investigação: `docs/research/quedas-com-daemon-saudavel-2026-11-04.md`.

| # | Item | Resolução |
|---|------|-----------|
| C1 | Auto-update comparava só a cópia que o rodava; a cópia do Codex ficava velha com a do Claude em dia | `oldestInstalledCopy` parte da cópia mais antiga dos alvos registrados; `test/auto-update.test.cjs` falha sem a correção |
| C2 | `daemon.log` sem a porta do hook http | linha `http-on` com a porta; `test/daemon-followups.test.cjs` (6b) falha sem ela |
| C3 | Lente irmã: o aviso de versão nova também compara só a cópia que roda | **Não é defeito:** cada harness avisa da própria cópia; quem reinstala todos os alvos é o auto-update (C1) |
| C4 | Lente irmã: processo longo do MCP do Codex carrega módulos tarde e pode misturar versões após a troca em disco | **Medido:** de 2.15.1 para 2.17.1 toda função carregada tarde existe com a mesma aridade; falha restante cai no fail-open. Sem mudança |
| C5 | Hipótese: sucessor subindo durante o shutdown abre em outra porta | **Descartada por medição:** o antigo segura pipe e porta até sair; o sucessor desiste em vez de mudar de porta |
| C6 | Hook http recusado não deixa rastro | **Limite do harness** (falha aberta silenciosa, sem anexo no transcript); o token-guard não vê a recusa. Documentado na pesquisa |
| C7 | Lente irmã: offline com cópia atrasada, a poda apagava versões a partir da cópia velha, não da que roda | `pruneIfDue` recebe a versão em execução; teste falha sem a correção |
| C8 | Lente irmã: erro "instalou mas não subiu" citava só a versão, sem dizer qual cópia ficou para trás | mensagem nomeia o alvo e a pasta; teste falha sem a correção |
| C9 | Lente irmã: auto-update roda no ambiente do SessionStart do Claude Code, sem o `CODEX_HOME` do usuário; a cópia real do Codex não era lida nem reinstalada | `init` grava `codexHome` em `install-state.json`; o auto-update lê a cópia ali e passa `CODEX_HOME` ao `npx`; teste falha sem a correção |
| C10 | Lente irmã: falha ao gravar `daemon-http.json` ou ao reapontar os hooks só ia para o stderr do daemon (descartado) | `http-on` leva `hooksRepointed`, `hooksError`, `endpointError`; `test/daemon-followups.test.cjs` (6b) falha sem a correção |
| C11 | Lente irmã: SECURITY.md e README desatualizados (evento `http-on`, base da comparação do auto-update) | docs alinhados |
| C12 | Lente irmã: sem token não há hook http | **Não é defeito:** é o modo `--command-hooks`, em que o Claude Code chama o hook de comando |

## Fechado na release 2.16.3

| # | Item | Resolução |
|---|------|-----------|
| B9 | `SessionStart` sem o fallback por pid do `swapDaemon` para daemon anterior à 2.5.0 | `ensureDaemon` chama `swapDaemon` na segunda volta se o daemon segue velho; erro vira aviso com o motivo; `test/daemon-followups.test.cjs` (daemon falso sem handshake que ignora o shutdown) |
| B10 | `init --target cursor`/`repo` não trocava o daemon | `swapDaemonStep` escolhe o runtime do claude, senão do cursor, senão do repo; `test/daemon-swap.test.cjs` roda os dois alvos com processos reais |
| B11 | Reinício do `setup` sem esperar o antigo sair | `prepare` usa `swapDaemon`; o teste prova que o novo só começa depois do `exit` do antigo |
| B12 | Falha antes do `listen` sem linha no `daemon.log` | ganchos de saída instalados no início do `start()`; `exit` com motivo (`listen falhou`) e `http-off`; perder o singleton continua sem linha |
| B13a | `.github/token-guard` fora do auto-update, versões diferentes se aposentando | **Reproduzido** (o cliente velho derrubava o daemon novo; teste falha no código anterior). Corrigido: o cliente não aposenta daemon mais novo. A cópia do repo segue sem auto-update (são arquivos do repositório do usuário; atualiza com `init --target repo`), agora sem briga |
| B13b | Unit systemd `Restart=on-failure` não religa após `shutdown` | **Não é defeito, descartado com evidência**: o daemon sai 0 no shutdown e também quando perde o singleton (teste), então `Restart=always` entraria em laço com o daemon que o init ou o hook subiu fora da unit; o daemon volta por demanda (hook/SessionStart) e a troca do init sobe o novo. Sem vigia no Linux é como sempre foi |
| B13c | `previous-unclean` com pid reusado | **Reproduzido** (pid vivo escondia a queda) e corrigido: vale por endpoint, sem olhar o pid |
| B13d | Ícone da bandeja velho após atualizar | **Não reproduz como defeito**: o script não muda desde a 2.14.0 e o ícone só relê `daemon-http.json` a cada 3 s (acompanha o daemon novo). O teste fixa o hash do `tray.ps1`: quando ele mudar, falha pedindo a troca do ícone antes |
| B13e | Desinstalar sem parar o daemon | **Reproduzido** (a lista não tinha o passo) e corrigido no INSTALL.md; o teste roda o comando escrito no doc contra um daemon real |

## Fechado na release 2.16.1

| # | Item | Resolução |
|---|------|-----------|
| B8 | **Daemon ficou ~7 min fora do ar após instalar a 2.16.0**: nada trocava o daemon no init/auto-update; o novo só subia pelo vigia | `swapDaemon` (lib/daemon-client.cjs) no fim do `init`; `daemon.log` de start/exit; `test/daemon-swap.test.cjs` (porta e home isolados). Pesquisa: docs/research/troca-do-daemon-no-windows-2026-11-03.md |
| B9 | (fechado na 2.16.3) `SessionStart` (`ensureDaemon`) confia no `retireIfStale` (`shutdown` por IPC, existe desde a 2.5.0) e não tem o fallback por pid do `swapDaemon`: daemon anterior à 2.5.0 que ignora o `shutdown` só gera o aviso "o daemon não ficou pronto" | Fechado na 2.16.3: `ensureDaemon` usa `swapDaemon` quando o daemon segue velho |
| B10 | Lente irmã: troca do daemon só no alvo `claude`; `init --target cursor` ou `repo` deixa o daemon velho até o primeiro hook | Fechado na 2.16.3 |
| B11 | Lente irmã: restart do `setup` (`lib/ui-launch.cjs`) faz `shutdown` + `sleep(300)` sem esperar o antigo sair nem conferir a versão; pode bater em `EADDRINUSE` | Fechado na 2.16.3 (`swapDaemon`) |
| B12 | Lente irmã: falha antes do `listen` do daemon (exceção, HTTP que não sobe, `giveUp`) não deixa linha no `daemon.log`, e o stderr do spawn vai para `ignore` | Fechado na 2.16.3: o `daemon.log` registra o motivo; o stderr do spawn segue descartado de propósito (o daemon nasce sem console) |
| B13 | Lente irmã: `.github/token-guard` (alvo `repo`) fora do auto-update pode ter versão diferente da do daemon da máquina e os clientes se aposentarem mutuamente; unit systemd com `Restart=on-failure` não religa após `shutdown` com saída 0; `previous-unclean` com pid reusado; tray residente velho após atualização; desinstalação (docs/INSTALL.md) não para o daemon | Fechado na 2.16.3, caso a caso (B13a-e acima) |

## Fechado na release 2.16.0

| # | Item | Resolução |
|---|------|-----------|
| B6 | **Testes do instalador executavam o autostart real no Windows** (`setx TOKEN_GUARD_SID` e as tarefas `TokenGuardDaemon`/`TokenGuardDaemonWatch` apontando para o home falso), achado ao assinar os hooks | `test/bootstrap.cjs` define `TOKEN_GUARD_NO_AUTOSTART=1`; `installDaemonAutostart` pula o ramo com esse sinal, exceto com `TOKEN_GUARD_FORCE_PLATFORM` explícito; `test/hook-origin.test.cjs` prova o pulo. Conferido: as tarefas desta máquina apontam para `~/.claude/token-guard` |
| B7 | `hooks.json` do pacote (template do Copilot) fora da assinatura `--hook-origin` | comando assinado; teste confere a igualdade com o shim do instalador (lente irmã) |

## Fechado na release 2.15.1

| # | Item | Resolução |
|---|------|-----------|
| B1 | Evento de bloqueio duplicado em `events.jsonl` quando o `check` é reenviado após o timeout do cliente | cada chamada de `tryDaemon` leva uma `requestKey`, igual em todo reenvio; o daemon grava o deny só na primeira vez que vê a chave (`firstDelivery`); o hook em modo comando não regrava localmente quando o pedido saiu (`sent`); limite aceito: reinício do daemon entre envio e reenvio pode contar o bloqueio duas vezes; `test/daemon-server.test.cjs`, `test/daemon-faulttolerance.test.cjs` |
| B2 | A poda ignorava o cache customizado do `.npmrc` | `npmCacheDir` pergunta ao npm (`npm config get cache`) depois da variável de ambiente; `test/auto-update.test.cjs` com `.npmrc` real |
| B3 | Pasta `_npx` de pedido sem versão não era podada | pedido `pacote` sem versão entra na poda só se não for a atual, tiver mais de 7 dias e um rename atômico para nome temporário funcionar (travada ou recente fica intacta); o servidor MCP carrega módulos sob demanda, então a pasta em uso precisa ser protegida (heurística no POSIX, onde o rename não detecta uso) |
| B4 | `_cacache` fora da poda | `pruneOldCacache` remove o conteúdo e a linha do índice dos tarballs de outras versões do token-guard; só toca chave de tarball do nosso pacote |
| L2 | Poda do cache do npm fora de uma atualização | `pruneIfDue` roda no ramo "em dia ou offline" do auto-update (processo destacado, nunca no hook síncrono), no máximo uma vez por 24 h (`prune-state.json`, gravado antes da varredura), mantendo a versão em uso. Custo medido: ~0,8 ms por bucket do `_cacache` (5000 buckets sintéticos: ~3,8 s; o cache real do dono tem 1991 arquivos de índice) |
| L3 | `trim()` do `events.jsonl` perdia o append concorrente | o arquivo sai do caminho por rename antes da leitura; o registro que chega cria o arquivo novo e as linhas mantidas voltam por append; `readAll` ordena por tempo. Falha no meio deixa o arquivo de trabalho no disco, nada é apagado antes |
| L4 | `cursor-hook.cjs` fora do daemon | passa por `tryDaemon('check')` como o `hook-cmd.cjs` (cache de veredito e `requestKey`); sem daemon decide local; pedido enviado sem resposta não regrava o evento; erro segue liberando |

## Fechado na release 2.14.1 (2026-10-30)

Decisões tomadas pelo orquestrador (Jarvis) a pedido do dono; nenhuma muda o uso de quem já usa o produto.

| # | Item | Resolução |
|---|------|-----------|
| U1 | `read_media_file`, `read_text_file`, `read_multiple_files` (MCP de filesystem) fora da família `read` | entram em `FAM.read` (`lib/rules.cjs`); `MCP_FILE_READ` removido; `blindRead`, `dupRead` e a rajada do scout os veem; `head`/`tail` contam como faixa; casos em `test/fixtures/cases.cjs`. `dupRead` só registra resultado em formato string ou `file.content`: o resultado MCP (lista de blocos) segue sem stub, por desenho |
| U2 | `blindRead` aceitava `offset`/`limit` como faixa num PDF | a faixa do PDF é só `pages` não vazio; caso de deny com `BIG_PDF` e `offset`/`limit` |
| A40 | Ícone da bandeja no macOS e no Linux | **Decidido (Jarvis, 2026-10-30): só Windows por enquanto.** É escopo, não defeito; a tela abre por `token-guard setup` em qualquer sistema. Sai dos itens técnicos |
| — | `harnessOf` tratava o hook de comando do Copilot CLI (camelCase) como Claude Code, e `toolArgs` em string JSON virava entrada vazia | `harnessOf` reconhece `toolName` sem `tool_name` como Copilot; `toolInput` lê `toolArgs` string JSON; `test/harness-of.test.cjs` |
| N1 | Vídeo de apresentação | `video/token-guard.web.mp4` (Motion `motion-apresentacao`, voz local do Vox Engine, 59 s, legenda, capa), com `token-guard.voz.json` ao lado; primeiro bloco do Início, sem tocar sozinho |
| N2 | Botão Apresentar | no cabeçalho de toda página; 7 cenas com áudio local do Vox Engine (`audio/`), controles, teclado (setas, espaço, Esc), `prefers-reduced-motion` respeitado, sem `speechSynthesis` |
| N3 | Três caminhos na primeira tela | Assistir, Ver exemplo e Instalar acima da dobra |
| N4 | Páginas por pergunta | Início, Para que serve, Como funciona, Exemplos, Vídeos e explicações e Instalar, com navegação fixa no cabeçalho |

## Fechado na release 2.13.3 (2026-10-30)

| # | Item | Resolução |
|---|------|-----------|
| A36 | `noisePath` recusava captura PNG em `tmp/` ensinando `tail`/`grep` no binário | `Read` de imagem/PDF em pasta de saída passa (também via MCP de arquivo); binário recebe dica de artefato; casos em `test/fixtures/cases.cjs` e `test/refusal-teaches.test.cjs` |
| A37 | `blindRead` mandava `grep`/`sed` em binário grande | ramo próprio de binário (inspeção pelo formato); lista de binários ampliada |
| A38 | Áudio e recurso binário (`blob`) de resposta MCP medidos como texto e trocados por preview | fora da medida; `test/images.test.cjs` |
| A39 | Dica do `bigResult` para PDF falava em faixa de linhas | dica de `pages`; `test/postresult.test.cjs` |

## Fechado na release 2.13.2 (2026-10-30)

Lente da feature irmã sobre a 2.13.1 (aviso de versão linka o Pages): mesmos defeitos em textos vizinhos.

| # | Item | Resolução |
|---|------|-----------|
| T1–T2 | Atualizar à mão: `init` sem `--target` (cai no alvo `repo`) e `npm i -g` (não toca as cópias instaladas) | `manualCommand` com os alvos registrados nos dois avisos; `test/auto-update.test.cjs` |
| T3 | Nota de auto-update em alvos que não o disparam | só com `claude` no hook http; nos demais, o comando de atualizar |
| T4–T5 | `cli.cjs test` quebrava nas cópias; cópia `repo` sem os scripts roteados | lista única de runtime com `test/fixtures` e `test/bootstrap.cjs`; `test/install.test.cjs` |
| T6–T7 | `status` sem `bigResult`/`dupRead`/`scout` e sem o aviso do `warn` aposentado | `activeRules`/`modeLabel`; `test/daemon-status.test.cjs` |
| T8 | MCP status "advisory" no Codex, onde bloqueia | texto corrigido |
| T9 | `plugin.json` na 2.10.1 | acompanha o `package.json`, com teste |
| T10–T11, D1–D8, D10 | Links para `docs/IDES.md`/README em texto humano, rótulo de fase no instalador, docs desatualizados | Pages no `--help`, instalador e `homepage`; docs conferidos contra o código. D9 (link interno de COMO-FUNCIONA para a seção de latência do README) fica: é link entre docs do repositório e resolve |
| — | Pages ensinava `--mode warn` e citava números da 2.6 | conteúdo atualizado e publicado; roteiro de fases internas saiu do Pages |

## Fechado na release 2.13.0 (2026-10-26)

| # | Item | Resolução |
|---|------|-----------|
| P1 | Scout barato por construção sem trocar o modelo | `disallowedTools`, `maxTurns: 30` e `effort: medium` no frontmatter; hook `SubagentStart` injeta o bloco `subagente`; o instalador passou a gravar o scout em `~/.claude/agents` (antes ele nunca chegava lá). `test/subagent-start.test.cjs`; fonte e medição em `docs/research/scout-barato-e-updatedinput-2026-10-26.md` |
| P4 | `updatedInput` no lugar de `deny` | **Decidido: não fazer.** Sem correção mecânica que preserve o sentido; reescrita silenciosa esconde o que rodou; `updatedInput` de hooks paralelos tem ordem indefinida e o Smart Tool 0.9.34 já reescreve buscas no Bash. Reabrir só se o harness definir o merge. Evidência no mesmo documento |

## Fechado na release 2.12.3 (2026-10-24)

| # | Item | Resolução |
|---|------|-----------|
| A35 | `dupRead` devolvia stub ao subagente por chavear a releitura pelo `sessionId` do pai | estado da janela (`dupRead`, rajada do scout) chaveado por `sessionId~agent_id` (`windowKey` em `lib/claude-hooks.cjs`); `test/dupread-subagent.test.cjs` |

## Fechado na release 2.12.2 (2026-10-24)

| # | Item | Resolução |
|---|------|-----------|
| A34 | `grep -r PADRÃO` e `rg PADRÃO` sem caminho passavam: o alvo era o último argumento, que sem caminho é o padrão | alvo = argumentos posicionais menos o padrão, pulando valores de flags, com aspas; busca depois de pipe segue liberada; `uniq` conta como teto. Replay de 30.206 buscas reais: 1 novo negado (correto), 0 falso positivo; medição em `docs/research/scout-haiku-medicao-2026-10-24.md` |
| P1 (modelo) | Scout com `model: haiku` | medido e reprovado (4 perguntas × 2 modelos, haiku errou o ponto central em 1); o scout segue herdando o modelo da conversa |

## Descartados (2026-10-24)

| # | Item | Por que não |
|---|------|-------------|
| P2 | `env` opt-in (`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`, `BASH_MAX_OUTPUT_LENGTH`) para compactar mais cedo | O claude-code-boss já cobre a frio: `scripts/lib/cost-tuning.js` (ajuste de cache e janela), `hooks/compaction.mjs` e `scripts/lib/compaction-core.mjs` (portão que só compacta com o cache frio). Um env fixo compactaria a quente: cada compactação com cache quente paga um resumo mais a regravação do cache (o cost-tuning registra 15 compactações assim numa sessão). Duplicar o mecanismo aqui só pioraria |
| P3 | Aviso de cache frio no ctxwatch | O Boss já mede o cache pelo timestamp do transcript e age no portão do prompt (`isCacheWarm`, `decideTiming` em `compaction-core.mjs`); o aviso ao humano duplicaria uma decisão que o Boss já toma sozinho |

## Fechado na release 2.12.1 (2026-10-24)

| # | Item | Resolução |
|---|------|-----------|
| A33 | `grep -rn "x" .` (flags combinadas) escapava do `shellDump` | qualquer cluster de flags curtas com `r`/`R` conta como recursivo; fixtures em `selftest.cjs` e `test/refusal-teaches.test.cjs` |

## Fechado na release 2.11.1 (2026-10-23)

| # | Item | Resolução |
|---|------|-----------|
| P5 | Premissa do `mcp-cost`: o Claude Code adia as ferramentas MCP por padrão | README, `docs/IDES.md`, relatório e `--help` corrigidos; teste em `test/mcp-cost.test.cjs` |

## Fechado na release 2.11.0 (2026-10-23)

| # | Item | Resolução |
|---|------|-----------|
| A30 | `schtasks /sc onlogon` do `TokenGuardDaemon` falhava sem elevação | Task por XML, só do usuário atual (`registerLogonTask` em `install.cjs`) |
| A32 | Flake em `daemon-singleton.test.cjs` | O relógio parte do primeiro erro visto pelo filho |
| R6 | Contrato não voltava depois de compactar | `SessionStart` `compact`/`clear` zera `injected`; `test/contract-compaction.test.cjs` |

## Fechado na release 2.10.1 (2026-10-23)

| # | Item | Resolução |
|---|------|-----------|
| A31 | Tasks do daemon e `config.toml` do Codex gravavam `process.execPath`; trocar o node de pasta quebrava em silêncio | Launcher `adapters/run-daemon.cmd` resolve o node ao disparar; Codex grava `node` puro; plist/systemd via `/usr/bin/env node`; reinstalar repara. Testes em `test/install.test.cjs` |

## Fechado na release 2.10.0 (2026-10-16)

| # | Item | Resultado |
|---|---|---|
| A23 | dupRead não chegava ao modelo | `dedupe` registra e substitui a releitura idêntica ≥ 2000 caracteres via `updatedToolOutput`; `SessionStart` zera o registro em compact/clear/resume; stub ensina a reler com `offset/limit`. Testes em `test/dupread.test.cjs` e `test/daemon-postprocess-parity.test.cjs` |
| A24 | `mcp-cost` sem `~/.codex/config.toml` | `parseCodexMcp` (sem dependência) em `lib/mcp-cost.cjs`; teste em `test/mcp-cost.test.cjs` |
| A25 | `status` não dizia se o daemon/hook http respondia | `lib/daemon-status.cjs` + linhas no `status`; teste em `test/daemon-status.test.cjs` |
| A26 | `token-guard cost` | `lib/cost.cjs` + `cost.cjs`; teste em `test/cost.test.cjs`. Preços são premissa em `cost.prices` |
| A27 | Regra do scout | `lib/scout.cjs`, medida antes (6 → 470 rajadas/7 dias, 8 → 256, 10 → 157), default 8; teste em `test/scout.test.cjs`. Ganho em tokens não medido: a regra só sugere |
| A29 | Daemon que cai no meio da sessão não era religado | Task `TokenGuardDaemonWatch` (5 min, Windows), `StartInterval` (macOS), tasks ocultas; teste em `test/install.test.cjs` |

## Fechado na release 2.9.0 (2026-10-16)

| # | Item | Resultado |
|---|---|---|
| A30 | Bash do Claude Code não recebia o corte (só aviso), porque `tool_response` é objeto `{stdout,...}` | `updatedToolOutput` aceita o objeto de shell; `shellStreams` corta `stdout`/`stderr` e `postEnvelope` devolve o objeto. Teste em `test/postresult.test.cjs`. Conclusão registrada: os 33 cortes de Bash medidos eram só aviso, sem corte real |

## Fechado na release 2.8.0 (2026-10-13)

| # | Item | Resultado |
|---|---|---|
| A28 | Cópia instalada em `~/.claude/token-guard` só atualizava com `init` à mão | Auto-update (`lib/auto-update.cjs`): o `SessionStart` reinstala a versão nova nos mesmos alvos, em processo oculto, e relata o resultado na sessão seguinte. Teste em `test/auto-update.test.cjs` |
| — | Hook http preso na porta gravada no install (conexão recusada depois de atualizar à mão) | Porta dinâmica (preferida → registrada → livre), `~/.token-guard/daemon-http.json`, reapontamento do `settings.json` pelo daemon e pelo `SessionStart`; porta fixa ocupada avisa na tela. Teste em `test/daemon-http-port.test.cjs` |

## Fechado na release 2.6.2 (2026-10-10)

| # | Item | Resultado |
|---|---|---|
| A20 | Gatilhos por evidência do contrato nunca disparavam no Claude Code (F5 tinha regredido: o registro só acontecia quando o resultado era truncado, e o R1 o tirou de vez; o daemon não gravava) | `CT.noteTouched` como fonte única, chamado no `dispatchPostprocess` (hook http e comando via daemon), no fallback local do `post-hook` e no plugin Copilot. Teste RED→GREEN nos dois caminhos |
| A21 | `TOKEN_GUARD_DAEMON_IDLE_MS=0` caía no padrão de 10 min (`Number(x) \|\| padrão`), contra o que o SECURITY.md promete | `idleTimeoutFromEnv`: `0` desativa; ausente, vazio ou inválido = 10 min |
| A22 | `init --target codex` / `--target mcp` com `--mode warn` ignorava o `--mode` | os dois alvos gravam `~/.token-guard/token-guard.config.json` (`~/.codex` não é home de config) |

## Fechado na release 2.6.0 (2026-10-08)

| # | Item | Resultado |
|---|---|---|
| A16 | Ganho end-to-end do daemon marginal com cliente Node | Hook `type: "http"` do Claude Code servido pelo daemon (sem processo por chamada); Codex via `mcp_tool` no servidor MCP. Cursor e modo repo seguem em comando (o harness não oferece outro tipo) |
| A17 | 1ª chamada da sessão pagava o bring-up | Hook `SessionStart` sobe/atualiza o daemon antes da primeira ferramenta |
| A18 | Lock confiava em `isAlive(pid)` puro | Lock é pista, `listen()` decide; varredura de locks de pid morto ao subir |
| A19 | Gate de AC2 do `daemon-bench` não reproduzível (passava em 5 de 18 execuções sem mudança de código) | Decisão do dono (opção b): o bench deixou de ser portão — é medição de caracterização. AC1-AC3 aparecem como referência ao lado da medida, a saída é sempre 0 e nenhuma baseline é gravada; o `--smoke` só mede. Sem baseline versionada para o Node em uso até alguém medir uma distribuição confiável (as antigas ficam como histórico) |

## Fechado na avaliação a fundo de 2026-10-08 (integração 2.6.0)

| # | Item | Resultado |
|---|---|---|
| B1 | Testes conversando com o daemon real do usuário | Já coberto pelo `test/bootstrap.cjs` da 2.5.0 (SID próprio por suíte + idle curto); revalidado nesta integração |
| B2 | Daemons órfãos depois de `npm test` / por chamada sem `TOKEN_GUARD_SID` | Fallback estável por conta (`defaultWindowsSid`, 2.5.0) e autoencerramento por ociosidade; revalidado contando processos antes/depois da suíte |
| B3 | Mensagem do blindRead para PDF sem `pages` falava em "faixa de linhas" | Mensagem própria para PDF (`pages`) e para notebook; o Read ignora `offset/limit` em `.ipynb`, então a faixa deixou de driblar a regra |
| B4 | bigResult medindo base64 de imagem como texto | Escondia: `modifiedResult` inválido no Copilot em TODO resultado grande, "Truncated" falso em objeto não substituível, `results/` sem teto, payload > 4 MB disparando 3 spawns do daemon. Tudo corrigido com teste |
| B5 | bigResult disparando em Edit/Write e em Bash que edita arquivo | `tool_response` traz arquivo original / `bashEditDiff`, que o modelo não recebe; ficam fora da medida |

## Fechado na rodada "resolva todos" (sessão 2026-09-20)

| # | Item | Resultado |
|---|---|---|
| A1 | Replay contínuo de transcripts reais | Executado via `npm run replay`: 265 arquivos, 52 sessões, 22.315 chamadas de ferramenta (16.825 nas famílias vigiadas) → 88 denies (60 blindRead, 6 shellDump, 8 noisePath, 14 broadScan), ~1.348.200 tok líquidos estimados nessas sessões. Auditoria manual dos até 40 denies impressos: nenhum falso positivo novo identificado — todos os casos (PDFs binários, `find` em vez de `git ls-files`, leituras de arquivo grande sem offset/limit, scan amplo de padrão) são bloqueios legítimos. Nenhuma classe de FP nova descoberta nesta rodada (as 2 classes achadas em 2026-08 já estão corrigidas desde a release 2.2.0). Item é recorrente por natureza — repetir a cada release |
| A2 | Teste `TOKEN_GUARD=off`/`warn` ponta a ponta com daemon real ausente | Novo bloco em `test/daemon-adapters-parity.test.cjs`: sobe daemon real, gera baseline `deny`, depois prova que `TOKEN_GUARD=off` e `TOKEN_GUARD=warn` no ambiente do processo cliente bypassam o daemon (via `hasTokenGuardEnvOverride()` em `lib/daemon-client.cjs`, comportamento pré-existente e correto) sem precisar derrubar/reconfigurar o daemon. 3 novos `check()`, confirmados verdes |
| A3 | `handleMessage()` tratava `msg.id === 0` como ausente | `adapters/daemon-server.cjs`: guard trocado de `!msg.id` para `msg.id === undefined \|\| msg.id === null`. Teste novo em `test/daemon-server.test.cjs` prova que `id:0` responde normalmente |
| A4 | Windows: named pipe órfão derrubava o daemon novo pra sempre | `adapters/daemon-server.cjs`: retry-com-backoff específico de win32 (`WIN32_MAX_RETRIES=3`, `WIN32_RETRY_DELAY_MS=50`) dentro do handler de `EADDRINUSE`, cobrindo a janela entre o processo antigo morrer e o kernel liberar o handle do named pipe (sem lógica de unlink, que não se aplica a named pipes). Regressão live nova em `test/daemon-singleton.test.cjs` (gated a `process.platform === 'win32'`): segura um listener real, spawna um daemon real contra o mesmo endpoint, libera o listener no meio da sequência de retry, confirma que o filho eventualmente sobe (`OK:listening`) em vez de desistir |
| A5 | Ruído de stderr do filho vazando pro console em `test/daemon-singleton.test.cjs` | `stdio: ['ignore','pipe','pipe']` explícito adicionado ao `execFileSync` existente (defensivo — empiricamente o ruído não era mais reproduzível mesmo antes do fix, mas o comportamento implícito era frágil) |
| A7 | `docs/PLAN-daemon-unico.md` cabeçalho YAML ainda dizia `status: PLANNED` | Corrigido para `status: DONE (v2.3.0)` — F1–F8 já estavam marcadas `✅ DONE`/`FECHADO` no corpo do doc (§5), só o header YAML estava desatualizado (doc drift, sem impacto funcional) |
| A9 | `SEMVER_RE` aceitava zero à esquerda em identificadores numéricos | `lib/update-check.cjs`: regex trocada pela oficial de semver.org (rejeita `01.1.1`, `1.2.3-0123`, etc.). 4 novas asserções em `test/update-check.test.cjs` |
| A10 | `compareVersions` ignorava sufixo de pre-release/build | `lib/update-check.cjs`: implementação completa do algoritmo de precedência do semver.org (`parseSemver`/`compareIdentifier`/`comparePrerelease`), incluindo a regra "mais campos de pre-release = maior precedência" e "release sempre > pre-release do mesmo major.minor.patch". 7 novas asserções em `test/update-check.test.cjs` |
| A11 | `REAL_DEPS.readCache` aceitava `checkedAt: Infinity` | `lib/update-check.cjs`: troca de `typeof parsed.checkedAt !== 'number'` para `!Number.isFinite(parsed.checkedAt)` |
| A12 | A4h provava o branch `https:` só por efeito colateral (crash opaco), não por asserção direta | `test/update-check.test.cjs`: A4h reescrito para usar um servidor HTTP puro real (sem TLS) — se o código por engano usasse `http` para uma URL `https:`, o servidor responderia 200 (falha observável por asserção); usando `https` de verdade, o handshake TLS falha contra o servidor plain-HTTP (branch corretamente exercitado) |
| A13 | `REAL_DEPS.writeCache` nunca testado criando diretório pai inexistente | Novo bloco B5 em `test/update-check.test.cjs`: `checkForUpdate` chamado com `cacheFile` apontando pra um diretório aninhado genuinamente inexistente, usando `REAL_DEPS.writeCache` real (sem mock) — confirma criação do arquivo e dos diretórios pais |
| A14 | O `catch` em torno de `await deps.fetchLatest(...)` nunca era exercitado | Novo bloco C3a-C3c em `test/update-check.test.cjs`: mock de `fetchLatest` que rejeita, testado com e sem cache prévio (`reason:'offline'` sem cache; usa cache válido best-effort quando existe) |
| A15 | `.vscode/scripts/pack-smoke.mjs` reportava "0 arquivo(s) no pacote" (falso negativo) | Duas causas raiz corrigidas: (1) `npm pack --dry-run` escreve em stderr, não stdout — `execSync` passou a usar `2>&1` pra fundir os streams; (2) isso revelou um segundo bug oculto: o parser de linhas confundia o cabeçalho "Tarball Details" com entradas de arquivo, e o regex `SUSPECT` tinha um padrão bare `token` que batia no próprio nome do projeto (`token-guard.cjs`, `token-audit.cjs`, etc.) — ambos corrigidos com regex mais precisos. Verificado contra o tarball real: "83 arquivo(s) no pacote, nenhum nome suspeito de segredo". O gate de segurança estava silenciosamente no-op desde sempre (lista sempre vazia → sempre passava) |

## Fechado na auditoria doc-vs-código (sessão 2026-09-21)

| # | Item | Resultado |
|---|---|---|
| A7 | **`docs/PLAN-daemon-unico.md` dizia `status: PLANNED`** apesar de F1–F7 estarem implementados, testados e liberados | Cabeçalho YAML do plano passou a `status: SHIPPED` com a data de fechamento, e a linha D8 (decisão "sem idle-timeout") ganhou o registro da reversão: o código tem `IDLE_TIMEOUT_MS` de 10 min (`TOKEN_GUARD_DAEMON_IDLE_MS`), contra o que o REQUEST pedia |

## Fechado na feature update-notify (sessão 2026-09-20)

| # | Item | Resultado |
|---|---|---|
| A8 | **Formato exato da linha de aviso quando `updateAvailable:true` não tinha smoke E2E via `cli.cjs`** | Resolvido sem precisar expor `depsOverride` no CLI: `test/update-check.test.cjs` camada F ganhou F3a-d, que pré-popula `<fakeHome>/.token-guard/update-check.json` com cache fresco (não-stale) via redirecionamento de `HOME`/`USERPROFILE` (mesmo padrão de `test/install.test.cjs`), forçando `checkForUpdate` a usar o cache sem bater rede — determinístico, sem flakiness. Achado pela rodada tester do gate final (2026-09-20), fixado e revalidado |

## Fechado por F7 daemon-único (sessão 2026-09-19)

| # | Item | Resultado |
|---|---|---|
| A6 | **`TOKEN_GUARD_SID` nunca era setado por caminho de produção** — `defaultEndpoint()` no Windows caía em `process.pid` por processo, daemon autostart e hook-client nunca convergiam no mesmo named pipe | `install.cjs`/`installAutostartWindows()`: `setx TOKEN_GUARD_SID <username-sanitizado>` gravado em `HKCU\Environment` junto do registro da Task Scheduler; vale a partir do próximo logon/sessão do Windows. Testado via `--dry-run` em `test/install.test.cjs` (schtasks/setx reais nunca invocados em teste automatizado) |

## Fechado na release 2.2.0 (rodada 2 — "fechar tudo antes de lançar")

| # | Item | Resultado |
|---|---|---|
| F14 | **A1 Replay de transcripts reais** | `bench/replay-transcripts.cjs`: 79 transcripts / 65 sessões reais / 8.197 chamadas → 28 denies legítimos, ~437k tok líquidos. E o replay CUMPRIU seu propósito: expôs a classe de FP noisePath-fora-da-raiz (69→0) e git ls-files escopado — ambos corrigidos failing-first |
| F15 | **A2 Claude Code substituição real** | v2.1.121 estendeu `updatedToolOutput` para todas as tools; post-hook agora emite o stub como substituição (versões antigas: orientação) |
| F16 | **A3 Cursor broadScan** | Cursor passou a expor `preToolUse` genérico com matcher por ferramenta; adapter traduz o evento e o instalador registra — todas as 4 regras disparam no Cursor recente; matriz IDES.md atualizada |
| F17 | **A4 Sobrescrita de hooks Copilot** | corrigido upstream no CLI v1.0.11–12 (extensões fazem merge); `userPromptSubmitted.additionalContext` oficial desde v1.0.65 — monitoramento encerrado com versões mínimas documentadas |

## Fechado na release 2.2.0 (rodada 1)

| # | Item | Resultado |
|---|---|---|
| F1 | Contagens hardcoded em docs/help | tabelas viraram qualitativas; cada suíte imprime a própria contagem |
| F2 | writeJson não atômico | temp + rename indivisível |
| F3 | Matcher drift alvo `repo` | atualizado automaticamente no upgrade (`copilot` é in-process, sem matcher — N/A) |
| F4 | Plugin path re-carregava config a cada evento | memoização TTL 2s em `CFG.load` (env na chave) |
| F5 | Gatilhos por evidência sem injeção automática | post-hook acumula touched (cap 50) → prompt-hook injeta sempre+codigo/teste/docs; idem plugin Copilot via invocation.sessionId |
| F6 | Injeção do contrato só no Claude Code | `onUserPromptSubmitted` no adapter Copilot (mesmo estado compartilhado); MCP/Cursor seguem manuais por limitação dos harnesses |
| F7 | bigResult em falhas (Copilot) | avaliado: falha de ferramenta não adiciona custo proporcional; orientação seria ruído — fechado sem código |
| F8 | mcp-cost `--extra-files` | flag implementada (Zed/JetBrains/frotas próprias entram no inventário) |
| F9 | advice corta em 8 sem "+N mais"; divisão sem guard | ambos corrigidos |
| F10 | Teste EPIPE ausente | test/epipe.test.cjs: stdout destruído com filho vivo → exit 0, zero stack |
| F11 | CI sem Node 16 (engines >=16) | matriz 16/18/20/22 |
| F12 | Cláusulas README (lockfile dev-only, SDK provido pelo host) | bloco técnico final |
| F13 | debug.log na raiz; 'sem-sessao' global misturando repos | removido; identidade derivada da raiz |

## Histórico

- Itens F1–F13 originados do gate adversarial v2.1.0 → 2.2.0 (reviewer+tester
  independentes, achados confirmados por execução, fixes failing-first).
