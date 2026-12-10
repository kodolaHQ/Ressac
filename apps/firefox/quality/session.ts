import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dispatch, state, waitFor } from "../e2e/firefox.ts";
import { launchRessac, type LaunchedRessac } from "../e2e/launch.ts";
import type { Marionette } from "../e2e/marionette.ts";
import { click, inUi, waitUi } from "../e2e/ui.ts";
import { HOME_NOW } from "../e2e/journee.ts";
import { seedHome, seedTabs, startPages } from "./continuity/fixed-data.ts";
import { CONTAINER, keepClaudeLogin, limaEnv, limactl, prepareMachine, VM_HOME, WIPE, wipeEnv, wipeMachine } from "./machine.ts";
import { HOOK_SKIP, packaged, packagedGuard, PASS_SETTINGS, sameSettings, SETTINGS_BACKUP, userSettings as keepUserSettings, type UserSettings } from "./packaged.ts";
import { claudeExpired, claudeSignedOut, escapeRegExp, Unverified } from "./util.ts";

export interface Session {
  m: Marionette;
  w: LaunchedRessac;
  /** True when the owner's site cookies were copied in (or, packaged, the dedicated user's own profile): logged-in steps can be checked. */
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

export { CONTAINER, VM_HOME } from "./machine.ts";

/** A command run as root in the quality machine (instance `ressac`); throws with its stderr on a non-zero exit. */
export function machineShell(command: string): string {
  const r = spawnSync(limactl(), ["shell", "--workdir", "/", "ressac", "sudo", "sh", "-c", command], { env: { ...process.env, ...limaEnv() }, encoding: "utf8", timeout: 60_000 });
  if (r.status !== 0) throw new Error(`machine: ${command}: ${r.stderr || r.error?.message || `code ${r.status}`}`);
  return r.stdout.trim();
}

/** Claude Code's own sign-in state in the quality workshop; "" when it cannot be asked yet. */
function claudeStatus(): string {
  try {
    return spawnSync(limactl(), ["shell", "--workdir", "/", "ressac", "sudo", "podman", "exec", CONTAINER, "claude", "auth", "status", "--json"], { env: { ...process.env, ...limaEnv() }, encoding: "utf8", timeout: 30_000 }).stdout ?? "";
  } catch {
    return ""; // a fresh AppImage still copying its machine tools (packagedVm throws): asked again later
  }
}

/**
 * The same cleanup from outside: Ctrl-C or vitest ending the worker kills it before afterAll (measured: Ressac left
 * running, ppid 1). Waits for the worker to go, then kills Ressac's group and wipes.
 */
const reaperScript = (machine: boolean, realProfile: boolean) =>
  [
    `while kill -0 "$Q_WORKER" 2>/dev/null; do sleep 1; done`,
    `for p in $(pgrep -f -- "--profile $Q_PROFILE"); do kill -9 -"$p" "$p" 2>/dev/null; done`,
    machine ? WIPE : "",
    // A real profile (packaged) is kept: only its user.js goes back.
    realProfile ? `[ -f "$Q_PROFILE/${USER_JS_BACKUP}" ] && mv -f "$Q_PROFILE/${USER_JS_BACKUP}" "$Q_PROFILE/user.js"; rm -rf "$Q_DATA"` : `rm -rf "$Q_PROFILE" "$Q_DATA"`,
  ].join("\n");
const USER_JS_BACKUP = "user.js.quality-backup";
// Windows (packaged only: the dev build is not run there): the same cleanup in PowerShell, by command line.
const winReaperScript = (realProfile: boolean) =>
  [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "while (Get-Process -Id $env:Q_WORKER) { Start-Sleep 1 }",
    "Get-CimInstance Win32_Process -Filter \"Name = 'ressac.exe'\" | Where-Object { $_.CommandLine -like \"*--profile*$env:Q_PROFILE*\" } | ForEach-Object { taskkill /T /F /PID $_.ProcessId | Out-Null }",
    realProfile
      ? `if (Test-Path "$env:Q_PROFILE\\${USER_JS_BACKUP}") { Move-Item -Force "$env:Q_PROFILE\\${USER_JS_BACKUP}" "$env:Q_PROFILE\\user.js" }; Remove-Item -Recurse -Force $env:Q_DATA`
      : "Remove-Item -Recurse -Force $env:Q_PROFILE, $env:Q_DATA",
  ].join("\n");

// Fixed data never reaches the web: any page but the local ones fails on a dead proxy (localhost is never proxied).
const NO_WEB = { "network.proxy.type": 1, "network.proxy.http": "127.0.0.1", "network.proxy.http_port": 1, "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": 1 };

/**
 * Where Gecko keeps Ressac's profiles.ini (application.ini: Vendor=Mozilla, Name=Ressac, no Profile=). Linux: the legacy
 * folder first (used whenever it or ~/.mozilla exists), else XDG's (nsXREDirProvider.cpp).
 */
export const profileRoots = (home: string, platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env): string[] =>
  platform === "darwin"
    ? [path.join(home, "Library/Application Support/Ressac")]
    : platform === "win32"
      ? [path.win32.join(env.APPDATA || path.win32.join(home, "AppData", "Roaming"), "Mozilla", "Ressac")]
      : [path.join(home, ".mozilla/ressac"), path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "mozilla/ressac")];

/** The profile paths profiles.ini marks default. [Install…] sections give Default=<path>; Firefox without them (Linux)
 * marks a [Profile…] section Default=1 with its Path=. */
export const defaultProfiles = (ini: string): string[] =>
  ini.split(/^\[/m).flatMap((section) => {
    const def = /^Default=(.+)$/m.exec(section)?.[1]?.trim();
    if (!def) return [];
    if (def !== "1") return [def];
    const p = /^Path=(.+)$/m.exec(section)?.[1]?.trim();
    return p ? [p] : [];
  });

/** The owner's Ressac profile: RESSAC_QUALITY_PROFILE, else the install default whose cookies changed last (the one in use). A `Default=` is relative to the folder, or absolute (IsRelative=0): `resolve` takes both. */
function ownerProfile(): string | undefined {
  if (process.env.RESSAC_QUALITY_PROFILE) return process.env.RESSAC_QUALITY_PROFILE;
  const root = profileRoots(os.homedir()).find((r) => fs.existsSync(path.join(r, "profiles.ini")));
  if (!root) return undefined;
  let ini: string;
  try {
    ini = fs.readFileSync(path.join(root, "profiles.ini"), "utf8");
  } catch {
    return undefined;
  }
  const cookiesTime = (dir: string) => fs.statSync(path.join(dir, "cookies.sqlite"), { throwIfNoEntry: false })?.mtimeMs ?? -1;
  const dirs = [...new Set(defaultProfiles(ini).map((d) => path.resolve(root, d)))].filter((d) => cookiesTime(d) >= 0);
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
/** Sets the four settings a packaged pass changes; returns the store's settings after. Workshop mode needs the lab on (else it stays Navigateur). */
async function applySettings(m: Marionette, v: UserSettings): Promise<UserSettings> {
  await dispatch(m, { type: "chooseAgentView", view: v.agentView });
  await dispatch(m, { type: "chooseLanguage", language: v.language });
  await dispatch(m, { type: "chooseAgentProfile", profile: v.agentProfile });
  return (await dispatch(m, { type: "chooseAgentMode", mode: v.agentMode })).settings;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The agent's cards: a tab read (« L'agent veut lire l'onglet… ») and an address it wrote itself.
const CARDS = ['[data-testid="permission-request"]', '[data-testid="address-request"]'];
const CARD = CARDS.join(", ");

/**
 * Ressac on the dev build with real tools, the run's quality machine and a throwaway profile carrying the owner's site cookies.
 * The machine a previous session left Stopped is reused and left in place at close (Ressac's quit stops it; run.ts wipes
 * it after the run); `fresh` wipes it before and after instead (a journey asserting the agent's history passes `fresh: true`: the shared machine keeps Claude Code's conversations). A crash wipes it either way (the reaper).
 * `fixedData`: the continuity screens' profile instead (continuity/fixed-data.ts): the e2e fake tools, no machine, no cookie,
 * no real site, a frozen home clock, reduced motion, no caret blink, `theme` light or dark.
 */
export async function openSession(o: { headed?: boolean; fixedData?: boolean; fresh?: boolean; theme?: "light" | "dark"; env?: Record<string, string> } = {}): Promise<Session> {
  const fixed = !!o.fixedData;
  const pack = packaged();
  // The packaged build drops every RESSAC_TEST_* hook (host/host.ts) and carries no fixed data nor fake writer.
  if (pack && (fixed || Object.keys(o.env ?? {}).some((k) => k.startsWith("RESSAC_TEST_")))) throw new Unverified(HOOK_SKIP);
  if (pack && o.fresh) throw new Unverified("build packagé : la machine de l'utilisateur n'est jamais effacée");
  const app = process.env.RESSAC_QUALITY_APP ?? "";
  // An empty app would resolve to the cwd, and launch.ts would then overwrite the real profile's user.js.
  if (pack && !app) throw new Error("build packagé : RESSAC_QUALITY_APP manquant");
  const refusal = pack ? packagedGuard(os.userInfo().username, app, os.homedir()) : undefined;
  if (refusal) throw new Error(refusal);
  const started = Date.now();
  const runDir = process.env.RESSAC_QUALITY_RUN_DIR;
  // Each real session's start and agent wait, in order: which journey reused the machine, and what it cost.
  const log = (line: string) => runDir && fs.appendFileSync(path.join(runDir, "machine.log"), `${new Date().toISOString()} ${line}\n`);
  if (pack) log("session : machine de l'utilisateur, jamais effacée");
  else if (!fixed) log(`session : machine ${prepareMachine(!!o.fresh)} (${Math.round((Date.now() - started) / 1000)} s)`);
  // Packaged: the dedicated user's real profile (its QA site logins live there; the build ignores RESSAC_DATA_DIR).
  const real = pack ? ownerProfile() : undefined;
  if (pack && !real) throw new Error("build packagé : aucun profil Ressac trouvé (profiles.ini)");
  const profile = real ?? fs.mkdtempSync(path.join(os.tmpdir(), "ressac-quality-profile-"));
  if (real) {
    const userJs = path.join(real, "user.js");
    const backup = path.join(real, USER_JS_BACKUP);
    // A backup left by an interrupted run is the original, never replaced by the user.js that run appended to. An empty
    // backup when there was no user.js: restoring leaves an empty one, which sets nothing.
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, fs.existsSync(userJs) ? fs.readFileSync(userJs) : "");
  }
  // Fixed data: a fixed folder, as Réglages › Données shows its path.
  const dataDir = fixed ? path.join(os.tmpdir(), "ressac-quality-fixed-data") : fs.mkdtempSync(path.join(os.tmpdir(), "ressac-quality-data-"));
  if (fixed) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.mkdirSync(dataDir);
  }
  let pages: Awaited<ReturnType<typeof startPages>> | undefined;
  const win = process.platform === "win32";
  const reaper = spawn(win ? "powershell" : "/bin/sh", win ? ["-NoProfile", "-NonInteractive", "-Command", winReaperScript(pack)] : ["-c", reaperScript(!fixed && !pack, pack)], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, ...(fixed || pack ? {} : wipeEnv()), Q_WORKER: String(process.pid), Q_PROFILE: profile, Q_DATA: dataDir },
  });
  reaper.unref();
  let w: LaunchedRessac | undefined;
  let m!: Marionette;
  let closing: Promise<void> | undefined;
  // Packaged: the user's own settings the session changed (the journeys read the terminal and French), put back at close.
  let userSettings: UserSettings | undefined;
  const close = () =>
    (closing ??= (async () => {
      try {
        if (!fixed && !pack) keepClaudeLogin(); // before the quit stops the machine: a stopped one cannot be read
        // The backup goes only once both are back; otherwise the next packaged session restores them (no store to reach from the reaper).
        if (userSettings && w && real)
          try {
            if (!sameSettings(await applySettings(m, userSettings), userSettings)) throw new Error("le store n'a pas repris toutes les valeurs");
            fs.rmSync(path.join(real, SETTINGS_BACKUP), { force: true });
          } catch (e) {
            log(`réglages de l'utilisateur pas remis (sauvegarde gardée) : ${e instanceof Error ? e.message : String(e)}`);
          }
        await w?.close();
      } finally {
        await pages?.close();
        if (!fixed && o.fresh) wipeMachine();
        if (real && fs.existsSync(path.join(real, USER_JS_BACKUP))) fs.renameSync(path.join(real, USER_JS_BACKUP), path.join(real, "user.js"));
        for (const dir of real ? [dataDir] : [profile, dataDir]) fs.rmSync(dir, { recursive: true, force: true });
        reaper.kill();
      }
    })());
  try {
    // Never the owner's cookies into the packaged pass: its profile has the QA account's own.
    const cookies = pack || (!fixed && copyCookies(profile));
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
    } : pack ? {
      headed: o.headed,
      width: 1440,
      height: 900,
      realTools: true,
      app,
      profile,
      dataDir,
      prefs: { "ressac.telemetry.enabled": false },
      // The machine and container are the user's own (machine.ts); the ports stay off the owner's running Ressac.
      env: { RESSAC_CONTAINER_PORTS: "5400-5419", RESSAC_PORT_MCP_EXTERNAL: "0", MOZ_CRASHREPORTER_DISABLE: "1", ...o.env },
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
      if (pack) {
        // The user's data folder is its own (the build ignores RESSAC_DATA_DIR): what launch.ts seeds in a new one (the
        // terminal view, French) is set here, and its restored tabs (a mailbox among them) leave the driven window.
        userSettings ??= keepUserSettings(path.join(real!, SETTINGS_BACKUP), (await state(m)).settings);
        await applySettings(m, PASS_SETTINGS);
        await dispatch(m, { type: "showBlankPage", windowId: await m.execute<string>("return window.ressacWindow.windowId") });
      }
    };
    await start();
    if (pages) await seedTabs(m, pages.url);
    let shots = runDir;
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
            // A reused machine already has it: Ressac reads it at launch and the machine serves at once, with no Docker phase
            // to cut (host/engines.ts current()), so the panel may open straight away.
            for (const end = Date.now() + 15 * 60_000; !fs.existsSync(path.join(VM_HOME, "logins-copied")); await sleep(1000))
              if (Date.now() > end) throw new Error("the quality machine never took over the workshop");
            if (await m.execute<boolean>("return document.getElementById('ressac-agent').hidden")) await click(m, '[data-testid="agent-button"]');
            // The machine boots and starts Claude Code (measured: 4 s after the hand-over; a first install of Claude Code takes minutes).
            // A signed-out Claude Code shows its login screen, never ❯: asked as the host's Réglages ask it, every 10 s.
            // A user whose own settings are Codex in the chat view (packaged) has a Codex discussion from the launch, before
            // the pass set Claude Code: turning terminal takes that discussion's engine (host/chat-terminal.ts). Picked
            // back in the panel's selector, as a user would.
            const pickClaude = () =>
              inUi<boolean>(m, "const s = doc.querySelector('[data-testid=\"agent-profile\"]'); if (!s || s.value === '' || s.value === 'claude' || ![...s.options].some((o) => o.value === 'claude')) return false; s.value = 'claude'; s.dispatchEvent(new Event('change', { bubbles: true })); return true;", [], "agent");
            let picked = false;
            for (let end = Date.now() + 15 * 60_000, n = 0; !(await terminal(m)).includes("❯"); await sleep(1000), n++) {
              // Once: an engine not read yet ('') is left alone, and a refused switch is not pressed again every second.
              if (!picked && (picked = await pickClaude())) log("moteur de la fenêtre remis sur Claude Code (la discussion du lancement était Codex)");
              // The chat view has no terminal to read: said within seconds, not after the 15 min wait.
              if (n >= 10 && (await inUi<boolean>(m, "return !!doc.querySelector('[data-testid=\"chat-composer\"]')", [], "agent")))
                throw new Unverified("panneau de l'agent en vue Discussion : les parcours lisent le terminal");
              // The journeys ask Claude Code: another engine is said at once, not after 15 min.
              if (n >= 10) {
                const engine = (await state(m)).settings.agentProfile;
                if (engine !== "claude" || /OpenAI Codex/.test(await terminal(m)))
                  throw new Unverified(`moteur de l'agent : ${engine === "claude" ? "Codex à l'écran" : engine}, pas Claude Code : les parcours demandent à Claude Code`);
              }
              if (!fixed && n % 10 === 0 && claudeSignedOut(claudeStatus())) throw new Unverified("agent non connecté à Claude");
              // Stopped after the hand-over (waited above): it never comes back alone (30 s leaves the relaunch of cut sessions its time), said then, not after 15 min. Read as text
              // (the session's UI is French): released builds have no test id there.
              if (n >= 30) {
                const panel = await inUi<string>(m, "return doc.body.innerText", [], "agent");
                if (/L'agent s'est arrêté\.|L'agent n'a pas pu démarrer/.test(panel)) throw new Error(`the agent stopped before its prompt; the panel shows: ${panel}`);
              }
              if (Date.now() > end) throw new Error(`the agent never showed its prompt; the panel shows: ${await inUi<string>(m, "return doc.body.innerText", [], "agent")}`);
            }
            // Claude Code's first-run setup (theme picker…) also shows ❯, as its menu cursor: a terminal where Claude Code
            // was never opened before (packaged: the user signed in through the chat view). Not driven: its steps change.
            if (/Choose the text style|Let's get started/.test(await terminal(m)))
              throw new Unverified("Claude Code jamais ouvert dans le terminal de cet utilisateur : premier lancement (choix du thème) à faire à la main");
            agentReady = true;
            log(`agent prêt ${Math.round((Date.now() - started) / 1000)} s après le début de la session`);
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
          const shown = await terminal(m).catch((e) => (closing ? "" : Promise.reject(e)));
          const hit = line.exec(shown)?.[0];
          if (hit) return hit.trim();
          // A login whose refresh was revoked: `claude auth status` still says signed in, only the answer tells.
          if (!fixed && claudeExpired(shown)) throw new Unverified("agent non connecté à Claude (connexion expirée)");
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
