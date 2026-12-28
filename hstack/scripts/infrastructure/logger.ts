export function warn(id: string, reason: string): void {
  process.stderr.write('[hstack:' + id + '] ' + reason + '\n');
}
