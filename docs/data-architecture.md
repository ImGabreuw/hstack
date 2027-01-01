# Arquitetura de dados da telemetria

Status: aprovada e implementada (etapas 1 a 5). Os nove detectores preenchem `report_finding`, e o Explorer mostra os achados na seção Report. Este documento explica as camadas e as decisões. O [modelo relacional](data-model.md) descreve as tabelas, e o [schema.sql](schema.sql) contém o DDL.

A arquitetura responde a duas perguntas:

- Onde posso reduzir o consumo de tokens?
- Como uso o Claude Code, e em que tipo de trabalho?

## Os dados passam por três camadas

```mermaid
flowchart LR
  OTEL[OpenTelemetry] --> SOURCE
  JSONL[Transcripts .jsonl] --> SOURCE
  SOURCE["source_<br/>o que foi coletado"] --> USAGE["usage_<br/>o que aconteceu"]
  USAGE --> REPORT["report_<br/>o que analisar"]
  USAGE --> EXPLORER[Explorer]
  REPORT --> EXPLORER
```

| Prefixo | Conteúdo | Exemplo | Retenção sugerida |
| --- | --- | --- | --- |
| `source_` | Registros originais, sem interpretação | Uma linha do transcript | 30 dias |
| `usage_` | Fatos do uso, sem repetição e com as duas fontes unidas | Uma requisição, um prompt, uma chamada de ferramenta | 365 dias |
| `report_` | Resumos prontos para o Explorer | Tokens por dia e por projeto | 365 dias |

Um quarto prefixo, `processing_`, controla o trabalho entre as camadas. Ele não guarda dados de uso.

O Explorer nunca lê `source_`. As tabelas `report_` podem ser apagadas e refeitas a partir de `usage_`.

## A camada do meio une as duas fontes

O OpenTelemetry (OTel) e o transcript descrevem os mesmos fatos, mas cada um tem lacunas.

| Informação | OTel | Transcript |
| --- | --- | --- |
| Tokens por requisição | Sim | Sim |
| Requisições auxiliares, como sugestões de prompt | Sim | Não |
| Duração e bloqueios de hooks | Sim | Não |
| Projeto, branch e título da sessão | Não | Sim |
| Itens que ocupam o contexto | Não | Sim |
| Rules carregadas e skills listadas | Não | Sim |

Sem `usage_`, cada resumo teria de repetir a união e a remoção de duplicatas. O risco é concreto. Uma resposta do modelo ocupa várias linhas do transcript, e todas repetem o mesmo consumo. A soma por linha dá 531 milhões de tokens lidos do cache. O valor correto é 197 milhões.

## Padrões que sustentam o desenho

| Padrão | Essência | Uso nesta proposta |
| --- | --- | --- |
| [Arquitetura medalhão](https://www.databricks.com/glossary/medallion-architecture) | O dado bruto fica separado do dado limpo e do dado agregado. | As três camadas |
| [Camadas do dbt](https://docs.getdbt.com/best-practices/how-we-structure/1-guide-overview) | Cada camada depende só da anterior. | O fluxo em um só sentido |
| [Modelagem dimensional](https://www.kimballgroup.com/data-warehouse-business-intelligence-resources/kimball-techniques/dimensional-modeling-techniques/) | Cada tabela declara o que uma linha representa. | As tabelas `usage_` |
| [Engenharia de dados funcional](https://maximebeauchemin.medium.com/functional-data-engineering-a-modern-paradigm-for-batch-data-processing-2327ec32c42a) | O original não muda, e repetir o processamento dá o mesmo resultado. | O reprocessamento por sessão |
| [Materialized View](https://learn.microsoft.com/en-us/azure/architecture/patterns/materialized-view) | O resumo é descartável porque a origem permite refazê-lo. | As tabelas `report_` |
| [CQRS](https://martinfowler.com/bliki/CQRS.html) | A escrita e a leitura usam modelos diferentes. | O collector escreve, e o Explorer só lê |

Rejeitei três alternativas:

- **Só duas camadas.** Cada resumo teria de unir as fontes por conta própria.
- **Event Sourcing.** O formato do transcript é interno do Claude Code e muda entre versões. Ele não serve como evento de domínio.
- **DuckDB ou Parquet.** Os transcripts somam 59 MB. O SQLite atende a esse volume.

## Decisões

### A sessão é reprocessada inteira

O OTel e o transcript chegam em momentos diferentes. Quando chega um dado novo, o collector refaz todas as linhas daquela sessão. Um dado atrasado ou repetido leva ao mesmo resultado. O protótipo carregou todas as sessões em menos de 2 segundos.

### O original é guardado

A [documentação do Claude Code](https://code.claude.com/docs/en/monitoring-usage) avisa que o formato do transcript muda entre versões. Com a linha original, um erro de interpretação pode ser corrigido e reprocessado.

### A telemetria ganha um arquivo próprio

Os dados ficam em `telemetry.sqlite`. O `state.sqlite` continua com a memória dos hooks. Os hooks esperam no máximo 350 ms pelo banco, e o processamento da telemetria não pode atrasá-los.

### O conteúdo fica só em `source_`

Os originais contêm prompts, comandos e respostas, e podem conter segredos. Eles seguem estas regras:

- O arquivo só pode ser lido pelo seu usuário.
- Os identificadores de conta são descartados na coleta.
- As camadas `usage_` e `report_` guardam nomes, tamanhos, caminhos e tokens. As exceções são o título da sessão e o nome do programa em comandos Bash.

### O status line sai do modelo

A extensão do VS Code não executa o status line. As tabelas `quota_samples` e `context_samples` estão vazias. O tamanho do contexto passa a vir das requisições. O percentual de quota da assinatura deixa de existir, porque nenhuma das duas fontes o informa.

## Regras atuais que mudam

A [arquitetura do collector](../internal/collector/ARCHITECTURE.md) proíbe hoje parte desta arquitetura. A implementação muda três regras:

| Regra atual | Regra proposta |
| --- | --- |
| Não guardar prompts, argumentos nem respostas | Guardar o original em `source_` por 30 dias |
| Usar um só arquivo SQLite | Usar `telemetry.sqlite` para a telemetria |
| Usar o OTel como única fonte | Usar o OTel e o transcript |

As tabelas `usage_` e `report_` não guardam custo em dólar. Os relatórios comparam o consumo em tokens.

## Etapas

| Etapa | Entrega |
| --- | --- |
| 1 | O collector grava o OTel em `source_`. |
| 2 | O collector lê os transcripts, inclusive os existentes. |
| 3 | As tabelas `usage_` são preenchidas. |
| 4 | As tabelas `report_` são preenchidas. |
| 5 | O Explorer lê o novo banco. As tabelas antigas, o status line e o painel de quota são removidos. |
