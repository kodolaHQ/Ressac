import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { waitFor } from "../e2e/firefox.ts";
import { launchRessac, type LaunchedRessac } from "../e2e/launch.ts";
import type { Marionette } from "../e2e/marionette.ts";
import { click, inUi, waitUi } from "../e2e/ui.ts";
import { HOME_NOW } from "../e2e/journee.ts";
import { seedHome, seedTabs, startPages } from "./continuity/fixed-data.ts";
import { APP } from "./paths.ts";
import { claudeSignedOut, escapeRegExp, Unverified } from "./util.ts";

export interface Session {
  m: Marionette;
  w: LaunchedRessac;
  /** True when the owner's site cookies were copied in: logged-in steps can be checked. */
  cookies: boolean;
  shot(name: string): Promise<string>;
  ask(question: string, mark: string, ms?: number): Promise<string | null>;
  answerCard(choice: "allow" | "deny"): Promise<void>;
  /**
   * Kills Ressac at once (SIGKILL to the process group it was launched in, never by name), runs `alsoKill` right after (no
   * live Ressac sees it), then starts Ressac again on the same profile, data and machine home.
   */
  relaunchAfterKill(alsoKill?: () => void): Promise<void>;
  close(): Promise<void>;
}

// The quality run's own machine, container and ports: never the owner's ~/.ressac-vm nor the e2e ranges.
export const VM_HOME = path.join(os.homedir(), ".ressac-vm-quality");
export const CONTAINER = "ressac-workshop-quality";
const LIMA_VERSION = /^lima_version=(\S+)/m.exec(fs.readFileSync(path.join(APP, "scripts/vm-tools.sh"), "utf8"))![1];
const TOOLS = path.join(APP, "dist/cache/vm-tools");

const LIMACTL = path.join(TOOLS, `lima-${LIMA_VERSION}/bin/limactl`);
const DRIVER = path.join(TOOLS, "ressac-vz/lima-driver-ressac-vz");

/**
 * Deletes the quality workshop container in Docker (where the agent runs until the machine takes over), the quality
 * machine and its home (a leftover of an interrupted run, or this run's), and every process still at work on them.
 * Paths go by env, never argv: `pkill -f <VM home>` must not match this script.
 * Ressac's detached stop scripts (host/machine.ts QUIT_STOP) carry its launch token; they go with their children, or a
 * limactl they started outlives them and brings the home back after its removal (measured: _config/networks.yaml).
 */
const WIPE = [
  `tree() { for c in $(pgrep -P "$1"); do tree "$c"; done; echo "$1"; }`,
  `docker rm -f "$Q_CONTAINER" >/dev/null 2>&1`,
  `T=$(cat "$Q_VM/launch" 2>/dev/null); T=\${T%-quit}`,
  `[ -n "$T" ] && for p in $(pgrep -f -- "$T"); do kill -9 $(tree "$p") 2>/dev/null; done`,
  `[ -d "$Q_VM" ] && LIMA_HOME="$Q_VM" LIMA_DRIVERS_PATH="$Q_DRIVER" "$Q_LIMACTL" delete --force ressac >/dev/null 2>&1`,
  // Only processes naming the quality home: this run's (the run lock keeps a second quality run out).
  `pkill -9 -f "$Q_VM"`,
  `rm -rf "$Q_VM"`,
].join("\n");
const WIPE_ENV = { Q_VM: VM_HOME, Q_LIMACTL: LIMACTL, Q_DRIVER: DRIVER, Q_CONTAINER: CONTAINER };
const wipeMachine = () => spawnSync("/bin/sh", ["-c", WIPE], { env: { ...process.env, ...WIPE_ENV }, stdio: "ignore" });

/** A command run as root in the quality machine (instance `ressac`); throws with its stderr on a non-zero exit. */
export function machineShell(command: string): string {
  const r = spawnSync(LIMACTL, ["shell", "--workdir", "/", "ressac", "sudo", "sh", "-c", command], { env: { ...process.env, LIMA_HOME: VM_HOME, LIMA_DRIVERS_PATH: DRIVER }, encoding: "utf8", timeout: 60_000 });
  if (r.status !== 0) throw new Error(`machine: ${command}: ${r.stderr || r.error?.message || `code ${r.status}`}`);
  return r.stdout.trim();
}

/** Claude Code's own sign-in state in the quality workshop; "" when it cannot be asked yet. */
const claudeStatus = () =>
  spawnSync(LIMACTL, ["shell", "--workdir", "/", "ressac", "sudo", "podman", "exec", CONTAINER, "claude", "auth", "status", "--json"], { env: { ...process.env, LIMA_HOME: VM_HOME, LIMA_DRIVERS_PATH: DRIVER }, encoding: "utf8", timeout: 30_000 }).stdout ?? "";

/**
 * The same cleanup from outside: Ctrl-C or vitest ending the worker kills it before afterAll (measured: Ressac left
 * running, ppid 1). Waits for the worker to go, then kills Ressac's group and wipes.
 */
const reaperScript = (machine: boolean) =>
  [
    `while kill -0 "$Q_WORKER" 2>/dev/null; do sleep 1; done`,
    `for p in $(pgrep -f -- "--profile $Q_PROFILE"); do kill -9 -"$p" "$p" 2>/dev/null; done`,
    machine ? WIPE : "",
    `rm -rf "$Q_PROFILE" "$Q_DATA"`,
  ].join("\n");

// Fixed data never reaches the web: any page but the local ones fails on a dead proxy (localhost is never proxied).
const NO_WEB = { "network.proxy.type": 1, "network.proxy.http": "127.0.0.1", "network.proxy.http_port": 1, "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": 1 };

/** The owner's Ressac profile: RESSAC_QUALITY_PROFILE, else the install default whose cookies changed last (the one in use). A `Default=` is relative to the folder, or absolute (IsRelative=0): `resolve` takes both. */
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
  const dirs = [...new Set([...ini.matchAll(/^Default=(.+)$/gm)].map((d) => path.resolve(root, d[1]!.trim())))].filter((d) => cookiesTime(d) >= 0);
  return dirs.sort((a, b) => cookiesTime(b) - cookiesTime(a))[0];
}

/** Copies only the site cookies and the containers they belong to (Ruling R8): never logins, keys, history. Read only on the owner's side. */
function copyCookies(into: string): boolean {
  const from = ownerProfile();
  if (!from || !fs.existsSync(path.join(from, "cookies.sqlite"))) return false;
  // The owner's Ressac locks cookies.sqlite (measured: SQLite's .backup gets « database is locked »), so the files are
  // copied while it writes: a copy torn at a checkpoint is checked and taken again. No sqlite3: the copy is kept as is.
  const db = path.join(into, "cookies.sqlite");
  for (let i = 0; i < 3; i++) {
    for (const f of ["cookies.sqlite", "cookies.sqlite-wal", "cookies.sqlite-shm"]) {
      fs.rmSync(path.join(into, f), { force: true });
      if (fs.existsSync(path.join(from, f))) fs.copyFileSync(path.join(from, f), path.join(into, f));
    }
    const check = spawnSync("sqlite3", [db, "PRAGMA integrity_check;"], { encoding: "utf8", timeout: 30_000 });
    if (check.error || check.stdout.trim() === "ok") break;
  }
  if (fs.existsSync(path.join(from, "containers.json"))) fs.copyFileSync(path.join(from, "containers.json"), path.join(into, "containers.json"));
  return true;
}

const terminal = (m: Marionette) =>
  inUi<string>(m, "return [...doc.querySelectorAll('.xterm-rows > div')].map((r) => r.textContent).join('\\n').replace(/\\u00a0/g, ' ')", [], "agent");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The agent's cards: a tab read (« L'agent veut lire l'onglet… ») and an address it wrote itself.
const CARDS = ['[data-testid="permission-request"]', '[data-testid="address-request"]'];
const CARD = CARDS.join(", ");

/**
 * Ressac on the dev build with real tools, its own machine (created fresh) and a throwaway profile carrying the owner's site cookies.
 * `fixedData`: the continuity screens' profile instead (continuity/fixed-data.ts): the e2e fake tools, no machine, no cookie,
 * no real site, a frozen home clock, reduced motion, no caret blink, `theme` light or dark.
 */
export async function openSession(o: { headed?: boolean; fixedData?: boolean; theme?: "light" | "dark"; env?: Record<string, string> } = {}): Promise<Session> {
  const fixed = !!o.fixedData;
  if (!fixed) wipeMachine();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ressac-quality-profile-"));
  // Fixed data: a fixed folder, as Réglages › Données shows its path.
  const dataDir = fixed ? path.join(os.tmpdir(), "ressac-quality-fixed-data") : fs.mkdtempSync(path.join(os.tmpdir(), "ressac-quality-data-"));
  if (fixed) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.mkdirSync(dataDir);
  }
  let pages: Awaited<ReturnType<typeof startPages>> | undefined;
  const reaper = spawn("/bin/sh", ["-c", reaperScript(!fixed)], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, ...WIPE_ENV, Q_WORKER: String(process.pid), Q_PROFILE: profile, Q_DATA: dataDir },
  });
  reaper.unref();
  let w: LaunchedRessac | undefined;
  let m!: Marionette;
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      try {
        await w?.close();
      } finally {
        await pages?.close();
        if (!fixed) wipeMachine();
        for (const dir of [profile, dataDir]) fs.rmSync(dir, { recursive: true, force: true });
        reaper.kill();
      }
    })());
  try {
    const cookies = !fixed && copyCookies(profile);
    if (fixed) {
      pages = await startPages();
      await seedHome(dataDir);
    }
    const options: Parameters<typeof launchRessac>[0] = fixed ? {
      headed: o.headed,
      width: 1440,
      height: 900,
      profile,
      dataDir,
      agentView: "chat",
      // The fake Claude Code signed in: the agent panel shows a discussion, not its sign-in.
      writer: "claude",
      prefs: { ...NO_WEB, "ui.prefersReducedMotion": 1, "ui.systemUsesDarkTheme": o.theme === "dark" ? 1 : 0, "ui.caretBlinkTime": 0 },
      env: { RESSAC_TEST_HOME_NOW: HOME_NOW, RESSAC_OLLAMA_URL: "http://127.0.0.1:9", ...o.env },
    } : {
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
        // The real machine and a managed Docker, every other system guard of RESSAC_TEST_NO_SYSTEM kept (keychain,
        // Réglages' system actions). A new machine gets the Claude login from Docker's logins volume (read only), so an
        // installed OrbStack or Docker Desktop that is stopped gets started, and is left running.
        RESSAC_TEST_REAL_MACHINE: "1",
        ...o.env,
      },
    };
    const start = async () => {
      w = await launchRessac(options);
      m = w.marionette;
      await m.setContext("chrome");
      await waitFor(m, "return !!window.ressacWindow", (v) => v === true, 60_000);
      await waitUi(m, "return !!doc.querySelector('[data-testid=\"sidebar\"]')");
    };
    await start();
    if (pages) await seedTabs(m, pages.url);
    let shots = process.env.RESSAC_QUALITY_RUN_DIR;
    let agentReady = false;
    // The question's typing (after the agent is ready): answerCard's wait starts once it is sent.
    let sent: Promise<void> = Promise.resolve();
    return {
      get m() {
        return m;
      },
      get w() {
        return w!;
      },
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
            // A signed-out Claude Code shows its login screen, never ❯: asked as the host's Réglages ask it, every 10 s.
            for (let end = Date.now() + 15 * 60_000, n = 0; !(await terminal(m)).includes("❯"); await sleep(1000), n++) {
              if (!fixed && n % 10 === 0 && claudeSignedOut(claudeStatus())) throw new Unverified("agent non connecté à Claude");
              if (Date.now() > end) throw new Error(`the agent never showed its prompt; the panel shows: ${await inUi<string>(m, "return doc.body.innerText", [], "agent")}`);
            }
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
        const line = new RegExp(`[●⏺]\\s*${escapeRegExp(mark)}[^\\n]*`);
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
        await click(m, CARDS.map((c) => `${c} ${choice === "allow" ? "button.allow" : "button[data-main]"}`).join(", "));
      },
      async relaunchAfterKill(alsoKill) {
        // Its own group (launch.ts spawns it detached): the host and what it runs go with it, as when the Mac loses power.
        try {
          process.kill(-w!.pid, "SIGKILL");
        } catch (e) {
          throw new Error(`Ressac (groupe ${w!.pid}) n'a pas pu être tué : ${e instanceof Error ? e.message : String(e)}`);
        }
        alsoKill?.();
        await w!.close();
        agentReady = false;
        await start();
      },
      close,
    };
  } catch (e) {
    await close();
    throw e;
  }
}
