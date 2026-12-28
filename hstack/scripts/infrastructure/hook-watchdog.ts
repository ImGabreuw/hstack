interface WatchdogOptions {
  label?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  getPpid?: () => number;
  isAlive?: (pid: number) => boolean;
  exit?: (code: number) => void;
  writeStderr?: (message: string) => unknown;
  pollMs?: number;
  setTimer?: typeof setTimeout;
  setRepeating?: typeof setInterval;
  clearTimer?: typeof clearTimeout;
  clearRepeating?: typeof clearInterval;
}
const DEFAULT_HARD_DEADLINE_MS = 330000;
const PARENT_POLL_MS = 2000;
function isProcessAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
function resolveDeadline(nowMs: number, env = process.env) {
  const hardDeadline = nowMs + DEFAULT_HARD_DEADLINE_MS;
  const inherited = Number(env.CLAUDE_HOOK_DEADLINE_MS);
  if (Number.isSafeInteger(inherited) && inherited > nowMs) {
    return Math.min(hardDeadline, inherited);
  }
  return hardDeadline;
}
function installHookWatchdog(options: WatchdogOptions = {}) {
  const {
    label = 'hook',
    env = process.env,
    now = Date.now,
    getPpid = () => process.ppid,
    isAlive = isProcessAlive,
    exit = (code: string | number | null | undefined) => process.exit(code),
    writeStderr = (message: string | Uint8Array<ArrayBufferLike>) =>
      process.stderr.write(message),
    pollMs = PARENT_POLL_MS,
    setTimer = setTimeout,
    setRepeating = setInterval,
    clearTimer = clearTimeout,
    clearRepeating = clearInterval,
  } = options;
  const startPpid = getPpid();
  let disarmed = false;
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
  let parentTimer: ReturnType<typeof setTimeout> | null = null;
  const disarm = () => {
    disarmed = true;
    if (deadlineTimer) clearTimer(deadlineTimer);
    if (parentTimer) clearRepeating(parentTimer);
  };
  const fire = (reason: string) => {
    if (disarmed) return;
    disarm();
    try {
      writeStderr(`[Hook] watchdog: ${reason}; exiting ${label}\n`);
    } catch {}
    exit(0);
  };
  const parentGone = () => getPpid() !== startPpid || !isAlive(startPpid);
  const delay = Math.max(0, resolveDeadline(now(), env) - now());
  deadlineTimer = setTimer(() => fire(`deadline of ${delay}ms passed`), delay);
  if (deadlineTimer && typeof deadlineTimer.unref === 'function')
    deadlineTimer.unref();
  if (Number.isInteger(startPpid) && startPpid > 1) {
    parentTimer = setRepeating(() => {
      if (parentGone()) fire(`parent process ${startPpid} is gone`);
    }, pollMs);
    if (parentTimer && typeof parentTimer.unref === 'function')
      parentTimer.unref();
  }
  return disarm;
}
export {
  DEFAULT_HARD_DEADLINE_MS,
  PARENT_POLL_MS,
  installHookWatchdog,
  isProcessAlive,
  resolveDeadline,
};
