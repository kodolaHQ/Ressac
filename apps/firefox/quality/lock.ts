import fs from "node:fs";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

// Returns the release function, or the pid of the live run holding the lock.
export function takeLock(lock: string): (() => void) | number {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
      return () => fs.rmSync(lock, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const pid = Number(fs.readFileSync(lock, "utf8"));
    if (Number.isInteger(pid) && pid > 0 && alive(pid)) return pid;
    // Stale, empty or garbled: take over, once.
    if (attempt > 0) throw new Error(`Impossible de prendre le verrou ${lock}`);
    fs.rmSync(lock, { force: true });
  }
}
