/** CPU milliseconds `f` takes: a load-proof bound for linear-time checks (wall clock is not). */
export function cpuMs(f: () => unknown): number {
  const t = process.cpuUsage();
  f();
  const d = process.cpuUsage(t);
  return (d.user + d.system) / 1000;
}
