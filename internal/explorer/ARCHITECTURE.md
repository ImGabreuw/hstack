# Arquitetura do Explorer

Este documento registra os limites e as decisões do Explorer. Use-o ao alterar a leitura de arquivos, as rotas, o modelo do grafo, as consultas de uso ou a interface. Os caminhos de código são relativos a `internal/`.

## Responsabilidade e fluxo de dados

O Explorer é uma aplicação local somente de leitura. Ele monta um grafo estático da configuração ativa do Claude Code e consulta a telemetria gravada no banco compartilhado.

```mermaid
flowchart LR
  Files[Configuração ativa] --> GraphRoute[explorer/src/app/api/graph/route.ts]
  GraphRoute --> Scanner[explorer/src/scanner/]
  Scanner --> GraphUI[Interface do grafo]
  SQLite[state.sqlite] --> UsageRoute[explorer/src/app/api/usage/route.ts]
  UsageRoute --> Repository[packages/storage/src/node.ts]
  Repository --> UsageUI[Interface de uso]
```

| Diretório ou arquivo | Responsabilidade |
| --- | --- |
| `explorer/src/start.ts` | Resolve a raiz e a porta, depois inicia Next.js na interface local. |
| `explorer/src/scanner/` | Lê arquivos permitidos e extrai nós, relações e diagnósticos. `index.ts` orquestra. `options.ts` guarda escopo e limites, `files.ts` lê o disco, `classify.ts` define os tipos de nó, `references.ts` resolve alvos, `extractors/` tem um extrator por formato e `analyses.ts` deriva achados do grafo pronto. |
| `explorer/src/app/api/` | Expõe rotas GET locais para o grafo, os dados de uso e a saúde do collector (`/api/collector-health`, consultado a cada 3 s). |
| `explorer/src/lib/collector-health.ts` | Valida a saúde do collector e conta falhas consecutivas. Alerta uma vez por queda, após 3 falhas seguidas. |
| `explorer/src/request.ts` | Valida respostas da API antes que a interface as use. |
| `explorer/src/lib/` | Guarda os tipos do grafo e transformações sem estado da interface. |
| `explorer/src/hooks/use-polling-resource.ts` | Controla atualizações periódicas, cancelamento, dados antigos e erros da API. |
| `explorer/src/app/(explorer)/` | Rotas do Next.js (`/`, `/usage`, `/sessions`, `/sessions/[id]`, `/diagnostics`, `/report`). Cada página lê `searchParams` no servidor e passa os filtros como props. O layout compartilhado fica em `(explorer)/layout.tsx`. |
| `explorer/src/features/` | Uma pasta por tela, com o componente da tela e os hooks dela. `shell/` guarda o cabeçalho, o contexto global e os filtros. Não há componente central com estado da interface. |
| `explorer/src/lib/filters.ts` | Valida `days` e `project` vindos da URL. Valores inválidos viram o padrão. |
| `explorer/src/components/ui/` | Peças de interface reutilizáveis. `icon.tsx` mapeia nomes semânticos para ícones do Lucide. |
| `packages/contracts/` | Define tipos compartilhados de uso e sessão. |
| `packages/storage/src/node.ts` | Lê `telemetry.sqlite` em modo somente de leitura, pelas tabelas `usage_` e `report_`. |
| `collector/` e `scripts/` | Gravam telemetria. O Explorer não altera esses dados. |

## Decisões que devem permanecer

| Decisão | Regra para mudanças futuras |
| --- | --- |
| O Explorer é local e somente de leitura. | Mantenha as rotas em GET, valide o host com `isLocalRequest` e não adicione gravações ao banco ou à configuração. |
| As rotas usam o runtime Node.js. | Mantenha `runtime = 'nodejs'`. O leitor SQLite usa `node:sqlite` em modo somente de leitura. |
| O scanner trata arquivos como dados. | Não execute código lido. Mantenha limites de tamanho e de diretório, e proteja a raiz contra links simbólicos externos por padrão. |
| O scanner descreve o estado atual dos arquivos. | Não trate o grafo como histórico de sessões. Wikilinks são uma convenção do Explorer, não um recurso de importação do Claude Code. |
| O grafo usa caminhos relativos à raiz como identificadores. | Use `id` como identidade. `label` é texto de apresentação e pode se repetir. Mantenha `type`, `evidence` e `condition` ao adicionar relações. |
| A análise é estática. | Registre relações que o scanner prova pelo texto e pela sintaxe. Não simule código dinâmico. Não afirme que uma referência foi carregada durante a execução. |
| Estimativas de tokens são aproximadas. | O scanner estima bytes divididos por quatro para arquivos Markdown. Mostre a estimativa como referência, não como tokenização real. |
| O Explorer lê só `usage_` e `report_`. | `source_` guarda os dados brutos do coletor e nunca é lido pela interface. Tokens de tela vêm das métricas nativas (`usage_metric_point`). Preserve avisos de cobertura, dados ausentes e limites de consulta. |
| O título da sessão vem do transcript. | O coletor grava o último `ai-title` em `usage_session.title`. Sessões sem título aparecem com um rótulo curto derivado do id. |
| O detalhe da sessão é uma linha do tempo de telemetria. | `GET /api/session` monta a timeline a partir de `usage_tool_call`, `usage_component_invocation`, `usage_context_item`, `usage_hook_run`, `usage_api_error`, `usage_compaction` e `usage_thread`. A interface mostra uma tabela agrupada por prompt, com uma linha por atividade: tipo, nome, início e duração (medidos a partir do começo da sessão) e status. Cada prompt expande e recolhe. `timelineRows` monta as linhas e `timelineTree` agrupa cada prompt como linha-pai. A tabela usa o TanStack Table v9 (`tableFeatures` com sorting, column filtering e expanded row model), no padrão do Data Table do shadcn: `column.toggleSorting` no cabeçalho e `column.setFilterValue` nos filtros. `filterFromLeafRows` mantém um prompt quando uma de suas atividades casa, e a ordenação vale dentro de cada prompt. Texto de comando não é armazenado, então a timeline mostra só o nome da ferramenta. |
| A interface valida respostas antes de renderizar. | Atualize `explorer/src/request.ts` quando o formato da API mudar. Preserve estados de carregamento, erro e dados antigos no hook de polling. |

O scanner percorre `CLAUDE.md`, `settings.json`, `rules/`, `skills/`, `agents/`, `commands/`, `internal/scripts/` e `projects/*/memory/`. Ele cria nós para arquivos Markdown, TypeScript, JSON, YAML, texto e shell de até 1 MiB. Arquivos maiores viram um diagnóstico. Uma falha em um extrator vira diagnóstico daquele arquivo, sem derrubar o grafo. Um link para um arquivo que existe fora do escopo não gera relação nem diagnóstico.

A extração de relações reconhece links Markdown, wikilinks, imports de instrução e metadados YAML do cabeçalho Markdown. Ela também lê o registro de hooks em `settings.json` e imports literais de TypeScript. O scanner registra referências ausentes e ambíguas como diagnósticos.

As relações de hooks vêm do registro literal em `settings.json` e das chamadas literais que o scanner reconhece nos dispatchers. Se uma mudança de runtime introduzir outro formato de registro, atualize `scanner/extractors/` e os testes do scanner. Não infira a execução de chamadas dinâmicas.

A página do grafo mostra um único grafo de conhecimento com todos os arquivos e relações do scanner. `knowledgeGraph`, em `lib/graph-model.ts`, remove apenas o nó de runtime (`runtime:claude`), que ligaria cada rule e skill ao Claude Code e transformaria o grafo em uma estrela. Os tipos de nó (rules, skills, memória, eventos, hooks, módulos) são filtros na própria página. Por padrão, arquivos sem relação ficam ocultos, e o botão "Orphans" os mostra. O scanner lê a memória persistente em `projects/*/memory/` e não abre o restante de `projects/`, onde ficam os transcripts. Uma skill tem relação `bundles` com os arquivos do seu diretório.

O desenho segue o grafo do Obsidian: `features/graph/scene.ts` roda a simulação de forças (`d3-force`) em um canvas, com zoom, arrasto e destaque de vizinhos. O React só entrega dados e opções à cena. Os nós mantêm a posição quando o polling atualiza o grafo.

## Onde implementar mudanças

- Para adicionar um tipo de nó ou relação, atualize `explorer/src/lib/graph-types.ts`, a extração em `explorer/src/scanner/` (um tipo de nó é uma linha em `classify.ts`, um formato novo é um `Extractor` registrado em `index.ts`) e a validação em `explorer/src/request.ts`.
- Para alterar filtros, associações ou layout do grafo, atualize `explorer/src/lib/graph-model.ts` ou os componentes em `explorer/src/features/graph/`. Mantenha regras de apresentação fora do scanner.
- Para mostrar um novo detector ou mudar um limiar, edite `packages/contracts/src/findings.ts` e suba `DETECTOR_VERSION`. A seção Report lê esse catálogo. Se o detector medir um tamanho por unidade, adicione a consulta de amostras em `packages/storage/src/findings-read.ts`. O histograma é calculado em `packages/storage/src/histogram.ts`. O gráfico é desenhado em `src/features/report/distribution-chart.tsx` com os componentes de chart do shadcn/ui (`src/components/ui/chart.tsx`, sobre Recharts).
- Para adicionar uma métrica de uso, atualize `Usage` em `packages/contracts/src/usage.ts`, a consulta em `packages/storage/src/node.ts`, a rota de uso e as telas que exibem o resultado.
- Para adicionar filtros à API de uso, valide e limite os parâmetros em `explorer/src/app/api/usage/route.ts`. Mantenha SQL no repositório de storage. Não coloque SQL na rota ou nos componentes.
- Para adicionar outra rota, mantenha a resposta no servidor, valide a origem local e crie um parser correspondente em `explorer/src/request.ts`.
- Para adicionar captura de telemetria, use `collector/` para dados OTLP. Os hooks de `scripts/` não gravam telemetria. Não leia transcripts ou argumentos de ferramentas na interface.
- Para criar um hook TypeScript, adicione uma entrada em `scripts/hooks/<event>/`. Use `runHook` de `scripts/infrastructure/hook-runtime.ts` com um evento explícito e um handler. Registre o comando em `settings.json` do diretório de configuração.
- Coloque regras em `scripts/core/` e acesso ao sistema ou integrações compartilhadas em `scripts/infrastructure/`.
- Mantenha a ordem dos handlers nos dispatchers de Bash e `PostToolUse`. Eles compartilham estado e transformações.
- Não execute os handlers de uma lista em paralelo. Preserve os dispatchers existentes. Não os substitua por um roteador genérico.
- Use `packages/contracts/` para tipos compartilhados. Use `packages/storage/` para esquema e acesso ao SQLite. Use `packages/utils/` para lógica realmente compartilhada.
- Ao adicionar um subpath importável a um workspace, declare-o em `package.json` do pacote. Use o caminho `@hstack/<package>/<subpath>` nos consumidores.

## Executar e verificar

Execute os comandos na raiz `internal/`. O Explorer usa Node.js 24 ou posterior e escuta em `127.0.0.1:4173` por padrão. `HSTACK_EXPLORER_PORT` altera a porta.

```sh
bun run explorer
bun test explorer/tests
bun run typecheck
```

Consulte a [arquitetura do collector](../collector/ARCHITECTURE.md) para as decisões de ingestão e gravação de telemetria. Consulte a [arquitetura dos scripts](../scripts/ARCHITECTURE.md) para eventos, dispatchers, memória e políticas dos hooks.
