import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Every unit test run gets its own temporary folder (TMPDIR, read by os.tmpdir() in the workers), removed when the run
 * ends: the tests make thousands of folders they never remove, and /tmp is RAM on Linux. A run killed before its end
 * leaves its folder; the next run removes those whose process is gone (never a concurrent run's).
 */
export default function setup() {
  const base = tmpdir();
  for (const name of readdirSync(base)) {
    const pid = Number(/^rsu-(\d+)$/.exec(name)?.[1]);
    if (!pid || alive(pid)) continue;
    rmSync(join(base, name), { recursive: true, force: true });
  }
  // Short: some tests put unix sockets under it (a 104-108 byte limit).
  const dir = join(base, `rsu-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  process.env.TMPDIR = dir;
  return () => rmSync(dir, { recursive: true, force: true });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}
