# Passagem: o que fazer quando o escopo dos hooks chegar (2026-12-27)

## Estado

- `develop` na versão 2.20.3; `main` na 2.20.2. Sem merge, tag nem publicação.
- Evidências da publicação: [release-2.20.3-evidencia](release-2.20.3-evidencia-2026-12-27.md).

## Em aberto

- **Decidido (Jarvis, 27/12):** declared limit of 2.20.3, tied to the single hooks design held since 25/12; not a defect of this version. Caso: CPU saturada a ponto de o `node` levar mais de 10 s para partir.
- **Decidido (Jarvis, 27/12):** Fora do token-guard: reported to the orchestrator on 27/12, delegated to the skill-engine project. Caso: o `skill-engine hook start` saiu `cancelled` (10,5 s) em sessões novas.

## Com o escopo

1. Sessão nova a partir de `develop`; ajustar ao desenho.
2. Suíte verde, instalar o tip uma vez, exercitar em sessão real, `hook-audit`.
3. Portão de release, depois `main`, tag e publicação.

Arquivos de partida: `lib/daemon-client.cjs`, `adapters/session-start.cjs`, `lib/swap-daemon.cjs`, `adapters/daemon-server.cjs`, `lib/tray.cjs`, `adapters/tray.ps1`, `test/hook-preso.test.cjs`.
