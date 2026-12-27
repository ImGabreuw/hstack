// Installs the collector as a user service that restarts on failure, reloads on code change, and starts at login:
// a systemd user unit on Linux, a launchd agent on macOS. Re-running rewrites it and restarts the collector.
import { fileURLToPath } from 'node:url';
import { installLaunchAgent } from './launchd.ts';
import { installSystemdUnit } from './systemd.ts';

const options = {
  entry: fileURLToPath(new URL('../src/index.ts', import.meta.url)),
  port: process.env.HARNESS_COLLECTOR_PORT ?? '4318',
};

if (process.platform === 'linux') installSystemdUnit(options);
else if (process.platform === 'darwin') installLaunchAgent(options);
else {
  process.stderr.write(`Unsupported platform: ${process.platform}\n`);
  process.exit(1);
}
