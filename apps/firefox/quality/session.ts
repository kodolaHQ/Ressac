import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { waitFor } from "../e2e/firefox.ts";
import { launchRessac, type LaunchedRessac } from "../e2e/launch.ts";
import type { Marionette } from "../e2e/marionette.ts";
import { click, inUi, waitUi } from "../e2e/ui.ts";
import { REMOVED_MARKER } from "../host/extensions-removal.ts";
import { APP } from "./paths.ts";

export interface Session {
  m: Marionette;
  w: LaunchedRessac;
  /** True when the owner's site cookies were copied in: logged-in steps can be checked. */
  cookies: boolean;
  shot(name: string): Promise<string>;
  ask(question: string, mark: string, ms?: number): Promise<string | null>;
  answerCard(choice: "allow" | "deny"): Promise<void>;
  close(): Promise<void>;
}

// The quality run's own machine, container and ports: never the owner's ~/.ressac-vm nor the e2e ranges.
const VM_HOME = path.join(os.homedir(), ".ressac-vm-quality");
const CONTAINER = "ressac-workshop-quality";
const LIMA_VERSION = /^lima_version=(\S+)/m.exec(fs.readFileSync(path.join(APP, "scripts/vm-tools.sh"), "utf8"))![1];
const TOOLS = path.join(APP, "dist/cache/vm-tools");

const LIMACTL = path.join(TOOLS, `lima-${LIMA_VERSION}/bin/limactl`);
const DRIVER = path.join(TOOLS, "ressac-vz/lima-driver-ressac-vz");

/**
 * Deletes the quality machine and its home (a leftover of an interrupted run, or this run's), every process still using
 * that home, and the quality workshop container in Docker (where the agent runs until the machine takes over).
 */
function wipeMachine(): void {
  spawnSync("docker", ["rm", "-f", CONTAINER], { stdio: "ignore" });
  // Ressac's detached stop scripts (host/machine.ts QUIT_STOP) carry its launch token: one past its check would call
  // limactl after the removal and bring the home back (measured: _config/networks.yaml).
  const token = fs.existsSync(path.join(VM_HOME, "launch")) ? fs.readFileSync(path.join(VM_HOME, "launch"), "utf8").trim().replace(/-quit$/, "") : "";
  if (token) spawnSync("pkill", ["-9", "-f", token]);
  if (fs.existsSync(VM_HOME)) spawnSync(LIMACTL, ["delete", "--force", "ressac"], { env: { ...process.env, LIMA_HOME: VM_HOME, LIMA_DRIVERS_PATH: DRIVER }, stdio: "ignore" });
  // Only processes naming the quality home: this run's (the run lock keeps a second quality run out).
  spawnSync("pkill", ["-9", "-f", VM_HOME]);
  fs.rmSync(VM_HOME, { recursive: true, force: true });
}

/**
 * The same cleanup from outside: Ctrl-C or vitest ending the worker kills it before afterAll (measured: Ressac left
 * running, ppid 1). Waits for the worker to go, then kills Ressac's group, the machine and the folders. Paths go by
 * env, never argv: `pkill -f <VM home>` must not match the reaper itself.
 */
const REAPER = [
  `while kill -0 "$Q_WORKER" 2>/dev/null; do sleep 1; done`,
  `T=$(cat "$Q_VM/launch" 2>/dev/null); T=\${T%-quit}; [ -n "$T" ] && pkill -9 -f "$T"`,
  `for p in $(pgrep -f -- "--profile $Q_PROFILE"); do kill -9 -"$p" "$p" 2>/dev/null; done`,
  `[ -d "$Q_VM" ] && LIMA_HOME="$Q_VM" LIMA_DRIVERS_PATH="$Q_DRIVER" "$Q_LIMACTL" delete --force ressac >/dev/null 2>&1`,
  `pkill -9 -f "$Q_VM"`,
  `docker rm -f "$Q_CONTAINER" >/dev/null 2>&1`,
  `rm -rf "$Q_VM" "$Q_PROFILE" "$Q_DATA"`,
].join("\n");

/** The owner's Ressac profile: RESSAC_QUALITY_PROFILE, else the install default whose cookies changed last (the one in use). */
function ownerProfile(): string | undefined {
  if (process.env.RESSAC_QUALITY_PROFILE) return process.env.RESSAC_QUALITY_PROFILE;
  const root = path.join(os.homedir(), "Library/Application Support/Ressac");
  let ini: string;
  try {
    ini = fs.readFileSync(path.join(root, "profiles.ini"), "utf8");
  } catch {
    return undefined;
  }
  const cookiesTime = (dir: string) => fs.statSync(path.join(dir, "cookies.sqlite"), { throwIfNoEntry: false })?.mtimeMs ?? -1;
  const dirs = [...new Set([...ini.matchAll(/^Default=(.+)$/gm)].map((d) => path.join(root, d[1]!.trim())))].filter((d) => cookiesTime(d) >= 0);
  return dirs.sort((a, b) => cookiesTime(b) - cookiesTime(a))[0];
}

/** Copies only the site cookies and the containers they belong to (Ruling R8): never logins, keys, history. Read only on the owner's side. */
function copyCookies(into: string): boolean {
  const from = ownerProfile();
  if (!from || !fs.existsSync(path.join(from, "cookies.sqlite"))) return false;
  for (const f of ["cookies.sqlite", "cookies.sqlite-wal", "cookies.sqlite-shm", "containers.json"])
    if (fs.existsSync(path.join(from, f))) fs.copyFileSync(path.join(from, f), path.join(into, f));
  return true;
}

const terminal = (m: Marionette) =>
  inUi<string>(m, "return [...doc.querySelectorAll('.xterm-rows > div')].map((r) => r.textContent).join('\\n').replace(/\\u00a0/g, ' ')", [], "agent");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CARD = '[data-testid="permission-request"]';

/** Ressac on the dev build with real tools, its own machine (created fresh) and a throwaway profile carrying the owner's site cookies. `fixedData` is accepted and ignored until the fixed test profile exists (Ruling R4). */
export async function openSession(o: { headed?: boolean; fixedData?: boolean } = {}): Promise<Session> {
  wipeMachine();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ressac-quality-profile-"));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ressac-quality-data-"));
  // The first launch's removal of agent extensions would delete the owner's Mozilla account from the real keychain.
  fs.writeFileSync(path.join(dataDir, REMOVED_MARKER), "");
  const reaper = spawn("/bin/sh", ["-c", REAPER], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, Q_WORKER: String(process.pid), Q_PROFILE: profile, Q_DATA: dataDir, Q_VM: VM_HOME, Q_LIMACTL: LIMACTL, Q_DRIVER: DRIVER, Q_CONTAINER: CONTAINER },
  });
  reaper.unref();
  let w: LaunchedRessac | undefined;
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      try {
        await w?.close();
      } finally {
        wipeMachine();
        for (const dir of [profile, dataDir]) fs.rmSync(dir, { recursive: true, force: true });
        reaper.kill();
      }
    })());
  try {
    const cookies = copyCookies(profile);
    w = await launchRessac({
      headed: o.headed,
      width: 1440,
      height: 900,
      realTools: true,
      profile,
      dataDir,
      env: {
        RESSAC_VM_HOME: VM_HOME,
        RESSAC_CONTAINER: CONTAINER,
        RESSAC_CONTAINER_PORTS: "5400-5419",
        RESSAC_PORT_MCP_EXTERNAL: "0",
        RESSAC_SENTRY_DSN: "",
        // Empty: Ressac downloads the real Claude Code into its machine.
        RESSAC_TEST_CLI_PRESENT: "",
        // Off, or the host reports the machine unsupported. What it also guards (the default browser, the screen recording
        // grant) only changes from Réglages, which journeys leave alone; the keychain stays read only (marker above). Docker
        // is then managed as for a user: a new machine gets the Claude login from Docker's logins volume (read only), so
        // an installed OrbStack or Docker Desktop that is stopped gets started, and is left running.
        RESSAC_TEST_NO_SYSTEM: "",
      },
    });
    const m = w.marionette;
    await m.setContext("chrome");
    await waitFor(m, "return !!window.ressacWindow", (v) => v === true, 60_000);
    await waitUi(m, "return !!doc.querySelector('[data-testid=\"sidebar\"]')");
    let shots = process.env.RESSAC_QUALITY_RUN_DIR;
    let agentReady = false;
    // The question's typing (after the agent is ready): answerCard's wait starts once it is sent.
    let sent: Promise<void> = Promise.resolve();
    return {
      m,
      w,
      cookies,
      async shot(name) {
        shots ??= fs.mkdtempSync(path.join(os.tmpdir(), "ressac-quality-shots-"));
        const file = path.join(shots, `${name}.png`);
        const png = (await m.command<{ value: string }>("WebDriver:TakeScreenshot", { full: false, hash: false })).value;
        fs.writeFileSync(file, Buffer.from(png, "base64"));
        return file;
      },
      async ask(question, mark, ms = 6 * 60_000) {
        sent = (async () => {
          if (!agentReady) {
            // The workshop runs in Docker until the new machine takes over (host/engines.ts settle); a panel opened before
            // has its session cut by the hand-over (measured: « L'agent s'est arrêté. »). The hand-over writes this mark.
            for (const end = Date.now() + 15 * 60_000; !fs.existsSync(path.join(VM_HOME, "logins-copied")); await sleep(1000))
              if (Date.now() > end) throw new Error("the quality machine never took over the workshop");
            if (await m.execute<boolean>("return document.getElementById('ressac-agent').hidden")) await click(m, '[data-testid="agent-button"]');
            // The machine boots and starts Claude Code (measured: 4 s after the hand-over; a first install of Claude Code takes minutes).
            for (const end = Date.now() + 15 * 60_000; !(await terminal(m)).includes("❯"); await sleep(1000))
              if (Date.now() > end) throw new Error(`the agent never showed its prompt; the panel shows: ${await inUi<string>(m, "return doc.body.innerText", [], "agent")}`);
            agentReady = true;
          }
          await click(m, ".xterm-screen", { frame: "agent" });
          // Accents are not keys the test keyboard knows: the panel's own terminal channel.
          await inUi(m, "ui.ressac.agent.write(arguments[0]); return true;", [question], "agent");
          // A return sent with the text is taken as part of a paste (measured: the question stayed in the box): sent once it shows.
          const flat = (t: string) => t.replace(/\s+/g, "");
          for (const end = Date.now() + 30_000; !flat(await terminal(m)).includes(flat(question).slice(-20)); await sleep(200))
            if (Date.now() > end) throw new Error(`the question never showed in the agent's terminal:\n${await terminal(m)}`);
          await inUi(m, "ui.ressac.agent.write('\\r'); return true;", [], "agent");
        })();
        await sent;
        // Claude Code's answer lines start with ● (⏺ on some terminals); the question itself holds the mark, never matched bare.
        // Read on the visible rows: its output stream only redraws the cells that change (measured: « m scaret »), and a
        // long answer scrolls its first line out of view at once, so questions ask for a short answer.
        const line = new RegExp(`[●⏺]\\s*${mark.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^\\n]*`);
        for (const end = Date.now() + ms; Date.now() < end && !closing; await sleep(1000)) {
          // Closed meanwhile (the journey failed elsewhere): no answer, not an error.
          const hit = line.exec(await terminal(m).catch((e) => (closing ? "" : Promise.reject(e))))?.[0];
          if (hit) return hit.trim();
        }
        return null;
      },
      async answerCard(choice) {
        // The agent reaches its read after thinking a while: up to the answer's own bound, from the question's sending.
        await sent;
        await waitUi(m, `return !!doc.querySelector('${CARD}')`, [], 6 * 60_000).catch(async () => {
          throw new Error(`no access card; the agent's terminal shows:\n${await terminal(m)}`);
        });
        await click(m, `${CARD} ${choice === "allow" ? "button.allow" : "button[data-main]"}`);
      },
      close,
    };
  } catch (e) {
    await close();
    throw e;
  }
}
