# Evidência para a publicação da 2.20.3 (2026-12-27)

Target-machine profile: general.

## Binários do Windows (bandeja)

`adapters/tray.ps1:57` é uso em execução de binário do sistema (`conhost.exe`, `powershell.exe`). Sonda por `PATH`
(`lib/tray-probe.cjs`), a mesma resolução do `spawn`: com o `PATH` só com o diretório do Node, `spawnSync` dos dois
devolve `ENOENT`.

Exercício isolado (HOME, SID e porta próprios, `PATH` sem o System32): daemon de pé, `status` com a linha
`bandeja: indisponível — falta conhost.exe e powershell.exe`, a mesma frase no `systemMessage` do SessionStart,
evento `tray-off` no `daemon.log` e o hook de comando negando a leitura grande.

`native-lens/harness/jobrun.py:26` não é uso do produto: bancada de medição, fora do pacote npm, que só chama DLLs do
próprio Windows.

## Temporários

| Ponto | O que faz |
|---|---|
| `bench/hook-load.cjs` | só bancada: `mkdtemp` por execução, apagado no fim |
| `lib/daemon-client.cjs` (marca de subida) | `<dados do usuário>/token-guard/tmp/<versão>/spawn-<hash do endpoint>`; a segunda subida reusa o arquivo |
| `lib/daemon-proto.cjs` | só lê o caminho do `TEMP` para recusar cópia temporária; não cria nada |

## Pacote

`npm pack` extraído, 192 arquivos lidos: zero e-mail, zero caminho `C:\Users\<conta>` e zero nome de máquina.
`owner-identity-sweep.mjs` no pacote extraído e no projeto: limpo.

## Espera do "escopo dos hooks"

Não há pendência aberta. A espera vem da retenção registrada em 2026-12-25 pelo orquestrador: o dono está definindo um
desenho único para os hooks de todos os produtos (serviço que sobe com o sistema e hook fino que só pergunta). O que
depende dele é o caso em que o próprio `node` não parte dentro do prazo do hook
([hooks-sob-carga](hooks-sob-carga-antes-e-depois-2026-12-27.md)).

## Revisões independentes

Sobre `main..f47542d`:

| Achado | Destino |
|---|---|
| ícone duplicado com o SID do próprio usuário no ambiente | corrigido |
| `--max-tokens=N` desligava o gate | corrigido |
| daemon que aceita e não responde ao `hello` recebia candidato | corrigido |
| marca vencida disputada por dois processos | corrigido |
| `TOKEN_GUARD_TRAY=hidden` sai após 3 min | recusado: modo só de teste, a expiração é intencional |

Sobre `f47542d..40d8c8a`:

| Achado | Destino |
|---|---|
| sonda da bandeja negaria binários que o `spawn` acharia | recusado: com `PATH` sem o System32 o `spawn` dá `ENOENT`; o caso do revisor removia a variável `PATH` inteira |
| `allow` sugerido com metacaractere de shell | corrigido |
| `allow` sugerido que não casa caminho com espaços juntados | corrigido |
| marca de subida exige pasta de dados gravável | recusado: mesma garantia de antes (marca que não grava não sobe), agora na pasta onde o resto do estado já vive; o SessionStart continua subindo o daemon |

Sobre `40d8c8a..bd73d15`:

| Achado | Destino |
|---|---|
| aspas tipográficas passavam pelo filtro e fecham a string no PowerShell | corrigido: só entram caracteres da lista literal |
| teste da linha perigosa sem controle positivo | corrigido |
| caminho com espaços juntados sugeria um vizinho de nome parecido | corrigido: o evento marca o detalhe alterado |
| teste do SessionStart esperava até 20 s com rótulo que não dizia isso | corrigido o rótulo |

Sobre `bd73d15..963e8ec`:

| Achado | Destino |
|---|---|
| evento gravado antes da atualização não tem a marca e ainda sugeria o vizinho | corrigido: só `altered: false` sugere |
| `\\` no caminho vira `\` ao colar no bash | corrigido: caminho com barra dobrada não é sugerido |

Esses dois últimos foram validados por teste vermelho e verde, sem nova rodada de revisor.
