# token-guard

[![ci](https://github.com/AllanSantos-DV/token-guard/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/AllanSantos-DV/token-guard/actions/workflows/ci.yml)
[![release](https://img.shields.io/github/v/release/AllanSantos-DV/token-guard)](https://github.com/AllanSantos-DV/token-guard/releases)
[![npm](https://img.shields.io/npm/v/%40allansantos-dev/token-guard?label=npm&color=C2402A)](https://www.npmjs.com/package/@allansantos-dev/token-guard)
[![site](https://img.shields.io/badge/site-allansantos-dv.github.io%2Ftoken--guard-1E7F4F)](https://allansantos-dv.github.io/token-guard/)

**[Site &raquo;](https://allansantos-dv.github.io/token-guard/)** &middot; com medidor interativo de janela de contexto, n&uacute;meros medidos e matriz de cobertura.

**Economia de contexto para agentes de IA — agnóstico de IDE, como configuração versionada, não como produto.**

Um kit portátil que qualquer pessoa instala em qualquer repositório, em qualquer IDE.
Sem plugin proprietário, sem marketplace, sem servidor remoto, sem licença, sem dependência npm.
Só Node stdlib e arquivos de texto que entram no seu git.

Funciona em **Copilot CLI/App, Claude Code, Codex CLI, Cursor** e — via MCP — em qualquer
IDE que fale o protocolo (VS Code, Windsurf, Zed, JetBrains).
Como uma chamada de ferramenta atravessa o kit, de ponta a ponta: [docs/COMO-FUNCIONA.md](docs/COMO-FUNCIONA.md).
A cobertura varia por harness e está documentada sem maquiagem em [docs/IDES.md](docs/IDES.md).

---

## O problema, em um número

Rode isto num repositório grande de verdade:

```bash
node token-audit.cjs /caminho/do/repo
```

Você vai descobrir, entre outras coisas, quanto custa **só a lista de nomes dos arquivos** —
antes de o agente ler uma única linha de código. Em monorepos, essa listagem sozinha
costuma valer dezenas de janelas de contexto.

A janela é fixa. O repositório não. Portanto **a seleção do que entra é a arquitetura** —
e é exatamente ela que este kit governa.

---

## O que vem na caixa

### Núcleo — não conhece nenhum IDE

| Peça | O que faz |
|---|---|
| `lib/decide.cjs` | A decisão, compartilhada por **todos** os adapters — para que nunca divirjam. |
| `lib/payload.cjs` | Leitor de payload agnóstico: normaliza o envelope de 4+ runtimes. |
| `lib/rules.cjs` | As quatro regras: `broadScan`, `blindRead`, `noisePath`, `shellDump`. |
| `lib/config.cjs` | Config subindo a árvore, com fallback global (4 homes) e escape hatch por env. |
| `lib/audit.cjs` | A medição de custo de contexto. |
| `lib/mcp-cost.cjs` | A medição do preâmbulo MCP: o tamanho do schema dos servidores declarados (o Claude Code adia esse custo por padrão) — com recomendações acionáveis por servidor e ferramenta. |
| `lib/contract.cjs` | O contrato de saída: regras por gatilho de evidência, injetadas 1×/sessão via UserPromptSubmit ([docs](docs/CONTRACT.md)). |
| `lib/postresult.cjs` | A regra `bigResult`: resultado de ferramenta gigante vira stub + versão integral em disco + alternativa barata. |
| `lib/config-edit.cjs`, `lib/events.cjs`, `lib/catalog.cjs` | A tela de setup: escrita validada da config, registro do que foi barrado e poupado, e as regras em linguagem de gente. |
| `lib/dupread.cjs` | Dedupe de leitura: a releitura idêntica (≥ 2000 caracteres) na mesma janela vira um ponteiro para a leitura anterior; no Claude Code substitui o resultado. |
| `lib/claude-hooks.cjs` | O envelope do Claude Code, comum ao hook http e ao de comando — os dois caminhos montam a mesma resposta. |
| `lib/ipc-frame.cjs` | Framing por prefixo de tamanho — o transporte que liga hook e daemon. |
| `lib/daemon-client.cjs` | O cliente fino dos hooks: fala com o daemon, sobe um se não houver, desarma após 3 falhas e cai no caminho efêmero (o pós-execução entregue ao daemon não é reenviado). |
| `lib/daemon-lifecycle.cjs` | Lock de singleton e handshake de versão, com todo primitivo de SO injetável. |
| `lib/update-check.cjs` | O aviso de versão nova — a única consulta de rede do projeto ([detalhes](SECURITY.md)). |
| `lib/auto-update.cjs` | Atualização automática: reinstala a versão nova nos mesmos alvos ([detalhes](SECURITY.md)). |

### Adapters — só tradução de envelope, zero regra de negócio

| Adapter | Harness | Bloqueia? |
|---|---|---|
| `adapters/copilot-cli.mjs` | Copilot CLI / Copilot App (in-process, sub-milissegundo) | ✅ |
| `adapters/hook-cmd.cjs` | Copilot CLI (`hooks.json`, alvo `repo`) e Claude Code (padrão) | ✅ |
| `adapters/daemon-http.cjs` | Claude Code — `PreToolUse`/`PostToolUse`/`UserPromptSubmit` como hook http no daemon, sem processo por chamada (opt-in com `--http-hooks`) | ✅ |
| `adapters/session-start.cjs` | Claude Code — `SessionStart` sobe o daemon antes da primeira ferramenta | — |
| `adapters/subagent-start.cjs` | Claude Code — `SubagentStart` do scout injeta o bloco `subagente` do contrato | ❌ só injeta |
| `adapters/prompt-hook.cjs` | `UserPromptSubmit` (modo comando) — injeta o contrato de saída 1×/sessão | ❌ só injeta |
| `adapters/post-hook.cjs` | `PostToolUse` (modo comando) — `bigResult` e registro de evidência | ❌ substitui o resultado |
| `adapters/daemon-server.cjs` | Nenhum: é o daemon residente que serve a decisão aos hooks por IPC | ✅ via cliente |
| `adapters/cursor-hook.cjs` | Cursor — `preToolUse` genérico (recente) + os 3 eventos nomeados | ✅ todas as 4 |
| `adapters/mcp-server.cjs` | Qualquer IDE com MCP — VS Code, Windsurf, Zed, JetBrains; e o Codex, cujo hook `mcp_tool` chama `token_guard_hook` | ❌ só orienta · ✅ no Codex |

### Ferramentas e procedimento

| Peça | O que faz |
|---|---|
| `token-audit.cjs` | Mede o custo de contexto de qualquer repositório e grava o cache que calibra os guards. |
| `cost.cjs` | Custo por sessão e por modelo a partir dos transcripts do Claude Code (`token-guard cost`), com o contexto devolvido ao modelo por família de ferramenta. |
| `mcp-cost.cjs` | Mede o custo fixo de preâmbulo dos servidores MCP declarados, por handshake real. |
| `agents/scout.agent.md` | Sub-agente de investigação com contexto descartável. No alvo `claude` o instalador o grava em `~/.claude/agents/`: somente leitura (`disallowedTools`), até 30 turnos e `effort: medium`. O alvo `repo` o grava em `.github/agents/` sem esses campos, que só o Claude Code entende. Um scout seu, de outro conteúdo, é preservado; um scout nosso editado é substituído a cada instalação (edite uma cópia com outro nome). |
| `skills/token-economy/SKILL.md` | O procedimento, em divulgação progressiva. |
| `cli.cjs` | `init`, `uninstall`, `audit`, `status`, `mcp`, `mcp-cost`, `contract`, `test` — a porta de entrada do `npx`. |
| `install.cjs` | Instala em 6 alvos, com **merge** seguro de todo arquivo de config. |
| `selftest.cjs` + `test/` | as suítes, em Node puro — descritas em [Testes](#testes). |

---

## Instalação

```bash
# 1. veja o tamanho do problema antes de instalar qualquer coisa
npx @allansantos-dev/token-guard audit

# 2. instale onde você trabalha, começando sem atrito
npx @allansantos-dev/token-guard init --target all

# 3. confirme que responde neste ambiente
npx @allansantos-dev/token-guard test
```

Alvos disponíveis:

```bash
npx @allansantos-dev/token-guard init --target copilot   # Copilot CLI / App    (bloqueia)
npx @allansantos-dev/token-guard init --target claude    # Claude Code          (bloqueia)
npx @allansantos-dev/token-guard init --target codex     # Codex CLI            (bloqueia, após /hooks)
npx @allansantos-dev/token-guard init --target cursor    # Cursor (recente)      (bloqueia)
npx @allansantos-dev/token-guard init --target mcp       # VS Code, Windsurf…   (só orienta)
npx @allansantos-dev/token-guard init --target repo      # .github/ do repo     (viaja no git)
npx @allansantos-dev/token-guard init --target all       # tudo que é de máquina
```

Depois:

```bash
npx @allansantos-dev/token-guard audit     # veja o tamanho do problema neste repo
npx @allansantos-dev/token-guard test      # o núcleo, contra o hook real
npx @allansantos-dev/token-guard status    # configuração ativa, bloqueios e tokens poupados, também neste repositório, e os alvos instalados (--json para script)
npx @allansantos-dev/token-guard uninstall --dry-run   # lista o que o init gravou e seria removido; sem --dry-run remove
```

Reinicie a sessão do agente para carregar o hook.

**Trabalha em repositório do cliente?** Use só alvos de máquina (`copilot`, `claude`,
`codex`, `cursor`, `mcp`): nada é escrito dentro do repositório, tudo vai para o seu perfil.

O instalador **nunca sobrescreve** um `hooks.json`, um `settings.json`, um
`token-guard.config.json`, um agente ou uma skill que já existam — ele preserva e faz
merge. Rodar de novo é idempotente. Exceção honesta: um registro de hook apontando
para script que **não existe mais** (layout de versão antiga) é reparado, não
mascarado — deixar no lugar seria guard desligado em silêncio.

Detalhes em [docs/INSTALL.md](docs/INSTALL.md).

### O que fica no repositório (alvo `repo`)

```
.github/
  hooks/hooks.json                    ← merge: suas entradas + token-guard
  token-guard/
    token-guard.cjs                   ← o hook (shim → adapters/hook-cmd.cjs)
    token-audit.cjs                   ← o medidor
    selftest.cjs                      ← a bateria de testes
    cli.cjs                           ← audit/status/mcp-cost/contract/cost/test
    adapters/                         ← todos os adapters
    lib/                              ← o núcleo inteiro
  agents/scout.agent.md
  skills/token-economy/SKILL.md
token-guard.config.json               ← ajustes deste repositório
.token-guard/                         ← cache e estado de sessão (entra no .gitignore)
```

Tudo isso é versionado. **Quem clonar o repositório herda a economia** — não há
máquina para configurar, nem passo manual de onboarding.

---

## A tela de configurações

`npx @allansantos-dev/token-guard setup` abre, no navegador, uma tela em português para escolher o que o token-guard faz, sem editar JSON:

- **ligar ou desligar o bloqueio** em geral, ou **só em um IDE** (Claude Code, Codex, Cursor, Copilot, MCP);
- **ligar ou desligar cada regra**, com o que ela faz, por que e um exemplo;
- ver **o que já foi barrado e poupado**, ao vivo.

No Windows, um ícone na bandeja mostra o estado (verde protegendo, âmbar em parte, vermelho desligado, cinza daemon fora) e abre a mesma tela com um clique.
A tela e o ícone vêm do próprio daemon, por http local; as escolhas vão para a mesma config que o CLI e os hooks já leem ([desenho](docs/SDD-tela-setup-bandeja.md)).

## A regra de ouro: nunca um deny cego

Todo bloqueio devolve ao agente a **alternativa barata, pronta para reexecutar**.
Um guard que só diz "não" transfere o problema para a pessoa; um guard que ensina
resolve o problema e treina o agente ao mesmo tempo.

Exemplo real de bloqueio:

```
token-guard/broadScan: the pattern "**/*" is unbounded in both breadth and type,
so it returns the path of about 215.112 files. A bare file listing is pure overhead:
it answers "what exists", never "where is the thing I need".
DO THIS INSTEAD: bound it on at least one axis — (a) by type: "**/*.java";
(b) by directory: pass paths=["src/main/java"]; (c) by name: "**/*Service*.java".
To find code by meaning rather than by filename, search content instead of listing paths.
(PT-BR) ...
```

O agente lê isso, corrige e segue. Não há intervenção humana no meio.

---

## As quatro regras

| Regra | Barra | Libera |
|---|---|---|
| **broadScan** | `glob "**/*"` sem escopo; busca em modo conteúdo sem teto nem filtro | `**/*.java`, `src/**`, `paths:["src"]`, `head_limit`, modo `files_with_matches` |
| **blindRead** | Ler arquivo > 50 KB sem faixa de linhas (binário recebe a inspeção pelo formato: `file`, `unzip -l`…; PDF e Office, com o Smart Tool instalado, recebem também a sugestão do `read_document`) | Qualquer leitura com `view_range` / `offset+limit` (PDF: `pages`); arquivos pequenos; imagem raster |
| **noisePath** | Caminhos em `node_modules`, `target`, `dist`, `.git`, `venv`, `.mcp-memory`… | Qualquer caminho na `allowlist`; o `Read` de captura (imagem ou PDF) em pasta de saída (`tmp`, `logs`, `.cache`, `.playwright-mcp`…) |
| **shellDump** | `Get-ChildItem -Recurse`, `ls -R`, `dir /s`, `find .`, `tree`, `grep -r` sem limite | Os mesmos comandos com filtro (`-name`) ou teto (`\| head -50`, `\| Select-Object -First 50`) |

E uma quinta, **pós-execução**: **bigResult**. Resultado legítimo que se revela gigante
(> 25 mil caracteres de texto) vira stub com cabeça e cauda; o integral vai para
`.token-guard/results/` e a dica de como refazer a chamada mais barata vem junto. No
Copilot e no Claude Code (≥ 2.1.121) o stub **substitui** o resultado — o corpo inteiro
nunca entra na janela.

### Por que não barramos toda busca ampla

O custo de uma busca não é a varredura — é a **saída**. Um `grep` em todo o repositório
que devolve três linhas é barato e é frequentemente o movimento certo. Por isso
`files_with_matches` passa sempre, e só o modo conteúdo *sem teto e sem filtro* é barrado.

Repositórios com menos de 400 arquivos ficam livres dos guards de varredura:
abaixo disso o custo é irrelevante e a disciplina só atrapalha.

---

## Configuração

`token-guard.config.json` na raiz do repositório. Tudo é opcional.

```json
{
  "mode": "block",
  "rules": { "noisePath": true, "blindRead": true, "broadScan": true, "shellDump": true },
  "limits": { "readBytesWithoutRange": 51200, "minRepoFilesForScanGuard": 400 },
  "noiseDirsExtra": ["generated", "protos-out"],
  "allowlist": ["node_modules/@minha-lib/types"]
}
```

- `mode`: `block` (nega e ensina a reescrita; o padrão) · `off`. O antigo `warn` pedia confirmação ao usuário, que sempre confirma; foi aposentado e vale `block`.
- `noiseDirsExtra` / `sourceExtExtra` **somam** aos defaults.
  Use `noiseDirs` / `sourceExt` (sem `Extra`) só para substituir a lista inteira.
- `allowlist`: substrings de caminho liberadas nas regras que julgam CAMINHO
  (`noisePath` e `blindRead`). Ela não afeta `broadScan` nem `shellDump`, que julgam
  escopo/teto da busca e não um arquivo alvo — um `grep -r` sem filtro continua barrado
  mesmo que o diretório esteja na allowlist. Para desligar essas duas use `rules`.

### Escape hatches

| Situação | Como sair |
|---|---|
| Emergência pontual | `TOKEN_GUARD=off` no ambiente |
| Uma regra não serve a este repo | `"rules": { "shellDump": false }` |
| Um caminho específico é legítimo (`noisePath`/`blindRead`) | `"allowlist": ["..."]` |
| Não quero aviso de nova versão | `TOKEN_GUARD_UPDATE_CHECK=off` no ambiente (desliga também o auto-update) |
| Não quero atualização automática | `TOKEN_GUARD_AUTO_UPDATE=off` no ambiente |

Um guard sem saída de emergência vira dívida. Estas cinco existem de propósito.

Sem abrir o arquivo, a mesma config do usuário se ajusta pelo terminal:

```bash
token-guard rule shellDump off                       # liga ou desliga uma regra
token-guard allow node_modules/@minha-lib/types      # libera um caminho (noisePath/blindRead)
```

Quando o mesmo arquivo é barrado 3 vezes entre os bloqueios recentes, o `token-guard status` imprime o `allow` pronto.

### Orçamento de tokens no CI

`audit --max-tokens N` sai 1 quando o repositório, sem build e dependências, passa de N tokens. No GitHub Actions:

```yaml
- run: npx -y @allansantos-dev/token-guard audit --no-cache --max-tokens 200000
```

Como gancho local, em `.git/hooks/pre-commit`:

```sh
#!/bin/sh
npx -y @allansantos-dev/token-guard audit --no-cache --max-tokens 200000 >/dev/null
```

Para anexar o relatório a um pull request, gere-o com `audit --md > auditoria.md`.

### Aviso de nova versão

`token-guard status` e `token-guard --version` checam, sob demanda, se há uma versão mais nova publicada no npm; o SessionStart do Claude
Code também checa, num processo destacado (ver [Atualização automática](#atualização-automática)).
Consulta o registry no máximo 1x por dia (cache em
`~/.token-guard/update-check.json`); sem rede, não trava nem avisa — fica em
silêncio. Desligue com `TOKEN_GUARD_UPDATE_CHECK=off`.

### Atualização automática

Desde a 2.8.0, o `init` registra os alvos de máquina instalados
(`~/.token-guard/install-state.json`). A cada início de sessão do Claude Code, um
processo oculto e destacado (a sessão não espera) usa a mesma checagem acima e, havendo
versão nova, roda `npx @allansantos-dev/token-guard@<nova> init --target <os mesmos>`:
runtime, hooks e MCP saem atualizados juntos. A comparação parte da cópia mais antiga entre
as dos alvos instalados (não só da que roda o processo), então nenhum alvo fica para trás. O resultado aparece na tela no início da
sessão seguinte — sucesso ou falha, com o log em `~/.token-guard/auto-update.log` e o
comando para rodar à mão. Quem não usa o Claude Code também se atualiza: o servidor MCP dos clientes,
o hook do Codex (atendido pelo daemon), o hook do Cursor e a extensão do Copilot disparam o mesmo processo no
máximo 1× por dia, e o aviso chega pelo `token_guard_status`, pelo aviso do hook no Codex e pelo log da sessão
no Copilot. Falha não é repetida na mesma versão antes de 24 h. Depois de uma atualização bem-sucedida, o
token-guard apaga do cache do npm (`_npx/` e os tarballs em `_cacache/`) o que sobrou das versões antigas dele.
`TOKEN_GUARD_AUTO_UPDATE=off` desliga a instalação (a checagem segue, para o aviso);
`TOKEN_GUARD_UPDATE_CHECK=off` desliga as duas.

Desde a 2.8.1, todo início de sessão também mostra na tela (`systemMessage`) quando há versão
nova no npm — pelo cache da checagem, sem rede no hook. Com o auto-update desligado, o processo
oculto segue renovando o cache e o aviso manda atualizar à mão. Só `TOKEN_GUARD_UPDATE_CHECK=off`
cala os dois.

---

## O outro custo: o preâmbulo MCP

A auditoria mede o que o agente **lê durante** a sessão. Ela não vê o que já estava
carregado **antes da primeira pergunta**: o schema de cada ferramenta de cada servidor MCP
declarado. Quando o harness carrega esses schemas por inteiro, o custo é fixo, silencioso e
pago em toda sessão, use você a ferramenta ou não.

> **No Claude Code o custo padrão é menor.** As definições das ferramentas MCP são
> adiadas por padrão: só os nomes e as instruções do servidor entram no contexto até
> o Claude usar uma ferramenta ([custos](https://code.claude.com/docs/en/costs),
> [tool search](https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search), lidos
> em 2026-10-23). O schema inteiro volta à janela com `ENABLE_TOOL_SEARCH=false`, em
> modelos anteriores ao Opus 4 e ao Sonnet 4 e em implantações Microsoft Foundry no
> Azure. O número do `mcp-cost` é o tamanho do schema: o que se paga nesses casos, e o
> que pesa quando a ferramenta é de fato usada.

```bash
npx @allansantos-dev/token-guard mcp-cost --list      # só inventaria: nada é executado
npx @allansantos-dev/token-guard mcp-cost             # mede de verdade, por handshake
```

Não há como estimar isso de fora: o tamanho do schema só existe depois que o servidor
responde `tools/list`. Então o medidor faz o handshake real do protocolo —
`initialize` → `notifications/initialized` → `tools/list` — sobre stdio, e conta os
caracteres do que voltou. **Isso significa que os servidores declarados são executados.**
Use `--list` quando quiser apenas o inventário.

Uma medição real, nesta máquina:

```
7 declarados · 4 sondados · 3 sem resposta

GitHub          26 ferram.   3.957 tok
Playwright      33 ferram.   3.454 tok
firebase-mcp    12 ferram.   1.883 tok
token-guard      3 ferram.     400 tok

74 ferramentas em 4 servidores ≈ 9.695 tokens de schema = 0,048 janela(s)
```

O próprio token-guard declara hoje 4 ferramentas (`token_guard_hook` entrou na 2.6.0,
para o Codex): **≈ 495 tokens**, medidos por handshake na 2.6.2.

Servidores que não respondem aparecem numa seção própria, com o motivo — eles continuam
custando janela, só não sabemos quanto. Transporte HTTP não é sondável por stdio e é
declarado como tal, em vez de ser contado como zero.

| Flag | Efeito |
|---|---|
| `--list` | Inventaria sem executar nada. |
| `--server NOME` | Mede um servidor só. |
| `--timeout MS` | Teto por handshake (padrão 15000). |
| `--json` | Dados crus. |

O medidor **só mede**. Não instala, não desinstala, não desliga servidor nenhum — a decisão
de cortar uma ferramenta é sua, e depende de quanto você a usa.

---

## A economia, medida (e a limitação dela)

A promessa central tem número próprio — e premissas declaradas:

```bash
node bench/savings.cjs        # simulação da economia líquida por sessão
node test/savings.test.cjs    # a promessa travada: se virar 0, a suíte falha
```

No repositório de referência (~215 mil arquivos), com truncamento real de
tool result (~25 k tokens) e o custo dos próprios denies contado na conta,
a simulação de sessões mostra **economia líquida de ~85–205 k tokens por sessão**
(0,4–1 janela de contexto), conforme o agente aprenda rápido ou repita o erro.
O overhead das mensagens de deny é ruído (<2% do evitado). Em repos pequenos o
kit não atrapalha por design. O ponto de equilíbrio é alto: os guards só deixam
de valer se **~94% dos bloqueios forem falsos positivos**.

Limitação honesta: é simulação paramétrica ancorada em tamanhos medidos, com
sequência sintética de chamadas. Os números que sustentam as premissas são medidos
por este mesmo kit: `token-audit` (tamanho do repo), `mcp-cost` (preâmbulo) e o
bench acima.

O contraponto com dado real é o **replay**: `npm run replay` roda o `decide()` atual
sobre cada chamada de ferramenta registrada nos transcripts do Claude Code da máquina.
Na do autor, em 2026-10-10: **371 sessões, 75.445 chamadas, 190 seriam barradas hoje**
(blindRead 161 · broadScan 15 · shellDump 9 · noisePath 5) e **~2,7 M tokens líquidos
evitados** nessas sessões. A auditoria manual da 2.6.0 (176 sessões) conferiu os
bloqueios um a um, corrigiu os falsos positivos achados e terminou com os mesmos 190,
todos legítimos. A média por sessão (~7 k) fica bem abaixo da simulação: a
maioria das sessões é em repositório pequeno, ou já rodou com o guard ligado. O
transcript não guarda o resultado das ferramentas, então `bigResult` fica fora dessa conta.

---

## Escopo, ciclo de vida e custo

**Não existe escopo "por sessão".** O alcance é por máquina ou por repositório — nunca
por conversa. Há dois modos de execução, e a diferença entre eles é de política:

| | **Máquina** (`--target copilot\|claude\|codex\|cursor\|mcp`) | **Repositório** (`--target repo`) |
|---|---|---|
| Onde | `~/.copilot/`, `~/.claude/`, `~/.codex/`, `~/.cursor/`, `~/.token-guard/` | `.github/` do repo |
| Alcance | Todos os repos **desta máquina** | Só este repo, **mas viaja no git** |
| Quem herda | só você | **quem clonar** |
| Execução | in-process (Copilot) · comando (Claude Code e Cursor; no Claude Code, hook http no daemon com `--http-hooks`) · `mcp_tool` no servidor MCP (Codex) | comando por chamada |
| Custo por chamada | **sub-milissegundo** in-process · no modo comando, ~1–4 ms de decisão mais o spawn do hook · **~1–2 ms** no hook http do Claude Code | spawn do hook por chamada |
| Extras | expõe `token_audit` e `token_guard_status` ao agente | — |
| Repositório do cliente | ✅ nada é commitado | ❌ exige commit |

O que **é** residente é o daemon de decisão (`adapters/daemon-server.cjs`): um processo
por usuário, em named pipe/socket local, servindo o mesmo `decide()` já quente para os
três hooks — sem ele, cada evento de ferramenta paga o cold start do Node inteiro. Ele
não guarda estado de conversa: só um cache de veredito chaveado por raiz mais o hash das
regras e de todas as configs em efeito, invalidado quando qualquer uma delas muda no
disco. Nasce no `SessionStart` (ou sob demanda, no primeiro hook; no logon só com `init --autostart`), autoencerra após 10 min
ociosos (exceto com o hook http ligado), e se estiver inacessível o hook decide localmente — fail-open, como o resto.
Endpoint, ACL e ciclo de vida: [SECURITY.md](SECURITY.md).

Os modos podem coexistir: todos importam a mesma decisão de `lib/decide.cjs`, então
o veredito é idêntico — apenas avaliado duas vezes. Para o dia a dia, escolha um.

### Custo de latência (meça na sua máquina)

Um kit de eficiência precisa declarar o próprio custo. O README não publica
constantes: publique a SUA medição.

```bash
node bench/latency.cjs        # plugin · hook · piso do Node · hook a frio
node bench/daemon-bench.cjs   # decisão servida pelo daemon: isolada, em rajada, RSS
```

Na máquina do autor (Windows corporativo, Node v25.8.1, antivírus ativo), medianas
de 25 chamadas — **faixa observada em duas janelas de medição do mesmo dia**, não
constante:

| caminho | mediana |
|---|---|
| plugin (in-process) | **0,22–0,60 ms** |
| hook de comando, com o daemon de pé | **479–589 ms** |
| piso do Node (`node -e "0"`, sem guard nenhum) | **370–452 ms** |
| hook de comando a frio — a 1ª chamada da sessão sobe o daemon | **1 173–1 444 ms** |
| decisão servida pelo daemon, medida por IPC | **0,9–3,9 ms** · rajada de 60 clientes: mediana 25–117 ms, p95 41–259 ms (18 execuções) |

Quatro leituras honestas desses números:

- **Uma medição só não descreve esta máquina.** Os mesmos dois comandos, 40 minutos
  depois e sem uma linha de código mudada: hook 589 → 479 ms, piso do Node 370 → 452 ms,
  rajada de 60 clientes 27 → 117 ms de mediana. O estado da máquina entre execuções mexe
  nos números mais do que qualquer mudança de código já mexeu. É por isso que o
  `daemon-bench` mede três rodadas contra daemons recém-nascidos e reporta a dispersão
  rodada por rodada, e que esta tabela publica faixa em vez de constante.
- **O custo do modo comando é o cold start do Node, não o guard.** O que o guard
  acrescenta sobre o piso — carregar os módulos e ir e voltar ao daemon — ficou entre
  **27 e 219 ms** nas duas janelas, ou seja, dentro da própria variação da máquina: no
  modo comando o custo atribuível ao guard não é separável do custo de nascer um Node.
  O piso é runtime mais inspeção do antivírus a cada `CreateProcessW`.
- **O daemon não remove esse custo, e não é isso que ele faz.** Ele tira a *decisão* do
  caminho quente (~1–4 ms servidos, em vez de reler config e rehashar regras a cada
  evento) e troca N processos por um residente de ~63 MB. O `spawn` do cliente continua
  sendo pago pelo harness a cada evento — e não existe modo "hook sem daemon" para
  comparar, porque o próprio hook sobe o daemon se o endpoint não responder. Ganho
  end-to-end exige um cliente que não seja um processo Node novo — e desde a 2.6.0 o
  Claude Code tem um: o **hook http** (abaixo).
- **A primeira chamada da sessão era a cara** (1,2–1,4 s aqui): ela esperava o daemon
  subir. Desde a 2.6.0 o hook `SessionStart` sobe o daemon antes da primeira ferramenta.

**Hook http do Claude Code (2.6.0, opt-in com `--http-hooks`).** Com ele, o Claude Code faz POST
do evento para o daemon já de pé — nenhum processo nasce por chamada. Medido em outra
máquina (Windows, Node v24.14.1, sem o antivírus corporativo), mediana de 25, o mesmo
`deny`: **hook http 1,4 ms** (p95 2,2) contra **hook de comando 108,8 ms** (p95 110,6).
Na máquina corporativa da tabela acima, onde o piso de nascer um Node é 370–452 ms, a
diferença tende a ser maior — meça na sua. `--http-hooks` liga o hook http, que fica sem guard em silêncio com o daemon fora e mostra erro de conexão recusada na sessão; o padrão é o hook de comando.

Duas defesas, nesta ordem:

1. **Use um caminho sem processo por chamada** quando o alcance de máquina servir:
   plugin no Copilot, hook http no Claude Code (`--http-hooks`), `mcp_tool` no Codex.
2. **No modo repositório**, o `matcher` do `hooks.json` impede o processo de nascer
   para ferramentas que nunca seriam barradas (`edit`, `create`, PR, issue). Supondo
   ~36 chamadas de ferramenta por sessão e ~40% delas nas famílias vigiadas, são ~14
   spawns: **~7–8 s por sessão** nesta máquina. Sem o matcher, os 36 spawns custariam
   ~17–21 s.

---

## Decisões de design

- **Extensão `.cjs` em todos os arquivos**, de propósito: `.js` viraria ESM num repo com
  `"type": "module"` e o hook quebraria. `.cjs` é CommonJS sempre.
- **Payload lido por cascata**, cobrindo quatro runtimes:
  `toolCall.toolName/input` (VS Code Chat) · `tool_name/tool_input` (Claude Code CLI) ·
  `toolName/toolInput` (legado) · `toolName/toolArgs/workingDirectory` (extensão in-process).
- **Nunca faz spawn de `process.execPath`.** Dentro de um harness empacotado esse caminho
  aponta para o binário do harness, não para o Node — por isso a auditoria é uma
  biblioteca (`lib/audit.cjs`) que a extensão chama in-process.
- **`package-lock.json` é artefato de desenvolvimento** (integridade do repositório);
  em runtime o kit não tem dependência nenhuma para instalar. O import do SDK no
  adapter Copilot (`@github/copilot-sdk`) é provido pelo próprio host na hora em
  que a extensão carrega — nunca via npm deste pacote. O campo `"extensions": ["."]`
  do `plugin.json` declara ao Copilot CLI que a extensão se aplica a qualquer
  diretório de trabalho.
- **Ferramentas casadas por família**, não por nome exato:
  `view`/`read_file`/`Read`, `grep`/`grep_search`/`Grep`, `glob`/`file_search`/`Glob`,
  `bash`/`powershell`/`run_in_terminal`. Harness novo costuma cair numa família existente.
- **Falha sempre para o lado seguro.** Regra quebrada, payload inválido, stdin ausente,
  config corrompido: tudo resulta em liberar. Um guard de economia jamais pode
  derrubar a sessão que deveria baratear.

---

## Adoção sugerida

| Quando | O quê | Esforço |
|---|---|---|
| Dia 1 | `token-guard init --target all` + rodar a auditoria | nenhum |
| Semana 1 | Ler as recusas que apareceram, ajustar `allowlist` e `noiseDirsExtra` | baixo |
| Contínuo | Rodar a auditoria a cada release e acompanhar a tendência | baixo |

Comece medindo. Sem o número de antes, não há como provar o de depois.

---

## Testes

```bash
npm test                          # todas as suítes
node selftest.cjs                 # o núcleo, contra o hook real
node test/adapters.test.cjs       # a tradução dos adapters
node test/mcp-cost.test.cjs       # o medidor de preâmbulo MCP
node test/contract.test.cjs       # o contrato de saída
node test/install.test.cjs        # o instalador contra o FS real
node test/savings.test.cjs        # a economia líquida travada
npm run test:hooks                # bigResult + UserPromptSubmit ponta a ponta
node test/daemon-http.test.cjs    # o hook http do Claude Code contra o daemon real
```

As suítes são Node puro, sem framework. Cada uma imprime a própria contagem e sai
com código 1 se qualquer caso falhar. O CI roda todas em Linux e Windows sobre Node 16,
18, 20 e 22 — mais a simulação de instalação (`--dry-run`) e a auditoria do próprio
repositório.

**Núcleo:** os quatro guards nos três formatos de payload (mais o envelope do SDK
in-process), os caminhos que **devem** passar (o mais importante: falso positivo é
pior que falso negativo aqui) e os escape hatches. Inclui as regressões do gate
adversarial: dumps modernos (`rg --files`, `fd`, `gci -r`), falsos positivos de
palavra solta (`tree` num commit), casing de filesystem e resolução de caminho
relativo contra o cwd do payload.

**Adapters:** a tradução de envelope do Cursor e o protocolo JSON-RPC do MCP —
incluindo fail-open sob entrada corrompida, que é onde um guard mal escrito derruba a sessão.

**MCP cost:** o handshake contra servidores stdio sintéticos — servidor que loga texto
puro no stdout, que devolve erro JSON-RPC, que morre no boot, e que responde mas **nunca
encerra** (medido no timeout, não descartado). Mais a descoberta sem executar nada e o
diagnóstico: o motivo relatado tem que ser a causa, não o rodapé de versão do Node.

**Contrato:** parsing por seção, evidência acumulada, estado por sessão no disco,
poda por TTL e id de sessão que não escapa do diretório.

**Instalação:** idempotência real, reparo de registro apontando para script morto,
preservação de agente/skill personalizados e o merge no `config.toml`/`hooks.json` do
Codex sem deslocar hooks já aprovados.

**Daemon:** framing IPC, paridade byte a byte entre o caminho servido e o local (decisão,
contrato e pós-execução), hook http com token, singleton sob corrida, tolerância a
falha (o cliente desarma e decide localmente; o pós-execução, que muda estado, não é reenviado depois de entregue) e handshake de versão contra daemon velho.

---

## Contrato de saída

A economia tem dois lados. Os guards cuidam da **entrada**; o contrato cuida da
**saída**: regras de forma (`contract.default.md`) divididas por gatilho de
evidência — `sempre`, `quando: codigo` quando a sessão tocou código-fonte,
`quando: teste`, `quando: docs` — mais um bloco `subagente` para contexto descartável.

Um `contract.md` na raiz substitui seções inteiras do padrão. Inspecione com:

```bash
npx @allansantos-dev/token-guard contract                          # seções, custo e ordem
npx @allansantos-dev/token-guard contract --touched src/a.ts       # simula a evidência da sessão
npx @allansantos-dev/token-guard contract --subagente              # bloco pronto p/ colar no scout
```

Estado honesto: no Claude Code (`UserPromptSubmit`) e no Copilot (`onUserPromptSubmitted`)
a injeção é automática — a camada "sempre" no primeiro prompt e os gatilhos por
evidência (`codigo`/`teste`/`docs`) no prompt seguinte ao toque, alimentados pelos
arquivos que a sessão tocou (no Claude Code, desde a 2.6.2).
O bloco `subagente` é automático só no Claude Code (`SubagentStart`, no scout); no Copilot,
Cursor, Codex e MCP o consumo é manual (`--subagente` no prompt do scout). Detalhes em [docs/CONTRACT.md](docs/CONTRACT.md).

---

## Documentação

| Documento | Conteúdo |
|---|---|
| [docs/COMO-FUNCIONA.md](docs/COMO-FUNCIONA.md) | O caminho de uma chamada de ferramenta, de ponta a ponta, em cada harness |
| [docs/INSTALL.md](docs/INSTALL.md) | Instalação, desinstalação completa, repositórios de cliente |
| [docs/IDES.md](docs/IDES.md) | Cobertura real por IDE/harness, sem maquiagem |
| [docs/SDD-tela-setup-bandeja.md](docs/SDD-tela-setup-bandeja.md) | A tela de setup e o ícone da bandeja: desenho, segurança e testes |
| [docs/CONFIG.md](docs/CONFIG.md) | Referência de toda chave de config + estado em disco |
| [docs/CONTRACT.md](docs/CONTRACT.md) | O contrato de saída, mecanismo e status |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Guard silencioso, config ignorada, diagnósticos |
| [SECURITY.md](SECURITY.md) | O que executa, o que lê, o que grava — dados e privacidade |
| [CHANGELOG.md](CHANGELOG.md) | O que mudou em cada versão |

---

## Licença

MIT. Use, copie, modifique e distribua à vontade.
