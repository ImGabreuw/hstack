# Arquitetura do collector

Este documento registra os limites e as decisões do coletor de telemetria. Use-o ao alterar a entrada OTLP, o armazenamento ou a captura feita pelos hooks. Os caminhos de código são relativos a `internal/`.

## Responsabilidade e fluxo de dados

O collector recebe logs e métricas do OpenTelemetry Protocol (OTLP) por HTTP JSON e grava o registro original em tabelas `source_`. Ele também lê os transcripts JSON Lines (JSONL) do diretório de projetos do Claude Code pelo mesmo caminho. Depois, deriva as tabelas `usage_` (fatos, um por requisição, prompt ou chamada de ferramenta) e `report_` (resumos para o Explorer). Ele não executa políticas dos hooks e não serve a interface do Explorer.

Os hooks em `scripts/` não gravam telemetria. Todas as tabelas ficam no arquivo `telemetry.sqlite`. O schema vive em `docs/schema.sql`, e `packages/storage/src/telemetry.sql` é a cópia de runtime, verificada byte a byte por teste.

O collector roda como unidade `systemd --user` (`hstack-collector.service`), instalada por `bun run collector:install`. Ela roda com `bun --watch`: qualquer mudança no código do collector ou nos pacotes que ele importa reinicia o processo sozinha, sem comando manual. Ela também reinicia o processo em qualquer falha (`Restart=on-failure`, sem limite de tentativas) e sobe no login. Nenhum hook, script ou comando do Explorer inicia, reinicia ou para o collector: o ciclo de vida fica só com o systemd. Para subir ou atualizar o serviço, rode `bun run collector:install`. Logs: `journalctl --user -u hstack-collector`. Não rode outro collector na mesma porta: um processo solto em 4318 impede o serviço de subir e mantém código antigo.

```mermaid
flowchart LR
  Claude[Claude Code] -->|OTLP HTTP JSON| HTTP[collector/src/http.ts]
  HTTP --> Normalize[collector/src/normalize.ts]
  Normalize --> Source[(source_ tables)]
  Projects[JSONL em projects/] --> Transcripts[collector/src/transcripts.ts]
  Transcripts --> Source
  Source --> Usage[collector/src/usage]
  Usage --> Derived[(usage_ and report_ tables)]
  Derived --> Read[packages/storage/src/node.ts]
  Read --> Explorer[Explorer]
```

| Diretório ou arquivo | Responsabilidade |
| --- | --- |
| `collector/src/index.ts` | Lê a configuração, inicia o servidor, limpa registros expirados e fecha recursos. |
| `collector/src/http.ts` | Valida o transporte HTTP, chama a normalização e grava os registros em `source_`. |
| `collector/src/normalize.ts` | Converte o envelope OTLP desconhecido em registros de `source_`, sem campos de conta. |
| `collector/src/transcripts.ts` | Lê só o conteúdo novo dos transcripts JSONL e detecta reescritas. |
| `collector/src/account.ts` | Remove chaves de conta de registros OTLP e de linhas de transcript.
| `collector/src/usage/` | Deriva `usage_` e `report_` a partir de `source_`. Cada sessão é reconstruída em uma transação. `findings.ts` calcula `report_finding` a partir dessas tabelas, com os limiares de `packages/contracts/src/findings.ts`. |
| `packages/contracts/` | Define os tipos de uso e sessão compartilhados entre o collector e o Explorer. |
| `packages/utils/` | Guarda configuração e funções compartilhadas de validação e identidade. |
| `packages/storage/` | Inicializa o SQLite, define o esquema e implementa leitores e escritores. |
| `scripts/hooks/` | Fornece entradas associadas a eventos do Claude Code. |
| `scripts/core/` | Mantém políticas e lógica de domínio dos hooks. |
| `scripts/infrastructure/` | Mantém runtime, acesso ao sistema e captura compartilhada de telemetria. |
| `explorer/` | Lê a configuração e `telemetry.sqlite` para apresentar o grafo e o uso registrado. |

## Decisões que devem permanecer

| Decisão | Regra para mudanças futuras |
| --- | --- |
| O serviço é local e de usuário único. | Mantenha o bind em `127.0.0.1`. Rejeite hosts diferentes e requisições com o cabeçalho `Origin`. Não adicione autenticação remota nem exponha o serviço na rede. |
| A entrada aceita OTLP HTTP JSON. | Mantenha `POST /v1/logs`, `GET /health`, conteúdo JSON sem compressão e o limite de 4 MiB. Valide o corpo como `unknown` antes de ler campos. |
| O registro OTLP original fica em `source_` por 30 dias, sem campos de conta. | Remova `user.*`, `organization.*` e chaves de conta antes de gravar (`collector/src/account.ts`). Prompts e respostas podem ficar no registro. As tabelas derivadas não guardam conteúdo. |
| A telemetria fica em `telemetry.sqlite`, separada de `state.sqlite`. | O collector grava `source_` e deriva `usage_` com `SourceStore`. Os hooks guardam só a memória em `state.sqlite` e não esperam pelo arquivo de telemetria. |
| `usage_` e `report_` são derivados e reconstruídos. | Uma sessão é apagada e refeita na mesma transação que consome sua fila de processamento. Mudanças na lógica de derivação sobem `TRANSFORM_VERSION` em `collector/src/usage/rebuild.ts`. |
| A leitura do Explorer não altera o banco. | Use o adaptador Bun para gravações e `SqliteUsageRepository` em Node para consultas somente de leitura. |
| OTLP e transcript são fontes complementares. | Ambos são gravados como chegam em `source_`. Lacunas de recebimento do OTLP aparecem em `/health`. Uma linha de transcript só entra com o fim da linha (`\n`), ou se for JSON completo. |
| Eventos de ferramenta têm identidade própria. | `tool_result` e `tool_decision` são identificados por `tool_use_id`, não por `request_id`, para que várias ferramentas de uma mesma requisição não colapsem. |
| Os registros nativos têm identidade estável. | Prefira `request_id` ou `client_request_id`. Use timestamp, sequência e prompt como fallback. Preserve a escrita idempotente. |

O collector só converte os eventos conhecidos. Ignore nomes de evento não suportados. Rejeite registros sem identidade de sessão ou de evento. A resposta confirma a gravação após a transação. Retorne `503` com `Retry-After` quando o SQLite falhar.

## Onde implementar mudanças

- Adicione a leitura de um atributo ou evento OTLP em `collector/src/normalize.ts`. Mantenha a conversão explícita e aceite apenas os campos necessários.
- Altere `docs/schema.sql` primeiro e copie-o para `packages/storage/src/telemetry.sql`. O teste `packages/storage/tests/schema-sync.test.ts` falha se as duas cópias divergirem.
- Para um campo novo em `usage_`, altere a derivação em `collector/src/usage/` e suba `TRANSFORM_VERSION`. Para um campo novo na tela, atualize `packages/contracts/src/usage.ts` e `packages/storage/src/node.ts`.
- Coloque uma função em `packages/utils/` só quando mais de uma área compartilhar a mesma regra. Mantenha o parser específico do OTLP no collector.
- Altere `packages/storage/src/source.ts` para gravações de `source_`. Altere `packages/storage/src/node.ts` para consultas do Explorer.
- Altere a inicialização versionada em `packages/storage/src/bun.ts` quando uma mudança exigir migração. Execute a migração em transação e preserve as tabelas de memória existentes.
- Altere a ingestão de eventos do Claude Code em `collector/src/normalize.ts`. Os hooks de `scripts/` não emitem telemetria; mantenha entradas de evento em `scripts/hooks/` e lógica de política em `scripts/core/`.
- Para criar um hook TypeScript, adicione uma entrada em `scripts/hooks/<event>/`. Use `runHook` de `scripts/infrastructure/hook-runtime.ts` com um evento explícito e um handler. Registre o comando em `settings.json` do diretório de configuração.
- Mantenha a ordem dos handlers nos dispatchers de Bash e `PostToolUse`. Eles compartilham estado e transformações.
- Não execute os handlers de uma lista em paralelo. Preserve os dispatchers existentes. Não os substitua por um roteador genérico.
- Atualize a interface e a interpretação dos dados em `explorer/`. Consulte a [arquitetura do Explorer](../explorer/ARCHITECTURE.md) antes de mudar o contrato de leitura.
- Consulte a [arquitetura dos scripts](../scripts/ARCHITECTURE.md) antes de alterar captura, memória, políticas ou a ordem dos hooks.
- Ao adicionar um subpath importável a um workspace, declare-o em `package.json` do pacote. Use o caminho `@hstack/<package>/<subpath>` nos consumidores.

Ao persistir um campo novo, revise o contrato, a normalização, o esquema, a gravação e a consulta. Não adicione campos sensíveis só porque o exporter os envia.

## Executar e verificar

Execute os comandos na raiz `internal/`. O collector escuta em `127.0.0.1:4318` por padrão. Se você alterar `HSTACK_COLLECTOR_PORT`, altere também `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`.

```sh
bun run collector
bun test collector/tests
bun test scripts/tests
bun run typecheck
```
