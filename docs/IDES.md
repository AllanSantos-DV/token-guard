# Cobertura real por IDE

Este documento é deliberadamente honesto sobre onde o token-guard **bloqueia** e onde ele
apenas **orienta**. A diferença importa: prometer enforcement onde o harness não permite
seria vender fumaça.

## Por que a cobertura varia

O token-guard só consegue barrar uma chamada cara se o harness disparar um evento **antes**
de executar a ferramenta e aceitar um veredito de volta. Alguns IDEs expõem isso de forma
completa, outros parcialmente, outros não expõem.

O núcleo (`lib/`) é o mesmo em todos. O que muda é o quanto dele consegue rodar.

## Modo por IDE

Cada linha da matriz abaixo tem um alvo (`claude`, `codex`, `cursor`, `copilot`, `mcp`) que pode ser desligado sozinho em `targets` (ou pela tela,
`token-guard setup`), sem tocar nos outros. Desligar um IDE vale para o bloqueio e para o corte/aviso pós-execução.

## Matriz

| IDE / Harness | Alvo | Mecanismo | Bloqueia? | Regras que disparam |
|---|---|---|---|---|
| GitHub Copilot CLI | `copilot` | Extensão in-process (SDK) | ✅ sim | todas as 4 + bigResult real |
| GitHub Copilot App | `copilot` | Extensão in-process (SDK) | ✅ sim | todas as 4 + bigResult real |
| Copilot CLI (repo) | `repo` | `PreToolUse` via `.github/hooks/hooks.json` | ✅ sim | todas as 4 |
| Claude Code | `claude` | `PreToolUse` de comando (daemon por IPC, local e em silêncio com o daemon fora); `--http-hooks` troca por hook http servido pelo daemon (sem processo por chamada) | ✅ sim | todas as 4 |
| Claude Code (scout) | `claude` | `SubagentStart` de comando (matcher `^scout$`) injeta o bloco `subagente`; `~/.claude/agents/scout.agent.md` | ❌ só injeta | contrato de saída do scout |
| Claude Code (saída) | `claude` | `PostToolUse` de comando (http com `--http-hooks`) · `updatedToolOutput` (v2.1.121+) | ✅ substitui | bigResult real |
| Codex CLI | `codex` | `PreToolUse` **`mcp_tool`** → servidor MCP do token-guard (sem processo por chamada) | ✅ sim, depois de aprovado em `/hooks` | shellDump (o agente lê arquivos pelo shell) |
| Cursor (IDE) | `cursor` | `preToolUse` genérico (recente) + os 3 nomeados | ✅ sim | **todas as 4** |
| Cursor CLI (`cursor-agent`) | `cursor` | subset dos eventos | ⚠️ mínimo | shellDump (+ o que o CLI entregar) |
| VS Code Copilot Chat | `mcp` | MCP server | ❌ não | orientação via `token_guard_check` |
| Windsurf | `mcp` | MCP server | ❌ não | orientação via `token_guard_check` |
| Zed | `mcp` | MCP server | ❌ não | orientação via `token_guard_check` |
| JetBrains (AI Assistant / Junie) | `mcp` | MCP server | ❌ não | orientação via `token_guard_check` |
| Claude Desktop | `mcp` | MCP server | ❌ não | orientação via `token_guard_check` |

### As quatro regras

| Regra | O que barra |
|---|---|
| `broadScan` | varredura sem escopo (`glob **/*`, grep sem filtro nem teto) |
| `blindRead` | leitura de arquivo grande sem faixa de linhas |
| `noisePath` | acesso a `node_modules`, `target`, `dist`, `.git` e afins |
| `shellDump` | comando de shell que despeja árvore (`ls -R`, `Get-ChildItem -Recurse` sem limite) |

### A quinta regra é pós-execução

`bigResult` não barra a chamada — ela age DEPOIS, quando um resultado legítimo
se revela gigante (>~25k caracteres): trunca com preview, salva a versão
integral em `.token-guard/results/` e devolve a alternativa barata da família.
A força varia por harness:

| Harness | bigResult | Mecanismo |
|---|---|---|
| Copilot CLI/App (plugin) | ✅ substitui de verdade | `onPostToolUse` › `modifiedResult` — o corpo inteiro nunca entra na janela |
| Claude Code | ✅ substitui (v2.1.121+) | `PostToolUse` › `updatedToolOutput`, no hook http e no de comando; versões antigas ignoram o campo e sobra a orientação. O integral fica em `.token-guard/results/` |
| Codex CLI | ❌ | o hook é só `PreToolUse`; `cat`/`Get-Content` de arquivo grande sem faixa é barrado antes de rodar (`blindRead`) |

O dedupe de leitura (`dupRead`, `lib/dupread.cjs`) troca a releitura idêntica
(≥ 2000 caracteres) na mesma janela por um ponteiro para a leitura anterior; no
Claude Code o ponteiro substitui o resultado (`updatedToolOutput`) e no plugin do
Copilot CLI/App ele substitui via `modifiedResult`; o plugin zera o mapa de leituras
no início da sessão e em compactação, truncamento e rewind.

Fonte externa que motivou a regra: outputs de ferramenta são apontados como o
maior custo escondido de sessões agentivas; a Context Editing API da Anthropic
(`clear_tool_uses`) é a versão server-side da mesma ideia (−84% em eval deles).

### Cursor: cobertura completa nas versões recentes

O Cursor passou a expor `preToolUse` genérico (matcher por tipo de ferramenta:
Shell, Read, Write, Grep, Task, MCP:…). O adapter traduz o evento e o instalador
o registra junto dos três nomeados — **todas as 4 regras disparam** nas versões
recentes do IDE. Versões antigas sem `preToolUse` continuam cobertas pelos
eventos nomeados (blindRead, noisePath, shellDump).

O evento de shell do Cursor não tem corte pós-execução; por isso `blindRead` também recusa
`cat`, `type`, `Get-Content` ou `sed -n p` de arquivo grande sem faixa nem teto, como no Codex.

No `cursor-agent` (CLI), a entrega continua reduzida (só shell) — limitação do
harness, não deste adapter.

### Claude Code: hook http, sem processo por chamada (opt-in)

No hook de comando, que é o padrão, o Claude Code abre um processo Node a cada chamada — numa
máquina com antivírus que inspeciona cada processo novo, é isso, não a decisão,
que custa. Com `init --target claude --http-hooks` os três eventos são registrados como
hook `type: "http"`: o Claude Code faz POST do mesmo JSON para o daemon em
`127.0.0.1` (porta registrada em `~/.token-guard/daemon-http.json`; token no header `X-Token-Guard`) e lê a
resposta no mesmo formato. Um hook `SessionStart` de comando — um processo por
**sessão** — deixa o daemon de pé antes da primeira ferramenta.

Limites honestos: hook http (`--http-hooks`) com o daemon fora do ar falha **aberto** (a ferramenta
passa sem guard) e o Claude Code mostra o erro de conexão recusada; por isso, com HTTP ligado,
o daemon não se encerra por ociosidade. O hook de comando, que é o padrão, não guarda porta e cala.
Se a política da máquina restringir `allowedHttpHookUrls`, inclua a URL do
token-guard ou instale sem `--http-hooks`.

### Codex: hook `mcp_tool`

O Codex não tem hook http, mas tem `type: "mcp_tool"`: o hook chama uma ferramenta
num servidor MCP **já conectado** à sessão e lê a resposta no contrato do hook de
comando. O `init --target codex` registra em `~/.codex/config.toml` o servidor MCP que o
próprio daemon serve por http (`url`, com o token do dono em `http_headers`: nenhum processo
por conversa) e o hook `PreToolUse` (matcher `Bash`) em `~/.codex/hooks.json`,
chamando `token_guard_hook` — a mesma `decide()` de todos os alvos.

- **Hook novo do Codex fica desativado até ser aprovado** em `/hooks` (revisão de
  segurança do próprio Codex). O instalador não aprova por você.
- O agente do Codex lê arquivos pelo shell (`cat`, `rg`, `sed`). Como o hook é só
  `PreToolUse` e nada corta a saída depois, `shellDump` cuida das varreduras e `blindRead`
  também julga o shell: `cat`, `type`, `Get-Content` ou `sed -n p` de um arquivo grande, sem faixa
  nem teto, é recusado com a reescrita (`grep -n`, `sed -n 'A,Bp'`, `head -n`, `-TotalCount`).
  Formas já limitadas (`| head`, `head -n`, `sed -n '1,40p'`, `-TotalCount`, `-Tail`) passam.
  Vale o mesmo `rules.blindRead` e o modo por alvo (`targets.codex`) da configuração.

### Por que o MCP não bloqueia

MCP é um protocolo de **oferta de ferramentas**, não de interceptação. O agente chama o
que quiser, quando quiser. O que o `token-guard` faz via MCP:

1. expõe `token_guard_check` — o agente consulta antes de fazer uma chamada cara e recebe
   a alternativa barata pronta;
2. expõe `token_audit` — o agente mede o repositório antes de explorá-lo;
3. expõe `token_guard_status` — config ativa, regras e o que foi barrado;
4. instala a skill `token-economy`, que ensina o procedimento.

A quarta ferramenta, `token_guard_hook`, é de uso interno do hook do Codex.

É economia por orientação. Funciona bem com modelos que seguem instrução, mas não é
garantia. **Onde houver hook nativo, use o hook.**

## Combinando alvos

Os alvos coexistem sem conflito — a decisão é a mesma função em `lib/decide.cjs`. Se você
usa Copilot e Cursor na mesma máquina:

```bash
npx @allansantos-dev/token-guard init --target copilot,cursor
```

Se um repositório tem `.github/hooks/hooks.json` (alvo `repo`) e a máquina tem a extensão
(alvo `copilot`), o veredito é avaliado duas vezes e é idêntico. Não há dupla penalidade
para o usuário, apenas um pouco de trabalho redundante.

## Configuração MCP por IDE

Depois de `npx @allansantos-dev/token-guard init --target mcp`, o snippet fica em `~/.token-guard/mcp.json`.
Cole no arquivo correspondente:

| IDE | Arquivo |
|---|---|
| VS Code | `.vscode/mcp.json` (projeto) ou config de usuário |
| Cursor | `~/.cursor/mcp.json` |
| Claude Desktop | `claude_desktop_config.json` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` |
| Zed | `settings.json` › `context_servers` |
| JetBrains | Settings › Tools › AI Assistant › MCP |

O formato do snippet:

```json
{
  "mcpServers": {
    "token-guard": {
      "command": "node",
      "args": ["<caminho>/.token-guard/runtime/adapters/mcp-server.cjs"]
    }
  }
}
```

Alguns IDEs usam `servers` em vez de `mcpServers`, ou pedem `type: "stdio"`. Ajuste a
chave externa; `command` e `args` são iguais em todos.

### Quanto os seus servidores MCP já custam

Cada servidor declarado nesses arquivos tem um schema por ferramenta. Onde o harness o
carrega por inteiro, ele entra no preâmbulo de toda sessão, independentemente de uso; o
Claude Code adia essas definições por padrão (só nomes e instruções do servidor entram até
a ferramenta ser usada — `ENABLE_TOOL_SEARCH=false` volta ao carregamento integral). Para
ver o tamanho do schema:

```bash
npx @allansantos-dev/token-guard mcp-cost --list   # inventário — nada é executado
npx @allansantos-dev/token-guard mcp-cost          # medição real, por handshake
```

Os arquivos varridos pelo medidor são os declarados em: `~/.claude.json`,
`~/.claude/settings.json`, `~/.cursor/mcp.json`, `~/.codeium/windsurf/mcp_config.json`,
`claude_desktop_config.json` (Windows e macOS), `~/.token-guard/mcp.json`, o `settings.json`
do Zed (`context_servers`; `~/.config/zed/` no macOS e Linux, `%APPDATA%\Zed\` no Windows),
mais `.vscode/mcp.json` e `.cursor/mcp.json` do projeto atual. O settings do Zed é JSONC
(comentários e vírgula final valem); um servidor com `enabled: false` não é listado, e um
arquivo ilegível aparece como aviso em vez de derrubar o inventário. O `.zed/settings.json`
do projeto e uma pasta de configuração redefinida por `XDG_CONFIG_HOME` ou `%APPDATA%` ficam
de fora. JetBrains **não** é varrido — declare-o via `extraFiles` se usar a API. Um servidor
declarado em duas IDEs conta uma vez.

## Adicionando um IDE novo

Veja [CONTRIBUTING.md](../CONTRIBUTING.md) › *Adicionando suporte a um novo IDE*. A regra
é sempre a mesma: o adapter traduz envelope, o núcleo decide.
