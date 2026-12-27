export function warn(id: string, reason: string): void {
  process.stderr.write('[harness:' + id + '] ' + reason + '\n');
}
