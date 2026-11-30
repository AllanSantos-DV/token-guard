# Guard em C# Native AOT: CPU em repouso e confirmação do ganho residente (2026-11-30)

Target-machine profile: Windows 11, desktop CPU (16 núcleos lógicos medidos), 16 GB class RAM.

Observação de escopo: o baseline do guard é **Node** (`noderef` = decisão; `daemon` = `adapters/daemon-server.cjs` inteiro), não Python. O Python só existe no harness de medição.

## Método

- Ambiente cru: Job Object por contendor, HOME/USERPROFILE/LOCALAPPDATA vazios, SID, porta e token únicos, sem CLAUDE.md, hooks ou skills do dono (`harness/iso.py`). Arquivo de endpoint do daemon real inalterado antes e depois (`real_endpoint_unchanged: true` nas 3 rodadas).
- Equivalência reprovada contra o `decide` atual (2.20.1): `gen-cases.cjs` regenerou 1022 casos; C# e Node: 1022 casos, 0 divergências, 0 diferenças de texto de razão, 12/12 checagens de protocolo.
- Repouso: `harness/measure_idle.py` (novo), 3 rodadas de 602 s, os três contendores em jobs paralelos, CPU pela contabilidade do job, memória privada (USS, sem conhost) a cada 15 s.
- Carga: `harness/measure_slice.py <c> none --reps 3` (mix de 20 payloads, 0 veredito divergente nas 9 execuções), sem limite de CPU.
- Comandos: `python harness/measure_idle.py noderef,csharp,daemon --minutes 10 --out raw/idle-10min-rN.json`; `python harness/measure_slice.py <contender> none --reps 3 --out raw/final-<contender>-none.json`.

## Resultados (mediana de 3)

| | Node (decisão) | Node (daemon real) | C# AOT |
|---|---|---|---|
| Working set ocioso (sem conhost) | 67,4 MB | 69,2 MB | 9,1 MB (7,4x menos) |
| Memória privada (USS) | 14,5 MB | 16,0 MB | 1,62 MB (9x menos) |
| CPU ociosa em 602 s (3 rodadas) | 0,0156 / 0,0469 / 0,0156 s | 0,0156 / 0 / 0,0156 s | 0,0156 / 0 / 0 s |
| Início até ouvir | 116 ms | 118 ms | 51 ms |
| Latência sequencial p50 | 2,20 ms | 5,0 ms | 2,48 ms |
| CPU por chamada (sequencial) | 2,5 ms | 5,1 ms | 2,34 ms |
| Vazão concorrente 4x75 | 528/s | 187/s | 1442/s |
| p50 concorrente | 7,4 ms | 21,4 ms | 2,5 ms |
| Pico de working set sob carga | 77,8 MB | 84,6 MB | 30,4 MB |
| Artefato | 2 KB (+ Node) | 37 KB (+ Node) | 2,28 MB, autocontido |
| Instâncias por GB (working set ocioso) | 15 | 14 | 113 |

## Veredito sobre CPU ociosa

**Não mostra 7x.** O repouso é indistinguível: em 10 min cada processo gasta 0 a 3 ticks de 15,6 ms do contador do Windows (no máximo 0,008% de um núcleo), incluindo o daemon Node inteiro. Não há CPU de repouso a ganhar; o ganho do C# é memória (7,4x de working set, 9x de memória privada), início (2,3x) e vazão concorrente (2,7x contra a decisão Node, 7,7x contra o daemon inteiro). CPU por chamada empata com a decisão Node (2,34 contra 2,5 ms).

## AOT: o que a máquina do usuário precisa

Build exige as ferramentas C++ do Visual Studio apenas na máquina de build (aqui: Build Tools 2022, MSVC 14.44.35207, via `native/csharp/build.cmd`). O `slice.exe` publicado é autocontido (2,28 MB), sem runtime .NET nem Build Tools no usuário. Não foi verificado em máquina sem o runtime; a documentação da Microsoft (Native AOT deployment) é a fonte do pré-requisito só de build.

## Limites

- A fatia não grava evento, não tem cache de veredito nem rotas de PostToolUse/MCP/UI/atualização; a comparação com o daemon inteiro mostra o teto do ganho.
- 3 repetições, máquina compartilhada; o ruído da carga concorrente é maior que o de repouso.
- Distribuir o binário muda o que o usuário instala (decisão de 2026-10-30 de não distribuir binário): decisão do dono.

Dados brutos: `native-lens/raw/idle-10min-r{1,2,3}.json`, `raw/final-*-none.json` (ignorados pelo git).

## Material existente aplicado

- `lente-nativa-medicao-2026-11-23.md`: reaproveitei o harness, o ambiente cru e a tabela; refiz a prova de equivalência contra o código atual; a lacuna dele (CPU ociosa só em 10 s) é o que esta medição fecha.
- Pesquisa da investigação (2026-11-30): origem do 67,7 para 9,0 MB (confirmado: 67,4 para 9,1) e da lacuna de CPU ociosa.
- Pesquisas do smart-tool: não alteraram o método além do princípio de comparar a resultado igual.
