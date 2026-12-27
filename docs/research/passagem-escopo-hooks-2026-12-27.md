# Passagem: o que fazer quando o escopo dos hooks chegar (2026-12-27)

## Estado

- `develop` na versão 2.20.3; `main` na 2.20.2. Sem merge, tag nem publicação.
- Instalado nesta máquina (claude e codex): o código de runtime do tip `9a77f48`. O que vier depois é documentação.
- Backup do runtime anterior (`0582d45`): `~/.token-guard/backup-runtime-2.20.3-0582d45-pre`.

## Verificado no real

- `npm test`: 2631 passaram, 0 falharam; 137 ok, 0 falhas.
- Sessão nova do Claude Code: `Read` sem faixa de 135 KB negado por `blindRead`, arquivo pequeno liberado. Hook do Codex chamado no daemon real: negou e disparou o auto-update.
- Ícone da bandeja presente depois da troca do daemon, conferido em captura.
- `hook-audit`: zero sem dono e zero com porta literal. O hook `mcp_tool` do Codex tem o dono inferido pelo servidor MCP.

## Em aberto

- CPU saturada a ponto de o `node` levar mais de 10 s para partir: depende do desenho dos hooks.
- Fora do token-guard: o `skill-engine hook start` saiu `cancelled` (10,5 s) em sessões novas.

## Com o escopo

1. Sessão nova a partir de `develop`; ajustar ao desenho.
2. Suíte verde, instalar o tip uma vez, exercitar em sessão real, `hook-audit`.
3. Portão de release, depois `main`, tag e publicação.

Arquivos de partida: `lib/daemon-client.cjs`, `adapters/session-start.cjs`, `lib/swap-daemon.cjs`, `adapters/daemon-server.cjs`, `lib/tray.cjs`, `adapters/tray.ps1`, `test/hook-preso.test.cjs`.
