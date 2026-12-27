# Collector troubleshooting

The collector receives OpenTelemetry logs and metrics from Claude Code on `127.0.0.1:4318` and writes them to a local SQLite database. It runs as the systemd user unit `harness-collector.service` on Linux and as the launchd agent `com.harness.collector` on macOS. The steps below are for Linux; see [macOS](#macos) for the Mac commands.

The Explorer's **Diagnostics** tab shows live collector health and raises a toast after 3 failed checks in a row. It stays until the collector is healthy again. Use the steps below to investigate.

## 1. Check the status

```sh
systemctl --user status harness-collector
curl -s http://127.0.0.1:4318/health
```

- `Active: active (running)` and a JSON body with `"ok":true` means the collector is healthy.
- `Active: activating (auto-restart)` or a rising restart count means it is crash-looping.
- `curl` fails with "connection refused" means nothing listens on the port.

The health body reports:

| Field | Meaning |
| --- | --- |
| `uptimeSeconds` | Seconds since the current process started. A small value after a failure means it restarted. |
| `logs.accepted` / `logs.rejected` | Log batches written / rejected. |
| `metrics.accepted` / `metrics.rejected` | Metric batches written / rejected. |
| `databaseFailures` | Batches that could not be written. The collector answers them with 503 and `Retry-After: 1`. |

Check how many times systemd restarted it:

```sh
systemctl --user show harness-collector -p NRestarts
```

## 2. Read the logs

The collector writes to the systemd journal. There is no separate log file.

```sh
journalctl --user -u harness-collector -n 200 --no-pager   # last 200 lines
journalctl --user -u harness-collector -f                   # follow live
journalctl --user -u harness-collector --since "1 hour ago"
journalctl --user -u harness-collector -p err              # errors only
```

Each start prints `Harness collector: http://127.0.0.1:4318`. Count those lines to see how often it restarted.

## 3. Common failures

| Symptom in the journal | Cause | Fix |
| --- | --- | --- |
| `EADDRINUSE` / address already in use | Another process holds port 4318, often an old collector started by hand. | Find it: `ss -ltnp \| grep 4318`. Stop that process, then `systemctl --user restart harness-collector`. |
| Restart loop with a stack trace | Code error, or a broken dependency after a change. | Read the first error in `journalctl ... -p err`. Fix the code, or revert the change. The loop stops when the code runs. |
| `Retention cleanup failed` | Pruning old rows failed. The collector keeps running. | Check disk space and the database file. |
| Service is `inactive (dead)` with exit status 0 | Telemetry is disabled (`HARNESS_TELEMETRY=off`). This is intended, and systemd does not restart on exit 0. | Enable telemetry, then `bun run collector:install`. |
| Health is fine but no new data appears | Claude Code is not sending telemetry to this port. | Check the `OTEL_EXPORTER_OTLP_*` settings in `~/.claude/settings.json` and that the port is `4318`. |
| Service is down after a reboot or WSL restart, before you log in | The user service runs only while your user session is active. | Log in, or run `loginctl enable-linger $USER` to keep it running without a login. |

## 4. Recover

After you fix the cause:

```sh
systemctl --user restart harness-collector
curl -s http://127.0.0.1:4318/health
```

If the unit file is missing or outdated, reinstall it. This is the only command that writes the unit:

```sh
bun run collector:install
```

## 5. Find the data

- Database: `~/.local/state/harness-bun/state.sqlite` (or `$HARNESS_STATE_DIR/state.sqlite` when set).
- Unit file: `~/.config/systemd/user/harness-collector.service`.
- Port: `HARNESS_COLLECTOR_PORT` (default `4318`).

## Reference

- Architecture and data flow: [ARCHITECTURE.md](ARCHITECTURE.md).
- Restarts: systemd restarts the collector on any failure, with no limit (`StartLimitIntervalSec=0`). It also restarts it on every code change (`bun --watch`).

## macOS

```sh
launchctl print gui/$(id -u)/com.harness.collector     # status
tail -f ~/.local/state/harness-bun/collector.log       # logs
launchctl kickstart -k gui/$(id -u)/com.harness.collector   # restart
lsof -nP -iTCP:4318 -sTCP:LISTEN                       # who holds the port
```
