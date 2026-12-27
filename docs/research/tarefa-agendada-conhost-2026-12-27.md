# Tarefa agendada sob `conhost --headless` (2026-12-27)

Target-machine profile: general.

## Pergunta

A classe: tarefa que repete a cada poucos minutos, sob `conhost.exe --headless`, com limite de execução curto. O
Agendador encerra o `conhost` com o filho ainda subindo, o filho perde o console e morre com diálogo de erro na tela.
O Token Guard tem esse defeito?

## Resposta

Não. As duas condições da classe (repetição curta e limite curto) não existem no código distribuído.

| Onde (`install.cjs`) | Gatilho | Repetição | Limite de execução |
|---|---|---|---|
| `registerLogonTask` (XML) | logon do usuário | nenhuma | `PT0S` (sem limite) |
| fallback `schtasks /create ... /sc onlogon` em `installAutostartWindows` | logon | nenhuma | o padrão do Windows (não declarado) |

A tarefa só é criada com `--autostart`. O ícone da bandeja usa `conhost --headless` sem Agendador.

## Verificação

- `node test/no-scheduled-tasks.test.cjs`: 17 passaram, 0 falharam. Inclui "só a tarefa de logon é criada",
  "nenhuma tarefa repetitiva (sem vigia)" e "nenhum agendamento repetitivo no código distribuído".
- `Get-ScheduledTask` filtrado por "TokenGuard" na máquina da verificação: nenhuma tarefa.
