# hstack

An agent harness for Claude Code: agents, skills, hooks and rules, plus a local telemetry collector that records usage and token metrics for your sessions. Claude Code sends its telemetry to a collector on `127.0.0.1`, so the data stays on your machine.

## Install

Requirements: Claude Code, Bun 1.4.5 or later, Node.js 24 or later, and git.

```sh
git clone https://github.com/ImGabreuw/hstack.git ~/Projects/hstack
claude plugin marketplace add ImGabreuw/hstack
claude plugin install hstack@hstack
bun ~/Projects/hstack/setup/setup.ts
```

## Update

```sh
cd ~/Projects/hstack
git pull
claude plugin marketplace update hstack
claude plugin update hstack@hstack
bun setup/setup.ts
```

Raise `version` in `.claude-plugin/plugin.json` with each change to `agents/`, `skills/`, `hooks/`, `rules/` or
`internal/scripts/`. Restart Claude Code after an update.

## What `setup/setup.ts` does

The plugin manifest cannot declare rules, environment variables or a status line, and it cannot start the collector.
`setup/setup.ts` does those things. It does not install or update the plugin; you do that with the commands above.

It runs these steps and stops at the first one that fails:

1. The installed plugin is `hstack@hstack` at the version of this checkout, and it is enabled.
2. Dependencies of the collector and the Explorer are installed.
3. `~/.claude/settings.json` has no value that conflicts with hstack. A conflict stops the run and changes nothing.
4. `~/.claude/rules/hstack` links to the rules of the installed plugin.
5. The OTEL variables and the status line are written to `~/.claude/settings.json`, then read back and checked.
6. The status line runs.
7. The collector service is installed (systemd on Linux, launchd on macOS).
8. The collector answers its health check on port 4318.

The script exits with 0 only when every step succeeds. Any other exit code means the machine is not configured.

Before the first change to `settings.json`, the original file is copied to `settings.json.before-hstack`.

## Layout

| Path                                                              | Content                                               |
| ----------------------------------------------------------------- | ----------------------------------------------------- |
| `.claude-plugin/`                                                 | Plugin and marketplace manifests                      |
| `agents/`, `skills/`, `hooks/`, `rules/`                          | Plugin components                                     |
| `setup/`                                                          | Install and update script, and the settings it writes |
| `internal/scripts/hooks/`                                         | Hook scripts                                          |
| `internal/collector/`, `internal/explorer/`, `internal/packages/` | Collector, Explorer and shared packages               |

Collected data lives in `~/.local/state/hstack-bun`, outside the repository.

## Explorer

```sh
cd ~/Projects/hstack/internal/
bun run explorer:open
bun run explorer:stop
```
