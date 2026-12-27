# Harness para Claude Code

## TLDR

Este harness adiciona hooks ao Claude Code para aplicar regras, registrar observações da sessão e recuperar contexto local. Ele guarda os dados em SQLite. O Explorer mostra a configuração ativa e os dados de uso de tokens.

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
		"HARNESS_MEMORY": "off",
		"HARNESS_SESSION_START_MAX_CHARS": "4000"
	}
}
```

As variáveis abaixo controlam os recursos principais.

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `HARNESS_MEMORY` | `on` | Use `off` para desligar gravação de memória e recuperação de contexto. |
| `HARNESS_STATE_DIR` | `${XDG_STATE_HOME:-$HOME/.local/state}/harness-bun` | Define o diretório do banco SQLite. |
| `HARNESS_SESSION_START_CONTEXT` | `on` | Use `off` para impedir a inclusão de contexto no início da sessão. |
| `HARNESS_SESSION_START_MAX_CHARS` | `8000` | Limita o contexto incluído a até 20.000 caracteres. Use `0` para não incluir contexto. |
| `HARNESS_RETENTION_DAYS` | `30` | Define por quantos dias a memória fica disponível para recuperação e limpeza. Aceita de 1 a 3650. |
| `HARNESS_CAPTURE_PROMPTS` | `0` | Defina como `1` para gravar pedidos recentes curtos. O mascaramento não garante a remoção de todo texto sensível. |
| `HARNESS_INPUT_MAX_BYTES` | `1048576` | Reduz o limite de entrada dos hooks. O limite máximo é 1 MiB. |
| `CLAUDE_HOOK_INPUT_IDLE_TIMEOUT_MS` | `3000` | Define o tempo máximo de espera sem dados durante a leitura. Use `0` para desativar o limite. |
| `HARNESS_TELEMETRY` | `on` | Use `off` para desligar a gravação local de telemetria. |
| `HARNESS_TELEMETRY_RETENTION_DAYS` | `90` | Define por quantos dias os dados de telemetria ficam armazenados. Aceita de 1 a 3650. |
| `HARNESS_COLLECTOR_PORT` | `4318` | Define a porta local do coletor de telemetria. |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | `http://127.0.0.1:4318/v1/logs` | Define o endereço do coletor. Altere esta variável junto com `HARNESS_COLLECTOR_PORT`. |
| `HARNESS_EXPLORER_PORT` | `4173` | Define a porta local do Explorer. |

Use `off`, `0`, `false` ou `disabled` para desligar `HARNESS_MEMORY`, `HARNESS_SESSION_START_CONTEXT` e `HARNESS_TELEMETRY`.

Para desligar também o envio de telemetria pelo Claude Code, defina `CLAUDE_CODE_ENABLE_TELEMETRY` como `0` em `settings.json`.

## Como usar no Claude Code

1. Instale Bun 1.4.5 ou posterior. Instale Node.js 24 ou posterior para usar o Explorer.
2. Mantenha `harness/` dentro do diretório de configuração do Claude Code. O padrão é `~/.claude`.
3. Instale as dependências do harness:

   ```sh
   cd "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/harness"
   bun install --frozen-lockfile
   ```

4. Confirme que `settings.json`, no diretório de configuração do Claude Code, contém o registro de hooks deste repositório. Os comandos do registro apontam para `harness/scripts/hooks` e executam os arquivos com Bun.
5. Inicie Claude Code no projeto com `claude`. Os hooks rodam automaticamente nos eventos registrados em `settings.json`.

Se você usa outro diretório de configuração, defina `CLAUDE_CONFIG_DIR` antes de iniciar Claude Code. Mantenha `settings.json` e `harness/` nesse diretório.

### Coletar e consultar telemetria

O coletor não inicia junto com Claude Code. Para coletar telemetria, execute este comando na pasta `harness` e mantenha o processo ativo:

```sh
bun run collector
```

Em outro terminal, inicie o Explorer:

```sh
bun run explorer
```

Abra <http://127.0.0.1:4173> no navegador. O `settings.json` deste repositório já configura o Claude Code para enviar logs ao coletor local na porta `4318`.

## Arquitetura

Consulte os guias para entender os limites entre as áreas e as regras para novas mudanças.

- [Scripts](scripts/ARCHITECTURE.md) descreve os eventos do Claude Code, os dispatchers, a memória e as políticas dos hooks.
- [Collector](collector/ARCHITECTURE.md) descreve a entrada OTLP, a normalização e a persistência de telemetria.
- [Explorer](explorer/ARCHITECTURE.md) descreve o scanner, as rotas, as consultas e a interface.
