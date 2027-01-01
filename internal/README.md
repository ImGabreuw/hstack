# Hstack para Claude Code

## TLDR

Este hstack adiciona hooks ao Claude Code para aplicar regras, registrar observações da sessão e recuperar contexto local. Ele guarda os dados em SQLite. O Explorer mostra a configuração ativa e os dados de uso de tokens.

## Recursos

- Aplica regras locais, pede evidências para operações que exigem revisão e protege arquivos de configuração de qualidade.
- Sugere quando compactar o contexto e recupera resumos recentes do mesmo projeto.
- Registra observações e checkpoints locais em SQLite.
- Aplica formatação e checagem de tipos aos arquivos alterados, e audita logs de depuração ao fim de uma resposta.
- Oferece um coletor de telemetria local e uma interface para consultar a configuração e o uso de tokens.

O registro de pedidos curtos fica desligado por padrão. Se você ativá-lo, o sistema tenta mascarar dados sensíveis, mas ainda pode gravar texto sensível.

## Configuração

Defina variáveis de ambiente no shell antes de iniciar Claude Code. Para manter os valores entre sessões, adicione-os ao objeto `env` de `settings.json`.

```json
{
	"env": {
		"HSTACK_MEMORY": "off",
		"HSTACK_SESSION_START_MAX_CHARS": "4000"
	}
}
```

As variáveis abaixo controlam os recursos principais.

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `HSTACK_MEMORY` | `on` | Use `off` para desligar gravação de memória e recuperação de contexto. |
| `HSTACK_STATE_DIR` | `${XDG_STATE_HOME:-$HOME/.local/state}/hstack-bun` | Define o diretório do banco SQLite. |
| `HSTACK_SESSION_START_CONTEXT` | `on` | Use `off` para impedir a inclusão de contexto no início da sessão. |
| `HSTACK_SESSION_START_MAX_CHARS` | `8000` | Limita o contexto incluído a até 20.000 caracteres. Use `0` para não incluir contexto. |
| `HSTACK_RETENTION_DAYS` | `30` | Define por quantos dias a memória fica disponível para recuperação e limpeza. Aceita de 1 a 3650. |
| `HSTACK_CAPTURE_PROMPTS` | `0` | Defina como `1` para gravar pedidos recentes curtos. O mascaramento não garante a remoção de todo texto sensível. |
| `HSTACK_INPUT_MAX_BYTES` | `1048576` | Reduz o limite de entrada dos hooks. O limite máximo é 1 MiB. |
| `CLAUDE_HOOK_INPUT_IDLE_TIMEOUT_MS` | `3000` | Define o tempo máximo de espera sem dados durante a leitura. Use `0` para desativar o limite. |
| `HSTACK_TELEMETRY` | `on` | Use `off` para desligar a gravação local de telemetria. |
| `HSTACK_SOURCE_RETENTION_DAYS` | `30` | Define por quantos dias os registros originais da telemetria e dos transcripts ficam armazenados, inclusive prompts e respostas. Aceita de 1 a 3650. |
| `HSTACK_USAGE_RETENTION_DAYS` | `365` | Define por quantos dias os dados de uso derivados ficam armazenados. Aceita de 1 a 3650. |
| `HSTACK_COLLECTOR_PORT` | `4318` | Define a porta local do coletor de telemetria. |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | `http://127.0.0.1:4318/v1/logs` | Define o endereço do coletor. Altere esta variável junto com `HSTACK_COLLECTOR_PORT`. |
| `HSTACK_EXPLORER_PORT` | `4173` | Define a porta local do Explorer. |

Use `off`, `0`, `false` ou `disabled` para desligar `HSTACK_MEMORY`, `HSTACK_SESSION_START_CONTEXT` e `HSTACK_TELEMETRY`.

Para desligar também o envio de telemetria pelo Claude Code, defina `CLAUDE_CODE_ENABLE_TELEMETRY` como `0` em `settings.json`.

## Como usar no Claude Code

Siga a instalação em [README.md](../README.md). Os hooks chegam pelo plugin (`hooks/hooks.json`) e rodam automaticamente. O script `setup/setup.ts` configura as variáveis OTEL, a status line e as rules em `~/.claude`, e instala o serviço do collector. Veja o [README da raiz](../README.md).

### Coletar e consultar telemetria

O coletor roda como serviço do usuário, instalado por `bun run collector:install`. Para abrir o Explorer, execute na pasta `internal`:

```sh
bun run explorer:open
```

## Arquitetura

Consulte os guias para entender os limites entre as áreas e as regras para novas mudanças.

- [Scripts](scripts/ARCHITECTURE.md) descreve os eventos do Claude Code, os dispatchers, a memória e as políticas dos hooks.
- [Collector](collector/ARCHITECTURE.md) descreve a entrada OTLP, a normalização e a persistência de telemetria.
- [Explorer](explorer/ARCHITECTURE.md) descreve o scanner, as rotas, as consultas e a interface.
