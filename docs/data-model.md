# Modelo relacional da telemetria

Status: aprovada e implementada (etapas 1 a 5). Os nove detectores preenchem `report_finding`, e o Explorer mostra os achados na seção Report. Esta referência descreve o que cada tabela representa. O [schema.sql](schema.sql) contém todas as colunas, e a [arquitetura](data-architecture.md) explica as decisões.

Os diagramas mostram as chaves e as colunas principais.

## Visão geral

```mermaid
erDiagram
  usage_project ||--o{ usage_session : "tem"
  usage_session ||--|{ usage_thread : "tem"
  usage_session ||--o{ usage_prompt : "recebe"
  usage_prompt |o--o{ usage_request : "causa"
  usage_thread |o--o{ usage_request : "envia"
  usage_request |o--o{ usage_tool_call : "pede"
  usage_thread ||--o{ usage_context_item : "acumula"
  usage_thread ||--o{ usage_compaction : "sofre"
  usage_thread ||--o{ usage_component_listing : "lista"
  usage_prompt |o--o{ usage_component_invocation : "invoca"
  usage_component ||--o{ usage_component_listing : "aparece em"
  usage_component ||--o{ usage_component_invocation : "aparece em"
  usage_component |o--o{ usage_context_item : "ocupa"
```

## Dados coletados

```mermaid
erDiagram
  source_otel_resource ||--o{ source_otel_record : "emite"
  source_transcript_file ||--o{ source_transcript_line : "contém"
  source_otel_resource {
    INTEGER resource_id PK
    TEXT payload
  }
  source_otel_record {
    INTEGER record_id PK
    INTEGER resource_id FK
    TEXT signal
    TEXT name
    TEXT session_id
    TEXT payload
  }
  source_transcript_file {
    INTEGER file_id PK
    TEXT path
    TEXT kind
    TEXT session_id
    INTEGER byte_offset
  }
  source_transcript_line {
    INTEGER file_id PK, FK
    INTEGER byte_offset PK
    TEXT line_type
    BLOB payload
  }
```

| Tabela | Uma linha é |
| --- | --- |
| `source_otel_resource` | Um conjunto de atributos do processo que enviou a telemetria |
| `source_otel_record` | Um evento ou um ponto de métrica recebido |
| `source_transcript_file` | Um arquivo `.jsonl` e o ponto em que a leitura parou |
| `source_transcript_line` | Uma linha original do arquivo |

A coluna `session_id` liga `source_` a `usage_`. Não há chave estrangeira porque os originais expiram antes.

## Sessões, prompts e requisições

```mermaid
erDiagram
  usage_project ||--o{ usage_session : "tem"
  usage_session ||--|{ usage_thread : "tem"
  usage_session ||--o{ usage_prompt : "recebe"
  usage_prompt |o--o{ usage_request : "causa"
  usage_thread |o--o{ usage_request : "envia"
  usage_request |o--o{ usage_tool_call : "pede"
  usage_tool_call ||--o{ usage_tool_call_resource : "acessa"
  usage_resource ||--o{ usage_tool_call_resource : "é acessado em"
  usage_session ||--o{ usage_hook_run : "executa"
  usage_session ||--o{ usage_api_error : "registra"
  usage_project {
    INTEGER project_id PK
    TEXT root_path UK
  }
  usage_session {
    TEXT session_id PK
    INTEGER project_id FK
    TEXT title
    TEXT entrypoint
    INTEGER started_at
  }
  usage_thread {
    TEXT thread_id PK
    TEXT session_id FK
    TEXT parent_thread_id FK
    TEXT kind
  }
  usage_prompt {
    TEXT prompt_id PK
    TEXT session_id FK
    INTEGER prompt_seq
    TEXT prompt_source
    TEXT permission_mode
    TEXT git_branch
  }
  usage_request {
    TEXT request_id PK
    TEXT thread_id FK
    TEXT prompt_id FK
    INTEGER thread_seq
    TEXT model
    TEXT query_class
    INTEGER input_tokens
    INTEGER output_tokens
    INTEGER cache_read_tokens
    INTEGER cache_write_tokens
    INTEGER context_tokens
  }
  usage_tool_call {
    TEXT tool_use_id PK
    TEXT request_id FK
    TEXT prompt_id FK
    INTEGER tool_component_id FK
    INTEGER result_chars
    TEXT outcome
  }
  usage_resource {
    INTEGER resource_id PK
    TEXT kind
    TEXT locator
  }
  usage_tool_call_resource {
    TEXT tool_use_id PK, FK
    INTEGER resource_id PK, FK
    TEXT access PK
  }
  usage_hook_run {
    TEXT hook_run_id PK
    TEXT session_id FK
    INTEGER component_id FK
    INTEGER blocking_count
  }
  usage_api_error {
    TEXT error_id PK
    TEXT session_id FK
    TEXT status_code
  }
```

| Tabela | Uma linha é |
| --- | --- |
| `usage_project` | Um diretório de projeto |
| `usage_session` | Uma sessão do Claude Code |
| `usage_thread` | Uma janela de contexto: a conversa principal ou a execução de um subagent |
| `usage_prompt` | Um prompt e tudo o que ele causou |
| `usage_request` | Uma requisição à API |
| `usage_tool_call` | Uma chamada de ferramenta |
| `usage_resource` | Um arquivo ou um site acessado |
| `usage_tool_call_resource` | O acesso de uma chamada a um recurso |
| `usage_hook_run` | Uma execução dos hooks de um evento |
| `usage_api_error` | Um erro da API |
| `usage_metric_point` | Um total enviado pelo OTel, usado só para conferir a soma das requisições |

O `prompt_id` é o mesmo valor do `prompt.id` do OTel e do `promptId` do transcript. O Claude Code também inicia prompts sozinho, e `prompt_source` identifica a origem. O trabalho de um subagent usa o `prompt_id` do prompt que o iniciou.

## Componentes: listado, carregado e invocado

Um componente é uma skill, uma rule, um agent, um hook, uma ferramenta, um comando, um arquivo de memória ou um servidor MCP. Ele pode estar em três situações, e cada uma tem um custo diferente:

| Situação | O que está no contexto | Tabela |
| --- | --- | --- |
| Listado | Só o nome e a descrição. O modelo sabe que o componente existe. | `usage_component_listing` |
| Carregado | O conteúdo completo, como o corpo do `SKILL.md` ou o texto da rule. | `usage_context_item` |
| Invocado | Você, o modelo ou outra skill acionou o componente. | `usage_component_invocation` |

```mermaid
flowchart LR
  subgraph Skill
    A[Listada no início da sessão] -->|invocada| B[Corpo carregado]
  end
  subgraph Rule
    C[Início da sessão ou arquivo compatível com paths] --> D[Texto carregado]
  end
  subgraph Agent
    E[Listado no início da sessão] -->|invocado| F[Executa em outra janela de contexto]
  end
```

Uma skill listada e não invocada **não teve o corpo carregado**. Ela custou só a descrição, em todas as requisições da sessão. Uma rule nunca é listada nem invocada: ela é carregada inteira.

As requisições não são ligadas a uma skill. O OTel desta instalação não envia o skill ativo no `api_request`, então `usage_request.skill_component_id` fica nulo. Para uma skill, o consumo aparece como invocações e como tokens que o corpo dela manteve no contexto.

```mermaid
erDiagram
  usage_component ||--o{ usage_component_listing : "é listado em"
  usage_component ||--o{ usage_component_invocation : "é invocado em"
  usage_component |o--o{ usage_context_item : "é carregado em"
  usage_component {
    INTEGER component_id PK
    TEXT kind
    TEXT name
    TEXT origin
    TEXT plugin
  }
  usage_component_listing {
    TEXT thread_id PK, FK
    INTEGER component_id PK, FK
    INTEGER listing_chars
    INTEGER listed_at
  }
  usage_component_invocation {
    TEXT invocation_id PK
    INTEGER component_id FK
    TEXT prompt_id FK
    TEXT tool_use_id FK
    TEXT invoked_by
  }
  usage_context_item {
    INTEGER item_id PK
    INTEGER component_id FK
    TEXT content_hash
    INTEGER attributed_tokens
  }
```

**Limite.** Os dados mostram que um conteúdo foi carregado. Eles não mostram se o modelo o considerou na resposta. Por isso, o modelo de dados usa "nunca invocada" para skills e não classifica rules como "não usadas".

A coluna `content_hash` muda quando o conteúdo carregado muda. Ela permite comparar o custo de uma rule antes e depois de uma edição.

## Janela de contexto

A API recebe o contexto inteiro a cada requisição. Um item que permanece no contexto é processado de novo em todas elas. Duas tabelas descrevem essa ocupação:

| Tabela | Uma linha é |
| --- | --- |
| `usage_context_item` | Um bloco que entrou no contexto, com o tamanho e o período em que ficou |
| `usage_compaction` | Uma compactação, que resume a conversa e encerra os itens anteriores |

```mermaid
erDiagram
  usage_thread ||--o{ usage_request : "envia"
  usage_thread ||--o{ usage_context_item : "acumula"
  usage_thread ||--o{ usage_compaction : "sofre"
  usage_request |o--o{ usage_context_item : "recebe pela primeira vez"
  usage_tool_call |o--o{ usage_context_item : "produz"
  usage_context_item {
    INTEGER item_id PK
    TEXT thread_id FK
    TEXT prompt_id FK
    TEXT tool_use_id FK
    TEXT category
    INTEGER attributed_tokens
    INTEGER first_thread_seq FK
    INTEGER last_thread_seq
    INTEGER carried_tokens
  }
  usage_compaction {
    TEXT compaction_id PK
    TEXT thread_id FK
    TEXT trigger
    INTEGER next_thread_seq
    INTEGER pre_tokens
    INTEGER post_tokens
  }
```

### Um exemplo real

Uma leitura do arquivo `dispatch-post-tool-use.ts` gerou esta linha:

| Coluna | Valor | Significado |
| --- | --- | --- |
| `category` | `tool_result` | O bloco é o resultado de uma ferramenta. |
| `attributed_tokens` | 5.762 | Tamanho estimado do bloco |
| `first_thread_seq` | 13 | Entrou na 13ª requisição. |
| `last_thread_seq` | 156 | Saiu depois da 156ª, por causa de uma compactação. |
| `carried_tokens` | 829.728 | 5.762 tokens processados em 144 requisições |

A mesma compactação reduziu o contexto de 372.862 para 52.205 tokens entre duas requisições.

### Origem de cada valor

| Valor | Origem |
| --- | --- |
| Blocos e sua ordem | Transcript |
| Tamanho total do contexto em cada requisição | Tokens medidos pela API |
| Tamanho de cada bloco | Estimativa. O crescimento medido entre duas requisições é dividido entre os blocos que entraram. |
| Período de permanência | Calculado até a compactação seguinte ou até o fim da conversa |
| Compactação | Registro `compact_boundary` do transcript e evento `compaction` do OTel |

A parte do crescimento que nenhum bloco explica recebe a categoria `unattributed`. Assim, o total continua igual ao medido.

`carried_tokens` mede volume processado. A maior parte desse volume costuma vir do cache.

### Categorias

| Grupo | Valores de `category` |
| --- | --- |
| Configuração do Claude Code | `system_prompt`, `tool_schema`, `system_reminder` |
| Sua configuração | `rule`, `memory`, `skill_listing`, `skill_body`, `agent_listing`, `mcp_instructions`, `hook_context` |
| Conversa | `user_prompt`, `model_output`, `tool_input`, `tool_result`, `file_attachment`, `compact_summary` |
| Sem explicação | `unattributed` |

## Resumos para o Explorer

```mermaid
erDiagram
  usage_prompt ||--o| report_prompt : "resume"
  usage_session ||--o| report_session : "resume"
  usage_component ||--o{ report_component_daily : "resume"
  usage_component |o--o{ report_finding : "é alvo de"
  report_prompt {
    TEXT prompt_id PK, FK
    TEXT activity_kind
    INTEGER context_start_tokens
    INTEGER context_end_tokens
  }
  report_session {
    TEXT session_id PK, FK
    TEXT main_activity_kind
    INTEGER prompts
    INTEGER peak_context_tokens
  }
  report_usage_daily {
    TEXT day PK
    INTEGER project_id PK
    TEXT model PK
    TEXT effort PK
    TEXT query_class PK
    TEXT query_source PK
    INTEGER requests
  }
  report_component_daily {
    TEXT day PK
    INTEGER project_id PK
    TEXT activity_kind PK
    INTEGER component_id PK, FK
    INTEGER sessions_listed
    INTEGER sessions_loaded
    INTEGER sessions_invoked
    INTEGER carried_tokens
  }
  report_context_daily {
    TEXT day PK
    INTEGER project_id PK
    TEXT thread_kind PK
    TEXT category PK
    INTEGER carried_tokens
  }
  report_finding {
    TEXT finding_id PK
    TEXT detector
    INTEGER component_id FK
    INTEGER estimated_tokens
    TEXT evidence
  }
```

| Pergunta | Tabela |
| --- | --- |
| O que este prompt causou? | `report_prompt` |
| Quais sessões consumiram mais contexto? | `report_session` |
| Como meu consumo evolui por projeto e modelo? | `report_usage_daily` |
| Quais skills, rules e agents aparecem em cada tipo de trabalho? | `report_component_daily` |
| O que ocupa minha janela de contexto? | `report_context_daily` |
| Onde posso economizar? | `report_finding` |
| As duas fontes concordam? | `report_reconciliation` |

### Tipo de trabalho

A coluna `activity_kind` classifica cada prompt pelas ferramentas usadas. É uma heurística.

| Valor | Trabalho |
| --- | --- |
| `plan` | Planejamento |
| `implement` | Edição de código |
| `debug` | Correção após a falha de um comando |
| `review` | Revisão com uma skill ou um agent |
| `docs` | Edição só de documentação |
| `explore` | Leitura e busca no código |
| `research` | Pesquisa na web |
| `operate` | Execução de comandos sem edição |
| `chat` | Conversa sem ferramentas |

### Oportunidades detectadas

Cada detector gera uma linha em `report_finding` por alvo. `estimated_tokens` é um limite superior do que a causa pode custar. Fica nulo quando a fonte não traz o tamanho.

| `detector` | O que indica | Limiar |
| --- | --- | --- |
| `listed_never_invoked` | Skill ou agent listado em muitas sessões e nunca invocado. O custo é a descrição enviada em cada requisição. | 5 sessões |
| `large_tool_result_kept` | Resultado de ferramenta que ficou no contexto por muitas requisições depois da que o precisou. | 5 mil tokens e 20 requisições |
| `file_reread_unchanged` | Arquivo lido de novo sem escrita entre as leituras. | 2 releituras |
| `cache_rebuilt_mid_session` | Requisição que regravou no cache mais da metade do contexto anterior. | 10 mil tokens gravados |
| `heavy_initial_context` | Sessão cuja primeira requisição já carregava muito contexto, e que o pagou em cada requisição seguinte. | 60 mil tokens |
| `heavy_auxiliary_requests` | Requisições auxiliares (títulos, sugestões, classificadores) com parte grande dos tokens de um projeto. | 25% dos tokens e 20 requisições |
| `verbose_hook_context` | Hook que injeta muito texto em cada execução. | 1.000 caracteres em média, 5 execuções |
| `prolonged_high_context` | Requisições seguidas com contexto acima da linha de alerta, sem compactação. | 150 mil tokens, 10 requisições |
| `repeated_tool_failure` | Ferramenta que falha várias vezes dentro do mesmo prompt. | 3 falhas |

Os limiares e os nomes ficam em `packages/contracts/src/findings.ts`, e o collector e o Explorer leem o mesmo arquivo. Mudar um limiar muda o significado das linhas, então `DETECTOR_VERSION` sobe junto.

Para os detectores que medem um tamanho por unidade (contexto inicial, resultado de ferramenta, injeção de hook, escrita no cache e contexto alto), a seção Report mostra um histograma dessas unidades com o limiar marcado. O eixo tem 12 faixas de mesma largura, e o limiar é a borda de uma delas. As barras a partir do limiar somam as amostras em ou acima dele. O eixo cobre o percentil 99 e 1,5 vez o limiar sempre que possível, com o maior número de faixas inteiras por limiar que caiba. Quando o limiar é um número inteiro de milhares, a largura da faixa também é, e os rótulos saem como 1k, 2k. A altura da barra é log10(contagem + 1), para que faixas com poucas amostras continuem visíveis ao lado de faixas grandes. O rótulo sobre a barra mostra a contagem real. Os rótulos do eixo são intervalos, não valores exatos. Se nenhum número couber, o eixo termina em 12 vezes o limiar, e os valores maiores aparecem como excedente.

## Controle do processamento

| Tabela | Uma linha é |
| --- | --- |
| `processing_queue` | Uma sessão com dados novos a processar |
| `processing_run` | Uma execução do processamento e seu resultado |

## O que já foi validado

Em 2026-12-31, um protótipo carregou os transcripts locais nas tabelas `usage_`: 37 sessões, 1.427 requisições e 7.995 itens de contexto. Não houve violação de chave estrangeira. A soma de `carried_tokens` ficou 0,35% acima dos tokens de contexto medidos pela API.

Essa soma confirma o total, não a divisão entre categorias. A divisão depende de uma estimativa de 2,4 caracteres por token.

O protótipo não preencheu as tabelas `report_` e `processing_`, nem as de hooks, erros e métricas. Ele também não registrou as skills invocadas com `/`.
