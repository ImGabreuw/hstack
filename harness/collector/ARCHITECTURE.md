# Arquitetura do collector

Este documento registra os limites e as decisões do coletor de telemetria. Use-o ao alterar a entrada OTLP, o armazenamento ou a captura feita pelos hooks. Os caminhos de código são relativos a `harness/`.

## Responsabilidade e fluxo de dados

O collector recebe logs do OpenTelemetry Protocol (OTLP) por HTTP JSON. Ele normaliza os campos permitidos e grava linhas no banco SQLite compartilhado. Ele não executa políticas dos hooks e não serve a interface do Explorer.

Os hooks em `scripts/` não gravam telemetria. O collector é a única fonte: logs e métricas OTLP nativos. Não há fallback por transcript JSON Lines (JSONL).

O collector roda como unidade `systemd --user` (`harness-collector.service`), instalada por `bun run collector:install`. Ela roda com `bun --watch`: qualquer mudança no código do collector ou nos pacotes que ele importa reinicia o processo sozinha, sem comando manual. Ela também reinicia o processo em qualquer falha (`Restart=on-failure`, sem limite de tentativas) e sobe no login. Nenhum hook, script ou comando do Explorer inicia, reinicia ou para o collector: o ciclo de vida fica só com o systemd. Para subir ou atualizar o serviço, rode `bun run collector:install`. Logs: `journalctl --user -u harness-collector`. Não rode outro collector na mesma porta: um processo solto em 4318 impede o serviço de subir e mantém código antigo.

```mermaid
flowchart LR
  Claude[Claude Code] -->|OTLP HTTP JSON| HTTP[collector/src/http.ts]
  HTTP --> Normalize[collector/src/normalize.ts]
  Normalize --> Storage[packages/storage]
  Storage --> Read[packages/storage/src/node.ts]
  Read --> Explorer[Explorer]
```

| Diretório ou arquivo | Responsabilidade |
| --- | --- |
| `collector/src/index.ts` | Lê a configuração, inicia o servidor, limpa registros expirados e fecha recursos. |
| `collector/src/http.ts` | Valida o transporte HTTP, chama a normalização e grava o lote. |
| `collector/src/normalize.ts` | Converte o envelope OTLP desconhecido em linhas de telemetria tipadas. |
| `packages/contracts/` | Define tipos compartilhados entre collector, scripts, armazenamento e Explorer. |
| `packages/utils/` | Guarda configuração e funções compartilhadas de validação e identidade. |
| `packages/storage/` | Inicializa o SQLite, define o esquema e implementa leitores e escritores. |
| `scripts/hooks/` | Fornece entradas associadas a eventos do Claude Code. |
| `scripts/core/` | Mantém políticas e lógica de domínio dos hooks. |
| `scripts/infrastructure/` | Mantém runtime, acesso ao sistema e captura compartilhada de telemetria. |
| `explorer/` | Lê a configuração e o SQLite para apresentar o grafo e o uso registrado. |

## Decisões que devem permanecer

| Decisão | Regra para mudanças futuras |
| --- | --- |
| O serviço é local e de usuário único. | Mantenha o bind em `127.0.0.1`. Rejeite hosts diferentes e requisições com o cabeçalho `Origin`. Não adicione autenticação remota nem exponha o serviço na rede. |
| A entrada aceita OTLP HTTP JSON. | Mantenha `POST /v1/logs`, `GET /health`, conteúdo JSON sem compressão e o limite de 4 MiB. Valide o corpo como `unknown` antes de ler campos. |
| O armazenamento guarda campos permitidos, não o envelope original. | Não persista texto de prompts, argumentos ou respostas de ferramentas, conteúdo de arquivos ou preços. Caminhos locais também podem revelar dados sensíveis. |
| O collector e os hooks usam o mesmo banco. | Use `Store` e as funções de `packages/storage`. Não crie outro arquivo SQLite para telemetria. |
| A leitura do Explorer não altera o banco. | Use o adaptador Bun para gravações e `SqliteUsageRepository` em Node para consultas somente de leitura. |
| A telemetria nativa é a única fonte. | Logs e métricas OTLP nativos são gravados. Não há fallback por transcript. Lacunas de recebimento aparecem em `/health` e em Collector receipts no Explorer. |
| Eventos de ferramenta têm identidade própria. | `tool_result` e `tool_decision` são identificados por `tool_use_id`, não por `request_id`, para que várias ferramentas de uma mesma requisição não colapsem. |
| Os registros nativos têm identidade estável. | Prefira `request_id` ou `client_request_id`. Use timestamp, sequência e turno como fallback. Preserve a escrita idempotente. |

O collector só converte os eventos conhecidos. Ignore nomes de evento não suportados. Rejeite registros sem identidade de sessão ou de evento. A resposta confirma a gravação após a transação. Retorne `503` com `Retry-After` quando o SQLite falhar.

## Onde implementar mudanças

- Adicione a leitura de um atributo ou evento OTLP em `collector/src/normalize.ts`. Mantenha a conversão explícita e aceite apenas os campos necessários.
- Altere `RequestRow` ou `EventRow` em `packages/contracts/src/telemetry.ts` quando scripts, collector, storage ou Explorer precisarem do novo campo.
- Coloque uma função em `packages/utils/` só quando mais de uma área compartilhar a mesma regra. Mantenha o parser específico do OTLP no collector.
- Altere `packages/storage/src/schema.ts` para tabelas de telemetria. Altere `packages/storage/src/telemetry.ts` para gravações. Altere `packages/storage/src/node.ts` para consultas do Explorer.
- Altere a inicialização versionada em `packages/storage/src/bun.ts` quando uma mudança exigir migração. Execute a migração em transação e preserve as tabelas de memória existentes.
- Altere a ingestão de eventos do Claude Code em `collector/src/normalize.ts`. Os hooks de `scripts/` não emitem telemetria; mantenha entradas de evento em `scripts/hooks/` e lógica de política em `scripts/core/`.
- Para criar um hook TypeScript, adicione uma entrada em `scripts/hooks/<event>/`. Use `runHook` de `scripts/infrastructure/hook-runtime.ts` com um evento explícito e um handler. Registre o comando em `settings.json` do diretório de configuração.
- Mantenha a ordem dos handlers nos dispatchers de Bash e `PostToolUse`. Eles compartilham estado e transformações.
- Não execute os handlers de uma lista em paralelo. Preserve os dispatchers existentes. Não os substitua por um roteador genérico.
- Atualize a interface e a interpretação dos dados em `explorer/`. Consulte a [arquitetura do Explorer](../explorer/ARCHITECTURE.md) antes de mudar o contrato de leitura.
- Consulte a [arquitetura dos scripts](../scripts/ARCHITECTURE.md) antes de alterar captura, memória, políticas ou a ordem dos hooks.
- Ao adicionar um subpath importável a um workspace, declare-o em `package.json` do pacote. Use o caminho `@harness/<package>/<subpath>` nos consumidores.

Ao persistir um campo novo, revise o contrato, a normalização, o esquema, a gravação e a consulta. Não adicione campos sensíveis só porque o exporter os envia.

## Executar e verificar

Execute os comandos na raiz `harness/`. O collector escuta em `127.0.0.1:4318` por padrão. Se você alterar `HARNESS_COLLECTOR_PORT`, altere também `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`.

```sh
bun run collector
bun test collector/tests
bun test scripts/tests
bun run typecheck
```
