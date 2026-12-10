import { createHash } from "node:crypto";
import { execFile, execFileSync, spawn } from "node:child_process";
import { promisify } from "node:util";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { zstdCompressSync } from "node:zlib";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { Workshop, spacePaths, type Runner } from "../../../packages/kernel/src/index.ts";
import { PAUSE_IDLE_MS, agentLogsFree, QUIT_STOP, QUIT_STOP_PS, UPGRADE, VM_IMAGES, createMachine, createWakeGrace, engineCopy, shippedVmTools, vmToolsCopy, needsStorageConf, podmanWithStorageConf, linuxMachineMemoryMB, linuxSupport, type MachineStatus } from "../host/machine";

const VM_IMAGE = VM_IMAGES.arm64;
const TEMPLATE = readFileSync(join(__dirname, "../scripts/vm/lima.yaml"), "utf8");
const dirs: string[] = [];
const machines: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const m of machines.splice(0)) await m.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Call {
  cmd: string;
  args: string[];
  env?: Record<string, string>;
  input?: string;
}

/** A fake world: one Lima instance, a Podman that answers when it runs, the guest's version file and the logins volume. */
function world(o: { instance?: { status: string; disk?: boolean } | null; guestVersion?: string; upgradedTo?: string; volume?: boolean; volumeExistsCode?: number; failStops?: number; home?: string; brokenPodman?: boolean; statuses?: string[]; pausable?: boolean; failStarts?: number; failClock?: boolean; unguarded?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "m-"));
  dirs.push(root);
  const home = o.home ?? join(root, "h");
  const resources = join(root, "res");
  mkdirSync(resources, { recursive: true });
  writeFileSync(join(resources, "lima.yaml"), TEMPLATE);
  const dir = join(home, "ressac");
  const s = { instance: o.instance === undefined ? null : o.instance, guestVersion: o.guestVersion ?? VM_IMAGE.version, volume: o.volume ?? false, calls: [] as Call[], starts: 0, apk: 0, healed: false, failStops: o.failStops ?? 0, imageSeen: null as Buffer | null, saveSeen: [] as boolean[], failStarts: o.failStarts ?? 0, ps: "" };
  // The driver option set of a pausable Mac (arm64, macOS 14): `machine()` passes it. `machine()` runs an arm64 Mac's
// with its image unless told otherwise (platform, arch, image), whatever system runs the tests.
  const driver = join(root, "lima-driver-ressac-vz");
  writeFileSync(driver, "");
  const pause = o.pausable ? { driver, darwinMajor: 23, arch: "arm64" } : {};
  if (s.instance) {
    mkdirSync(dir, { recursive: true });
    if (s.instance.disk !== false) writeFileSync(join(dir, "disk"), "");
  }
  const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
  const run: Runner = async (cmd, args, opts = {}) => {
    s.calls.push({ cmd, args, env: opts.env, input: opts.input });
    // As the Windows driver's --stop-machine (vm-driver/main_windows.go): the machine stops, forced or not.
    if (cmd === driver && args[0] === "--stop-machine") {
      if (s.failStops > 0 && !args.includes("--force")) return s.failStops--, { code: 1, stdout: "", stderr: "stop failed" };
      if (s.instance) s.instance.status = "Stopped";
      return ok();
    }
    const line = args.join(" ");
    if (cmd.endsWith("limactl")) {
      // As Lima: a ressac-vz instance is Broken to a limactl that was not given the driver.
      // As Lima: a lima.yaml it cannot parse lists with no status (0.1.36's Mac one: {{DNS}} filled inside a comment).
      const unreadable = existsSync(join(dir, "lima.yaml")) && /^dns: \[[^\]]*\] \S/m.test(readFileSync(join(dir, "lima.yaml"), "utf8"));
      const unknown = !opts.env?.LIMA_DRIVERS_PATH && /^vmType: ressac-vz$/m.test(existsSync(join(dir, "lima.yaml")) ? readFileSync(join(dir, "lima.yaml"), "utf8") : "");
      if (line === "list --json") return ok(s.instance ? JSON.stringify({ name: "ressac", status: unreadable ? "" : unknown ? "Broken" : (o.statuses?.length ?? 0) > 1 ? o.statuses!.shift()! : (o.statuses?.[0] ?? s.instance.status), dir }) + "\n" : "");
      if (args[0] === "create") {
        mkdirSync(dir, { recursive: true });
        const yaml = readFileSync(args.at(-1) as string, "utf8");
        writeFileSync(join(dir, "lima.yaml"), yaml);
        s.imageSeen = readFileSync(/location: "([^"]+\.raw)"/.exec(yaml)![1] as string);
        s.instance = { status: "Stopped" };
        return ok();
      }
      if (args[0] === "start") {
        await new Promise((r) => setTimeout(r, 5));
        if (s.failStarts > 0) return s.failStarts--, { code: 1, stdout: "", stderr: "vz: restore failed" };
        s.starts++;
        writeFileSync(join(dir, "disk"), "");
        s.instance!.status = "Running";
        return ok();
      }
      if (args[0] === "stop") {
        s.saveSeen.push(existsSync(join(dir, "ressac-vz.save")));
        if (s.failStops > 0) return s.failStops--, { code: 1, stdout: "", stderr: "stop failed" };
        return (s.instance!.status = "Stopped"), ok();
      }
      if (line === "delete --force ressac") return rmSync(dir, { recursive: true, force: true }), (s.instance = null), ok();
      if (line.endsWith("sudo hwclock -s -u") && o.failClock) return { code: 1, stdout: "", stderr: "hwclock: boom" };
      if (line.endsWith("cat /etc/ressac-vm-version")) return ok(s.guestVersion + "\n");
      if (line.includes("RESSAC-LAN") && o.unguarded) return { code: 1, stdout: "", stderr: "" };
      if (line.endsWith("pgrep -x apk")) return s.apk > 0 ? (s.apk--, ok("1")) : { code: 1, stdout: "", stderr: "" };
      if (line.endsWith("ressac sudo sh") && String(opts.input).includes("apk fix")) return (s.healed = true), ok();
      if (line.endsWith("sudo tee /etc/ressac-vm-version")) return (s.guestVersion = String(opts.input).trim()), ok();
      // The detached upgrade job: what apk delivered (alpine-release, podman), the setup hash kept.
      if (line.endsWith("ressac sudo sh") && String(opts.input).includes("apk upgrade")) return (s.guestVersion = o.upgradedTo ?? VM_IMAGE.version), ok();
      return ok();
    }
    if (cmd === "ps") return ok(s.ps);
    if (/powershell\.exe$/.test(cmd) && args.join(" ").includes("Win32_Process")) return ok(s.ps);
    if (cmd.endsWith("podman")) {
      const running = s.instance?.status === "Running";
      if (args.includes("info")) return { code: running && (!o.brokenPodman || s.healed) ? 0 : 125, stdout: "", stderr: "" };
      if (args.includes("exists")) return { code: o.volumeExistsCode ?? (s.volume ? 0 : 1), stdout: "", stderr: "socket hiccup" };
      if (args.includes("export")) return writeFileSync(args[args.indexOf("--output") + 1] as string, "logins"), ok();
      return ok();
    }
    return ok();
  };
  return { s, home, resources, root, run, dir, ressacRoot: join(root, "Ressac"), driver, pause };
}

function machine(w: ReturnType<typeof world>, o: Partial<Parameters<typeof createMachine>[0]> = {}) {
  const m = createMachine({ home: w.home, limactl: join(w.resources, "bin", "limactl"), podman: join(w.resources, "podman"), template: join(w.resources, "lima.yaml"), engine: join(w.resources, "docker", "engine"), ressacRoot: w.ressacRoot, run: w.run, busy: async () => false, supported: async () => true, pollMs: 5, brokenWaitMs: 0, detach: () => {}, platform: "darwin", arch: "arm64", image: VM_IMAGE, ...w.pause, ...o });
  machines.push(m);
  return m;
}

const limactl = (w: ReturnType<typeof world>) => w.s.calls.filter((c) => c.cmd.endsWith("limactl")).map((c) => c.args.join(" "));
const stops = (w: ReturnType<typeof world>) => limactl(w).filter((l) => l.startsWith("stop")).length;

/** A local image (file:// URL), zstd-compressed, with a run of zeros so the sparse write has something to skip. */
function localImage(root: string) {
  const raw = Buffer.concat([Buffer.from("boot"), Buffer.alloc(1 << 20), Buffer.from("end")]);
  const zst = zstdCompressSync(raw);
  const file = join(root, "image.raw.zst");
  writeFileSync(file, zst);
  return { raw, image: { version: VM_IMAGE.version, url: pathToFileURL(file).href, sha256: createHash("sha256").update(zst).digest("hex"), bytes: zst.length } };
}

describe("the workshop machine", () => {
  it("wake from stopped renders lima.yaml with the current paths, starts, and reports running", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const m = machine(w);
    const seen: MachineStatus["kind"][] = [];
    m.onStatus((s) => seen.push(s.kind));
    await m.wake("user");
    const yaml = readFileSync(join(w.dir, "lima.yaml"), "utf8");
    expect(yaml).toContain(`location: "${w.ressacRoot}"`);
    expect(yaml).toContain(`location: "${join(w.resources, "docker", "engine")}"`);
    expect(yaml).not.toMatch(/location: "?~/);
    expect(yaml).not.toMatch(/\{\{[A-Z_]+\}\}/);
    expect(seen).toEqual(expect.arrayContaining(["stopped", "starting", "running"]));
    expect(seen.indexOf("starting")).toBeLessThan(seen.indexOf("running"));
    expect(m.status().kind).toBe("running");
    expect(await m.up()).toBe(true);
    expect(m.binary()).toBe(join(w.resources, "podman"));
    expect(m.args()).toEqual(["--url", `unix://${w.home}/ressac/sock/podman.sock`]);
    expect(m.hostAddress()).toBe("192.168.5.2");
  });

  it("every limactl call carries Ressac's own LIMA_HOME", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const m = machine(w);
    await m.wake("user");
    await m.stop();
    const calls = w.s.calls.filter((c) => c.cmd.endsWith("limactl"));
    expect(calls.length).toBeGreaterThan(2);
    for (const c of calls) expect(c.env?.LIMA_HOME).toBe(w.home);
  });

  it("a path that could inject YAML is refused, nothing starts", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const m = machine(w, { ressacRoot: '/Users/x/Ressac"\n- location: "~' });
    await expect(m.wake("user")).rejects.toThrow();
    expect(limactl(w).some((l) => l.startsWith("start"))).toBe(false);
  });

  it("a machine woken for a harvest stops as soon as nothing is busy", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const m = machine(w);
    await m.wake("harvest");
    await vi.waitFor(() => expect(stops(w)).toBe(1));
    expect(m.status().kind).toBe("stopped");
    expect(limactl(w)).toContain("shell --workdir / ressac sudo fstrim -a");
  });

  it("a machine woken by the user stops after idleMs of not busy, and a busy poll resets the count", async () => {
    const w = world({ instance: { status: "Stopped" } });
    let busy = true;
    const m = machine(w, { busy: async () => busy, idleMs: 30 });
    await m.wake("user");
    await new Promise((r) => setTimeout(r, 60));
    expect(stops(w)).toBe(0);
    busy = false;
    await vi.waitFor(() => expect(stops(w)).toBe(1));
  });

  it("createWakeGrace: false for graceMs after a jump of the clock (a wake), true otherwise", () => {
    let t = 1_000_000;
    const g = createWakeGrace(120_000, () => t);
    expect(g.ok()).toBe(true);
    t += 5_000;
    g.tick();
    expect(g.ok()).toBe(true);
    t += 3_600_000; // asleep an hour: the first look after it sees the wake
    expect(g.ok()).toBe(false);
    for (let i = 0; i < 23; i++) (t += 5_000), g.tick(); // awake, ticking every 5 s: 115 s since the wake
    expect(g.ok()).toBe(false);
    t += 5_000;
    expect(g.ok()).toBe(true);
  });

  it("a Mac's sleep counts as idle time: the first poll after a long sleep stops the machine", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const m = machine(w, { idleMs: 60_000 });
    await m.wake("user");
    await new Promise((r) => setTimeout(r, 20));
    expect(stops(w)).toBe(0);
    // Two minutes asleep: the wall clock moved, the poll ticks did not run in between.
    const real = Date.now.bind(Date);
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + 120_000);
    try {
      await vi.waitFor(() => expect(stops(w)).toBe(1));
    } finally {
      clock.mockRestore();
    }
  });

  it("the idle delay is read at each poll: a change applies to a machine already running", async () => {
    const w = world({ instance: { status: "Stopped" } });
    let delay = 60_000;
    const m = machine(w, { idleMs: () => delay });
    await m.wake("user");
    await new Promise((r) => setTimeout(r, 40));
    expect(stops(w)).toBe(0);
    delay = 30;
    await vi.waitFor(() => expect(stops(w)).toBe(1));
  });

  it("a harvest wake on a machine already running for the user keeps the idle rule", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const m = machine(w);
    await m.wake("user");
    await m.wake("harvest");
    await new Promise((r) => setTimeout(r, 40));
    expect(stops(w)).toBe(0);
  });

  it("interrupted create is recreated", async () => {
    const { image } = localImage(mkdtempSync(join(tmpdir(), "i-")));
    for (const instance of [{ status: "Broken", disk: false }, { status: "Stopped", disk: false }]) {
      const w = world({ instance });
      const m = machine(w, { image });
      await m.install();
      const l = limactl(w);
      expect(l.indexOf("delete --force ressac")).toBeGreaterThan(-1);
      expect(l.indexOf("delete --force ressac")).toBeLessThan(l.findIndex((x) => x.startsWith("create")));
      expect(m.status().kind).toBe("running");
    }
  });

  it("install decompresses a verified local image sparsely, creates, and is idempotent", async () => {
    const w = world();
    const { image, raw } = localImage(w.root);
    const m = machine(w, { image });
    await m.install();
    expect(w.s.imageSeen?.equals(raw)).toBe(true);
    const create = limactl(w).find((l) => l.startsWith("create"))!;
    expect(create).toMatch(/^create --tty=false --name ressac /);
    expect(w.s.instance?.status).toBe("Running");
    const created = w.s.calls.length;
    await m.install();
    expect(limactl(w).filter((l) => l.startsWith("create"))).toHaveLength(1);
    expect(w.s.calls.slice(created).some((c) => c.args[0] === "create")).toBe(false);
    // The source file:// image is never deleted.
    expect(existsSync(new URL(image.url))).toBe(true);
  });

  it("install refuses an image whose SHA-256 does not match", async () => {
    const w = world();
    const { image } = localImage(w.root);
    const m = machine(w, { image: { ...image, sha256: "0".repeat(64) } });
    await expect(m.install()).rejects.toThrow();
    expect(limactl(w).some((l) => l.startsWith("create"))).toBe(false);
    expect(m.status().kind).toBe("error");
  });

  it("a Broken listing that clears within 10 s is waited out: the launch shows the real status, never damaged", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const w = world({ instance: { status: "Stopped" }, statuses: ["Broken", "Broken", "Stopped"] });
      const m = machine(w, { brokenWaitMs: 10_000 });
      const done = m.harvestable();
      await vi.advanceTimersByTimeAsync(2_000);
      await done;
      expect(m.status()).toEqual({ kind: "stopped" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("a Broken listing that lasts past 10 s is damaged, forced removal offered", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const w = world({ instance: { status: "Broken" } });
      const m = machine(w, { brokenWaitMs: 10_000 });
      const done = m.harvestable();
      await vi.advanceTimersByTimeAsync(11_000);
      await done;
      expect(m.status()).toMatchObject({ kind: "error", forceRemovable: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("a damaged instance (disk present, neither Running nor Stopped) is never deleted unasked", async () => {
    const w = world({ instance: { status: "Broken" } });
    const m = machine(w);
    await expect(m.wake("user")).rejects.toThrow();
    await expect(m.install()).rejects.toThrow();
    expect(m.status().kind).toBe("error");
    expect(limactl(w).some((l) => l.startsWith("delete") || l.startsWith("create"))).toBe(false);
  });

  it("a damaged instance that cannot start: remove keeps it, remove({ force: true }) deletes it without start nor export", async () => {
    const w = world({ instance: { status: "Broken" }, volume: true });
    const run: Runner = (cmd, args, o) => (args[0] === "start" ? Promise.resolve({ code: 1, stdout: "", stderr: "vz: boom" }) : w.run(cmd, args, o));
    const m = machine(w, { run });
    await vi.waitFor(() => expect(m.status()).toMatchObject({ kind: "error", forceRemovable: true }));
    await expect(m.remove()).rejects.toThrow();
    expect(m.status()).toMatchObject({ kind: "error", forceRemovable: true });
    expect(limactl(w).some((l) => l.startsWith("delete"))).toBe(false);
    await m.remove({ force: true });
    expect(limactl(w)).toContain("delete --force ressac");
    expect(w.s.calls.some((c) => c.args.includes("export"))).toBe(false);
    expect(m.status().kind).toBe("absent");
  });

  it("remove keeps the machine when Podman cannot say whether the logins volume exists", async () => {
    const w = world({ instance: { status: "Stopped" }, volumeExistsCode: 125 });
    const m = machine(w);
    await expect(m.remove()).rejects.toThrow();
    expect(limactl(w).some((l) => l.startsWith("delete"))).toBe(false);
    // A failed export offers the forced removal too, never a dead end.
    expect(m.status()).toMatchObject({ kind: "error", forceRemovable: true });
  });

  it("a failed stop keeps the poll armed and the next poll tries again", async () => {
    const w = world({ instance: { status: "Stopped" }, failStops: 2 });
    const m = machine(w);
    await m.wake("harvest");
    await vi.waitFor(() => expect(m.status().kind).toBe("stopped"));
    expect(limactl(w).filter((l) => l.startsWith("stop")).length).toBeGreaterThanOrEqual(3);
  });

  it("socket path too long, counted in bytes", async () => {
    expect(machine(world({ home: "/tmp/" + "é".repeat(45) })).status().kind).toBe("error");
    const w = world({ home: "/tmp/" + "x".repeat(90) });
    const m = machine(w);
    const s = m.status();
    expect(s.kind).toBe("error");
    expect((s as { message: string }).message).toMatch(/\S/);
    expect(await m.up()).toBe(false);
    await expect(m.wake("user")).rejects.toThrow();
    expect(w.s.calls).toEqual([]);
  });

  it("unsupported", async () => {
    const w = world();
    const m = machine(w, { supported: async () => false });
    await expect(m.install()).rejects.toThrow();
    expect(m.status().kind).toBe("unsupported");
    expect(await m.up()).toBe(false);
    expect(w.s.calls).toEqual([]);
  });

  it("an older guest on the image's Alpine branch and setup is upgraded detached in the guest: the boot never waits for apk nor cuts it", async () => {
    const w = world({ instance: { status: "Stopped" }, guestVersion: "3.24.0-5.8.0-1f3b6798d4f7", upgradedTo: "3.24.3-5.8.11-1f3b6798d4f7" });
    const delays: (number | undefined)[] = [];
    const run: Runner = (cmd, args, o) => (String(o?.input ?? "").includes("apk upgrade") && delays.push(o?.delayMs), w.run(cmd, args, o));
    const m = machine(w, { run });
    await m.wake("user");
    expect(limactl(w).some((l) => l.includes("apk"))).toBe(false); // never a blocking apk over the shell
    const job = w.s.calls.filter((c) => c.args.join(" ") === "shell --workdir / ressac sudo sh" && String(c.input ?? "").includes("apk upgrade"));
    expect(job).toHaveLength(1);
    expect(delays).toEqual([120_000]); // any shell call's default: it only launches the job
    expect(w.s.guestVersion).toBe("3.24.3-5.8.11-1f3b6798d4f7"); // the mark as apk left it
    await m.stop();
    await m.wake("user");
    expect(delays).toHaveLength(2); // still short of the image: launched again at the next boot
  });

  it("a guest on another Alpine branch, another setup, or newer than the image is not upgraded: it boots as it is", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const guestVersion of ["3.23.9-5.8.10-1f3b6798d4f7", "3.24.4-5.8.10-000000000000", "3.24.9-5.9.0-1f3b6798d4f7"]) {
        const w = world({ instance: { status: "Stopped" }, guestVersion });
        const m = machine(w);
        await m.wake("user");
        expect(limactl(w).some((l) => l.includes("apk upgrade"))).toBe(false);
        expect(w.s.guestVersion).toBe(guestVersion);
        expect(m.status().kind).toBe("running");
      }
      expect(warn).toHaveBeenCalledTimes(2); // the branch and the setup: only a new machine brings them
    } finally {
      warn.mockRestore();
    }
  });

  it("remove exports the logins volume first, and the next install imports it after create", async () => {
    const w = world({ instance: { status: "Stopped" }, volume: true });
    const { image } = localImage(w.root);
    const m = machine(w, { image });
    await m.remove();
    const all = w.s.calls.map((c) => c.args.join(" "));
    const tar = join(w.home, "webaios-home.tar");
    const exported = all.findIndex((l) => l.includes(`volume export webaios-home --output ${tar}`));
    expect(exported).toBeGreaterThan(-1);
    expect(exported).toBeLessThan(all.indexOf("delete --force ressac"));
    expect(existsSync(tar)).toBe(true);
    expect(m.status().kind).toBe("absent");
    const before = w.s.calls.length;
    await m.install();
    const after = w.s.calls.slice(before).map((c) => c.args.join(" "));
    const imported = after.findIndex((l) => l.includes(`volume import webaios-home ${tar}`));
    expect(imported).toBeGreaterThan(after.findIndex((l) => l.startsWith("create")));
    expect(existsSync(tar)).toBe(false);
  });

  it("a stale machine (Running, Podman gone after a Mac sleep) is force-stopped and started again", async () => {
    const w = world({ instance: { status: "Running" } });
    let stale = true;
    const run: Runner = async (cmd, args, o) => {
      if (cmd.endsWith("podman") && args.includes("info") && stale) return { code: 125, stdout: "", stderr: "connection refused" };
      if (args.join(" ") === "stop --force ressac") stale = false;
      return w.run(cmd, args, o);
    };
    const m = machine(w, { run, idleMs: 60_000 });
    await vi.waitFor(() => expect(m.status().kind).toBe("running"));
    await m.wake("user");
    const l = limactl(w);
    expect(l.indexOf("stop --force ressac")).toBeGreaterThan(-1);
    expect(l.indexOf("stop --force ressac")).toBeLessThan(l.findIndex((x) => x.startsWith("start")));
    expect(w.s.starts).toBe(1);
    expect(m.status().kind).toBe("running");
    // A healthy running machine is not restarted.
    await m.wake("user");
    expect(w.s.starts).toBe(1);
  });

  it("a Stopped instance that cannot boot: remove fails but offers the forced removal", async () => {
    const w = world({ instance: { status: "Stopped" }, volume: true });
    const run: Runner = (cmd, args, o) => (args[0] === "start" ? Promise.resolve({ code: 1, stdout: "", stderr: "vz: boom" }) : w.run(cmd, args, o));
    const m = machine(w, { run });
    await expect(m.remove()).rejects.toThrow();
    expect(m.status()).toMatchObject({ kind: "error", forceRemovable: true });
    expect(limactl(w).some((l) => l.startsWith("delete"))).toBe(false);
  });

  it("the machine folder is the user's alone, and so is the exported logins tar", async () => {
    const w = world({ instance: { status: "Stopped" }, volume: true });
    mkdirSync(w.home, { recursive: true, mode: 0o755 });
    chmodSync(w.home, 0o755);
    const m = machine(w);
    await m.remove();
    expect(statSync(w.home).mode & 0o777).toBe(0o700);
    expect(statSync(join(w.home, "webaios-home.tar")).mode & 0o777).toBe(0o600);
  });

  it("a harvest that woke the machine just before a poll gets one poll of grace", async () => {
    const w = world({ instance: { status: "Stopped" } });
    let polls = 0;
    const m = machine(w, { pollMs: 300, busy: async () => (polls++, false) });
    await m.wake("harvest");
    await m.wake("harvest"); // a second harvest, its podman run not started yet
    await vi.waitFor(() => expect(polls).toBe(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(stops(w)).toBe(0);
    await vi.waitFor(() => expect(stops(w)).toBe(1));
  });

  it("a small Mac is 8 GiB or less, unless a test forces it; memory is calm at pressure level 1 only", async () => {
    const { isSmallMac } = await import("../shared/settings");
    expect([isSmallMac(8 * 2 ** 30), isSmallMac(8 * 2 ** 30 + 1), isSmallMac(16 * 2 ** 30, "1"), isSmallMac(4 * 2 ** 30, "0"), isSmallMac(4 * 2 ** 30, "")]).toEqual([true, false, true, false, true]);
    const { memoryCalm } = await import("../host/machine");
    const file = join(mkdtempSync(join(tmpdir(), "ressac-pressure-")), "level");
    for (const [level, calm] of [["1", true], ["2\n", false], ["4", false]] as const) {
      writeFileSync(file, level);
      expect(await memoryCalm({ RESSAC_TEST_PRESSURE_FILE: file })).toBe(calm);
    }
    expect(await memoryCalm({ RESSAC_TEST_PRESSURE_FILE: file + ".missing" })).toBe(true);
    // Under pressure, only « Économiser la mémoire » holds the harvests back.
    const { memoryAllows, memoryLevel } = await import("../host/machine");
    expect(await memoryLevel({ RESSAC_TEST_PRESSURE_FILE: file })).toBe(4);
    expect([await memoryAllows(true, { RESSAC_TEST_PRESSURE_FILE: file }), await memoryAllows(false, { RESSAC_TEST_PRESSURE_FILE: file })]).toEqual([false, true]);
  });

  it("the VM's memory follows the Mac: 1.5 GiB at 8 GiB or less, 3 GiB above; the workshop container keeps 0.5 GiB for the guest", async () => {
    const { smallMac } = await import("../host/machine");
    expect(smallMac(8 * 2 ** 30)).toBe(true);
    expect(smallMac(16 * 2 ** 30)).toBe(false);
    for (const [total, vm, container] of [[8 * 2 ** 30, "1.5GiB", 2 ** 30], [16 * 2 ** 30, "3GiB", 2.5 * 2 ** 30]] as const) {
      const w = world({ instance: { status: "Stopped" } });
      const m = machine(w, { totalMemory: total });
      await m.wake("user");
      expect(readFileSync(join(w.dir, "lima.yaml"), "utf8")).toContain(`\nmemory: ${vm}\n`);
      expect(m.memory()).toBe(container);
    }
  });

  it("an automatic install (AI on) does not keep the new machine running: it stops as soon as nothing is busy", async () => {
    const w = world();
    const { image } = localImage(w.root);
    const m = machine(w, { image, idleMs: 60_000 });
    await m.install({ auto: true });
    await vi.waitFor(() => expect(stops(w)).toBe(1));
    // The user's « Installer » keeps the idle rule.
    const u = world();
    const mu = machine(u, { image: localImage(u.root).image, idleMs: 60_000 });
    await mu.install();
    await new Promise((r) => setTimeout(r, 40));
    expect(stops(u)).toBe(0);
  });

  it("memory pressure stops a running machine nothing uses, never a busy one nor one just woken", async () => {
    const w = world({ instance: { status: "Stopped" } });
    let busy = true;
    const m = machine(w, { busy: async () => busy, idleMs: 60_000, pollMs: 60_000 });
    await m.wake("user");
    await m.relieve();
    expect(stops(w)).toBe(0); // just woken: its session may not have started yet
    const idle = world({ instance: { status: "Stopped" } });
    await machine(idle, { idleMs: 60_000, pollMs: 60_000 }).relieve(); // never woken: nothing to stop, nothing started
    expect(limactl(idle).filter((l) => l.startsWith("st"))).toEqual([]);
    // After a poll saw the wake: a busy machine stays, an unused one stops.
    const w2 = world({ instance: { status: "Stopped" } });
    let polls = 0;
    const m2 = machine(w2, { busy: async () => (polls++, busy), idleMs: 60_000, pollMs: 5 });
    await m2.wake("user");
    await vi.waitFor(() => expect(polls).toBeGreaterThan(0));
    await m2.relieve();
    expect(stops(w2)).toBe(0);
    busy = false;
    await m2.relieve();
    expect(stops(w2)).toBe(1);
    expect(m2.status().kind).toBe("stopped");
  });

  it("a failed removal leaves the machine running under the idle rule", async () => {
    const w = world({ instance: { status: "Stopped" }, volumeExistsCode: 125 });
    const m = machine(w, { idleMs: 10 });
    await expect(m.remove()).rejects.toThrow();
    await vi.waitFor(() => expect(stops(w)).toBe(1));
  });

  it("cancel (AI off) aborts the image download in flight: nothing is created", async () => {
    const { createServer } = await import("node:http");
    const server = createServer((_q, res) => {
      res.writeHead(200, { "content-length": "1000000" });
      res.write(Buffer.alloc(1000)); // then hangs
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const w = world();
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/ressac-vm-x.raw.zst`;
      const m = machine(w, { image: { version: "x", url, sha256: "0".repeat(64), bytes: 1_000_000 } });
      const installing = m.install();
      await vi.waitFor(() => expect(m.status().kind).toBe("downloading"));
      await m.cancel();
      await expect(installing).rejects.toThrow();
      expect(limactl(w).some((l) => l.startsWith("create"))).toBe(false);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it("cancel (AI off) during a boot stops the machine once it is up; a machine never created stays absent", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const m = machine(w, { idleMs: 60_000 });
    const waking = m.wake("user");
    await m.cancel();
    await waking;
    expect(stops(w)).toBe(1);
    expect(m.status().kind).toBe("stopped");
    const none = machine(world());
    await vi.waitFor(() => expect(none.status().kind).toBe("absent"));
    await none.cancel();
    expect(none.status().kind).toBe("absent");
  });

  it("two wakes at once start once", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const m = machine(w);
    await Promise.all([m.wake("user"), m.wake("user")]);
    expect(w.s.starts).toBe(1);
  });

  it("usage: footprint (Activity Monitor's figure, not the RSS that counts the VM's memory twice) of the processes holding the disk, real disk of the instance; null when absent", async () => {
    const w = world({ instance: { status: "Running" } });
    let asked: string[] = [];
    const run: Runner = async (cmd, args, opts) => {
      if (cmd === "du") return { code: 0, stdout: `1843200\t${w.dir}\n`, stderr: "" };
      if (cmd === "lsof") return { code: 0, stdout: "11\n22\n", stderr: "" };
      if (cmd === "footprint") {
        asked = args;
        const stdout = "com.apple.Virtualization.VirtualMachine [11]: 64-bit    Footprint: 2.5 GB (16384 bytes per page)\nlimactl [22]: 64-bit    Footprint: 115 MB (16384 bytes per page)\nSummary Footprint: 2675 MB\n";
        return { code: 0, stdout, stderr: "" };
      }
      return w.run(cmd, args, opts);
    };
    const m = machine(w, { run });
    expect(await m.usage()).toEqual({ memoryMB: 2675, diskMB: 1800 });
    expect(asked).toEqual(["11", "22"]);
    expect(await machine(world()).usage()).toBeNull();
  });

  it("close hands the stop to a detached script, ends the poll and refuses any later start", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const detach = vi.fn();
    const m = machine(w, { idleMs: 10_000, detach });
    await m.wake("user");
    await m.close();
    expect(detach).toHaveBeenCalledWith([QUIT_STOP, "ressac-vm-stop", join(w.resources, "bin", "limactl"), "ressac", "3", "0", expect.any(String)], { LIMA_HOME: w.home });
    const n = w.s.calls.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(w.s.calls.length).toBe(n);
    await expect(m.wake("user")).rejects.toThrow();
    expect(stops(w)).toBe(0);
  });

  it("close during a start: the script waits for it", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const detach = vi.fn();
    const m = machine(w, { detach });
    const waking = m.wake("user").catch(() => {});
    await m.close();
    expect(detach.mock.calls.at(-1)![0][1]).toBe("ressac-vm-stop");
    expect(detach.mock.calls.at(-1)![0].at(-2)).toBe("1");
    await waking;
  });

  it("the quit script stops a running instance, forced when the plain stop fails, and leaves a stopped one", async () => {
    for (const [state, plain, expected] of [["Running", 0, "stop ressac\n"], ["Running", 1, "stop ressac\nstop --force ressac\n"], ["Stopped", 0, ""]] as const) {
      const d = mkdtempSync(join(tmpdir(), "q-"));
      dirs.push(d);
      const l = join(d, "limactl");
      writeFileSync(l, `#!/bin/sh\n[ "$1" = list ] && { echo ${state}; exit 0; }\n[ "$1" = shell ] && exit 1\necho "$*" >> ${join(d, "log")}\n[ "$2" = --force ] || exit ${plain}\n`);
      chmodSync(l, 0o755);
      writeFileSync(join(d, "launch"), "t1");
      execFileSync("/bin/sh", ["-c", QUIT_STOP, "x", l, "ressac", "0", "0", "t1"], { env: { ...process.env, LIMA_HOME: d } });
      expect(existsSync(join(d, "log")) ? readFileSync(join(d, "log"), "utf8") : "").toBe(expected);
    }
  });

  it("the quit script leaves alone a machine a newer launch took over, even while it waits", async () => {
    for (const wait of ["0", "1"]) {
      const d = mkdtempSync(join(tmpdir(), "q-"));
      dirs.push(d);
      const l = join(d, "limactl");
      writeFileSync(l, `#!/bin/sh\n[ "$1" = list ] && { echo Running; exit 0; }\n[ "$1" = shell ] && exit 1\necho "$*" >> ${join(d, "log")}\n`);
      chmodSync(l, 0o755);
      writeFileSync(join(d, "launch"), "t2");
      execFileSync("/bin/sh", ["-c", QUIT_STOP, "x", l, "ressac", "0", wait, "t1"], { env: { ...process.env, LIMA_HOME: d } });
      expect(existsSync(join(d, "log"))).toBe(false);
    }
  });

  it("each launch that uses or closes the machine writes its own token, and hands it to the quit script", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const detach = vi.fn();
    const m = machine(w, { detach });
    await m.wake("user");
    const token = readFileSync(join(w.home, "launch"), "utf8");
    expect(token).toMatch(/^[0-9a-f-]{36}$/);
    const other = machine(w, { detach: () => {} });
    await other.wake("user");
    expect(readFileSync(join(w.home, "launch"), "utf8")).not.toBe(token);
    await m.close(); // a close takes the duty back with its quit token: its own crash watcher stands down
    expect(readFileSync(join(w.home, "launch"), "utf8")).toBe(`${token}-quit`);
    expect(detach.mock.calls.at(-1)![0].at(-1)).toBe(`${token}-quit`);
  });

  it("the first use leaves a watcher that stops the machine should the host die without quitting", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const detach = vi.fn();
    const m = machine(w, { detach });
    await m.wake("user");
    await m.wake("user");
    const token = readFileSync(join(w.home, "launch"), "utf8");
    expect(detach.mock.calls).toEqual([[[QUIT_STOP, "ressac-vm-watch", join(w.resources, "bin", "limactl"), "ressac", "0", "0", token, String(process.pid)], { LIMA_HOME: w.home }]]);
  });

  it("the watcher waits for the host's end, then stops the machine unless a newer launch or a quit took it", async () => {
    for (const [launch, expected] of [["t1", "stop ressac\n"], ["t1-quit", ""], ["t2", ""]] as const) {
      const d = mkdtempSync(join(tmpdir(), "q-"));
      dirs.push(d);
      const l = join(d, "limactl");
      writeFileSync(l, `#!/bin/sh\n[ "$1" = list ] && { echo Running; exit 0; }\n[ "$1" = shell ] && exit 1\necho "$*" >> ${join(d, "log")}\n`);
      chmodSync(l, 0o755);
      writeFileSync(join(d, "launch"), launch);
      const host = spawn("sleep", ["0.5"]);
      const began = Date.now();
      // Async: a sync run would block the reaping of `host`, whose zombie answers kill -0.
      await promisify(execFile)("/bin/sh", ["-c", QUIT_STOP.replace("sleep 10", "sleep 0.1"), "x", l, "ressac", "0", "0", "t1", String(host.pid)], { env: { ...process.env, LIMA_HOME: d } });
      expect(Date.now() - began).toBeGreaterThanOrEqual(400);
      expect(existsSync(join(d, "log")) ? readFileSync(join(d, "log"), "utf8") : "").toBe(expected);
    }
  });

  it("a harvest never re-creates a removed machine nor boots a failing one; harvestable says so", async () => {
    const gone = world();
    const removed = machine(gone);
    expect(await removed.harvestable()).toBe(false);
    await expect(removed.wake("harvest")).rejects.toThrow();
    expect(limactl(gone).some((l) => l.startsWith("create") || l.startsWith("start"))).toBe(false);
    expect(removed.status().kind).toBe("absent");

    const w = world({ instance: { status: "Stopped" } });
    let fails = true;
    const run: Runner = (cmd, args, o) => (args[0] === "start" && fails ? Promise.resolve({ code: 1, stdout: "", stderr: "vz: boom" }) : w.run(cmd, args, o));
    const m = machine(w, { run });
    expect(await m.harvestable()).toBe(true);
    await expect(m.wake("user")).rejects.toThrow("vz: boom");
    const message = (m.status() as { message: string }).message;
    fails = false;
    expect(await m.harvestable()).toBe(false);
    await expect(m.wake("harvest")).rejects.toThrow();
    expect(w.s.starts).toBe(0);
    expect(m.status()).toMatchObject({ kind: "error", message });
  });

  it("« Réessayer » (install) boots again a stopped machine whose boot failed; a plain stopped one stays stopped", async () => {
    const w = world({ instance: { status: "Stopped" } });
    let fails = true;
    const run: Runner = (cmd, args, o) => (args[0] === "start" && fails ? Promise.resolve({ code: 1, stdout: "", stderr: "vz: boom" }) : w.run(cmd, args, o));
    const m = machine(w, { run, idleMs: 60_000 });
    await m.install();
    expect(w.s.starts).toBe(0);
    await expect(m.wake("user")).rejects.toThrow();
    fails = false;
    await m.install();
    expect(w.s.starts).toBe(1);
    expect(m.status().kind).toBe("running");
  });

  it("remove restarts a stale machine (Podman gone after a Mac sleep) to save the logins, without a 5 min wait", async () => {
    const w = world({ instance: { status: "Running" }, volume: true });
    let stale = true;
    const run: Runner = async (cmd, args, o) => {
      if (cmd.endsWith("podman") && args.includes("info") && stale) return { code: 125, stdout: "", stderr: "connection refused" };
      if (args.join(" ") === "stop --force ressac") stale = false;
      return w.run(cmd, args, o);
    };
    const m = machine(w, { run });
    await vi.waitFor(() => expect(m.status().kind).toBe("running"));
    await m.remove();
    expect(w.s.calls.filter((c) => c.args.includes("info")).length).toBeLessThan(5);
    expect(w.s.calls.some((c) => c.args.includes("export"))).toBe(true);
    expect(m.status().kind).toBe("absent");
  });

  it("a removal cut by a failed delete or a failed listing keeps the machine under the idle rule", async () => {
    for (const fail of ["delete --force ressac", "list --json"]) {
      const w = world({ instance: { status: "Running" } });
      let listed = 0;
      const run: Runner = (cmd, args, o) => {
        const line = args.join(" ");
        // The listing fails once, during the removal (the launch probe is the first).
        const failing = line === fail && (fail !== "list --json" || ++listed === 2);
        return failing ? Promise.resolve({ code: 1, stdout: "", stderr: "lima: boom" }) : w.run(cmd, args, o);
      };
      let busy = true; // until the removal: the launch's own idle rule must not stop it first
      const m = machine(w, { run, idleMs: 10, busy: async () => busy });
      await vi.waitFor(() => expect(m.status().kind).toBe("running"));
      await expect(m.remove({ force: true })).rejects.toThrow();
      expect(m.status().kind).toBe("error");
      busy = false;
      await vi.waitFor(() => expect(stops(w)).toBe(1));
    }
  });

  /** The crash watcher of a launch (QUIT_STOP, `ressac-vm-watch`) as `ps -axww -o args=` shows it: its host's pid last. */
  const watcher = (pid: number) => `/bin/sh -c L=$1 N=$2 T=$5\\012"$L" stop "$N" ressac-vm-watch /Applications/Ressac.app/vm/bin/limactl ressac 0 0 tok-${pid} ${pid}\n`;

  it("another Ressac's mounts: only inUse (what runs in the machine) refuses the restart, never busy (this launch's own start)", async () => {
    for (const inUse of [false, true]) {
      const w = world({ instance: { status: "Running" } });
      w.s.ps = watcher(process.ppid);
      writeFileSync(join(w.dir, "lima.yaml"), TEMPLATE.replace("{{RESSAC_ROOT}}", "/elsewhere/Ressac"));
      const m = machine(w, { busy: async () => true, inUse: async () => inUse, idleMs: 60_000 });
      await vi.waitFor(() => expect(m.status().kind).toBe("running"));
      if (inUse) {
        await expect(m.wake("user")).rejects.toThrow(/autre configuration|another configuration/);
        expect(stops(w)).toBe(0);
        continue;
      }
      await m.wake("user");
      expect(stops(w)).toBe(1);
      expect(w.s.starts).toBe(1);
      expect(readFileSync(join(w.dir, "lima.yaml"), "utf8")).toContain(`location: "${w.ressacRoot}"`);
      await m.wake("user"); // now its own mounts: left running
      expect(w.s.starts).toBe(1);
    }
  });

  it("other mounts with no other live launch (the previous version's leftovers after an update) restart even in use", async () => {
    // Only this launch's watcher and one whose host is gone (or ps fails: a doubt keeps the in-use refusal).
    for (const [ps, refused] of [[watcher(process.pid) + watcher(2 ** 22 + 7), false], [null, true]] as const) {
      const w = world({ instance: { status: "Running" } });
      writeFileSync(join(w.dir, "lima.yaml"), TEMPLATE.replace("{{RESSAC_ROOT}}", "/previous/Ressac"));
      const run: Runner = async (cmd, args, opts) => (cmd === "ps" && ps === null ? { code: 1, stdout: "", stderr: "ps: boom" } : w.run(cmd, args, opts));
      w.s.ps = ps ?? "";
      const m = machine(w, { run, inUse: async () => true, idleMs: 60_000 });
      await vi.waitFor(() => expect(m.status().kind).toBe("running"));
      if (refused) {
        await expect(m.wake("user")).rejects.toThrow(/autre configuration|another configuration/);
        continue;
      }
      await m.wake("user");
      expect(stops(w)).toBe(1);
      expect(w.s.starts).toBe(1);
    }
  });

  it("another live Ressac owns the machine (a second copy of the app): refused, the machine left alone", async () => {
    const w = world({ instance: { status: "Stopped" } });
    mkdirSync(w.home, { recursive: true });
    writeFileSync(join(w.home, "owner"), String(process.ppid)); // alive, and ps names a Ressac
    w.s.ps = "/Users/x/Applications/Ressac.app/Contents/Resources/ressac-host/node host.mjs\n";
    const m = machine(w, { ownerWaitMs: 50, idleMs: 60_000 });
    await expect(m.wake("user")).rejects.toThrow(/autre Ressac|Another Ressac/);
    expect(w.s.starts).toBe(0);
    w.s.instance!.status = "Running"; // the other launch's machine, running: not up for this one (no command runs in it from here)
    expect(await m.up()).toBe(false);
    expect(readFileSync(join(w.home, "owner"), "utf8")).toBe(String(process.ppid));
  });

  it("another live Ressac's running machine: this copy's idle rule, stop, cancel, removal and quit leave it alone", async () => {
    const w = world({ instance: { status: "Running" } });
    mkdirSync(w.home, { recursive: true });
    writeFileSync(join(w.home, "owner"), String(process.ppid));
    w.s.ps = "/Users/x/Applications/Ressac.app/Contents/Resources/ressac-host/node host.mjs\n";
    const detach = vi.fn();
    const m = machine(w, { idleMs: 10, detach });
    await vi.waitFor(() => expect(m.status().kind).toBe("running"));
    await new Promise((r) => setTimeout(r, 50)); // past the idle delay and several polls: none armed
    await m.stop();
    await m.cancel();
    await m.relieve();
    await expect(m.remove()).rejects.toThrow(/autre Ressac|Another Ressac/);
    await m.close();
    expect(stops(w)).toBe(0);
    expect(limactl(w).some((l) => l.startsWith("delete"))).toBe(false);
    expect(detach.mock.calls.some((c) => c[0][1] === "ressac-vm-stop")).toBe(false);
    expect(existsSync(join(w.home, "launch"))).toBe(false); // the owner's token untouched: its crash watcher stays armed
  });

  it("a clean quit removes this launch's owner file; another launch's is kept", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const m = machine(w, { idleMs: 60_000 });
    await m.wake("user");
    expect(readFileSync(join(w.home, "owner"), "utf8")).toBe(String(process.pid));
    await m.close();
    expect(existsSync(join(w.home, "owner"))).toBe(false);
  });

  it("an owner that is gone, not a Ressac host (a reused pid, Ressac's own Firefox), or quits within the wait: this launch takes the machine", async () => {
    for (const [pid, ps] of [[2 ** 22 + 7, ""], [process.ppid, "/usr/bin/vim notes.txt\n"], [process.ppid, "/Applications/Ressac.app/Contents/MacOS/ressac -foreground\n"]] as const) {
      const w = world({ instance: { status: "Stopped" } });
      mkdirSync(w.home, { recursive: true });
      writeFileSync(join(w.home, "owner"), String(pid));
      w.s.ps = ps;
      const m = machine(w, { ownerWaitMs: 50, idleMs: 60_000 });
      await m.wake("user");
      expect(w.s.starts).toBe(1);
      expect(readFileSync(join(w.home, "owner"), "utf8")).toBe(String(process.pid));
    }
    // The previous version's host still quitting after an update's relaunch: waited out.
    const w = world({ instance: { status: "Stopped" } });
    mkdirSync(w.home, { recursive: true });
    writeFileSync(join(w.home, "owner"), String(process.ppid));
    w.s.ps = "ressac-host/node host.mjs\n";
    setTimeout(() => (w.s.ps = ""), 100).unref();
    const m = machine(w, { ownerWaitMs: 5_000, idleMs: 60_000 });
    await m.wake("user");
    expect(w.s.starts).toBe(1);
  });

  it("after an update (the previous version's lima.yaml), the workshop's own start boots the machine again", async () => {
    const w = world({ instance: { status: "Running" } });
    writeFileSync(join(w.dir, "lima.yaml"), TEMPLATE.replace("{{RESSAC_ROOT}}", "/previous/Ressac"));
    w.s.ps = watcher(process.ppid); // another live launch: the in-use probe runs
    // Wired as host.ts does: the real Workshop.busy, which is true during its own ensureStarted.
    const workshop = new Workshop({ paths: spacePaths(mkdtempSync(join(tmpdir(), "m-ws-"))), run: w.run, engine: () => m });
    const m = machine(w, { busy: () => workshop.busy(m), inUse: () => workshop.busy(m, { ownStart: false }), idleMs: 60_000 });
    await vi.waitFor(() => expect(m.status().kind).toBe("running"));
    await workshop.ensureStarted().catch(() => {}); // the container start itself runs on the fake podman: only the boot matters here
    expect(w.s.calls.some((c) => c.cmd.endsWith("podman") && c.args.includes("ps"))).toBe(true);
    expect(stops(w)).toBe(1);
    expect(w.s.starts).toBe(1);
    expect(readFileSync(join(w.dir, "lima.yaml"), "utf8")).toContain(`location: "${w.ressacRoot}"`);
  });

  it("a new image version deletes the files of the older ones, never the logins", async () => {
    const w = world();
    mkdirSync(w.home, { recursive: true });
    for (const f of ["ressac-vm-old.raw", "ressac-vm-old.raw.zst.part", "ressac-vm-old.raw.part", "webaios-home.tar"]) writeFileSync(join(w.home, f), "x");
    const { image } = localImage(w.root);
    await machine(w, { image }).install();
    for (const f of ["ressac-vm-old.raw", "ressac-vm-old.raw.zst.part", "ressac-vm-old.raw.part"]) expect(existsSync(join(w.home, f))).toBe(false);
    expect(w.s.calls.some((c) => c.args.includes("import"))).toBe(true); // the saved logins were kept for their import
  });
  it("a removed machine stays removed: no new launch installs it unasked, nor any wake; « Installer » clears that and installs", async () => {
    const w = world({ instance: { status: "Stopped" }, volume: true });
    const { image } = localImage(w.root);
    await machine(w, { image }).remove();
    const m = machine(w, { image }); // the next launch
    expect(m.status()).toEqual({ kind: "absent", removed: true });
    await expect(m.install({ auto: true })).rejects.toThrow(/Réglages|Settings/);
    for (const reason of ["user", "harvest"] as const) await expect(m.wake(reason)).rejects.toThrow(/Réglages|Settings/);
    expect(await m.harvestable()).toBe(false);
    expect(limactl(w).filter((l) => l.startsWith("create"))).toHaveLength(0);
    expect(m.status()).toEqual({ kind: "absent", removed: true });
    await m.install(); // the click
    expect(limactl(w).filter((l) => l.startsWith("create"))).toHaveLength(1);
    expect(m.status().kind).toBe("running");
    expect(machine(w, { image }).status()).toEqual({ kind: "absent" }); // the mark is gone (a launch's first status before its probe)
  });

  it("a forced removal leaves the machine removed too", async () => {
    const w = world({ instance: { status: "Stopped" } });
    await machine(w).remove({ force: true });
    expect(machine(w).status()).toEqual({ kind: "absent", removed: true });
  });

  it("a failed launch probe counts the machine as stopped (harvestable), never absent; a removed one stays removed", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const run: Runner = (cmd, args, o) => (args.join(" ") === "list --json" ? Promise.resolve({ code: 1, stdout: "", stderr: "lima: boom" }) : w.run(cmd, args, o));
    const m = machine(w, { run });
    expect(await m.harvestable()).toBe(true);
    expect(m.status().kind).toBe("stopped");
    await machine(w).remove({ force: true });
    const r = machine(w, { run });
    expect(await r.harvestable()).toBe(false);
    expect(r.status()).toEqual({ kind: "absent", removed: true });
  });

  it("every wake writes this launch's token again: another Ressac's quit never disarms its crash watcher", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const detach = vi.fn();
    const m = machine(w, { detach });
    await m.wake("user");
    const token = readFileSync(join(w.home, "launch"), "utf8");
    await machine(w).close(); // another Ressac quits
    expect(readFileSync(join(w.home, "launch"), "utf8")).not.toBe(token);
    await m.wake("user");
    expect(readFileSync(join(w.home, "launch"), "utf8")).toBe(token);
    expect(detach.mock.calls.filter((c) => c[0][1] === "ressac-vm-watch")).toHaveLength(1);
  });

  it("remove of a machine in error that Lima lists Running restarts a stale Podman before the export", async () => {
    const w = world({ instance: { status: "Stopped" }, volume: true });
    let fails = true;
    let stale = false;
    const run: Runner = async (cmd, args, o) => {
      if (args[0] === "start" && fails) return { code: 1, stdout: "", stderr: "vz: boom" };
      if (cmd.endsWith("podman") && args.includes("info") && stale) return { code: 125, stdout: "", stderr: "connection refused" };
      if (args.join(" ") === "stop --force ressac") stale = false;
      return w.run(cmd, args, o);
    };
    const m = machine(w, { run });
    await expect(m.wake("user")).rejects.toThrow();
    expect(m.status().kind).toBe("error");
    fails = false;
    w.s.instance!.status = "Running"; // up after all (a late boot), its Podman gone
    stale = true;
    await m.remove();
    expect(limactl(w)).toContain("stop --force ressac");
    expect(w.s.calls.filter((c) => c.args.includes("info")).length).toBeLessThan(10);
    expect(w.s.calls.some((c) => c.args.includes("export"))).toBe(true);
  });

  it("a stop waits for a running apk (bounded), and a running apk counts as busy for the idle poll", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const m = machine(w, { idleMs: 10 });
    await m.wake("harvest");
    w.s.apk = 3; // two polls see it busy; then the stop itself waits for it once more
    await vi.waitFor(() => expect(stops(w)).toBe(1), { timeout: 10_000 });
    const l = limactl(w);
    expect(w.s.apk).toBe(0);
    expect(l.lastIndexOf("shell --workdir / ressac pgrep -x apk")).toBeLessThan(l.findIndex((x) => x.startsWith("stop")));
  });

  it("the quit script waits for a running apk before its stop", async () => {
    const d = mkdtempSync(join(tmpdir(), "q-"));
    dirs.push(d);
    const l = join(d, "limactl");
    // apk runs for the first two probes.
    writeFileSync(l, `#!/bin/sh\n[ "$1" = list ] && { echo Running; exit 0; }\nif [ "$1" = shell ]; then echo p >> ${join(d, "probes")}; [ $(wc -l < ${join(d, "probes")}) -le 2 ]; exit $?; fi\necho "$*" >> ${join(d, "log")}\n`);
    chmodSync(l, 0o755);
    writeFileSync(join(d, "launch"), "t1");
    execFileSync("/bin/sh", ["-c", QUIT_STOP.replace("sleep 2", "sleep 0.05"), "x", l, "ressac", "0", "0", "t1"], { env: { ...process.env, LIMA_HOME: d } });
    expect(readFileSync(join(d, "probes"), "utf8").split("\n").filter(Boolean)).toHaveLength(3);
    expect(readFileSync(join(d, "log"), "utf8")).toBe("stop ressac\n");
  });

  it("a Podman that never answers after a cut upgrade is healed once by apk, then the boot goes on", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const w = world({ instance: { status: "Stopped" }, guestVersion: "3.24.0-5.8.0-1f3b6798d4f7", brokenPodman: true });
      let done = false;
      const p = machine(w).wake("user").finally(() => (done = true));
      while (!done) await vi.advanceTimersByTimeAsync(1000);
      await p;
      expect(w.s.healed).toBe(true);
      // Not owed (a guest on the image): no heal, the boot fails as before.
      const ok = world({ instance: { status: "Stopped" }, brokenPodman: true });
      done = false;
      const q = machine(ok).wake("user").catch((e) => e).finally(() => (done = true));
      while (!done) await vi.advanceTimersByTimeAsync(1000);
      expect(await q).toBeInstanceOf(Error);
      expect(ok.s.healed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed launch probe with no instance folder stays absent (no download from a harvest)", async () => {
    const w = world();
    const run: Runner = (cmd, args, o) => (args.join(" ") === "list --json" ? Promise.resolve({ code: 1, stdout: "", stderr: "lima: boom" }) : w.run(cmd, args, o));
    const m = machine(w, { run });
    expect(await m.harvestable()).toBe(false);
    expect(m.status().kind).toBe("absent");
  });

  it("the removed mark is written before the delete: a delete cut short never reinstalls at the next AI on; a failed one leaves no mark", async () => {
    const w = world({ instance: { status: "Stopped" } });
    let marked: boolean | undefined;
    const run: Runner = (cmd, args, o) => (args[0] === "delete" && (marked = existsSync(join(w.home, "removed"))), w.run(cmd, args, o));
    await machine(w, { run }).remove({ force: true });
    expect(marked).toBe(true);
    const f = world({ instance: { status: "Stopped" } });
    const failing: Runner = (cmd, args, o) => (args[0] === "delete" ? Promise.resolve({ code: 1, stdout: "", stderr: "boom" }) : f.run(cmd, args, o));
    await expect(machine(f, { run: failing }).remove({ force: true })).rejects.toThrow();
    expect(existsSync(join(f.home, "removed"))).toBe(false);
    // Delete and listing both fail: maybe deleted, so the mark stays and nothing reinstalls on its own.
    const u = world({ instance: { status: "Stopped" } });
    let deleted = false;
    const blind: Runner = (cmd, args, o) =>
      args[0] === "delete" ? ((deleted = true), Promise.resolve({ code: 1, stdout: "", stderr: "boom" }))
      : deleted && args[0] === "list" ? Promise.resolve({ code: 1, stdout: "", stderr: "boom" })
      : u.run(cmd, args, o);
    await expect(machine(u, { run: blind }).remove({ force: true })).rejects.toThrow();
    expect(existsSync(join(u.home, "removed"))).toBe(true);
  });

  it("a fresh boot deletes the older versioned engine folders; a machine already running keeps them mounted", async () => {
    for (const status of ["Stopped", "Running"]) {
      const w = world({ instance: { status } });
      const data = join(w.root, "data");
      for (const f of ["engine-old", "engine-new", "other"]) mkdirSync(join(data, f), { recursive: true });
      const m = machine(w, { engine: join(data, "engine-new"), idleMs: 60_000 });
      if (status === "Running") await vi.waitFor(() => expect(m.status().kind).toBe("running"));
      await m.wake("user");
      expect(existsSync(join(data, "engine-old"))).toBe(w.s.starts === 0);
      expect(existsSync(join(data, "engine-new"))).toBe(true);
      expect(existsSync(join(data, "other"))).toBe(true);
    }
  });
});

describe("pause (macOS 14+, driver present)", () => {
  const limaCalls = (w: ReturnType<typeof world>) => w.s.calls.filter((c) => c.cmd.endsWith("limactl"));
  /** Two minutes later on the wall clock, while `f` waits. */
  async function later<T>(f: () => Promise<T>): Promise<T> {
    const real = Date.now.bind(Date);
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + PAUSE_IDLE_MS + 1_000);
    try {
      return await f();
    } finally {
      clock.mockRestore();
    }
  }

  it("pausable renders vmType ressac-vz and gives LIMA_DRIVERS_PATH to every limactl call; not pausable renders vz without it", async () => {
    const w = world({ instance: { status: "Stopped" }, pausable: true });
    const m = machine(w);
    await m.wake("user");
    expect(m.pausable()).toBe(true);
    expect(readFileSync(join(w.dir, "lima.yaml"), "utf8")).toMatch(/^vmType: ressac-vz$/m);
    expect(limaCalls(w).length).toBeGreaterThan(2);
    for (const c of limaCalls(w)) expect(c.env).toEqual({ LIMA_HOME: w.home, LIMA_DRIVERS_PATH: w.driver });
    for (const o of [{ darwinMajor: 22 }, { arch: "x64" }, { driver: join(w.root, "missing") }]) {
      const v = world({ instance: { status: "Stopped" }, pausable: true });
      const n = machine(v, o);
      await n.wake("user");
      expect(n.pausable()).toBe(false);
      expect(readFileSync(join(v.dir, "lima.yaml"), "utf8")).toMatch(/^vmType: vz$/m);
      for (const c of limaCalls(v)) expect(c.env).toEqual({ LIMA_HOME: v.home });
    }
  });

  it("a pausable machine pauses PAUSE_IDLE_MS after nothing is busy: fstrim first, the request exists during the stop, is gone after", async () => {
    const w = world({ instance: { status: "Stopped" }, pausable: true });
    const m = machine(w, { idleMs: 10 }); // ignored when pausable
    await m.wake("user");
    await new Promise((r) => setTimeout(r, 40));
    expect(stops(w)).toBe(0);
    await later(() => vi.waitFor(() => expect(m.status().kind).toBe("stopped")));
    expect(w.s.saveSeen).toEqual([true]);
    const calls = limactl(w);
    const trim = calls.findIndex((l) => /fstrim -a/.test(l));
    expect(trim).toBeGreaterThan(-1);
    expect(trim).toBeLessThan(calls.findIndex((l) => l.startsWith("stop")));
    expect(existsSync(join(w.dir, "ressac-vz.save"))).toBe(false);
  });

  it("a harvest wake on a pausable machine pauses as soon as it is quiet", async () => {
    const w = world({ instance: { status: "Stopped" }, pausable: true });
    const m = machine(w);
    await m.wake("harvest");
    await vi.waitFor(() => expect(m.status().kind).toBe("stopped"));
    expect(w.s.saveSeen).toEqual([true]);
  });

  it("beforePause runs first; a wake during it cancels the pause", async () => {
    const w = world({ instance: { status: "Stopped" }, pausable: true });
    let calls = 0;
    const m: ReturnType<typeof machine> = machine(w, {
      beforePause: async () => {
        calls++;
        void m.wake("user");
        return true;
      },
    });
    await m.wake("harvest");
    await vi.waitFor(() => expect(calls).toBe(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(stops(w)).toBe(0);
    expect(m.status().kind).toBe("running");
    // Without a wake, beforePause runs before the stop.
    const v = world({ instance: { status: "Stopped" }, pausable: true });
    const order: string[] = [];
    const run: Runner = (cmd, args, x) => (args[0] === "stop" && order.push("stop"), v.run(cmd, args, x));
    const n = machine(v, { run, beforePause: async () => (order.push("beforePause"), true) });
    await n.wake("harvest");
    await vi.waitFor(() => expect(n.status().kind).toBe("stopped"));
    expect(order).toEqual(["beforePause", "stop"]);
  });

  it("a wake during the pause's fstrim cancels the pause", async () => {
    const w = world({ instance: { status: "Stopped" }, pausable: true });
    let trims = 0;
    const run: Runner = (cmd, args, x) => {
      if (args.includes("fstrim") && trims++ === 0) void m.wake("user");
      return w.run(cmd, args, x);
    };
    const m: ReturnType<typeof machine> = machine(w, { run });
    await m.wake("harvest");
    await vi.waitFor(() => expect(trims).toBe(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(stops(w)).toBe(0);
    expect(w.s.saveSeen).toEqual([]);
    expect(m.status().kind).toBe("running");
  });

  it("beforePause answering in use (a message sent since the busy check) cancels the pause; the next quiet poll pauses", async () => {
    const w = world({ instance: { status: "Stopped" }, pausable: true });
    const seen: string[] = [];
    const m: ReturnType<typeof machine> = machine(w, {
      // The second call sees what the first refusal left: still running, never stopped.
      beforePause: async () => (seen.push(`${m.status().kind} ${stops(w)}`), seen.length > 1),
    });
    await m.wake("harvest");
    await vi.waitFor(() => expect(m.status().kind).toBe("stopped"));
    expect(seen).toEqual(["running 0", "running 0"]);
    expect(w.s.saveSeen).toEqual([true]);
  });

  it("relieve pauses; close, cancel and remove stop without a request", async () => {
    const w = world({ instance: { status: "Stopped" }, pausable: true });
    const m = machine(w, { pollMs: 60_000 });
    await m.wake("user");
    await m.relieve(); // just woken: kept
    expect(stops(w)).toBe(0);
    const w2 = world({ instance: { status: "Stopped" }, pausable: true });
    let p2 = 0;
    let busy = true;
    const m2 = machine(w2, { busy: async () => (p2++, busy), pollMs: 5 });
    await m2.wake("user");
    await vi.waitFor(() => expect(p2).toBeGreaterThan(0));
    busy = false;
    await m2.relieve();
    expect(w2.s.saveSeen).toEqual([true]);
    // cancel: a real stop.
    const w3 = world({ instance: { status: "Stopped" }, pausable: true });
    const m3 = machine(w3, { pollMs: 60_000 });
    await m3.wake("user");
    await m3.cancel();
    expect(w3.s.saveSeen).toEqual([false]);
    expect(limactl(w3)).toContain("shell --workdir / ressac sudo fstrim -a");
    // close: the quit script, no request left for it.
    const w4 = world({ instance: { status: "Stopped" }, pausable: true });
    const m4 = machine(w4, { pollMs: 60_000 });
    await m4.wake("user");
    await m4.close();
    expect(existsSync(join(w4.dir, "ressac-vz.save"))).toBe(false);
    // remove: deleted, never saved.
    const w5 = world({ instance: { status: "Stopped" }, pausable: true });
    await machine(w5).remove();
    expect(w5.s.saveSeen.every((x) => !x)).toBe(true);
    expect(limactl(w5)).toContain("delete --force ressac");
  });

  it("the detached quit script and crash watcher get LIMA_DRIVERS_PATH", async () => {
    const w = world({ instance: { status: "Stopped" }, pausable: true });
    const detach = vi.fn();
    const m = machine(w, { detach, pollMs: 60_000 });
    await m.wake("user");
    await m.close();
    expect(detach.mock.calls.map((c) => c[0][1])).toEqual(["ressac-vm-watch", "ressac-vm-stop"]);
    for (const c of detach.mock.calls) expect(c[1]).toEqual({ LIMA_HOME: w.home, LIMA_DRIVERS_PATH: w.driver });
  });

  it("after every start the guest clock is set from the RTC; a failing hwclock does not fail the boot", async () => {
    for (const pausable of [true, false]) {
      const w = world({ instance: { status: "Stopped" }, pausable, failClock: true });
      const m = machine(w, { pollMs: 60_000 });
      await m.wake("user");
      expect(m.status().kind).toBe("running");
      const l = limactl(w);
      expect(l).toContain("shell --workdir / ressac sudo hwclock -s -u");
      expect(l.indexOf("shell --workdir / ressac sudo hwclock -s -u")).toBeGreaterThan(l.findIndex((x) => x.startsWith("start")));
      await m.wake("user"); // already running: no start, no clock
      expect(limactl(w).filter((x) => x.endsWith("hwclock -s -u"))).toHaveLength(1);
    }
  });

  it("a failed start after a pause is tried once more; a failed cold start is not", async () => {
    const w = world({ instance: { status: "Stopped" }, pausable: true, failStarts: 1 });
    writeFileSync(join(w.dir, "ressac-vz.state.json"), "{}");
    const m = machine(w, { pollMs: 60_000 });
    await m.wake("user");
    expect(limactl(w).filter((l) => l.startsWith("start"))).toHaveLength(2);
    expect(m.status().kind).toBe("running");
    const v = world({ instance: { status: "Stopped" }, pausable: true, failStarts: 1 });
    const n = machine(v, { pollMs: 60_000 });
    await expect(n.wake("user")).rejects.toThrow();
    expect(limactl(v).filter((l) => l.startsWith("start"))).toHaveLength(1);
    expect(n.status().kind).toBe("error");
  });

  it("a home too long only for the driver's socket falls back to plain vz, no error", async () => {
    // home + "/ressac/sock/podman.sock" is 102 bytes, home + "/ressac/ressac-vz.drv.sock" 104.
    const home = "/tmp/" + "x".repeat(73);
    const m = machine(world({ home, pausable: true }));
    expect(m.status().kind).not.toBe("error");
    expect(m.pausable()).toBe(false);
    // Podman's own socket too long is still the error.
    expect(machine(world({ home: home + "xx" })).status()).toMatchObject({ kind: "error" });
  });

  it("a lasting Broken ressac-vz instance on a launch without a usable driver is switched back to vz, never damaged", async () => {
    const w = world({ instance: { status: "Stopped" } });
    writeFileSync(join(w.dir, "lima.yaml"), TEMPLATE.replaceAll("{{VMTYPE}}", "ressac-vz"));
    const m = machine(w);
    await m.harvestable();
    expect(m.status()).toEqual({ kind: "stopped" });
    expect(readFileSync(join(w.dir, "lima.yaml"), "utf8")).toMatch(/^vmType: vz$/m);
    // A plain Broken one (not ressac-vz) stays damaged.
    const v = world({ instance: { status: "Broken" } });
    const n = machine(v);
    await n.harvestable();
    expect(n.status()).toMatchObject({ kind: "error", forceRemovable: true });
  });

  it("a lima.yaml Lima cannot read (0.1.36 on a Mac) is written again: the machine starts, nothing deleted", async () => {
    const w = world({ instance: { status: "Stopped" } });
    writeFileSync(join(w.dir, "lima.yaml"), "vmType: vz\n# hostResolver: {enabled: false}\ndns: [192.168.5.2] is the guest's resolver, by vmType:\ncpus: 2\n");
    const m = machine(w);
    await m.wake("user");
    expect(m.status()).toEqual({ kind: "running" });
    expect(readFileSync(join(w.dir, "lima.yaml"), "utf8")).not.toContain("is the guest's resolver");
    expect(limactl(w).some((l) => l.startsWith("delete") || l.startsWith("create"))).toBe(false);
  });

  it("not pausable keeps the idleMs rule and the setting (macOS 13)", async () => {
    const w = world({ instance: { status: "Stopped" }, pausable: true });
    const m = machine(w, { darwinMajor: 22, idleMs: 30 });
    await m.wake("user");
    await vi.waitFor(() => expect(stops(w)).toBe(1));
    expect(w.s.saveSeen).toEqual([false]);
    expect(limactl(w)).toContain("shell --workdir / ressac sudo fstrim -a");
  });
});

describe("Windows (Hyper-V)", () => {
  const data = String.raw`C:\Users\Jérôme Dupont\Ressac`;
  const engine = String.raw`C:\Users\Jérôme Dupont\AppData\Local\Ressac\engine`;
  const windows = (w: ReturnType<typeof world>, o: Partial<Parameters<typeof createMachine>[0]> = {}) =>
    machine(w, { platform: "win32", arch: "x64", driver: w.driver, ressacRoot: data, engine, hyperV: async () => "ok", ...o });

  it("renders vmType ressac-hcs, 9p shares at fixed guest paths, Windows paths escaped; every limactl call carries the driver", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const m = windows(w);
    await m.wake("user");
    const yaml = readFileSync(join(w.dir, "lima.yaml"), "utf8");
    expect(yaml).toMatch(/^vmType: ressac-hcs$/m);
    expect(yaml).toMatch(/^mountType: 9p$/m);
    expect(yaml).toContain(`- location: "C:\\\\Users\\\\Jérôme Dupont\\\\Ressac"\n  mountPoint: /ressac/data\n  writable: true`);
    expect(yaml).toContain(`  mountPoint: /ressac/engine\n  writable: false`);
    expect(yaml).toMatch(/^hostResolver: \{enabled: false\}\ndns: \[192\.168\.10\.1\]$/m);
    // The host's loopback, as on macOS and Linux (ressac-guest hostfwd), whatever the HCN subnet.
    expect(m.hostAddress()).toBe("192.168.5.2");
    expect(m.pausable()).toBe(false);
    for (const c of w.s.calls.filter((c) => c.cmd.endsWith("limactl"))) expect(c.env?.LIMA_DRIVERS_PATH).toBe(w.driver);
  });

  it("a Mac's and Linux's shares keep their host paths: no mountPoint, mountType virtiofs", async () => {
    const w = world({ instance: { status: "Stopped" } });
    await machine(w).wake("user");
    const yaml = readFileSync(join(w.dir, "lima.yaml"), "utf8");
    expect(yaml).toMatch(/^mountType: virtiofs$/m);
    expect(yaml).not.toMatch(/^\s*mountPoint:/m);
  });

  it("podman reaches the socket through a device path: Go's dialer refuses `C:\\…` and `/C:/…` on Windows", async () => {
    const base = mkdtempSync(join(tmpdir(), "win-"));
    const w = world({ home: join(base, String.raw`C:\Users\Jérôme Dupont\.ressac-vm`), instance: { status: "Running" } });
    expect(windows(w).args()).toEqual(["--url", `unix:////./${base}/C:/Users/Jérôme Dupont/.ressac-vm/ressac/sock/podman.sock`]);
  });

  it("guestPath: the two shares' paths become the guest's, anything else is refused; identity elsewhere", () => {
    const m = windows(world());
    expect(m.guestPath(String.raw`C:\Users\Jérôme Dupont\Ressac\workspace\mon fichier.txt`)).toBe("/ressac/data/workspace/mon fichier.txt");
    expect(m.guestPath(String.raw`c:\users\jérôme dupont\ressac`)).toBe("/ressac/data");
    expect(m.guestPath(`${engine}\\templates`)).toBe("/ressac/engine/templates");
    expect(() => m.guestPath(String.raw`C:\Users\Jérôme Dupont\Ressac2\x`)).toThrow();
    expect(() => m.guestPath(String.raw`C:\Windows`)).toThrow();
    expect(machine(world()).guestPath("/Users/a/Ressac/x")).toBe("/Users/a/Ressac/x");
  });

  it("Windows Home or Windows 10: unsupported, saying why, and nothing runs", async () => {
    vi.stubGlobal("navigator", { platform: "Win32" }); // the text's PLATFORM() variant
    onTestFinished(() => void vi.unstubAllGlobals());
    for (const state of ["home", "old-build"] as const) {
      const w = world();
      const m = windows(w, { supported: undefined, hyperV: async () => state });
      await expect(m.install()).rejects.toThrow(/Windows 11 Pro/);
      expect(m.status().kind).toBe("unsupported");
      expect(w.s.calls).toEqual([]);
    }
  });

  it("what the user can fix (setup, restart, new session, another account): an error with its text, and nothing runs", async () => {
    for (const [state, text] of [["setup-needed", /Hyper-V/], ["restart-pending", /redémarrez Windows|restart Windows/], ["group-pending", /déconnectez-vous|sign out/], ["in-use", /autre compte Windows|another Windows account/]] as const) {
      const w = world();
      const m = windows(w, { supported: undefined, hyperV: async () => state });
      await expect(m.install()).rejects.toThrow(text);
      await vi.waitFor(() => expect(m.status()).toMatchObject({ kind: "error", message: expect.stringMatching(text), hyperV: state }));
      // The status keeps what the user can fix (Réglages and Welcome show « Activer » from it) after install's guard.
      expect(m.status()).toMatchObject({ hyperV: state });
      expect(w.s.calls).toEqual([]);
    }
  });

  it("the quit stop and crash watcher run Windows' own script (no /bin/sh), with the driver", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const detach = vi.fn();
    const m = windows(w, { detach, pollMs: 60_000 });
    await m.wake("user");
    await m.close();
    expect(detach.mock.calls.map((c) => [c[0][0], c[0][1]])).toEqual([[QUIT_STOP_PS, "ressac-vm-watch"], [QUIT_STOP_PS, "ressac-vm-stop"]]);
    for (const c of detach.mock.calls) expect(c[1]).toEqual({ LIMA_HOME: w.home, LIMA_DRIVERS_PATH: w.driver });
    // The same arguments as QUIT_STOP: the crash watcher's last one stays the host's pid (otherLaunchAlive reads it there).
    expect(detach.mock.calls[0]![0].at(-1)).toBe(String(process.pid));
    // The driver, in LIMA_DRIVERS_PATH, stops the machine.
    expect(QUIT_STOP_PS).toContain("& $env:LIMA_DRIVERS_PATH --stop-machine (Join-Path $env:LIMA_HOME $N)");
    expect(QUIT_STOP_PS).not.toMatch(/\$L stop/);
    expect(QUIT_STOP_PS.indexOf("sudo sync")).toBeGreaterThan(-1);
    expect(QUIT_STOP_PS.indexOf("sudo sync")).toBeLessThan(QUIT_STOP_PS.indexOf("--stop-machine"));
  });

  it("stops and deletes through the driver: limactl's own stop cannot reach the host agent from another console", async () => {
    const w = world({ instance: { status: "Running" }, failStops: 1 });
    const m = windows(w);
    await m.wake("user");
    await m.stop();
    const driverCalls = () => w.s.calls.filter((c) => c.cmd === w.driver).map((c) => c.args);
    // The gentle stop failed once: forced next.
    expect(driverCalls()).toEqual([["--stop-machine", w.dir], ["--stop-machine", w.dir, "--force"]]);
    // HCS ends the VM at once: the guest's writes are flushed first.
    const order = w.s.calls.map((c) => (c.cmd === w.driver ? "driver" : c.args.join(" ").endsWith("sudo sync") ? "sync" : "")).filter(Boolean);
    expect(order.slice(0, 2)).toEqual(["sync", "driver"]);
    expect(limactl(w).filter((l) => l.startsWith("stop"))).toEqual([]);
    expect(w.s.instance?.status).toBe("Stopped");
  });

  it("usage: the instance folder's files and the machine's memory size, without du or lsof", async () => {
    const w = world({ instance: { status: "Running" } });
    writeFileSync(join(w.dir, "diffdisk"), Buffer.alloc(3 * 1024 * 1024));
    linkSync(join(w.dir, "diffdisk"), join(w.dir, "diffdisk.vhdx")); // the driver's hard link: one disk, counted once
    const m = windows(w, { totalMemory: 16 * 1024 ** 3 });
    expect(await m.usage()).toEqual({ memoryMB: 3072, diskMB: 3 });
    expect(w.s.calls.some((c) => ["du", "lsof", "footprint"].includes(c.cmd))).toBe(false);
  });

  it("a boot whose shares or network rules are missing is stopped and reported, never used", async () => {
    const w = world({ instance: { status: "Stopped" }, unguarded: true });
    const m = windows(w);
    await expect(m.wake("user")).rejects.toThrow(/shares or network rules/);
    expect(w.s.calls.filter((c) => c.cmd === w.driver).map((c) => c.args)).toContainEqual(["--stop-machine", w.dir, "--force"]);
    expect(w.s.calls.some((c) => c.cmd.endsWith("podman"))).toBe(false);
  });

  it("a guarded boot goes on (the check asked once per start)", async () => {
    const w = world({ instance: { status: "Stopped" } });
    const m = windows(w);
    await m.wake("user");
    expect(limactl(w).filter((l) => l.includes("RESSAC-LAN"))).toHaveLength(1);
  });

  it("after « Désactiver », Hyper-V's state is asked again: the ok seen at launch does not stay", async () => {
    let state: "ok" | "setup-needed" = "ok";
    const w = world({ instance: null });
    const m = windows(w, { supported: undefined, hyperV: async () => state, hyperVScript: String.raw`C:\vm\hyperv-setup.ps1` });
    await vi.waitFor(() => expect(m.status().kind).toBe("absent"));
    state = "setup-needed";
    await m.hyperV("Disable");
    expect(m.status()).toMatchObject({ kind: "error", hyperV: "setup-needed" });
  });

  it("another live launch is found from Windows' process list", async () => {
    const w = world({ instance: { status: "Running" } });
    w.s.ps = `C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -File C:\\h\\quit-stop.ps1 ressac-vm-watch C:\\vm\\bin\\limactl.exe ressac 0 0 tok ${process.ppid}\r\n`;
    writeFileSync(join(w.dir, "lima.yaml"), "vmType: ressac-hcs\nother: mounts\n");
    const m = windows(w, { busy: async () => true, inUse: async () => true, idleMs: 60_000 });
    await vi.waitFor(() => expect(m.status().kind).toBe("running"));
    await expect(m.wake("user")).rejects.toThrow(/autre configuration|another configuration/);
    expect(w.s.calls.some((c) => c.cmd === "ps")).toBe(false);
  });
});

describe("Linux (Cloud Hypervisor)", () => {
  const linux = (w: ReturnType<typeof world>, o: Partial<Parameters<typeof createMachine>[0]> = {}) => machine(w, { platform: "linux", driver: w.driver, ...o });

  it("renders vmType ressac-ch and the host's architecture, every limactl call carries the driver, never paused", async () => {
    for (const [arch, guest] of [["x64", "x86_64"], ["arm64", "aarch64"]]) {
      const w = world({ instance: { status: "Stopped" } });
      const m = linux(w, { arch });
      await m.wake("user");
      const yaml = readFileSync(join(w.dir, "lima.yaml"), "utf8");
      expect(yaml).toMatch(/^vmType: ressac-ch$/m);
      expect(yaml).toContain(`  arch: ${guest}\n`);
      // Lima's host resolver, which follows the host's network; no fixed DNS (Lima would then skip its resolver).
      expect(yaml).toMatch(/^hostResolver: \{enabled: true\}$/m);
      expect(yaml).not.toMatch(/^dns:/m);
      expect(m.pausable()).toBe(false);
      for (const c of w.s.calls.filter((c) => c.cmd.endsWith("limactl"))) expect(c.env?.LIMA_DRIVERS_PATH).toBe(w.driver);
    }
  });

  it("a Mac's template values stay: vz without the pausing driver", async () => {
    const w = world({ instance: { status: "Stopped" } });
    await machine(w, { arch: "x64" }).wake("user");
    const yaml = readFileSync(join(w.dir, "lima.yaml"), "utf8");
    expect(yaml).toMatch(/^vmType: vz$/m);
    expect(yaml).toContain("  arch: x86_64\n");
    expect(yaml).toMatch(/^hostResolver: \{enabled: false\}\ndns: \[192\.168\.5\.2\]$/m);
    // The template's comments name the placeholders: filled there, a two-line value broke out of its comment (0.1.36).
    expect(yaml.split("\n").filter((l) => l.startsWith("#"))).toEqual([]);
    expect(yaml).not.toContain("is the guest's resolver");
  });

  it("without its driver the machine is unsupported, with a message naming it, and nothing runs", async () => {
    const w = world();
    const missing = join(w.root, "missing-driver");
    const m = linux(w, { supported: undefined, driver: missing });
    await expect(m.install()).rejects.toThrow(missing);
    expect(m.status().kind).toBe("unsupported");
    expect(w.s.calls).toEqual([]);
  });

  it("tools the host could not put in place (the AppImage's copy failed): unsupported, saying where, and nothing runs", async () => {
    const w = world();
    const m = linux(w, { supported: undefined, unusable: { id: "host-machine-tools-copy", args: { path: "/x/tools" } } });
    await expect(m.install()).rejects.toThrow("/x/tools");
    expect(m.status().kind).toBe("unsupported");
    expect(w.s.calls).toEqual([]);
  });

  it("linuxSupport: the driver, then /dev/kvm absent, closed to the user, or open", async () => {
    const root = mkdtempSync(join(tmpdir(), "kvm-"));
    dirs.push(root);
    const driver = join(root, "lima-driver-ressac-ch");
    const kvm = join(root, "kvm");
    expect(await linuxSupport(undefined, kvm)).toBe("driver-absent");
    expect(await linuxSupport(driver, kvm)).toBe("driver-absent");
    writeFileSync(driver, "");
    expect(await linuxSupport(driver, kvm)).toBe("kvm-absent");
    writeFileSync(kvm, "");
    chmodSync(kvm, 0o444);
    // root opens anything: the refusal is only seen as a user.
    if (process.getuid?.() !== 0) expect(await linuxSupport(driver, kvm)).toBe("kvm-denied");
    chmodSync(kvm, 0o666);
    expect(await linuxSupport(driver, kvm)).toBe("ok");
  });

  it("linuxMachineMemoryMB: the PSS of the processes naming the instance folder, not of a folder that only starts like it", async () => {
    const proc = mkdtempSync(join(tmpdir(), "proc-"));
    dirs.push(proc);
    const dir = "/home/u/.ressac-vm/ressac";
    const pid = (n: string, args: string[], pssKB?: number) => {
      mkdirSync(join(proc, n));
      writeFileSync(join(proc, n, "cmdline"), args.join("\0") + "\0");
      if (pssKB !== undefined) writeFileSync(join(proc, n, "smaps_rollup"), `Rss:  ${pssKB * 3} kB\nPss:  ${pssKB} kB\nPss_Anon:  1 kB\n`);
    };
    pid("10", ["cloud-hypervisor", "--api-socket", `path=${dir}/ch.sock`], 2048 * 1024);
    pid("11", ["lima-driver-ressac-ch", "--inst-dir", dir], 30 * 1024);
    pid("12", ["virtiofsd", `--socket-path=${dir}/virtiofs0.sock`]); // gone before its smaps_rollup was read
    pid("13", ["cloud-hypervisor", `path=${dir}2/ch.sock`], 4096 * 1024);
    pid("14", ["firefox"], 999 * 1024);
    pid("15", ["podman", "--url", `unix://${dir}/sock/podman.sock`, "ps"], 50 * 1024); // a client, not the machine
    mkdirSync(join(proc, "self"));
    expect(await linuxMachineMemoryMB(dir, proc)).toBe(2078);
  });

  it("usage on Linux: memory from /proc, disk from du", async () => {
    const w = world({ instance: { status: "Running" } });
    const proc = join(w.root, "proc");
    mkdirSync(join(proc, "7"), { recursive: true });
    writeFileSync(join(proc, "7", "cmdline"), `cloud-hypervisor\0path=${w.dir}/disk\0`);
    writeFileSync(join(proc, "7", "smaps_rollup"), "Pss:  1048576 kB\n");
    const run: Runner = async (cmd, args, opts) => (cmd === "du" ? { code: 0, stdout: `1843200\t${w.dir}\n`, stderr: "" } : w.run(cmd, args, opts));
    expect(await linux(w, { run, proc }).usage()).toEqual({ memoryMB: 1024, diskMB: 1800 });
  });
});

describe("the guest upgrade job", () => {
  it("returns at once, apk runs detached, the mark is rewritten only once apk is done; a second launch while apk runs starts none", async () => {
    const d = mkdtempSync(join(tmpdir(), "u-"));
    dirs.push(d);
    const bin = join(d, "bin");
    mkdirSync(bin);
    const tool = (name: string, body: string) => (writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`), chmodSync(join(bin, name), 0o755));
    tool("apk", `echo "$*" >> ${d}/apk.log; touch ${d}/apk.running; while [ ! -e ${d}/release ]; do sleep 0.05; done; rm ${d}/apk.running`);
    tool("pgrep", `[ "$*" = "-x apk" ] && [ -e ${d}/apk.running ]`);
    tool("podman", "echo 5.8.10");
    writeFileSync(join(d, "alpine-release"), "3.24.4\n");
    writeFileSync(join(d, "version"), "3.24.0-5.8.0-3fb8195081b7\n");
    const script = UPGRADE.replaceAll("/etc/ressac-vm-version", join(d, "version")).replaceAll("/etc/alpine-release", join(d, "alpine-release"));
    const launch = (input: string) => new Promise<number>((ok) => {
      const began = Date.now();
      const p = spawn("/bin/sh", [], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: ["pipe", "ignore", "ignore"] });
      p.on("close", () => ok(Date.now() - began));
      p.stdin.end(input);
    });
    expect(await launch(script)).toBeLessThan(5000); // returns while apk still runs (it waits for the release below)
    await vi.waitFor(() => expect(existsSync(join(d, "apk.running"))).toBe(true));
    expect(await launch(script)).toBeLessThan(5000);
    expect(readFileSync(join(d, "version"), "utf8").trim()).toBe("3.24.0-5.8.0-3fb8195081b7");
    writeFileSync(join(d, "release"), "");
    await vi.waitFor(() => expect(readFileSync(join(d, "version"), "utf8").trim()).toBe("3.24.4-5.8.10-3fb8195081b7"), { timeout: 3000 });
    expect(readFileSync(join(d, "apk.log"), "utf8")).toBe("upgrade --no-cache\n");
  });
});

describe("engineCopy", () => {
  it("copies the shipped engine once to <dataDir>/engine-<content hash>, a new content to a new folder; a failed copy falls back to the shipped one", async () => {
    const d = mkdtempSync(join(tmpdir(), "e-"));
    dirs.push(d);
    const shipped = join(d, "shipped");
    mkdirSync(join(shipped, "blocks"), { recursive: true });
    writeFileSync(join(shipped, "harvester.mjs"), "a");
    writeFileSync(join(shipped, "blocks", "x.mjs"), "b");
    const data = join(d, "data");
    const first = engineCopy(shipped, data);
    expect(first).toMatch(/\/engine-[0-9a-f]{12}$/);
    expect(readFileSync(join(first, "blocks", "x.mjs"), "utf8")).toBe("b");
    writeFileSync(join(first, "marker"), ""); // a second launch of the same build leaves it as it is (mounted by a VM that survived)
    expect(engineCopy(shipped, data)).toBe(first);
    expect(existsSync(join(first, "marker"))).toBe(true);
    writeFileSync(join(shipped, "harvester.mjs"), "a2");
    const second = engineCopy(shipped, data);
    expect(second).not.toBe(first);
    expect(existsSync(first)).toBe(true); // the running machine may mount it: deleted at a later boot
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      writeFileSync(join(d, "file"), "");
      expect(engineCopy(shipped, join(d, "file"))).toBe(shipped);
      expect(err).toHaveBeenCalled();
    } finally {
      err.mockRestore();
    }
  });
});

it("needsStorageConf: only over a user storage.conf that names no driver (never overrides a driver they chose)", () => {
  const xdg = mkdtempSync(join(tmpdir(), "storage-"));
  dirs.push(xdg);
  mkdirSync(join(xdg, "containers"));
  const conf = (text: string) => (writeFileSync(join(xdg, "containers", "storage.conf"), text), needsStorageConf({ XDG_CONFIG_HOME: xdg }));
  expect(conf('[storage]\ngraphroot = "/x"\n')).toBe(true);
  expect(conf('[storage]\ndriver = ""\n')).toBe(true);
  expect(conf('[storage]\n  driver = "btrfs"\n')).toBe(false);
});

it("podmanWithStorageConf: only Ressac's Podman gets the storage.conf, paths with quotes and spaces intact", () => {
  const d = mkdtempSync(join(tmpdir(), "p o'd-"));
  dirs.push(d);
  const podman = join(d, "pod'man");
  writeFileSync(podman, '#!/bin/sh\nprintf "%s|" "$CONTAINERS_STORAGE_CONF" "$@"\n', { mode: 0o755 });
  const conf = join(d, "it's.conf");
  const script = podmanWithStorageConf(podman, conf, join(d, "tools"));
  expect(script).not.toBe(podman);
  expect(execFileSync(script, ["--url", "a b"], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8" })).toBe(`${conf}|--url|a b|`);
  expect(process.env.CONTAINERS_STORAGE_CONF).toBeUndefined();
  // Another Podman (another build): its own script.
  expect(podmanWithStorageConf(`${podman}2`, conf, join(d, "tools"))).not.toBe(script);
});

describe("vmToolsCopy", () => {
  it("copies the AppImage's tools once by their content.sha256, removes older copies nothing runs from and cut-short copies, null when it fails", () => {
    // Real path: macOS's tmpdir is behind a symlink, and /proc shows real paths.
    const d = realpathSync(mkdtempSync(join(tmpdir(), "v-")));
    dirs.push(d);
    const shipped = join(d, "shipped");
    mkdirSync(join(shipped, "bin"), { recursive: true });
    writeFileSync(join(shipped, "bin", "limactl"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(join(shipped, "content.sha256"), "aa  bin/limactl\n");
    // The tools folder reached through a symlink (a home moved to another disk): running processes show real paths.
    mkdirSync(join(d, "real"));
    symlinkSync(join(d, "real"), join(d, "link"));
    const tools = join(d, "link", "tools");
    const proc = join(d, "proc");
    mkdirSync(join(proc, "1"), { recursive: true });
    const first = vmToolsCopy(shipped, tools, proc)!;
    expect(first).toMatch(/\/vm-[0-9a-f]{12}$/);
    expect(statSync(join(first, "bin", "limactl")).mode & 0o111).not.toBe(0); // still executable
    expect(vmToolsCopy(shipped, tools, proc)).toBe(first);
    // A new build: its own copy; the older one stays while a process runs from it (a machine that outlived the app).
    writeFileSync(join(shipped, "content.sha256"), "bb  bin/limactl\n");
    symlinkSync(join(d, "real", "tools", first.split("/").at(-1)!, "bin", "limactl"), join(proc, "1", "exe"));
    mkdirSync(join(tools, ".vm-part-1")); // a copy by a live process: left alone
    mkdirSync(join(tools, ".vm-part-999999")); // cut short: its process is gone
    const second = vmToolsCopy(shipped, tools, proc)!;
    expect(second).not.toBe(first);
    expect(existsSync(first)).toBe(true);
    expect(existsSync(join(tools, ".vm-part-1"))).toBe(true);
    expect(existsSync(join(tools, ".vm-part-999999"))).toBe(false);
    rmSync(join(proc, "1", "exe"));
    // Another launch, alive, uses the second copy with its machine stopped: nothing runs from it, its mark keeps it.
    writeFileSync(join(second, ".pid-1"), "");
    writeFileSync(join(shipped, "content.sha256"), "cc  bin/limactl\n");
    const third = vmToolsCopy(shipped, tools, proc)!;
    expect(existsSync(first)).toBe(false);
    expect(existsSync(second)).toBe(true);
    expect(existsSync(third)).toBe(true);
    // That launch gone: its copy goes at the next launch.
    rmSync(join(proc, "1"), { recursive: true });
    mkdirSync(join(proc, "2"));
    expect(vmToolsCopy(shipped, tools, proc)).toBe(third);
    expect(existsSync(second)).toBe(false);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      rmSync(join(shipped, "content.sha256")); // no list: never a copy keyed on nothing, and never the mount instead
      expect(vmToolsCopy(shipped, tools, proc)).toBeNull();
      expect(err).toHaveBeenCalled();
    } finally {
      err.mockRestore();
    }
  });

});

describe("vmImage", () => {
  it("the pinned image unless RESSAC_VM_IMAGE_URL and RESSAC_VM_IMAGE_SHA256 are both set", async () => {
    const { vmImage } = await import("../host/machine");
    expect(vmImage({}, "arm64")).toBe(VM_IMAGE);
    expect(vmImage({ RESSAC_VM_IMAGE_URL: "file:///x.raw.zst" }, "arm64")).toBe(VM_IMAGE);
    // The packaged app (its host runs with RESSAC_KERNEL_RESOURCES) only ever takes the pinned image.
    expect(vmImage({ RESSAC_KERNEL_RESOURCES: "/App/k", RESSAC_VM_IMAGE_URL: "file:///x.raw.zst", RESSAC_VM_IMAGE_SHA256: "ff" }, "arm64")).toBe(VM_IMAGE);
    // Each architecture its own pinned image.
    expect(vmImage({}, "x64")).toBe(VM_IMAGES.x64);
    expect(VM_IMAGES.x64.url).toMatch(/-x86_64\.raw\.zst$/);
    expect(vmImage({ RESSAC_VM_IMAGE_URL: "file:///b/ressac-vm-3.24.4-5.8.10-abc.raw.zst", RESSAC_VM_IMAGE_SHA256: "ff" })).toEqual({
      version: "3.24.4-5.8.10-abc",
      url: "file:///b/ressac-vm-3.24.4-5.8.10-abc.raw.zst",
      sha256: "ff",
      bytes: 4 * 2 ** 30,
    });
    expect(vmImage({ RESSAC_VM_IMAGE_URL: "https://h/other.zst", RESSAC_VM_IMAGE_SHA256: "ee", RESSAC_VM_IMAGE_VERSION: "v9", RESSAC_VM_IMAGE_BYTES: "12" })).toEqual({
      version: "v9",
      url: "https://h/other.zst",
      sha256: "ee",
      bytes: 12,
    });
  });
});

describe("linuxMemoryLevel", () => {
  const meminfo = (totalKb: number, availableKb: number) => `MemTotal:       ${totalKb} kB\nMemFree:          1000 kB\nMemAvailable:   ${availableKb} kB\n`;
  const psi = (some: number, full: number) => `some avg10=${some.toFixed(2)} avg60=0.00 avg300=0.00 total=1\nfull avg10=${full.toFixed(2)} avg60=0.00 avg300=0.00 total=1\n`;

  it("reads what is available and the stalls, on macOS's scale", async () => {
    const { linuxMemoryLevel } = await import("../host/machine");
    expect(linuxMemoryLevel(meminfo(16_000_000, 8_000_000), psi(0, 0))).toBe(1);
    expect(linuxMemoryLevel(meminfo(16_000_000, 1_500_000), psi(0, 0))).toBe(2);
    expect(linuxMemoryLevel(meminfo(16_000_000, 700_000), psi(0, 0))).toBe(4);
    expect(linuxMemoryLevel(meminfo(16_000_000, 8_000_000), psi(25, 0))).toBe(2);
    expect(linuxMemoryLevel(meminfo(16_000_000, 8_000_000), psi(40, 12.5))).toBe(4);
  });

  it("an older kernel without PSI, or nothing readable, is calm", async () => {
    const { linuxMemoryLevel } = await import("../host/machine");
    expect(linuxMemoryLevel(meminfo(16_000_000, 8_000_000), "")).toBe(1);
    expect(linuxMemoryLevel("", "")).toBe(1);
  });

  it("this machine's /proc gives a level", async () => {
    const { memoryLevel } = await import("../host/machine");
    expect([1, 2, 4]).toContain(await memoryLevel({}, "linux"));
    expect(await memoryLevel({}, "win32")).toBe(1);
  });
});

describe("shippedVmTools", () => {
  it("names the .exe tools and ressac-hcs on win32", () => {
    const vm = String.raw`C:\Program Files\Ressac\ressac-host\vm`;
    expect(shippedVmTools(vm, "win32")).toEqual({
      limactl: String.raw`C:\Program Files\Ressac\ressac-host\vm\bin\limactl.exe`,
      podman: String.raw`C:\Program Files\Ressac\ressac-host\vm\podman.exe`,
      template: String.raw`C:\Program Files\Ressac\ressac-host\vm\lima.yaml`,
      storageConf: String.raw`C:\Program Files\Ressac\ressac-host\vm\podman-storage.conf`,
      driver: String.raw`C:\Program Files\Ressac\ressac-host\vm\libexec\lima\lima-driver-ressac-hcs.exe`,
      hyperVScript: String.raw`C:\Program Files\Ressac\ressac-host\vm\hyperv-setup.ps1`,
    });
  });

  it("keeps ressac-vz and ressac-ch without an extension", () => {
    expect(shippedVmTools("/a/vm", "darwin").driver).toBe("/a/vm/libexec/lima/lima-driver-ressac-vz");
    expect(shippedVmTools("/a/vm", "linux")).toMatchObject({ limactl: "/a/vm/bin/limactl", podman: "/a/vm/podman", driver: "/a/vm/libexec/lima/lima-driver-ressac-ch" });
  });
});

describe("agentLogsFree (Windows: Lima's host agent outlives a stop)", () => {
  const busy = () => Object.assign(new Error("busy"), { code: "EBUSY" });
  it("waits for the last host agent to let its logs go, then removes them", async () => {
    let held = 3;
    const removed: string[] = [];
    const remove = async (f: string) => {
      if (held-- > 0) throw busy();
      removed.push(f.replace(/^.*[\\/]/, ""));
    };
    expect(await agentLogsFree("/m", 10_000, remove)).toBe(true);
    expect(removed).toEqual(["ha.stdout.log", "ha.stderr.log"]);
  });
  it("gives up after its wait, and never on another error", async () => {
    expect(await agentLogsFree("/m", 0, async () => { throw busy(); })).toBe(false);
    expect(await agentLogsFree("/m", 10_000, async () => { throw Object.assign(new Error("no"), { code: "EACCES" }); })).toBe(false);
  });
});
