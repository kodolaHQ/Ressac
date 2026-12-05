import { listOllamaModels } from "./ollama-models.ts";
import { listOwnModels, readOwnKey } from "./own-model.ts";
import { readGrants, readSiteGrants, type LlamaModel, type LocalAi, type Workshop, type WriterAgent } from "../../../packages/kernel/src/index.ts";
import type { LocalAiStateShown, WriterView } from "../shared/api.ts";
import type { WriterShown } from "./writer.ts";
import { startDeviceLogin } from "./device-login.ts";
import { INVALID_KEY, type Keychain } from "./keychain.ts";
import { deleteBackup, exportData, listBackups } from "./data-folder.ts";
import { apiUrlProblem, DEFAULT_OWN_ENGINE, SEARCH_MODEL, type AgentAccount, type LoginResult, type WorkshopOperation, type GrantKind, type GrantRow, type MachineShown, type SettingsResult, type PullProgress, type WriterChoice } from "../shared/settings.ts";
import type { DockerRuntime } from "./docker-runtime.ts";
import type { createMachine } from "./machine.ts";
import { hostSay } from "./locale.ts";
import type { AgentCli } from "./agent-cli.ts";

// The settings page's host side: agent accounts, workshop, local AI, durable grants, data backups.

/** The agents that sign in inside the workshop; one more entry adds one more account row. */
export const AGENT_ACCOUNTS: {
  id: string;
  name: string;
  status: string[];
  logout: string[];
  login: { kind: "terminal" } | { kind: "device"; argv: string[]; origin: string };
  /** Throws when the output is unreadable. */
  parse(r: { code: number; stdout: string; stderr: string }): { loggedIn: boolean; account?: string };
}[] = [
  {
    id: "claude",
    name: "Claude Code",
    status: ["claude", "auth", "status", "--json"],
    logout: ["claude", "auth", "logout"],
    // The chat's login card runs `claude auth login` in a small terminal (kernel openLoginSession).
    login: { kind: "terminal" },
    // `claude auth status` exits 1 when logged out but still prints its JSON: trust the JSON whatever the code.
    parse({ stdout }) {
      const j = JSON.parse(stdout) as { loggedIn?: unknown; email?: unknown };
      return { loggedIn: j.loggedIn === true, ...(typeof j.email === "string" ? { account: j.email } : {}) };
    },
  },
  {
    id: "codex",
    name: "Codex",
    status: ["codex", "login", "status"],
    logout: ["codex", "logout"],
    login: { kind: "device", argv: ["codex", "login", "--device-auth"], origin: "https://auth.openai.com" },
    parse({ stdout, stderr }) {
      const t = stdout + stderr;
      if (t.includes("Logged in using ChatGPT")) return { loggedIn: true, account: "ChatGPT" };
      if (t.includes("API key configured")) return { loggedIn: true, account: hostSay("host-account-api-key") };
      if (t.includes("Not logged in")) return { loggedIn: false };
      throw new Error(tail(t));
    },
  },
];

export const SETTINGS_METHODS = [
  "settings.agents",
  "settings.logout",
  "settings.login",
  "settings.codexKey",
  "settings.codexKeySaved",
  "settings.codexKeyDelete",
  "settings.claudeKey",
  "settings.claudeKeySaved",
  "settings.claudeKeyDelete",
  "settings.ownKey",
  "settings.ownKeySaved",
  "settings.ownKeyDelete",
  "settings.ownModels",
  "settings.ollamaModels",
  "settings.workshop",
  "settings.docker",
  "settings.startDocker",
  "settings.restartWorkshop",
  "settings.workshopOperation",
  "settings.machine",
  "settings.machineUsage",
  "settings.machineInstall",
  "settings.machineRemove",
  "settings.machineSwitchNow",
  "settings.machineHyperV",
  "settings.grants",
  "settings.revoke",
  "settings.backups",
  "settings.deleteBackup",
  "settings.export",
  "ai.state",
  "ai.writer",
  "settings.pullModel",
  "settings.pullProgress",
  "settings.pullInBackground",
] as const;

const KEY = /^[a-z0-9-]{1,100}$/;
const tail = (s: string) => s.trim().split("\n").slice(-3).join("\n").slice(-300);
const PULL_BUSY = () => hostSay("host-pull-busy");
const UNSUPPORTED_MODEL = () => hostSay("host-unsupported-model");
const failure = (e: unknown) => (e instanceof Error ? e.message : String(e));
/**
 * A call that wakes Ressac's machine for the user waits at most this long: the workshop's first image build takes minutes
 * and goes on in the background; meanwhile the call answers that the workshop is not started.
 */
export const startedWithin = <T>(start: Promise<T>, otherwise: T, ms = 60_000): Promise<T> =>
  Promise.race([start.catch(() => otherwise), new Promise<T>((r) => setTimeout(() => r(otherwise), ms).unref?.())]);

export interface SettingsOptions {
  workshop: Pick<Workshop, "state" | "exec" | "restart" | "rebuild" | "secureNetwork" | "ensureStarted">;
  /** The agents' CLIs, downloaded into the workshop's .ressac (host/agent-cli.ts). */
  cli: Pick<AgentCli, "installed" | "ensure">;
  /** Who writes and how (the account check is cached): reset whenever an account may have changed. */
  writer: { shown(): Promise<{ path: WriterShown | "workshop-stopped" | null; choices: WriterShown[]; unavailable: WriterChoice | null; silentLocal?: true }>; reset(): void };
  ai: Pick<LocalAi, "check" | "cancelInstall"> & { embed: Pick<LlamaModel, "install" | "state"> };
  docker: DockerRuntime;
  /** The workshop machine (host/machine.ts); `install` also hands the workshop over to it once installed. */
  machine: Pick<ReturnType<typeof createMachine>, "status" | "usage" | "install" | "remove" | "pausable" | "hyperV"> & {
    /** Ready, but waiting for the sessions in Docker's workshop to end before it takes over (host/engines.ts). */
    waiting(): boolean;
    /** Takes over at once, cutting those sessions. */
    switchNow(): Promise<void>;
  };
  stopApps(): Promise<void>;
  relaunchSessions(): Promise<void>;
  dataDir: string;
  widgetsFolder: string;
  actionsFolder: string;
  names(kind: "widget" | "action" | "siteApp"): Promise<Record<string, string>>;
  denyWidget(id: string): Promise<void>;
  denyAction(id: string): Promise<void>;
  revokeSite(id: string): Promise<void>;
  /** The command that runs `argv` in the workshop without a terminal. */
  deviceCommand(argv: string[]): string[];
  keychain: Keychain;
  claudeKeychain: Keychain;
  /** The key of « Votre modèle »'s OpenAI-compatible API. */
  ownKeychain: Keychain;
  /** Called after an agent's compatible API key is written or removed. */
  forgetKey(kind: "codex" | "claude" | "own"): void;
  /** A system notification (the end of a background model download). */
  notify(n: { title: string; text: string }): void;
  /** One of Ressac's own models finished downloading. */
  modelInstalled?(name: string): void;
  /** Each account check's answer: a sign-out or sign-in made anywhere reaches the open discussions (host.ts). */
  accountsSeen?(accounts: AgentAccount[]): void;
}

/** How long a first agent session waits for a sign-in by code in progress. */
const LOGIN_WAIT_MS = 120_000;

export function createSettingsHandlers(o: SettingsOptions): Record<(typeof SETTINGS_METHODS)[number], (p: any) => unknown> & {
  stopLogins(): void;
  loginEnded(maxMs?: number): Promise<void>;
  /** Starts Ressac's own model downloads (the search model) in the pull slot, after any pull in progress (AI start, models missing). */
  downloadModels(names: string[]): void;
  /** Cancels those downloads and every pull still waiting for the slot (AI off); their partial files stay for the next try. */
  cancelDownloads(): void;
} {
  /** The sign-in by code in progress; one at a time. */
  let signIn: ReturnType<typeof startDeviceLogin> | undefined;
  const stopLogins = () => {
    signIn?.stop();
    signIn = undefined;
  };
  /**
   * The model download in progress, whatever window asked for it; one at a time.
   * shortcut: no cancel button in v1; quitting stops it and the next try resumes from the kept partial file.
   */
  let pull: PullProgress | null = null;
  /** The last failed download of each llama-server model, cleared by a success; a cancel (AI off) is not a failure. */
  const modelErrors = new Map<string, string>();
  /** Bumped by each AI off: a pull started or queued before it is cancelled. */
  let generation = 0;
  const installModel = async (name: string, install: (onPercent: (percent: number | null) => void) => Promise<void>) => {
    const g = generation;
    try {
      await install((percent) => (pull = { name, percent, status: "" }));
      modelErrors.delete(name);
      o.modelInstalled?.(name);
    } catch (e) {
      if (generation === g) modelErrors.set(name, failure(e));
      throw e;
    }
  };
  /** One model at a time, from any window; `pull` is set before the first await, so a second caller sees it. */
  let pulled: Promise<unknown> = Promise.resolve();
  const pullOne = (name: string): Promise<void> => {
    if (pull) return Promise.reject(new Error(PULL_BUSY()));
    pull = { name, percent: null, status: "" };
    const run = pullNow(name);
    pulled = run.catch(() => {});
    return run;
  };
  const pullNow = async (name: string) => {
    try {
      if (name === SEARCH_MODEL) await installModel(name, (p) => o.ai.embed.install(p));
      else throw new Error(UNSUPPORTED_MODEL());
    } finally {
      pull = null;
    }
  };
  const ressacModel = (name: string) => name === SEARCH_MODEL;
  /** Waits while Ressac's own model downloads, so a user pull never cuts into it. */
  const afterRessac = async () => {
    while (pull && ressacModel(pull.name)) await pulled;
  };
  // A failure is kept in modelErrors (shown in Réglages). Busy (a quick AI off → on while the cancelled download still ends),
  // it starts after the current pull, unless AI went off again meanwhile.
  const downloadModels = (names: string[], g = generation): void => {
    if (generation !== g) return;
    if (pull) return void pulled.then(() => downloadModels(names, g));
    void (async () => {
      for (const n of names) if (generation === g) await pullOne(n).catch(() => {});
    })();
  };
  /** The restart or rebuild in progress, whatever page or window asked for it. */
  let operation: WorkshopOperation = null;
  async function agents(): Promise<AgentAccount[]> {
    // The poll of Réglages runs while an account is being signed in or out: the writer's cached check must not outlive it.
    o.writer.reset();
    // On every row, errors and a failed Docker probe included: one failed check does not end the sign-in, so the code stays shown.
    const signing = (a: (typeof AGENT_ACCOUNTS)[number]) => (a.login.kind === "device" && signIn ? { signingIn: true as const } : {});
    const state = await o.workshop.state();
    if (state === "docker-absent" || state === "machine-stopped" || state === "absent" || state === "stopped")
      return AGENT_ACCOUNTS.map((a) => ({ id: a.id, name: a.name, login: a.login.kind, state: state === "docker-absent" ? "docker-absent" : "no-container", ...signing(a) }));
    const seen = await Promise.all(
      AGENT_ACCOUNTS.map(async (a): Promise<AgentAccount> => {
        try {
          if (!(await o.cli.installed(a.id as "claude" | "codex"))) return { id: a.id, name: a.name, login: a.login.kind, state: "not-downloaded", ...signing(a) };
          const r = await o.workshop.exec(a.status);
          let s: ReturnType<typeof a.parse>;
          try {
            s = a.parse(r);
          } catch {
            return { id: a.id, name: a.name, login: a.login.kind, state: "error", error: tail(r.stderr || r.stdout), ...signing(a) };
          }
          return {
            id: a.id,
            name: a.name,
            login: a.login.kind,
            state: s.loggedIn ? "logged-in" : "logged-out",
            ...(s.account ? { account: s.account } : {}),
            ...signing(a),
          };
        } catch (e) {
          return { id: a.id, name: a.name, login: a.login.kind, state: "error", error: failure(e), ...signing(a) };
        }
      }),
    );
    o.accountsSeen?.(seen);
    return seen;
  }

  async function grants(): Promise<GrantRow[]> {
    const rows: GrantRow[] = [];
    for (const [kind, folder] of [["widget", o.widgetsFolder], ["action", o.actionsFolder]] as const) {
      const names = await o.names(kind);
      for (const [key, g] of Object.entries(await readGrants(folder)))
        rows.push({ kind, key, name: names[key] ?? key, profile: g.profile, detail: hostSay("host-grant-reads", { domains: g.domains.join(", ") }) });
    }
    const names = await o.names("siteApp");
    for (const key of Object.keys(await readSiteGrants(o.dataDir)))
      rows.push({ kind: "siteApp", key, name: names[key] ?? key, profile: null, detail: hostSay("host-grant-site-app") });
    return rows;
  }

  const keyResult = async (kind: "codex" | "claude" | "own", change: () => Promise<void>): Promise<SettingsResult> => {
    try {
      await change();
      o.forgetKey(kind);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: failure(e) };
    }
  };

  return {
    stopLogins,
    // The sign-in runs as the agent's user: the sweep before a first session would kill it while the user types the code.
    // It waits for the sign-in, at most `maxMs` (abandoned, or stopped by a leftover process), then ends it: Réglages shows the error.
    loginEnded: async (maxMs = LOGIN_WAIT_MS) => {
      const s = signIn;
      if (!s) return;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([s.ended, new Promise((r) => (timer = setTimeout(r, maxMs)))]);
      clearTimeout(timer);
      if (signIn === s) stopLogins();
    },
    downloadModels,
    cancelDownloads: () => {
      generation++;
      o.ai.cancelInstall();
    },
    "settings.agents": agents,
    "settings.login": async (p: { id?: unknown }): Promise<LoginResult> => {
      const a = AGENT_ACCOUNTS.find((x) => x.id === p?.id);
      if (!a) return { kind: "error", error: hostSay("host-unknown-agent") };
      if (a.login.kind === "terminal") return { kind: "terminal" };
      let state = await o.workshop.state();
      if (state === "machine-stopped") state = await startedWithin(o.workshop.ensureStarted(), state);
      if (state !== "started") {
        const m = o.machine.status();
        return { kind: "error", error: hostSay(state === "machine-stopped" && m.kind === "absent" && m.removed ? "host-machine-removed" : "host-workshop-not-started") };
      }
      stopLogins();
      try {
        await o.cli.ensure(a.id as "claude" | "codex");
        // The login runs the agent's CLI as node: never before the network rules are in place.
        await o.workshop.secureNetwork();
        const started = startDeviceLogin(o.deviceCommand(a.login.argv), { origin: a.login.origin });
        signIn = started;
        // Ended on its own (signed in, code expired) or stopped: Réglages then stops showing the code.
        void started.ended.then(() => {
          if (signIn === started) signIn = undefined;
        });
      } catch (e) {
        return { kind: "error", error: failure(e) };
      }
      const r = await signIn!.result;
      return r;
    },
    "settings.codexKey": (p: { key?: unknown }) => keyResult("codex", async () => {
      if (typeof p?.key !== "string") throw new Error(INVALID_KEY());
      await o.keychain.write(p.key);
    }),
    "settings.codexKeySaved": () => o.keychain.has(),
    "settings.codexKeyDelete": () => keyResult("codex", () => o.keychain.remove()),
    "settings.claudeKey": (p: { key?: unknown }) => keyResult("claude", async () => {
      if (typeof p?.key !== "string") throw new Error(INVALID_KEY());
      await o.claudeKeychain.write(p.key);
    }),
    "settings.claudeKeySaved": () => o.claudeKeychain.has(),
    "settings.claudeKeyDelete": () => keyResult("claude", () => o.claudeKeychain.remove()),
    // The key is saved for the address it is typed with: it is sent to that origin only (host/own-model.ts).
    "settings.ownKey": (p: { key?: unknown; url?: unknown }) => keyResult("own", async () => {
      if (typeof p?.key !== "string") throw new Error(INVALID_KEY());
      if (typeof p.url !== "string" || apiUrlProblem(p.url)) throw new Error(hostSay("host-engine-url-invalid"));
      await o.ownKeychain.write(p.key, new URL(p.url).origin);
    }),
    "settings.ownKeySaved": () => o.ownKeychain.has(),
    "settings.ownKeyDelete": () => keyResult("own", () => o.ownKeychain.remove()),
    "settings.ownModels": async (p: { url?: unknown }) => {
      if (typeof p?.url !== "string" || apiUrlProblem(p.url)) return { ok: false, error: hostSay("host-engine-url-invalid") };
      return listOwnModels({ ...DEFAULT_OWN_ENGINE, kind: "api", apiUrl: p.url }, { key: await readOwnKey(o.ownKeychain) });
    },
    "settings.ollamaModels": (p: { url?: unknown }) => (typeof p?.url === "string" ? listOllamaModels(p.url) : { ok: false, error: "Adresse invalide" }),
    "settings.logout": async (p: { id?: unknown }) => {
      const a = AGENT_ACCOUNTS.find((x) => x.id === p?.id);
      if (a && (await o.cli.installed(a.id as "claude" | "codex"))) await o.workshop.exec(a.logout).catch((e) => console.error("[settings] logout:", e));
      return agents();
    },
    "settings.workshop": () => o.workshop.state(),
    "settings.docker": () => o.docker.status(),
    "settings.startDocker": async (): Promise<SettingsResult> => {
      try {
        await o.docker.start();
        return { ok: true };
      } catch (e) {
        return { ok: false, error: failure(e) };
      }
    },
    "settings.restartWorkshop": async (p: { fresh?: unknown }): Promise<SettingsResult> => {
      if (operation) return { ok: false, error: hostSay("host-workshop-busy") };
      operation = p?.fresh === true ? "rebuild" : "restart";
      try {
        await o.stopApps();
        await (operation === "rebuild" ? o.workshop.rebuild() : o.workshop.restart());
        void o.relaunchSessions();
        return { ok: true };
      } catch (e) {
        return { ok: false, error: failure(e) };
      } finally {
        operation = null;
      }
    },
    "settings.workshopOperation": () => operation,
    "settings.machine": (): MachineShown => ({ ...o.machine.status(), ...(o.machine.waiting() && { waiting: true as const }), ...(o.machine.pausable() && { pausable: true as const }) }),
    "settings.machineUsage": () => o.machine.usage(),
    "settings.machineInstall": async (): Promise<SettingsResult> => {
      try {
        await o.machine.install();
        return { ok: true };
      } catch (e) {
        return { ok: false, error: failure(e) };
      }
    },
    /** « Passer maintenant »: the apps stop, the hand-over cuts the sessions in Docker's workshop, they start again in the machine. */
    "settings.machineSwitchNow": async (): Promise<SettingsResult> => {
      if (!o.machine.waiting()) return { ok: true };
      try {
        await o.stopApps();
        await o.machine.switchNow();
        void o.relaunchSessions();
        return { ok: true };
      } catch (e) {
        return { ok: false, error: failure(e) };
      }
    },
    /** The apps in the machine stop first. `force` (logins lost) only when asked and when the status offers it; else a normal removal. */
    "settings.machineRemove": async (p: { force?: unknown }): Promise<SettingsResult> => {
      const s = o.machine.status();
      const force = p?.force === true && s.kind === "error" && s.forceRemovable === true;
      try {
        await o.stopApps();
        await o.machine.remove({ force });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: failure(e) };
      }
    },
    /**
     * Windows: « Activer l'Atelier » (Hyper-V on, the user in Hyper-V Administrators) or « Désactiver l'Atelier » (the
     * apps and the machine removed, logins kept, then the user out of the group if Ressac put them there). UAC asks.
     */
    "settings.machineHyperV": async (p: { action?: unknown }): Promise<SettingsResult> => {
      const action = p?.action === "disable" ? "Disable" : "Enable";
      try {
        if (action === "Disable") {
          await o.stopApps();
          const k = o.machine.status().kind;
          if (k === "running" || k === "stopped") await o.machine.remove({ force: false });
        }
        const r = await o.machine.hyperV(action);
        return r === "ok" ? { ok: true } : { ok: false, error: hostSay(r === "refused" ? "host-machine-windows-refused" : "host-machine-windows-failed") };
      } catch (e) {
        return { ok: false, error: failure(e) };
      }
    },
    "settings.grants": grants,
    "settings.revoke": async (p: { kind?: unknown; key?: unknown }): Promise<void> => {
      if (typeof p?.key !== "string" || !KEY.test(p.key)) return;
      const k = p.kind as GrantKind;
      if (k === "widget") await o.denyWidget(p.key);
      else if (k === "action") await o.denyAction(p.key);
      else if (k === "siteApp") await o.revokeSite(p.key);
    },
    "settings.backups": () => listBackups(o.dataDir),
    "settings.deleteBackup": async (p: { path?: unknown }): Promise<SettingsResult> => {
      try {
        await deleteBackup(o.dataDir, String(p?.path));
        return { ok: true };
      } catch (e) {
        return { ok: false, error: failure(e) };
      }
    },
    "settings.export": async (p: { to?: unknown }) => {
      try {
        return { ok: true as const, path: await exportData(o.dataDir, String(p?.to)) };
      } catch (e) {
        return { ok: false as const, error: failure(e) };
      }
    },
    "settings.pullModel": async (p: { name?: unknown }): Promise<SettingsResult> => {
      try {
        const g = generation;
        // Rechecked after the wait: of two callers resuming together, the second finds the slot taken by the first and waits again.
        do await afterRessac(); while (ressacModel(String(p?.name)) && pull && ressacModel(pull.name));
        if (generation !== g) throw new Error(hostSay("kernel-ai-install-cancelled"));
        await pullOne(String(p?.name));
        return { ok: true };
      } catch (e) {
        return { ok: false, error: failure(e) };
      }
    },
    // The welcome's download: answers at once, pulls one model after the other, and says the end in a notification.
    "settings.pullInBackground": (p: { names?: unknown }): SettingsResult => {
      const names = Array.isArray(p?.names) ? p.names.map(String) : [];
      if (!names.length || names.some((n) => !ressacModel(n))) return { ok: false, error: UNSUPPORTED_MODEL() };
      const g = generation;
      void (async () => {
        try {
          // A model of Ressac's installed meanwhile is a no-op for LocalAi; one that failed is tried again here.
          await afterRessac();
          for (const n of names) {
            if (generation !== g) return;
            await pullOne(n);
          }
          o.notify({ title: hostSay("host-ai-ready-title"), text: hostSay("host-ai-ready-text") });
        } catch (e) {
          // AI off cancelled it: not a failure to tell.
          if (generation === g) o.notify({ title: hostSay("host-ai-failed-title"), text: hostSay("host-ai-failed-text", { reason: failure(e) }) });
        }
      })();
      return { ok: true };
    },
    "settings.pullProgress": () => pull,
    // The CLI path while the workshop is off (a machine that will wake for a write): say so.
    "ai.writer": async (): Promise<WriterView> => {
      const { path, choices, unavailable, silentLocal } = await o.writer.shown();
      const stopped = path === "workshop-stopped" || (path?.via === "subscription" && (await o.workshop.state()) !== "started");
      return { ...(stopped ? { agent: "workshop-stopped" as const } : (path ?? { agent: null })), choices, unavailable, ...(silentLocal ? { silentLocal } : {}) };
    },
    "ai.state": async (): Promise<LocalAiStateShown> => {
      const v = await o.ai.check().catch(() => undefined);
      const searchError = modelErrors.get(SEARCH_MODEL);
      const search = o.ai.embed.state();
      const errors = {
        ...(searchError ? { searchError } : {}),
        ...(search.state === "error" && search.error ? { searchServerError: search.error } : {}),
      };
      return { ...search, ...(v ? { verification: v } : {}), ...errors };
    },
  };
}
