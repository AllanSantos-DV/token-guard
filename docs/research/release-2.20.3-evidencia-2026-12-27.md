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

`npm pack` extraído, 193 arquivos lidos: zero e-mail, zero caminho `C:\Users\<conta>` e zero nome de máquina.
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

Sobre `963e8ec..3606623`:

| Achado | Destino |
|---|---|
| caminho terminado em `\` deixava a aspa aberta ao colar no bash | corrigido: não é sugerido |
| teste da barra dobrada só provava algo no Windows | corrigido: o teste cria o arquivo quando o nome é distinto |

Sobre `3606623..ea22b66`:

| Achado | Destino |
|---|---|
| comentário dizia que o bash consome a barra final, que na verdade escapa a aspa | corrigido |
| o teste deixava uma pasta no temporário fora do Windows | corrigido |

Sobre `ea22b66..f8ed5d0`: sem achados.

Das revisões seguintes, até `ed9e472`:

| Achado | Destino |
|---|---|
| guias ainda davam o hook http como padrão | corrigido |
| recusa de cópia temporária não valia para o endpoint recebido por argumento | corrigido: decide pelo nome do endpoint |
| aviso de atraso prometia o guard de comando no modo http | corrigido |
| nome do pipe com ponto, espaço ou barra no fim escapava da recusa | corrigido |
| SID com separador era tratado como o do usuário | corrigido |
| troca do daemon aceitava cópia temporária, e com endpoint explícito pulava a recusa | corrigido no cliente e na troca |
| CHANGELOG e evidência diziam mais do que o código fazia | corrigido |

Sobre `ed9e472..6122d68`: um achado baixo, o CHANGELOG descrevia só o prazo vencido na resposta do `handover`; corrigido.

Sobre `7def728..728e8a9`:

| Achado | Destino |
|---|---|
| `endpoint-write` não provava que houve disputa pelo arquivo | corrigido: no Windows exige ao menos um rename repetido |
| a pasta temporária do teste nunca era apagada | corrigido |

Sobre `728e8a9..3144f0d`:

| Achado | Destino |
|---|---|
| CHANGELOG e docstring afirmavam um tempo de `spawn` acima do medido | corrigido |
| 1 s de margem no caso do `handover` | corrigido |
| o preload do teste ficava no ambiente e no temporário | corrigido |

Sobre `3144f0d..ba63164`:

| Achado | Destino |
|---|---|
| a limpeza final podia reprovar a suíte com arquivo preso no Windows | corrigido |
| espera curta pelo `handover-failed` depois do atraso maior | corrigido |

Esses dois últimos foram validados pela suíte, sem nova rodada de revisor.

## Lente irmã

Três candidatos, todos aditivos e construídos: receita de CI para `--max-tokens`, `rule` e `allow` no terminal e a
sugestão de `allow` no `status`. Nenhum substitutivo.

## Duplicatas

`project_manage action=duplicates`: 0 grupos exatos, 0 quase exatos e 51 pares semânticos (1 já descartado) a partir de 0,90. Dos pares
listados pela ferramenta, um toca arquivo novo: `swapDaemon` × o `main` de `bench/hook-load.cjs` (0,913), mantido
porque um troca o daemon e o outro mede os hooks.

| Par | Destino |
|---|---|
| `ensureHttpToken` × `ensureToken` | unificado em `daemon-http.cjs::ensureToken` |
| `renameRetrying` × `renameOverReaders` | unificado: o instalador usa a mesma função com prazo maior |
| `--version` × `printUpdateNotice` | unificado em `availableUpdate` |
| `grepCapped` × `grepFilesFirst` | padrão de busca em uma constante |
| `defaultEndpoint` × `isUserEndpoint`/`usesUserEndpoint` | mantidos: um monta o endpoint com o SID do ambiente, os outros decidem se um nome é o do usuário sem olhar o ambiente |
| os dois `probeHealth` | mantidos: um devolve pid e versão, o outro o estado para o `status` |

Os demais pares ficam abaixo de 0,95, faixa em que a ferramenta mede 7 acionáveis em 20, e não foram alterados.

## Casos intermitentes do gate

| Caso | Causa | Destino |
|---|---|---|
| `hook-sem-espera`: início de sessão sem aviso | a espera pelo daemon mudo dura cerca de 7,7 s contra um orçamento de 8 s; quando termina antes, sem token não há o que avisar | o caso simula partida lenta, e o ramo do atraso fica determinístico |
| `daemon-swap`: `init` de atualização com status 1, uma vez | não reproduzida em 20 execuções; a saída cortava a linha do motivo | o caso mostra a linha do daemon e o stderr; no mesmo caminho, resposta de `handover` perdida por prazo encerrava o daemon no meio da troca, corrigido com teste |
| `daemon-handover`: resposta do `handover` perdida (`ok: false, sent: true`) | a resposta esperava o `spawn` do sucessor no laço de eventos; um caso com o `spawn` atrasado dá a mesma assinatura | o daemon responde antes de criar o sucessor |

## Troca do daemon: sondagem lenta não é pedido perdido

`daemon-handover` falhou uma vez na suíte com 2 sondagens de 142 sem resposta em 500 ms. Em 60 execuções do teste,
uma por vez, com a sondagem instrumentada e as chamadas síncronas dos daemons cronometradas:

| Medida | Resultado |
|---|---|
| sondagens lentas respondidas depois | todas; a maior levou 1694 ms |
| sondagens perdidas por prazo (teto de 10 s) | 0 |
| reset de conexão | 1, no encerramento da fase `handover:false`, fora da troca |
| `spawn` do sucessor no daemon antigo | de 151 a 1456 ms (o `CreateProcess` roda no laço de eventos) |
| leitura de arquivo de poucos bytes | até 563 ms; o próprio processo do teste também para por centenas de ms |

O token é lido na subida do daemon, não a cada pedido. O prazo da sondagem do teste passou a ser o do hook http
(10 s). Controle manual, fora da suíte: com um preload que força `handover: false` em `swapDaemon`, 50 sondagens
falham e o teste fica vermelho.

## `endpoint-write`: o teste contava gravações numa janela de tempo

Na suíte completa, a fase assíncrona fez 2 gravações em 1,5 s (piso: 3), sem perder nenhuma. Medição com o leitor em laço fechado, três rodadas de 40 gravações: mediana 47–119 ms, máximo 2,8 s, no máximo 54 das 200 tentativas de rename. O teste passou a fazer um número fixo de gravações (30 síncronas, 15 assíncronas), e cada fase só começa depois que o processo leitor avisa que já está lendo: sem o aviso, as 30 síncronas terminavam antes de haver disputa. Dez execuções normais verdes; dez com `RENAME_TRIES = 1` vermelhas nas duas fases (EPERM).
