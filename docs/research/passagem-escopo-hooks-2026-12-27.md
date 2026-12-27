# Passagem: o que fazer quando o escopo dos hooks chegar (2026-12-27)

## Estado

- `develop` na versão 2.20.3; `main` na 2.20.2. Sem merge, tag nem publicação.
- Instalado nesta máquina (claude e codex): o código de runtime do `8a1c71f`. Os commits depois dele são de teste e documentação.
- Backup do runtime anterior (`ae1baf6`): `~/.token-guard/backup-runtime-2.20.3-ae1baf6-pre`.

## Verificado no real

- `npm test`: 2587 passaram, 0 falharam; 137 ok, 0 falhas. `hook-preso`: 10/0 (inclui o caso do processo sem CPU por 2,5 s lendo o payload).
- Sessão nova do Claude Code 2.1.358: `Read` sem faixa de 135 KB negado por `blindRead`, arquivo pequeno liberado; `SubagentStart` com sucesso numa segunda sessão.
- `hook-audit`: zero sem dono e zero com porta literal. O hook `mcp_tool` do Codex tem o dono inferido pelo servidor MCP.

## Em aberto

- B12 (`docs/BACKLOG.md`): o ícone da bandeja some na troca do daemon. Volta a cada atualização até ser corrigido; o contorno é `shutdownDaemon()` (INSTALL.md) e o próximo hook sobe daemon e ícone.
- CPU saturada a ponto de o `node` levar mais de 10 s para partir: depende do desenho dos hooks.
- Fora do token-guard: o `skill-engine hook start` saiu `cancelled` (10,5 s) nas duas sessões.

## Com o escopo

1. Sessão nova a partir de `develop`; ajustar ao desenho e incluir o B12.
2. Suíte verde, instalar o tip uma vez, exercitar em sessão real, `hook-audit`.
3. Portão de release, depois `main`, tag e publicação.

Arquivos de partida: `lib/daemon-client.cjs`, `adapters/session-start.cjs`, `lib/swap-daemon.cjs`, `adapters/daemon-server.cjs`, `lib/tray.cjs`, `adapters/tray.ps1`, `test/hook-preso.test.cjs`.
