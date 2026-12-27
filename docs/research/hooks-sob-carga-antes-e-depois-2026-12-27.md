# Hooks sob carga: antes e depois, e o tip final (2026-12-27)

Target-machine profile: Windows 11, desktop CPU (16 núcleos lógicos), 16 GB class RAM.

Como medir: `bench/hook-load.cjs` (HOME isolado, daemon isolado, prazo de 10 s; 15 s no início de sessão). Tempos em
ms, processo inteiro, incluindo o start do Node. "Piso" é `node -e 0`. A máquina tinha carga de outras sessões, sem
controle.

## Antes e depois da decisão local (2026-12-24, 8 amostras por célula)

"Antes" é uma cópia temporária da árvore anterior à mudança; "depois" é a árvore de trabalho que virou `a84ec3d`.
Cada célula: p50 / p95 / máximo, e os cortados pelo prazo quando houve.

| Cenário | Hook | Antes | Depois |
|---|---|---|---|
| repouso | piso | 797 / 2834 / 2834 | 225 / 1157 / 1157 |
| repouso | PreToolUse | 1691 / 3661 / 3661 | 341 / 450 / 450 |
| repouso | PostToolUse | 1653 / 4076 / 4076 | 257 / 2469 / 2469 |
| repouso | UserPromptSubmit | 413 / 3105 / 3105 | 373 / 1593 / 1593 |
| repouso | SessionStart | 985 / 2931 / 2931 | 188 / 2191 / 2191 |
| repouso | SubagentStart | 558 / 2446 / 2446 | 394 / 1322 / 1322 |
| 8 sessões | piso | 263 / 2801 / 2801 | 220 / 325 / 325 |
| 8 sessões | PreToolUse | 2635 / 2690 / 2690 | 351 / 374 / 374 |
| 8 sessões | PostToolUse | 2725 / 2813 / 2813 | 341 / 407 / 407 |
| 8 sessões | UserPromptSubmit | 751 / 2202 / 2202 | 2581 / 2816 / 2816 |
| 8 sessões | SessionStart | 440 / 512 / 512 | 403 / 419 / 419 |
| 8 sessões | SubagentStart | 2517 / 2620 / 2620 | 571 / 744 / 744 |
| núcleos ocupados | piso | 3790 / 6462 / 6462 | 4066 / 14097 / 14097 |
| núcleos ocupados | PreToolUse | 4240 / 11722 / 11722, 1/8 | 4115 / 8203 / 8203 |
| núcleos ocupados | PostToolUse | 4403 / 10507 / 10507, 1/8 | 2454 / 3967 / 3967 |
| núcleos ocupados | UserPromptSubmit | 5093 / 13434 / 13434, 1/8 | 3357 / 7098 / 7098 |
| núcleos ocupados | SessionStart | 7582 / 12141 / 12141 | 2184 / 3770 / 3770 |
| núcleos ocupados | SubagentStart | 4012 / 6787 / 6787 | 3971 / 6314 / 6314 |
| ocupados + 8 sessões | piso | 2552 / 3822 / 3822 | 2834 / 4036 / 4036 |
| ocupados + 8 sessões | PreToolUse | 4737 / 6949 / 6949 | 2043 / 4628 / 4628 |
| ocupados + 8 sessões | PostToolUse | 3851 / 5581 / 5581 | 4137 / 5485 / 5485 |
| ocupados + 8 sessões | UserPromptSubmit | 4848 / 7706 / 7706 | 7032 / 8766 / 8766 |
| ocupados + 8 sessões | SessionStart | 5062 / 7053 / 7053 | 4447 / 6907 / 6907 |
| ocupados + 8 sessões | SubagentStart | 3895 / 15129 / 15129, 1/8 | 5240 / 7697 / 7697 |

Os pisos de repouso antes e depois diferem (797 x 225), então a comparação em repouso mistura mudança e carga da
máquina.

O que se perde quando o harness corta: `PreToolUse`, a chamada segue sem guard; `PostToolUse`, a saída grande entra
inteira e a releitura não é registrada; `UserPromptSubmit`, o contrato não entra naquele prompt (entra no seguinte);
`SessionStart`, o daemon pode não subir ali (o próximo hook o sobe); `SubagentStart`, o scout não recebe o bloco do
contrato.

## Tip final (`ae1baf6`), sem ocupar os núcleos (16 amostras por célula)

Mesma bancada sem os cenários de núcleos ocupados, para não saturar a máquina. p50 / p95 / máximo; 0 cortados.

| Hook | Repouso | 8 sessões |
|---|---|---|
| piso | 235 / 5460 / 5460 | 133 / 2351 / 2351 |
| PreToolUse | 248 / 3458 / 3458 | 208 / 235 / 235 |
| PostToolUse | 459 / 3801 / 3801 | 330 / 600 / 600 |
| UserPromptSubmit | 310 / 2484 / 2484 | 285 / 2515 / 2515 |
| SessionStart | 324 / 2386 / 2386 | 192 / 302 / 302 |
| SubagentStart | 245 / 2383 / 2383 | 315 / 2374 / 2374 |

O `UserPromptSubmit` de 2581 ms com 8 sessões na tabela "depois" não se repetiu: 285 ms de p50 aqui, e 300 a 870 ms em
três rodadas à parte, com os mesmos picos no piso.

## O que os números sustentam

- Fato: o p95 alto está também no piso (até 5,5 s em repouso e 14,1 s com os núcleos ocupados), então esses picos não
  são do código do hook.
- Fato: o piso medido já passou do prazo de 10 s do hook. Nesse caso nenhum código do hook roda a tempo.
- Inferência: o que resta da classe de defeito é o processo Node por chamada. Só um serviço que responde sem processo
  frio (hook servido) ou um binário nativo fino o remove; isso é o desenho dos hooks que o dono ainda vai decidir.
