import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { config } from '@harness/utils/config';

export const LAUNCH_AGENT_LABEL = 'com.harness.collector';

const xml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

export function launchAgentPlist(options: {
  program: string[];
  port: string;
  logPath: string;
}): string {
  const program = options.program
    .map((part) => `    <string>${xml(part)}</string>`)
    .join('\n');
  // SuccessfulExit=false: the collector exits 0 when telemetry is disabled, and that must not loop.
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${program}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HARNESS_COLLECTOR_PORT</key>
    <string>${xml(options.port)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${xml(options.logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(options.logPath)}</string>
</dict>
</plist>
`;
}

export function installLaunchAgent({
  entry,
  port,
}: {
  entry: string;
  port: string;
}): void {
  const { stateDir } = config();
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const logPath = join(stateDir, 'collector.log');
  const directory = join(homedir(), 'Library', 'LaunchAgents');
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${LAUNCH_AGENT_LABEL}.plist`);
  writeFileSync(
    path,
    launchAgentPlist({
      program: [process.execPath, '--watch', entry],
      port,
      logPath,
    }),
    { mode: 0o644 },
  );

  const domain = `gui/${process.getuid!()}`;
  // bootout fails when the agent is not loaded yet, which is fine.
  spawnSync('launchctl', ['bootout', `${domain}/${LAUNCH_AGENT_LABEL}`]);
  const result = spawnSync('launchctl', ['bootstrap', domain, path], {
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    process.stderr.write('launchctl bootstrap failed\n');
    process.exit(1);
  }
  process.stdout.write(
    `Installed ${LAUNCH_AGENT_LABEL}. Logs: tail -f ${logPath}\n`,
  );
}
