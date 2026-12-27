import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { COLLECTOR_UNIT } from '@harness/utils/collector-service';

export function installSystemdUnit({
  entry,
  port,
}: {
  entry: string;
  port: string;
}): void {
  // --watch: Bun re-executes the collector when any module it imports changes (collector or workspace packages),
  // so code changes apply without a manual restart. Bun keeps the PID and releases the port on re-exec.
  // Restart=on-failure: the collector exits 0 when telemetry is disabled, and that must not loop.
  // StartLimitIntervalSec=0: systemd never gives up restarting it.
  const unit = `[Unit]
Description=Harness telemetry collector (127.0.0.1)
StartLimitIntervalSec=0

[Service]
ExecStart=${process.execPath} --watch ${entry}
Environment=HARNESS_COLLECTOR_PORT=${port}
Restart=on-failure
RestartSec=1
KillSignal=SIGTERM
TimeoutStopSec=10

[Install]
WantedBy=default.target
`;

  const directory = join(homedir(), '.config', 'systemd', 'user');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, COLLECTOR_UNIT), unit, { mode: 0o644 });

  // restart, not enable --now: enable --now leaves an already running collector on the old unit and code.
  for (const args of [
    ['daemon-reload'],
    ['enable', COLLECTOR_UNIT],
    ['restart', COLLECTOR_UNIT],
  ]) {
    const result = spawnSync('systemctl', ['--user', ...args], {
      stdio: 'inherit',
    });
    if (result.status !== 0) {
      process.stderr.write(`systemctl --user ${args.join(' ')} failed\n`);
      process.exit(1);
    }
  }
  process.stdout.write(
    `Installed ${COLLECTOR_UNIT}. Logs: journalctl --user -u ${COLLECTOR_UNIT} -f\n`,
  );
}
