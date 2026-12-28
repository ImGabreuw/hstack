# hstack

My personal Claude Code setup as a plugin, shared between Linux and macOS: agents, skills, hooks, rules, a local
telemetry collector and the Explorer that shows the collected usage. Machine-specific configuration, such as
company MCP servers, stays in `~/.claude` and is never part of this repository.

## Install

Requirements: Claude Code, Bun 1.4.5 or later, Node.js 24 or later, and git.

```sh
git clone <this repository> ~/Projects/hstack
claude plugin marketplace add ~/Projects/hstack
claude plugin install hstack@hstack
bun ~/Projects/hstack/setup/setup.ts
```

Use the repository URL instead of the path in the second command once the repository is on GitHub.

`setup/setup.ts` installs the collector and the Explorer dependencies, then installs the collector service (systemd on
Linux, launchd on macOS). It is safe to run again.

## What happens at each session start

A Claude Code plugin cannot declare rules, environment variables or a status line, so the plugin does it itself.
On every session start, `hstack/scripts/install/ensure.ts` makes `~/.claude` match the installed version:

| Item | Where | Behavior |
| --- | --- | --- |
| Rules | `~/.claude/rules/hstack` | Symlink to the rules of the installed plugin version. Re-pointed after an update. |
| OTEL variables | `~/.claude/settings.json` `env` | Added when missing. A value this machine already has is kept. |
| Status line | `~/.claude/settings.json` `statusLine` | Points to the installed version. A status line that is not hstack's is kept. |

The first session after the install may start without the rules, because the link is created when that session starts.
Run `bun setup/setup.ts` before the first session to avoid that.

Before the first change to `settings.json`, the original file is copied to `settings.json.before-hstack`.

## Layout

| Path | Content |
| --- | --- |
| `.claude-plugin/` | Plugin and marketplace manifests |
| `agents/`, `skills/`, `hooks/`, `rules/` | Plugin components |
| `hstack/scripts/install/` | Session-start configuration of `~/.claude` |
| `hstack/scripts/hooks/` | Hook scripts |
| `hstack/collector/`, `hstack/explorer/`, `hstack/packages/` | Collector, Explorer and shared packages |
| `setup/` | Per-machine setup, outside a session |

Collected data lives in `~/.local/state/hstack-bun`, outside the repository.

## Update

After you change something on one machine, commit and push. On the other machine:

```sh
git pull
claude plugin marketplace update hstack
claude plugin update hstack@hstack
bun setup/setup.ts
```

Claude Code keeps a copy of the plugin for each version, so raise `version` in `.claude-plugin/plugin.json` with each
change to `agents/`, `skills/`, `hooks/`, `rules/` or `hstack/scripts/`. Restart Claude Code after an update.

The collector and the Explorer run from this clone, not from the plugin copy, because they need `node_modules`. After
`git pull`, run `bun setup/setup.ts` to install dependencies and restart the collector if its code changed.

## Explorer

```sh
cd hstack
bun run explorer:open
bun run explorer:stop
```
