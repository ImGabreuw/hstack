# Arquitetura dos scripts

Este documento registra as decisões dos hooks do Claude Code e do runtime que os executa. Use-o antes de alterar eventos, políticas, dispatchers, memória ou telemetria. Os caminhos de código são relativos a `harness/`.

## Papel na execução do Claude Code

O Claude Code lê `settings.json` no diretório de configuração. Esse arquivo associa eventos e nomes de ferramentas a comandos Bun. Cada registro define também o matcher, o timeout e o modo assíncrono. Cada comando recebe um objeto JSON em `stdin`. Hooks síncronos devolvem o resultado pelo protocolo do Claude Code. A saída de hooks assíncronos não muda a decisão atual.

```mermaid
flowchart LR
  Claude[Claude Code] --> Settings[settings.json]
  Settings --> Entry[scripts/hooks]
  Entry --> Runtime[scripts/infrastructure/hook-runtime.ts]
  Runtime --> Events[scripts/core/protocol/events.ts]
  Events --> Handler[Handler do evento]
  Handler --> Core[scripts/core]
  Handler --> Infra[scripts/infrastructure]
  Runtime --> Result[scripts/core/protocol/results.ts]
  Result --> Claude
```

Um handler é a função que processa um evento. Um dispatcher chama vários handlers em uma ordem definida.

O registro atual cobre estes pontos do ciclo de vida.

| Evento | Responsabilidade atual |
| --- | --- |
| `PreToolUse` | Aplica políticas antes da ferramenta. `dispatch-shell-command-hooks.ts` executa os handlers de Bash em sequência. Ele pode bloquear o comando, reescrever a entrada ou incluir contexto. |
| `PostToolUse` | Executa grupos síncronos e assíncronos. Os grupos avaliam regras, registram observações e verificam alterações. |
| `PostToolUseFailure` | Registra falhas de ferramentas e execuções de skills que falharam. |
| `UserPromptSubmit` | Avalia regras locais associadas ao pedido do usuário. |
| `SessionStart` | Registra a sessão de plano e recupera contexto recente do mesmo projeto. |
| `Stop` | Entrega feedback pendente, verifica arquivos alterados, audita logs de depuração, envia notificação e cria checkpoint. |
| `PreCompact` | Cria um checkpoint antes da compactação do contexto. |
| `SessionEnd` | Faz uma atualização final e leve da sessão. |
| `InstructionsLoaded` e `UserPromptExpansion` | Registram telemetria de forma assíncrona. Esses eventos não fazem parte da união tipada usada por `runHook`. |

`Stop` pode ocorrer ao fim de uma resposta. Não trate `Stop` como sinônimo de `SessionEnd`.

## Limites entre as camadas

| Local | Responsabilidade |
| --- | --- |
| `settings.json` | Registra evento, matcher, comando, timeout e modo assíncrono. Não contém lógica de política. |
| `scripts/hooks/<event>/` | Mantém entradas pequenas por evento. Cada entrada conecta a camada de execução a um handler. |
| `scripts/core/protocol/` | Valida eventos, define resultados e prepara contexto para a resposta do hook. |
| `scripts/core/policies/` | Implementa decisões de segurança, evidência, qualidade, regras locais e análise de comandos. |
| `scripts/core/context/` e `scripts/core/memory/` | Seleciona contexto e cria resumos determinísticos. |
| `scripts/infrastructure/` | Lê a entrada, executa I/O, acessa armazenamento, controla processos e captura telemetria. |
| `packages/contracts/` | Define contratos compartilhados, incluindo eventos e linhas de telemetria. |
| `packages/utils/` | Define configuração e funções usadas por mais de uma área. |
| `packages/storage/` | Mantém o SQLite compartilhado e os adaptadores de leitura e gravação. |
| `scripts/tests/` | Verifica contratos, políticas, registro e execução real dos hooks. |

Mantenha regras de domínio em `scripts/core/`. Coloque acesso a arquivos, processos, SQLite e ambiente em `scripts/infrastructure/`. Quando uma política precisa consultar o sistema, passe a função de acesso como dependência. `scripts/hooks/pre-tool-use/protect-quality-configuration.ts` faz isso com `existsOrUncertain` de `scripts/infrastructure/filesystem.ts`.

## Contrato de entrada e saída

Use `runHook` para novos hooks TypeScript que recebem um dos eventos definidos em `packages/contracts/src/protocol.ts`. Informe o evento esperado e passe uma função handler. O runtime valida o envelope antes de chamar o handler.

`runHook` lê no máximo 1 MiB por padrão e aplica um limite de inatividade de 3000 ms. Ele rejeita entradas truncadas, inválidas ou de outro evento. Não leia `stdin` novamente dentro do handler.

O handler retorna um resultado do protocolo interno.

| Resultado | Saída para Claude Code |
| --- | --- |
| `abstain` | Código zero e nenhuma saída. O hook não concede permissão. |
| `deny` | Permitido apenas em `PreToolUse`. O runtime retorna código 2 e escreve o motivo em `stderr`. |
| `context` | Retorna JSON em `stdout` com `hookSpecificOutput` para eventos que aceitam contexto. |

Atualmente, `PreToolUse`, `PostToolUse`, `SessionStart` e `UserPromptSubmit` aceitam contexto no runtime tipado.

Não retorne uma decisão `allow`. Deixe Claude Code continuar quando o hook retorna `abstain`.

`runHook` retorna código zero quando a leitura ou o handler falha. Passe `{ critical: true }` para retornar código 2 nesses casos. Use essa opção só quando a política precisa bloquear se não puder avaliar a entrada. O hook de proteção de configurações de qualidade usa essa opção.

`critical: true` só controla erros que o runtime captura depois que Bun inicia. Ele não define o resultado de uma falha de inicialização. Ele também não define o resultado de um timeout imposto pelo Claude Code.

Os hooks de `scripts/` não gravam telemetria. A telemetria do Claude Code vem somente do OpenTelemetry pelo coletor. `InstructionsLoaded` e `UserPromptExpansion` não estão mais registrados em `settings.json`; inclua-os na união tipada apenas se um handler de política ou de memória precisar deles.

## Dispatchers mantêm ordem e semântica

O dispatcher de Bash executa `PRE_BASH_HOOKS` em sequência. Cada handler recebe a entrada atualizada pelo handler anterior. O dispatcher preserva os outros campos da entrada quando reescreve o comando. Ele combina contexto na ordem dos handlers e para quando uma política bloqueia.

O dispatcher de Bash também mantém a lista `POST_BASH_HOOKS`. Não reordene as listas. A ordem afeta bloqueios, reescritas e contexto.

O dispatcher de `PostToolUse` mantém duas listas explícitas, `SYNC_HOOKS` e `ASYNC_HOOKS`. Cada lista executa em sequência. O dispatcher combina respostas estruturadas de contexto. Quando recebe bloqueios, combina os motivos e os contextos estruturados. Se respostas múltiplas incluírem texto livre não interpretável, mantém a última saída e registra um aviso. Se uma resposta de bloqueio vier junto com texto livre, descarta o texto livre e registra um aviso.

Mantenha `PRE_BASH_HOOKS`, `POST_BASH_HOOKS`, `SYNC_HOOKS` e `ASYNC_HOOKS` como listas ordenadas.

Não execute os handlers de uma lista em paralelo. Mantenha os grupos síncronos e assíncronos de `PostToolUse` separados em `settings.json`.

Não substitua os dispatchers atuais por um roteador genérico. Adicione o handler à lista que corresponde ao evento e preserve o contrato de entrada e saída dessa lista.

Os dispatchers aplicam regras próprias a entradas incompletas. O dispatcher de Bash bloqueia a fase `pre` com código 2. Ele pula a fase `post` e retorna código zero. O dispatcher de `PostToolUse` não devolve a entrada truncada como saída do hook. Não copie essas regras para outro evento sem verificar o efeito.

## Memória e telemetria

`HARNESS_MEMORY` controla as observações de ferramentas, checkpoints e recuperação de contexto. As observações registram metadados de ferramentas e alvos de edição dentro do projeto. Não grave corpos de comandos, respostas de ferramentas ou conteúdo de arquivos.

Os eventos `Stop` e `PreCompact` criam resumos determinísticos a partir de observações e dos últimos 1 MiB do transcript. `SessionStart` recupera até três resumos recentes do mesmo projeto. Ele também recupera até dez notas explícitas. `HARNESS_SESSION_START_MAX_CHARS` limita o contexto total a 8000 caracteres por padrão.

A identidade do projeto usa a raiz canônica de `CLAUDE_PROJECT_DIR` quando ela contém o diretório atual. Caso contrário, usa o diretório atual canônico. Worktrees com raízes diferentes ficam isoladas.

`HARNESS_CAPTURE_PROMPTS=1` permite registrar pedidos curtos anteriores. O mascaramento é aproximado e pode deixar texto sensível. Mantenha essa captura desligada por padrão.

`HARNESS_TELEMETRY` controla telemetria de forma independente da memória. A captura usa campos permitidos e grava no SQLite compartilhado. Não deixe falhas de telemetria mudar uma decisão de política ou o resultado do hook.

Observações assíncronas podem chegar depois de um checkpoint. O Claude Code também pode cancelá-las ao encerrar a sessão. Trate os dados observados como registros de execução. Eles não provam que uma alteração foi concluída.

## Regras para adicionar um hook

1. Escolha o evento e decida se o hook precisa ser síncrono ou assíncrono. Use o timeout registrado em `settings.json` como limite da operação.
2. Para um evento tipado, crie uma entrada em `scripts/hooks/<event>/` e use `runHook` com um evento explícito e um handler.
3. Coloque a política em `scripts/core/`. Coloque acesso ao sistema em `scripts/infrastructure/` e passe dependências para a política quando necessário.
4. Registre o comando, o matcher, o timeout e o modo assíncrono em `settings.json` do diretório de configuração.
5. Se adicionar um evento tipado, atualize `packages/contracts/src/protocol.ts`, `scripts/core/protocol/events.ts` e os testes de validação.
6. Se adicionar configuração compartilhada, atualize `packages/utils/src/config.ts`. Se adicionar estado persistente, use `packages/storage/` e mantenha a migração do SQLite.
7. Defina o comportamento para entrada inválida, timeout, falha de acesso ao sistema e falha de telemetria. Teste os códigos de saída e a saída JSON do evento.
8. Se mudar um dispatcher, atualize `scripts/tests/integration/registry.test.ts` para cobrir ordem, reescrita de entrada e combinação de resultados.

## Verificar mudanças

Execute os comandos na raiz `harness/`.

```sh
bun test scripts/tests
bun run typecheck
```

Consulte a [arquitetura do collector](../collector/ARCHITECTURE.md) para captura e persistência de telemetria. Consulte a [arquitetura do Explorer](../explorer/ARCHITECTURE.md) para leitura e apresentação dos dados.
