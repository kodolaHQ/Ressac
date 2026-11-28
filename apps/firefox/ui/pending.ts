/**
 * Actions sent with no possible reply (grant, update): a warning if the widget's state does not move. Only a change of
 * the widget (its signature) lifts the wait and the warning. A request still queued behind another harvest when the
 * warning is due keeps its wait without a warning; if it leaves the queue without running, a new delay starts.
 */
export function createPending(o: {
  delayMs: number;
  /** What the widget looks like now: a change means the action had an effect. */
  signature: (id: string) => string;
  /** Its harvest request waits for its lane. */
  queued: (id: string) => boolean;
  warn: (id: string) => void;
  clear: (id: string) => void;
}) {
  const waits = new Map<string, { signature: string; timer: ReturnType<typeof setTimeout>; queued: boolean }>();
  // Every request goes through the queue for an instant: only being in it when the warning is due counts.
  const arm = (id: string) =>
    setTimeout(() => {
      const a = waits.get(id);
      if (!a) return;
      if (o.queued(id)) a.queued = true;
      else o.warn(id);
    }, o.delayMs);
  return {
    /** Starts (or restarts) the wait for `id`, once its action is sent: the signature is taken after it. */
    start(id: string): void {
      clearTimeout(waits.get(id)?.timer);
      o.clear(id);
      waits.set(id, { signature: o.signature(id), timer: arm(id), queued: false });
    },
    /** Ends the wait without lifting a warning set meanwhile (a refused action shows its own). */
    drop(id: string): void {
      clearTimeout(waits.get(id)?.timer);
      waits.delete(id);
    },
    /** After a read of the widgets or of the queue. */
    check(): void {
      for (const [id, a] of waits) {
        if (o.signature(id) === a.signature) {
          // Left the queue without running (lane change, error…): one more delay before the warning.
          if (a.queued && !o.queued(id)) Object.assign(a, { queued: false, timer: arm(id) });
          continue;
        }
        clearTimeout(a.timer);
        waits.delete(id);
        o.clear(id);
      }
    },
    dispose(): void {
      for (const a of waits.values()) clearTimeout(a.timer);
    },
  };
}
