# hstack

My personal Claude Code setup as a plugin, shared between Linux and macOS: agents, skills, hooks, rules, a local
telemetry collector and the Explorer that shows the collected usage. Machine-specific configuration, such as
company MCP servers, stays in `~/.claude` and is never part of this repository.

## Install

Requirements: Claude Code, Bun 1.4.5 or later, Node.js 24 or later, and git.

```sh
git clone <this repository> ~/Projects/claude-hstack
cd ~/Projects/claude-hstack
bun setup/setup.ts
```

The script is safe to re-run. It:

1. Adds the OTEL variables and the status line to `~/.claude/settings.json`, keeping any value already there.
2. Links `~/.claude/rules/hstack` to `rules/`, because plugins cannot ship rules.
3. Installs the dependencies and the `hstack@hstack` plugin. It also removes the older `hstack@claude-hstack` install, if present.
4. Installs the collector service (systemd on Linux, launchd on macOS).

## Layout

| Path | Content |
| --- | --- |
| `.claude-plugin/` | Plugin and marketplace manifests |
| `agents/`, `skills/`, `hooks/` | Plugin components |
| `rules/` | User rules, linked by the setup script |
| `setup/` | Per-machine setup |
| `hstack/` | Hook scripts, collector, Explorer and shared packages |

Collected data lives in `~/.local/state/hstack-bun`, outside the repository.

## Update

After you change something on one machine, commit and push. On the other machine:

```sh
git pull
claude plugin marketplace update hstack
claude plugin update hstack@hstack
```

Claude Code installs a copy of the plugin, so raise `version` in `.claude-plugin/plugin.json` with each change to
`agents/`, `skills/`, `hooks/` or `hstack/scripts/`. The collector, the status line and the Explorer run from this
clone and need no update step beyond `git pull` (run `bun install` in `hstack/` if dependencies changed).

## Explorer

```sh
cd hstack
bun run explorer:open
bun run explorer:stop
```
