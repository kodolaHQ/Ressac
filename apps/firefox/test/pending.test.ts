import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPending } from "../ui/pending";

describe("the home's wait after an action", () => {
  let sig = "a";
  let queued = false;
  let warned: string[] = [];
  const make = () =>
    createPending({ delayMs: 6000, signature: () => sig, queued: () => queued, warn: (id) => warned.push(id), clear: (id) => (warned = warned.filter((x) => x !== id)) });
  beforeEach(() => {
    vi.useFakeTimers();
    sig = "a";
    queued = false;
    warned = [];
  });
  afterEach(() => vi.useRealTimers());

  it("warns when nothing moves", () => {
    make().start("w");
    vi.advanceTimersByTime(6000);
    expect(warned).toEqual(["w"]);
  });

  it("a change of the widget lifts the wait and its warning", () => {
    const p = make();
    p.start("w");
    vi.advanceTimersByTime(6000);
    expect(warned).toEqual(["w"]);
    sig = "b";
    p.check();
    expect(warned).toEqual([]);
  });

  it("drop ends the wait and keeps a warning set meanwhile (a refused grant shows its own)", () => {
    const p = make();
    p.start("w");
    warned = ["refused"];
    p.drop("w");
    vi.advanceTimersByTime(60_000);
    p.check();
    expect(warned).toEqual(["refused"]);
  });

  it("start again restarts the delay and lifts the old warning", () => {
    const p = make();
    p.start("w");
    vi.advanceTimersByTime(6000);
    expect(warned).toEqual(["w"]);
    p.start("w");
    expect(warned).toEqual([]);
    vi.advanceTimersByTime(5999);
    expect(warned).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(warned).toEqual(["w"]);
  });

  it("queued when the warning is due: no warning while it waits", () => {
    const p = make();
    p.start("w");
    queued = true;
    vi.advanceTimersByTime(60_000);
    p.check();
    expect(warned).toEqual([]);
  });

  it("leaves the queue without running: a new delay, then the warning", () => {
    const p = make();
    p.start("w");
    queued = true;
    vi.advanceTimersByTime(6000);
    queued = false;
    p.check();
    vi.advanceTimersByTime(5999);
    expect(warned).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(warned).toEqual(["w"]);
  });

  it("leaves the queue to run: its state changes, no warning ever", () => {
    const p = make();
    p.start("w");
    queued = true;
    vi.advanceTimersByTime(6000);
    queued = false;
    sig = "running";
    p.check();
    vi.advanceTimersByTime(60_000);
    expect(warned).toEqual([]);
  });

  it("passing through the queue before the warning is due does not count", () => {
    const p = make();
    p.start("w");
    queued = true;
    p.check();
    queued = false;
    p.check();
    vi.advanceTimersByTime(6000);
    expect(warned).toEqual(["w"]);
  });
});
