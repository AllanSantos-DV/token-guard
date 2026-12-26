# Hooks da 2.20.3: desenho, o que é correção e latência com o daemon de pé (2026-12-26)

Target-machine profile: Windows 11, desktop CPU, 16 GB class RAM.

## Como o material existente foi aplicado

- `refusal-hook-decisions-2026-10.md`: a recusa continua só `deny` com a reescrita; nada do que a 2.20.3 muda toca o contrato de saída.
- `harness-padroes-cliente/docs/research/2026-11-14-hook-partida-fria-e-troca-de-daemon.md`: o piso do Node domina o tempo do hook (lá 106 ms p50; aqui 98 ms), e só um shim nativo ou serviço serve sem processo Node por chamada. Usei o piso como régua para separar o custo do hook do custo de subir o Node.
- Ordem do dono (degradar com aviso não é correção): o hook não degrada para aviso; decide a mesma regra em processo.

## 1. Onde a 2.20.3 encaixa na visão "serviço sempre de pé + hook fino"

Medido (código lido):
- `adapters/hook-cmd.cjs`: pergunta `check` ao daemon; se ele não responde, chama `decide()` da mesma `lib/` em processo. A regra é uma só; o resultado é o mesmo nos dois caminhos.
- `post-hook` (`postprocess`, no máximo uma vez) e `prompt-hook` (`contract`) seguem o mesmo padrão.
- Com o daemon fora, o hook sobe o daemon destacado para a próxima chamada (`bootInBackground`), uma vez só entre sessões (marca exclusiva de 15 s).
- Não encontrei tarefa agendada com nome TokenGuard neste momento; o serviço hoje sobe sob demanda pelo hook e pelo início de sessão, não no logon.

Diferença para a visão do dono (fato): o hook não é fino. Ele carrega `lib/decide.cjs` e as regras para o caso de fallback. Para seguir a visão, o hook só perguntaria ao serviço e o serviço subiria com o sistema. Perde-se o que hoje cobre o serviço fora: com o serviço fora, o hook fino não teria como barrar; teria de liberar (fail-open, princípio 1 do projeto) e a economia daquela chamada se perde, sem aviso útil.

Inferência: o fallback local custa pouco (decide em processo: 0,3–0,5 ms medido, 11 ms na primeira chamada) e tira o serviço do caminho crítico de enforcement; é o que impede perder o guard quando o serviço cai.

## 2. Correção em qualquer desenho x escolha de desenho

Correção que vale em qualquer desenho:
- Hook ficava vivo 12 s ou mais depois de decidir com o daemon saindo (pedido de pipe pendente do libuv). Reproduzido 5 de 5; depois da correção, 0,4–2,1 s. Um hook fino também sofreria disso.
- Trava de subida exclusiva (`wx`), 15 s; daemon vivo e lento não recebe candidato por cima; troca no início de sessão só começa se cabe no prazo do hook.
- Recusa de cópia temporária sem falso positivo; SID comparado sem caixa no Windows; `sent` só depois do socket aceitar.
- Prazo de resposta de 200 ms descartava o stub de chamada que muda estado (`atMostOnce` agora espera a resposta).
- `rename` do `settings.json` repetido sob EPERM no instalador.

Escolha de desenho (do dono):
- Fallback local em processo quando o serviço não responde (o hook carrega a regra).
- Subir o daemon sob demanda a partir do hook, em vez de só no logon.
- Hook de comando como padrão e hook http só com `--http-hooks` (isso é da 2.20.2, já publicada).

## 3. Volta para a 2.20.2 (não executada)

Fato: o backup `~/.token-guard/backup-runtime-2.20.2-pre-2.20.3` é a cópia da pasta runtime `~/.claude/token-guard` da 2.20.2 (`package.json` 2.20.2, sem `install.cjs`). O registro dos hooks em `settings.json` e do Codex não mudou entre as duas versões (ambos apontam para `adapters/hook-cmd.cjs` do runtime), então a volta é só trocar os arquivos do runtime.

Passos:
1. Copiar o conteúdo do backup sobre `~/.claude/token-guard` (sem apagar): `robocopy "%USERPROFILE%\.token-guard\backup-runtime-2.20.2-pre-2.20.3" "%USERPROFILE%\.claude\token-guard" /E`. `lib/daemon-proto.cjs`, nova na 2.20.3, fica órfã e sem uso.
2. Trocar o daemon: o próximo início de sessão com o runtime 2.20.2 troca por versão diferente; ou parar o daemon 2.20.3 por `shutdown` e deixar o próximo hook subir o 2.20.2.
3. Corrigir `version` em `~/.token-guard/install-state.json` para 2.20.2 (hoje 2.20.3); a atualização automática não rebaixa, pois o último publicado é a 2.20.2.

Efeito nas sessões ao vivo (inferência a partir do desenho): hooks são processos por chamada e não fecham sessão; a janela de troca do daemon medida antes foi de ~130 ms com handover; uma chamada de hook que cair no meio da cópia dos arquivos falha aberta. Não fecha sessão.

## 4. Por que o caminho com o daemon pareceu mais lento no exercício

Fato medido (daemon 2.20.3 de pé, 3 sondas em sessões separadas):
- `check` pelo pipe: 5–6 ms por ida e volta. `decide()` local: 0,3–0,5 ms (11 ms na primeira). O caminho do daemon custa ~5 ms a mais que o local, não centenas.
- Hook inteiro com o daemon de pé: mediana 135 ms; piso do Node (script vazio): mediana 98 ms; o hook custa ~37 ms acima do piso.
- Hook com `TOKEN_GUARD=off` (sempre local): 119–209 ms, no mesmo patamar.
- Picos de 1,0–2,2 s aparecem em ambos: em 25 pares, o script vazio teve um de 1027 ms e o hook dois (1105 e 1485 ms); noutra rodada, um hook de 2157 ms com o piso do mesmo trecho normal.

Conclusão: os 763 e 1508 ms do exercício e os 351 ms não vêm do caminho do daemon. O script vazio também tem picos de ~1 s nesta máquina com carga de outras sessões; os valores baixos depois (92–102 ms) são o patamar sem pico. Não consegui atribuir a causa do pico (processo do Node sob carga ou antivírus); é inferência, não medida. Para o hook fino, o caminho do daemon (5 ms) não é o problema; o que domina é o start do Node, como a pesquisa de 2026-11-14 já dizia, e só um shim nativo ou hook servido remove isso.
