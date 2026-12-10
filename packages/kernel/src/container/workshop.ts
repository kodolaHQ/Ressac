import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { lstat, mkdir, rm, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { validFolder } from "../applications/manifest.js";
import { CONTAINER_PATH, KERNEL_ROOT, type SpacePaths } from "../paths.js";
import type { Owner } from "../workflows/schema.js";
import { say } from "../i18n.js";
import { portRange } from "./ports.js";
import { dockerEngine, type ContainerEngine } from "./engine.js";
import { CODE_TIMEOUT_EXCEEDED, createRunner, type RunResult, type Runner } from "./runner.js";
import { inFolder, listFolder, readFiles, type ReadFiles } from "../workspace/confined.js";
import { realInternal } from "../workspace/initialize.js";
import type { Snapshot } from "../workspace/instructions.js";
import type { StoreId } from "../mask/inventory.js";
import { LIMITS, listClaudeSessions, readInstructionFiles, writeInstructionFiles } from "./instruction-files.js";

export const CONTAINER_NAME = "ressac-workshop";
// Read on every call so a second app (Firefox build) can run its own container.
export const containerName = (): string => process.env.RESSAC_CONTAINER || CONTAINER_NAME;
export const IMAGE = "ressac-workshop:1";
/** Read for the container created before the rename to Ressac: `webaios-<rest>` for `ressac-<rest>`. */
export const LEGACY_CONTAINER_PREFIX = "webaios-";
const legacyContainer = (): string | null => {
  const name = containerName();
  return name.startsWith("ressac-") ? LEGACY_CONTAINER_PREFIX + name.slice("ressac-".length) : null;
};
// Stored format kept across the rename to Ressac: a Docker volume cannot be renamed, and this one holds the agent's logins.
export const VOLUME_HOME = "webaios-home";
/** Podman's answer for a container whose storage cannot be read (an unclean shutdown emptied its layer's link files). */
const BROKEN_STORAGE = /getting graph driver info/i;

/**
 * A volume's CreatedAt as epoch ms: Docker prints RFC 3339, Podman a Go time whose zone name follows the machine's zone
 * (CET, CEST…), so only the offset counts. Another shape is kept as it is.
 */
export function homeInstant(out: string): string {
  const m = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(\.\d+)?\s*(Z|[+-]\d\d:?\d\d)?/.exec(out.trim());
  if (!m) return out.trim();
  const offset = !m[4] || m[4] === "Z" ? "Z" : `${m[4].slice(0, 3)}:${m[4].slice(-2)}`;
  const ms = Date.parse(`${m[1]}T${m[2]}${(m[3] ?? "").slice(0, 4)}${offset}`);
  return Number.isNaN(ms) ? out.trim() : String(ms);
}
/**
 * Ports published by the container, the same on the Mac and inside: 5280-5299 by default, out of Vite's range (5173…).
 * Two containers cannot publish the same ports, so a second app (Firefox build) sets RESSAC_CONTAINER_PORTS (`min-max`).
 * Read on every call, like containerName().
 */
export function containerPortRange(): [number, number] {
  return portRange(process.env.RESSAC_CONTAINER_PORTS);
}
/** The docker probes must not block if Docker Desktop is stuck at startup. */
const PROBE_DELAY_MS = 30_000;
const OUTDATED_PROBE_MS = 5_000;
/** The rules and the proxy (a privileged exec that starts Node): past 30 s on a slow machine (Hyper-V nested in a VM), yet bounded. */
export const NETWORK_APPLY_DELAY_MS = 2 * 60_000;
/** First build: download of the base image and install of the agent. Beyond that, it is blocked. */
export const BUILD_DELAY_MS = 20 * 60_000;

/** The end of a build output: the error is there, the rest would flood the page that shows it. */
const tail = (s: string): string => s.trim().split("\n").slice(-3).join("\n").slice(-300);

export interface BuildProgress {
  step: number;
  of: number;
  label: string;
  /** Epoch ms of the build's start, so that every window counts the same minutes. */
  since: number;
}

/** What a BuildKit plain-progress line (`#5 [2/3] RUN apt-get …`) or a Podman one (`STEP 2/3: RUN apt-get …`) says, or null for any other line. */
export function parseBuildStep(line: string, locale: string): Pick<BuildProgress, "step" | "of" | "label"> | null {
  const m = /^#\d+ \[(?:[\w-]+ )?(\d+)\/(\d+)\] (FROM|RUN) (.*)$/.exec(line.trim()) ?? /^STEP (\d+)\/(\d+): (FROM|RUN) (.*)$/.exec(line.trim());
  if (!m) return null;
  const label =
    m[3] === "FROM" ? say(locale, "kernel-build-base-image")
    : m[4]!.includes("apt-get") ? say(locale, "kernel-build-system-tools")
    : m[4]!.includes("claude-code") ? say(locale, "kernel-build-claude-codex")
    : say(locale, "kernel-build-preparing");
  return { step: Number(m[1]), of: Number(m[2]), label };
}

const CODEX_REQUIREMENTS = "/etc/codex/requirements.toml";
/** Codex's managed requirements (root-owned): the URL must match exactly, port included, so it is written per session. */
export function codexRequirements(url: string): string {
  // No web search: with the sandbox off Codex would use OpenAI's live search, which fetches pages past the browser's rules and the proxy.
  // No update prompt: its « Update now » runs `npm install -g`, which the agent may not do (and Ressac's image brings Codex).
  return `allow_managed_hooks_only = true\nallowed_web_search_modes = ["disabled"]\ncheck_for_update_on_startup = false\n\n[mcp_servers.ressac.identity]\nurl = ${JSON.stringify(url)}\n`;
}

/**
 * Bumped with any change to RUN_FLAGS or to the `docker run` mounts: it goes into the image hash, so the container is
 * recreated (the fake docker of the e2e tests repeats it).
 */
export const RUN_FLAGS_VERSION = "6";
/** The network and proxy flags of `docker run` (the part after the ports and the memory cap). */
export const RUN_FLAGS = [
  // No capability at all: Podman hands --cap-add ones to the non-root user too (the agent could flush the rules).
  // secureNetwork's exec alone runs privileged, as root, for the rules and the proxy started as its own user.
  "--cap-drop", "ALL",
  // No setuid route to root for the agent: root alone (docker exec -u root) applies the network rules.
  "--security-opt", "no-new-privileges",
  "--pids-limit", "1024",
  "--sysctl", "net.ipv6.conf.all.disable_ipv6=1",
  ...["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].flatMap((k) => ["-e", `${k}=http://127.0.0.1:3128`]),
  ...["NO_PROXY", "no_proxy"].flatMap((k) => ["-e", `${k}=localhost,127.0.0.1,host.docker.internal`]),
  "-e", "NODE_USE_ENV_PROXY=1",
  "-e", "DISABLE_AUTOUPDATER=1",
  "-e", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
];

/** The workshop container's memory cap under Docker (2.5 GiB); Ressac's machine sizes its own (ContainerEngine.memory). */
export const WORKSHOP_MEMORY = 2.5 * 2 ** 30;

/** Dockerfile folder in the package; a browser that embeds the kernel can provide another. */
export const DEFAULT_DOCKER_FOLDER = join(KERNEL_ROOT, "docker");
const dockerfile = (folder: string) => join(folder, "workshop.Dockerfile");
const HASH_LABEL = "ressac.dockerfile";
/** The container's mounts by mode and its PATH (not in the image: a change recreates only the container). Bump on a mount change. */
const SHAPE_LABEL = "ressac.shape";
const CONTAINER_SHAPE_VERSION = 2;
/** Tier-3 code folders: read-only in Navigateur. */
const TIER3_FOLDERS = ["actions", "sites", "components"] as const;

/** Hash of the Dockerfile: the image and the container carry it as a label, to know whether they are up to date. */
export function dockerfileHash(dockerFolder = DEFAULT_DOCKER_FOLDER): string {
  const hash = createHash("sha256").update(readFileSync(dockerfile(dockerFolder)));
  // The network module is copied into the image, and the run flags live in the container: a change to either must rebuild.
  const network = join(dockerFolder, "ressac-network.mjs");
  if (existsSync(network)) hash.update(readFileSync(network));
  return hash.update(`flags-${RUN_FLAGS_VERSION}`).digest("hex").slice(0, 12);
}

function normalize(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * Name of a run's container: `ressac-harvest-<id>` for a widget (a bare id is a widget's),
 * `ressac-action-<id>` for an action. The id goes into a docker name, any dubious id is refused.
 */
export function harvestName(p: string | Owner): string {
  const { type, id } = typeof p === "string" ? { type: "widget" as const, id: p } : p;
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`id ${type === "widget" ? "de widget" : "d'action"} invalide : ${id}`);
  return type === "widget" ? `ressac-harvest-${id}` : `ressac-action-${id}`;
}

/** Caps of the files copied for a run (`stageHarvest`); a bigger file is left out. */
const STAGED_FILE_MAX = 1024 * 1024;
const STAGED_TOTAL_MAX = 4 * 1024 * 1024;

/** Maximum duration of a harvest in its container (seconds), before SIGTERM then SIGKILL 5 s later. */
export const HARVEST_DELAY_S = 180;

/** An app's folder goes into a grep expression between apostrophes: any dubious name is refused. */
function appFolder(folder: string): string {
  if (!validFolder(folder)) throw new Error(`dossier d'application invalide : ${folder}`);
  return folder;
}

/** Same syntax as docker/ressac-network.mjs, which runs as root in the image (a test keeps both in agreement). */
export function validDomain(d: string): boolean {
  if (typeof d !== "string" || d.length === 0 || d.length > 253) return false;
  const name = d.startsWith("*.") ? d.slice(2) : d;
  const labels = name.split(".");
  return labels.length >= 2 && labels.every((l) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l) && l.length <= 63) && !/^[0-9.]+$/.test(name);
}

/** The first reveal's time, in the container (the lift's reference). */
export const REVEAL_STAMP = "/run/ressac-reveal-stamp";

/**
 * The stores a lift scans, by their root in the container (spec § 3), the most specific first. `.ressac` is read-only to
 * the agent (the host writes it, so it always looks changed): left out, but its `logs` mount, which the apps write, is in.
 */
export const CHANGED_ROOTS: readonly (readonly [string, StoreId])[] = [
  [`${CONTAINER_PATH}/.ressac/logs`, "ressac-logs"],
  [CONTAINER_PATH, "workspace"],
  ["/home/node", "agent-home"],
  ["/tmp", "container-tmp"],
  ["/var/tmp", "container-tmp"],
  ["/dev/shm", "container-tmp"],
  ["/run/lock", "container-tmp"],
  ["/var/lock", "container-tmp"],
];
/** The directories under CHANGED_ROOTS at the first reveal, root-owned beside the stamp. */
export const REVEAL_DIRS = "/run/ressac-reveal-dirs";
/**
 * Shell: `$roots`, the CHANGED_ROOTS that exist as real directories (Debian's /var/lock is a link to /run/lock). find's
 * -xdev holds per start point: each root is walked on its own device only.
 */
const SCAN_ROOTS = `roots=; for r in ${CHANGED_ROOTS.map(([root]) => root).join(" ")}; do [ -d "$r" ] && [ ! -L "$r" ] && roots="$roots $r"; done`;
/** `<type> <size> <path>\0` entries, as find prints them. */
const entries = (out: string) =>
  out
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => {
      const [type = "", size = "", ...rest] = entry.split(" ");
      return { type, size: Number(size), path: rest.join(" ") };
    });
/** A whole home volume can hold many files: the scan gets more than a probe's time. */
const SCAN_DELAY_MS = 120_000;

export interface AgentNetwork {
  ports: number[];
  domains: string[];
  /** The workspace is locked after a reveal: the proxy keeps the model domains only (ressac-network.mjs MODEL_DOMAINS). */
  locked?: boolean;
}

/** `machine-stopped`: the engine is Ressac's machine and it is not running (startable); `docker-absent`: the same for Docker. */
export type WorkshopState = "docker-absent" | "machine-stopped" | "absent" | "stopped" | "started";

function sessionFile(id: string): string {
  if (!/^[a-z0-9]+$/.test(id)) throw new Error(`id de session invalide : ${id}`);
  return `/tmp/ressac-session-${id}.pid`;
}

/** Variable set on each session: everything the agent launches inherits it, even detached from its group (nohup, setsid). */
export const VARIABLE_SESSION = "RESSAC_SESSION";

/**
 * Sends HUP, then TERM, then KILL to the processes listed by the shell function `targets` (pid, or -pgid for a group).
 * claude intercepts HUP and TERM without necessarily quitting: each signal has 2 s to act.
 */
function escalate(targets: string): string[] {
  return [
    `targets() { ${targets}; }`,
    // No « -- »: the kill of dash (the container's sh) refuses it, and the group would never be targeted.
    // true: a target already gone when its kill runs is not a failure of the stop.
    `signal_all() { for c in $(targets); do kill -$1 "$c" 2>/dev/null; done; true; }`,
    `alive() { for c in $(targets); do kill -0 "$c" 2>/dev/null && return 0; done; return 1; }`,
    `for s in HUP TERM; do signal_all $s; i=0; while [ $i -lt 20 ] && alive; do sleep 0.1; i=$((i + 1)); done; alive || exit 0; done`,
    `signal_all KILL`,
  ];
}

/**
 * Processes that carry the mark `motif` (grep expression on a whole environment variable). One grep for every process:
 * `targets` runs at each check of the escalation, and a grep per process took seconds on a desktop's few hundred.
 */
const marks = (pattern: string) =>
  `grep -lzx '${pattern}' /proc/[0-9]*/environ 2>/dev/null | sed -n 's|^/proc/\\([0-9]*\\)/environ$|\\1|p'`;

/** A text read as is by grep (basic expression): « my.app » does not target « myxapp ». */
const literal = (text: string) => text.replace(/[\\.*[\]^$]/g, "\\$&");

/**
 * Stops session `id` whose PID is noted in `f`: its group (the agent and what it launched), and any process
 * that carries its mark (a demo server detached by the agent).
 */
export function sessionStopScript(f: string, id: string): string {
  return [
    `p=$(cat ${f} 2>/dev/null) || p=`,
    `rm -f ${f}`,
    ...escalate(`[ -n "$p" ] && echo "-$p $p"; ${marks(`${VARIABLE_SESSION}=${id}`)}`),
  ].join("\n");
}

/** Stops all marked sessions, whatever their window (see arreterSessionsOrphelines). */
export function orphanStopScript(): string {
  return ["rm -f /tmp/ressac-session-*.pid", ...escalate(marks(`${VARIABLE_SESSION}=.*`))].join("\n");
}

/** Mark of the processes of a launched app: never confused with that of sessions (`RESSAC_SESSION`). */
export const VARIABLE_APPLICATION = "RESSAC_APP";

export class Workshop {
  private readonly paths: SpacePaths;
  private readonly run: Runner;
  /** Called per command, so the host can switch engines. */
  private readonly engine: () => ContainerEngine;
  private get docker(): string | null {
    return this.engine().binary();
  }
  private readonly dockerFolder: string;
  private readonly locale: () => string;
  private readonly network: (() => AgentNetwork) | undefined;
  private readonly browserMode: () => boolean;
  private securing: Promise<void> | null = null;
  private applying = "";
  /** The rules are known to be in place since the container's last start. */
  private secured = false;
  /** The writer's calls in flight: a sweep of the agent's processes waits for them (they run as the same user). */
  private readonly writing = new Set<Promise<unknown>>();
  /** The sweep under way: a write asked meanwhile starts after it. */
  private sweeping: Promise<void> | null = null;
  private followUp: Promise<void> | null = null;
  /** Startup in progress, shared: two windows opening an agent do not build the image twice. */
  private startup: Promise<WorkshopState> | null = null;
  /** Rebuild in progress, shared: two rebuilds at once build once. */
  private rebuilding: Promise<WorkshopState> | null = null;
  /** The build's latest step, replayed to a window that subscribes mid-build; null outside a build. */
  private progress: BuildProgress | null = null;
  private readonly listeners = new Set<(p: BuildProgress) => void>();

  /** `docker` / `findDocker`: shorthands for a Docker engine. */
  constructor(o: { paths: SpacePaths; run?: Runner; engine?: () => ContainerEngine; docker?: string | null; findDocker?: () => string | null; dockerFolder?: string; locale?: () => string; network?: () => AgentNetwork; browserMode?: () => boolean }) {
    this.network = o.network;
    // Absent: Navigateur (fail closed).
    this.browserMode = o.browserMode ?? (() => true);
    this.locale = o.locale ?? (() => "en");
    this.dockerFolder = o.dockerFolder ?? DEFAULT_DOCKER_FOLDER;
    this.paths = o.paths;
    this.run = o.run ?? createRunner(this.locale);
    const docker = dockerEngine({ find: o.docker === undefined ? o.findDocker : () => o.docker ?? null, run: this.run });
    this.engine = o.engine ?? (() => docker);
  }

  /** A host path as the engine mounts it. */
  private guest(host: string): string {
    return this.engine().guestPath?.(host) ?? host;
  }

  private memory(): number {
    return this.engine().memory?.() ?? WORKSHOP_MEMORY;
  }

  /** The engine's state when it cannot run commands now, null when it can. */
  private async down(): Promise<WorkshopState | null> {
    const e = this.engine();
    if (e.binary() && (await e.up())) return null;
    return e.kind === "machine" ? "machine-stopped" : "docker-absent";
  }

  private launch(args: string[], delayMs?: number, input?: string, signal?: AbortSignal) {
    const e = this.engine();
    return this.run(e.binary()!, [...e.args(), ...args], { ...(delayMs ? { delayMs } : {}), ...(input !== undefined ? { input } : {}), ...(signal ? { signal } : {}) });
  }

  /** Every window waiting on the shared start hears the build's steps. Returns the unsubscribe. */
  onBuildProgress(listener: (p: BuildProgress) => void): () => void {
    this.listeners.add(listener);
    if (this.progress) listener(this.progress);
    return () => this.listeners.delete(listener);
  }

  /** The build streams its output (BuildKit or Podman steps) instead of waiting for the end. */
  private async build(args: string[]): Promise<RunResult> {
    const since = Date.now();
    const reader = () => {
      let pending = "";
      return (chunk: string) => {
        const lines = (pending + chunk).split("\n");
        pending = lines.pop()!;
        for (const line of lines) {
          const step = parseBuildStep(line, this.locale());
          if (!step) continue;
          this.progress = { ...step, since };
          for (const l of this.listeners) l(this.progress);
        }
      };
    };
    const e = this.engine();
    try {
      // BuildKit prints its steps on stderr, Podman on stdout.
      return await this.run(e.binary()!, [...e.args(), ...args], { delayMs: BUILD_DELAY_MS, onStderr: reader(), onStdout: reader() });
    } finally {
      this.progress = null;
    }
  }

  /** For display and polls: a failed probe reads as absent. What acts on the container uses `state(true)`. */
  async state(strict = false): Promise<WorkshopState> {
    const down = await this.down();
    if (down) return down;
    const r = await this.launch(["inspect", "-f", "{{.State.Running}}", containerName()], PROBE_DELAY_MS);
    if (r.code !== 0) {
      // Only a real « no such » answer means absent: a slow (124) or failed probe would lead to `rm -f` of a running workshop.
      if (!strict || /no such (container|object)/i.test(r.stderr)) return "absent";
      // Storage that cannot be read (an unclean shutdown emptied the layer's link files) stays broken: the container holds
      // nothing of its own (/workspace and the credentials volume are kept), so it is removed and recreated.
      if (BROKEN_STORAGE.test(r.stderr) && (await this.removeContainer())) return "absent";
      throw new Error(`workshop inspect: ${tail(r.stderr) || `code ${r.code}`}`);
    }
    return r.stdout.trim() === "true" ? "started" : "stopped";
  }

  /** `rm -f` of the workshop container; storage the engine's API cannot read goes through the engine's own way (removeBroken). */
  private async removeContainer(): Promise<boolean> {
    const r = await this.launch(["rm", "-f", containerName()], PROBE_DELAY_MS);
    if (r.code === 0) return true;
    return BROKEN_STORAGE.test(r.stderr) && (await this.engine().removeBroken?.(containerName()).catch(() => false)) === true;
  }

  /**
   * Background runs (widgets, actions) may go: the workshop started, or Ressac's machine, which `stageHarvest` wakes
   * unless it refuses (removed, failing). A harvest needs only the image: its container stays stopped after a wake for a
   * harvest (spec §6 ter), and right after the install it was never created.
   */
  async harvestReady(): Promise<boolean> {
    const s = await this.state().catch(() => null);
    if (s === "started") return true;
    const e = this.engine();
    return e.kind === "machine" && (s === "machine-stopped" || s === "stopped" || s === "absent") && (await e.harvestable?.().catch(() => false)) !== false;
  }

  private shape(): string {
    return `${CONTAINER_SHAPE_VERSION}-${this.browserMode() ? "browser" : "workshop"}`;
  }

  /** Is the existing container mounted on the right root, with the mode's mounts, and built from the current Dockerfile? */
  private async containerUpToDate(hash: string): Promise<boolean> {
    const format = `{{range .Mounts}}{{if eq .Destination "${CONTAINER_PATH}"}}{{.Source}}{{end}}{{end}}|{{index .Config.Labels "${HASH_LABEL}"}}|{{.HostConfig.Memory}}|{{index .Config.Labels "${SHAPE_LABEL}"}}`;
    const r = await this.launch(["inspect", "-f", format, containerName()], PROBE_DELAY_MS);
    // Gone meanwhile (a concurrent removal): recreated. Any other failure is a doubt, never « outdated »: the caller would
    // remove a running workshop.
    if (r.code !== 0) {
      if (/no such (container|object)/i.test(r.stderr)) return false;
      // Broken since the state's probe (a cut right after it): outdated, the caller's removal takes the guest's way.
      if (BROKEN_STORAGE.test(r.stderr)) return false;
      throw new Error(`workshop inspect: ${tail(r.stderr) || `code ${r.code}`}`);
    }
    const [source = "", label = "", memory = "", shape = ""] = r.stdout.trim().split("|");
    // Under the lock the shape waits for the lift: the reveal stamp lives in the container (the kernel refuses the sessions meanwhile).
    const shapeOk = shape === this.shape() || this.network?.().locked === true;
    // A cap that no longer fits (the machine resized) recreates only the container: the image and the volumes stay.
    return normalize(source) === normalize(this.guest(this.paths.root)) && label === hash && Number(memory) === this.memory() && shapeOk;
  }

  /** The existing container was made for the other mode (false when there is none). */
  async shapeChanged(): Promise<boolean> {
    if (!this.docker) return false;
    const r = await this.launch(["inspect", "-f", `{{index .Config.Labels "${SHAPE_LABEL}"}}`, containerName()], PROBE_DELAY_MS);
    return r.code === 0 && r.stdout.trim() !== this.shape();
  }

  /**
   * Removes the container if it is not up to date, before the kernel touches `.ressac` on the Mac: a process left in a
   * pre-0.1.8 one (whose `.ressac` was writable) could link `.ressac` again between any check and any write.
   * shortcut: a probe slower than 5 s (Docker still starting) skips this, startContainer removes it later; fine while
   * only 0.1.7 containers can hold such a process.
   */
  async removeOutdated(): Promise<void> {
    // A machine that is not up for this launch (another Ressac's included) is left alone. Only the machine: Docker's
    // `docker info` can take 30 s while it starts, and the kernel's start waits for this (a slow probe below skips it too).
    const e = this.engine();
    if (!this.docker || (e.kind === "machine" && (await this.down())) || (await this.launch(["inspect", "-f", "{{.State.Running}}", containerName()], OUTDATED_PROBE_MS)).code !== 0) return;
    // A failed probe skips it too (a doubt removes nothing; the kernel still starts): startContainer checks again.
    if (!(await this.containerUpToDate(dockerfileHash(this.dockerFolder)).catch(() => true))) await this.removeContainer();
  }

  ensureStarted(): Promise<WorkshopState> {
    this.startup ??= this.engine().wake("user").then(() => this.start()).finally(() => (this.startup = null));
    return this.startup;
  }

  /** Stops the container (volumes kept) and starts it again. */
  async restart(): Promise<WorkshopState> {
    await this.engine().wake("user");
    const down = await this.down();
    if (down) return down;
    await this.launch(["stop", "-t", "2", containerName()], PROBE_DELAY_MS);
    return this.ensureStarted();
  }

  /** Deletes the container and rebuilds the image from scratch; /workspace and the home volume are kept. */
  async rebuild(): Promise<WorkshopState> {
    await this.engine().wake("user");
    const down = await this.down();
    if (down) return down;
    this.rebuilding ??= (async () => {
      // A plain startup in progress (an agent opening) ends first: the rebuild never rides on it.
      while (this.startup) await this.startup.catch(() => {});
      this.startup = (async () => {
        await this.launch(["rm", "-f", containerName()], PROBE_DELAY_MS);
        return this.start({ fresh: true });
      })().finally(() => (this.startup = null));
      return this.startup;
    })().finally(() => (this.rebuilding = null));
    return this.rebuilding;
  }

  /** One-off command in the container, not interactive. */
  async exec(argv: string[]): Promise<RunResult> {
    if (!this.docker) return { code: 1, stdout: "", stderr: say(this.locale(), "kernel-workshop-no-engine") };
    // The agent CLIs run as the agent-writable user: never before the rules exist.
    if (!this.secured) await this.secureNetwork();
    return this.launch(["exec", containerName(), ...argv], PROBE_DELAY_MS);
  }

  /**
   * One-shot command with `input` on standard input, in a fresh temp dir (its cwd, removed afterwards). On abort the process is killed in the container, not only the client.
   * Codex gets a throwaway CODEX_HOME and HOME too, holding only a link to the real auth.json (Codex writes a refreshed
   * token through the link, keeping it): none of the agent's instruction, skill or config files is read.
   * shortcut: a killed run leaves its temp dirs in /tmp, cleared with the container.
   */
  async execWrite(argv: string[], o: { input: string; signal: AbortSignal; delayMs: number }): Promise<RunResult> {
    if (!this.docker) return { code: 1, stdout: "", stderr: say(this.locale(), "kernel-workshop-no-engine") };
    while (this.sweeping) await this.sweeping.catch(() => {});
    const write = this.write(argv, o);
    this.writing.add(write);
    try {
      return await write;
    } finally {
      this.writing.delete(write);
    }
  }

  private async write(argv: string[], o: { input: string; signal: AbortSignal; delayMs: number }): Promise<RunResult> {
    if (!this.secured) await this.secureNetwork();
    const id = randomUUID();
    const f = `/tmp/ressac-write-${id}.pid`;
    const script = [
      `id=$1; shift`,
      `d=$(mktemp -d) && cd "$d" || exit 1`,
      `h=; if [ "$1" = codex ]; then h=$(mktemp -d) && ln -s /home/node/.codex/auth.json "$h/auth.json" && export CODEX_HOME="$h" HOME="$h" || exit 1; fi`,
      `echo $$ > ${f}`,
      `"$@"; c=$?`,
      `cd /; rm -rf "$d" \${h:+"$h"} ${f}; exit $c`,
    ].join("\n");
    const r = await this.launch(["exec", "-i", "-u", "node", "-w", "/", "-e", `${VARIABLE_SESSION}=${id}`, containerName(), "sh", "-c", script, "ressac-write", id, ...argv], o.delayMs, o.input, o.signal);
    if (o.signal.aborted || r.code === CODE_TIMEOUT_EXCEEDED) await this.launch(["exec", containerName(), "sh", "-c", sessionStopScript(f, id)], PROBE_DELAY_MS);
    return r;
  }

  /** Before each Codex session: only managed hooks, no web search, and no MCP server but Ressac's at `url` (a stdio server runs a command). */
  async restrictCodex(url: string): Promise<void> {
    // umask: docker exec runs with 000, which would leave the file writable by the agent.
    const r = await this.launch(
      ["exec", "-u", "root", "-w", "/", "-i", containerName(), "sh", "-c", `umask 022 && cat > ${CODEX_REQUIREMENTS}.$$ && mv ${CODEX_REQUIREMENTS}.$$ ${CODEX_REQUIREMENTS}`],
      PROBE_DELAY_MS,
      codexRequirements(url),
    );
    if (r.code !== 0) throw new Error(`Restriction de Codex impossible : ${tail(r.stderr) || `code ${r.code}`}`);
  }

  /** The agent's instruction files as they are in the container, links never followed (InstructionIo.read). */
  readInstructions(files: string[], trees: string[]): Promise<Snapshot> {
    return this.instructionScript("reading", readInstructionFiles, { files, trees }, LIMITS);
  }

  /** Claude's saved sessions with a folder in the agent's home, newest first, at most `max` (uuids only). */
  async claudeSessions(max: number): Promise<string[]> {
    return (await this.instructionScript("reading", listClaudeSessions, {}, max)).ids;
  }

  /** The home volume's creation instant, by the engine (InstructionIo.home): the agent can write in the home, not change this. */
  async homeId(): Promise<string> {
    if (!this.docker) throw new Error(say(this.locale(), "kernel-workshop-no-engine"));
    const r = await this.launch(["volume", "inspect", "--format", "{{.CreatedAt}}", VOLUME_HOME], PROBE_DELAY_MS);
    if (r.code !== 0) throw new Error(say(this.locale(), "kernel-err-home-volume", { error: r.code === CODE_TIMEOUT_EXCEEDED ? "timeout" : tail(r.stderr) || `code ${r.code}` }));
    return `${this.engine().kind}:${homeInstant(r.stdout)}`;
  }

  /** Restores (null deletes) instruction files in the container; throws if any could not be (InstructionIo.write). */
  async writeInstructions(entries: Record<string, string | null>): Promise<void> {
    if ((await this.instructionScript("restoring", writeInstructionFiles, entries)) !== "done") throw new Error("restoring the instruction files failed for some of them");
  }

  /** `fn(input, extra)` run by node as the agent's user in the container, JSON on stdin and stdout. */
  private async instructionScript<T>(what: "reading" | "restoring", fn: (...args: any[]) => T, input: unknown, extra?: unknown): Promise<T> {
    if (!this.docker) throw new Error(say(this.locale(), "kernel-workshop-no-engine"));
    if (!this.secured) await this.secureNetwork();
    // tsx (esbuild keepNames) wraps inner functions in __name(), absent in the child.
    // Data only on stdin, never spliced into the code.
    const script = `var __name = (f) => f; const d = JSON.parse(process.getBuiltinModule("node:fs").readFileSync(0, "utf8")); process.stdout.write(JSON.stringify((${fn.toString()})(d.input, d.extra)))`;
    const r = await this.launch(["exec", "-i", "-u", "node", "-w", "/", containerName(), "node", "-e", script, "ressac-instructions"], PROBE_DELAY_MS, JSON.stringify({ input, extra }));
    if (r.code !== 0) throw new Error(`${what} the instruction files failed: ${tail(r.stderr) || `code ${r.code}`}`);
    return JSON.parse(r.stdout) as T;
  }

  /**
   * At a reveal, as root: the list of the directories under CHANGED_ROOTS (one missing from it at the lift is new or
   * renamed: its name may hold the value), then the stamp the lift compares the entries with (changed since the reveal).
   * Done once: an existing list ends it, and an existing stamp is never moved forward. The list is always written, find's
   * errors ignored (an entry gone mid-walk): a directory missing from it only means more quarantine. A list written after
   * the stamp (a stamp left by a failed reveal) is "late": the lift trusts none of its directories changed since the stamp.
   */
  async stampReveal(): Promise<void> {
    if (!this.docker) return;
    const script =
      `test -e ${REVEAL_DIRS} && exit 0; ${SCAN_ROOTS}; ` +
      `find $roots -xdev -path ${CONTAINER_PATH}/.ressac -prune -o -type d -printf '%p\\0' > ${REVEAL_DIRS}.tmp 2>/dev/null; ` +
      `mv ${REVEAL_DIRS}.tmp ${REVEAL_DIRS} && { test -e ${REVEAL_STAMP} || touch ${REVEAL_STAMP}; }`;
    const r = await this.launch(["exec", "--privileged", "-u", "root", "-w", "/", containerName(), "sh", "-c", script], SCAN_DELAY_MS);
    if (r.code !== 0) throw new Error(`reveal stamp: ${tail(r.stderr) || `code ${r.code}`}`);
  }

  /**
   * The lift's scan, as root (the agent's modes cannot hide an entry). Every non-directory of CHANGED_ROOTS whose ctime is
   * after the reveal stamp (an agent can set an mtime back, not a ctime), every directory (`D` changed since the stamp, `d`
   * not), and the directories listed at the reveal (null without that list; `late`: written after the stamp). Without the
   * stamp, everything counts (fail closed). null: no engine at all. A stopped or removed container is started first: a
   * fresh one has neither stamp nor list.
   */
  async changedSince(): Promise<{ entries: { type: string; size: number; path: string }[]; snapshot: { dirs: string[]; late: boolean } | null } | null> {
    if (!this.docker) return null;
    let state = await this.state();
    if (state !== "started") state = await this.ensureStarted();
    if (state !== "started") throw new Error(say(this.locale(), "kernel-mask-lift-workshop", { state }));
    const script =
      `${SCAN_ROOTS}; ` +
      // -cnewer reads the stamp's mtime: safe only because /run is root-owned, so the agent cannot move it.
      `if [ -e ${REVEAL_STAMP} ]; then set -- -cnewer ${REVEAL_STAMP}; else set --; fi; ` +
      `exec find $roots -xdev -path ${CONTAINER_PATH}/.ressac -prune -o -type d "$@" -printf 'D 0 %p\\0' -o -type d -printf 'd 0 %p\\0' -o "$@" -printf '%y %s %p\\0'`;
    const r = await this.launch(["exec", "--privileged", "-u", "root", "-w", "/", containerName(), "sh", "-c", script], SCAN_DELAY_MS);
    if (r.code !== 0) throw new Error(`changed files: ${tail(r.stderr) || `code ${r.code}`}`);
    const listed = await this.launch(
      ["exec", "-u", "root", "-w", "/", containerName(), "sh", "-c", `test -e ${REVEAL_DIRS} || exit 3; if [ ${REVEAL_DIRS} -nt ${REVEAL_STAMP} ]; then printf 'late\\0'; else printf 'first\\0'; fi; exec cat ${REVEAL_DIRS}`],
      SCAN_DELAY_MS,
    );
    if (listed.code !== 0 && listed.code !== 3) throw new Error(`changed files: ${tail(listed.stderr) || `code ${listed.code}`}`);
    if (listed.code === 3) return { entries: entries(r.stdout), snapshot: null };
    const [when, ...dirs] = listed.stdout.split("\0").filter((d) => d !== "");
    return { entries: entries(r.stdout), snapshot: { dirs, late: when !== "first" } };
  }

  /** Everything under new directories, as root: non-directories (`%y`) and empty directories (`e`), whose names count too. */
  async listUnder(dirs: string[]): Promise<{ type: string; size: number; path: string }[]> {
    if (dirs.length === 0) return [];
    const r = await this.launch(
      ["exec", "--privileged", "-u", "root", "-w", "/", containerName(), "find", ...dirs, "-xdev", "!", "-type", "d", "-printf", "%y %s %p\\0", "-o", "-type", "d", "-empty", "-printf", "e 0 %p\\0"],
      SCAN_DELAY_MS,
    );
    if (r.code !== 0) throw new Error(tail(r.stderr) || `code ${r.code}`);
    return entries(r.stdout);
  }

  /**
   * As root, under `dirs`: every entry whose name is not UTF-8 renamed to that name without its bad bytes plus `~illisible`
   * (children first). No command can name it otherwise: its path reaches the kernel decoded with U+FFFD. `mv -n`: on a
   * clash the name stays, and the lift's next scan stops on it.
   */
  async renameUnreadable(dirs: string[]): Promise<void> {
    if (dirs.length === 0) return;
    // A real U+FFFD (EF BF BD) is valid UTF-8 but reads as a bad byte to the kernel: stripped too, so the name maps like `readablePath`.
    const fix =
      `r=$(printf "\\357\\277\\275"); for p; do b=\${p##*/}; case "$b" in *"$r"*) ;; *) printf %s "$b" | iconv -f UTF-8 -t UTF-8 >/dev/null 2>&1 && continue;; esac; ` +
      `n=$(printf %s "$b" | iconv -c -f UTF-8 -t UTF-8 2>/dev/null | sed "s/$r//g"; printf x); mv -n -- "$p" "\${p%/*}/\${n%x}~illisible"; done`;
    // C locale: the glob keeps only names with a byte outside printable ASCII, so iconv runs on few entries. -cnewer: an
    // entry untouched since the reveal is never renamed (like the scan, everything counts without a stamp).
    const script = `s=; [ -e ${REVEAL_STAMP} ] && s=${REVEAL_STAMP}; LC_ALL=C exec find "$@" -xdev -mindepth 1 -depth -name '*[! -~]*' \${s:+-cnewer "$s"} -exec sh -c '${fix}' ressac-rename {} +`;
    const r = await this.launch(["exec", "--privileged", "-u", "root", "-w", "/", containerName(), "sh", "-c", script, "ressac-rename", ...dirs], SCAN_DELAY_MS);
    if (r.code !== 0) throw new Error(tail(r.stderr) || `code ${r.code}`);
  }

  /** The first `bytes` (+1, to tell a longer file) of a container file, read as root: the lift card shows it. */
  async readStart(path: string, bytes: number): Promise<string> {
    const r = await this.launch(["exec", "--privileged", "-u", "root", "-w", "/", containerName(), "head", "-c", String(bytes + 1), "--", path], PROBE_DELAY_MS);
    if (r.code !== 0) throw new Error(tail(r.stderr) || `code ${r.code}`);
    return r.stdout;
  }

  /** A container file or symbolic link (copied as a link, never followed) copied to the Mac (`dest`'s folder exists). */
  async copyOut(path: string, dest: string): Promise<void> {
    const r = await this.launch(["cp", `${containerName()}:${path}`, dest], PROBE_DELAY_MS);
    if (r.code !== 0) throw new Error(tail(r.stderr) || `code ${r.code}`);
  }

  /** A container entry removed (a directory with what it holds, a link without its target), as root. */
  async remove(path: string): Promise<void> {
    const r = await this.launch(["exec", "--privileged", "-u", "root", "-w", "/", containerName(), "rm", "-rf", "--", path], PROBE_DELAY_MS);
    if (r.code !== 0) throw new Error(tail(r.stderr) || `code ${r.code}`);
  }

  /** After the moves: the folders left empty, deepest first (the caller orders them and leaves the roots out). */
  async removeEmptyFolders(dirs: string[]): Promise<void> {
    if (dirs.length === 0) return;
    const r = await this.launch(["exec", "--privileged", "-u", "root", "-w", "/", containerName(), "rmdir", "--ignore-fail-on-non-empty", "--", ...dirs], PROBE_DELAY_MS);
    if (r.code !== 0) throw new Error(tail(r.stderr) || `code ${r.code}`);
  }

  /**
   * A file given back (« Rendre à l'atelier »), written as the agent's user from stdin (base64): never as root, so a link
   * the agent put on the way reaches only what it could write anyway. `link`: a symbolic link to that target instead.
   * shortcut: the whole file goes through one string; stream it if large files show up.
   */
  async writeAsAgent(path: string, o: { content: Buffer } | { link: string }): Promise<void> {
    const make = `mkdir -p -- "$(dirname -- "$1")" && ` + ("link" in o ? `ln -sfn -- "$2" "$1"` : `base64 -d > "$1"`);
    const r = await this.launch(
      ["exec", "-i", "-u", "node", "-w", "/", containerName(), "sh", "-c", make, "ressac-restore", path, ...("link" in o ? [o.link] : [])],
      PROBE_DELAY_MS,
      "link" in o ? "" : o.content.toString("base64"),
    );
    if (r.code !== 0) throw new Error(tail(r.stderr) || `code ${r.code}`);
  }

  /** An agent session or app process lives in the workshop (a doubt counts as one). */
  async agentRunning(): Promise<boolean> {
    if (!this.docker || (await this.state(true)) !== "started") return false; // a failed probe throws: a doubt
    const found = await this.launch(["exec", containerName(), "sh", "-c", `${marks(`${VARIABLE_SESSION}=.*`)}; ${marks(`${VARIABLE_APPLICATION}=.*`)}; true`], PROBE_DELAY_MS);
    return found.code !== 0 || found.stdout.trim() !== "";
  }

  /** After a lift: the next reveal stamps and lists anew (stampReveal keeps an existing stamp). */
  async clearRevealStamp(): Promise<void> {
    if (!this.docker) return;
    const r = await this.launch(["exec", "-u", "root", "-w", "/", containerName(), "rm", "-f", REVEAL_STAMP, REVEAL_DIRS], PROBE_DELAY_MS);
    if (r.code !== 0) throw new Error(`reveal stamp: ${tail(r.stderr) || `code ${r.code}`}`);
  }

  /** One run at a time, shared: two sessions opening together apply the rules once. */
  secureNetwork(): Promise<void> {
    if (!this.network) return Promise.resolve();
    if (!this.securing) {
      this.securing = this.applyNetwork().finally(() => (this.securing = null));
      return this.securing;
    }
    // Same rules as the running apply read: share it. Otherwise one follow-up (shared by later calls) reads them again.
    if (JSON.stringify(this.network()) === this.applying) return this.securing;
    this.followUp ??= this.securing
      .catch(() => {})
      .then(() => {
        this.followUp = null;
        return this.secureNetwork();
      });
    return this.followUp;
  }

  /**
   * Installs the network rules and the proxy (as root, JSON on stdin) then checks the web is really closed.
   * Called before every agent session: a restarted container has no rules. Throws if either step fails.
   */
  private async applyNetwork(): Promise<void> {
    const fail = (error: string): never => {
      throw new Error(say(this.locale(), "kernel-network-failed", { error }));
    };
    // The rules in place are unknown until this run succeeds: exec applies them again first.
    this.secured = false;
    const rules = this.network!();
    this.applying = JSON.stringify(rules);
    const { ports, domains, locked } = rules;
    const apply = await this.launch(
      ["exec", "--privileged", "-u", "root", "-w", "/", "-i", containerName(), "node", "/opt/ressac/ressac-network.mjs", "apply"],
      NETWORK_APPLY_DELAY_MS,
      JSON.stringify({ ports, domains: domains.filter(validDomain), locked: locked === true }),
    );
    if (apply.code !== 0) fail(tail(apply.stderr) || `code ${apply.code}`);
    const probe = await this.launch(["exec", containerName(), "curl", "-s", "--noproxy", "*", "--max-time", "3", "https://1.1.1.1"], PROBE_DELAY_MS);
    // Only « refused » (7) proves the direct path is shut; anything else (reachable, TLS error, timeout, no curl…) is not proof.
    if (probe.code !== 7) fail(say(this.locale(), "kernel-network-open", { code: probe.code }));
    this.secured = true;
  }

  private async start(o: { fresh?: boolean } = {}): Promise<WorkshopState> {
    this.secured = false;
    const state = await this.startContainer(o);
    // A failed apply leaves `secured` false: exec retries it and refuses to run until it succeeds.
    if (state === "started") await this.secureNetwork().catch(() => {});
    return state;
  }

  private async startContainer(o: { fresh?: boolean }): Promise<WorkshopState> {
    let state = await this.state(true);
    if (state === "docker-absent" || state === "machine-stopped") return state;
    const hash = dockerfileHash(this.dockerFolder);
    // A container created on another folder or with an old Dockerfile is recreated; /workspace and
    // the credentials volume are kept, only the container layer is lost.
    if (state !== "absent" && !(await this.containerUpToDate(hash))) {
      await this.removeContainer();
      state = "absent";
    }
    if (state === "started") return state;
    if (state === "stopped") {
      await this.launch(["start", containerName()], PROBE_DELAY_MS);
      return this.state();
    }
    const image = await this.launch(["image", "inspect", "-f", `{{index .Config.Labels "${HASH_LABEL}"}}`, IMAGE], PROBE_DELAY_MS);
    if (o.fresh || image.code !== 0 || image.stdout.trim() !== hash) {
      // No --progress flag: the classic builder rejects it, and BuildKit already prints plain steps without a TTY.
      const build = await this.build(["build", ...(o.fresh ? ["--no-cache", "--pull"] : []), "-t", IMAGE, "--label", `${HASH_LABEL}=${hash}`, "-f", dockerfile(this.dockerFolder), this.dockerFolder]);
      if (build.code !== 0) throw new Error(`Construction de l'image ${IMAGE} impossible : ${tail(build.stderr)}`);
    }
    const ports = containerPortRange().join("-");
    // The container from before the rename publishes the same ports: removed (absent: docker says so, nothing more).
    const old = legacyContainer();
    if (old) await this.launch(["rm", "-f", old], PROBE_DELAY_MS);
    // Again here, with no older container left: a process left in one (0.1.7's .ressac was writable) may have linked .ressac
    // again since initSpace, and an app launch or Réglages › Redémarrer starts the container without initSpace.
    await realInternal(this.paths);
    await mkdir(this.paths.logs, { recursive: true });
    const shape = this.shape();
    const browser = shape.endsWith("-browser");
    // A link would mount its target read-only while the agent writes it through the workspace: refused (fail closed).
    for (const f of TIER3_FOLDERS) {
      await mkdir(this.paths[f], { recursive: true });
      if (!(await lstat(this.paths[f])).isDirectory()) throw new Error(say(this.locale(), "kernel-container-start-failed", { name: containerName(), error: say(this.locale(), "kernel-workshop-not-folder", { path: this.paths[f] }) }));
    }
    const run = await this.launch([
      "run", "-d",
      "--name", containerName(),
      "--add-host", `host.docker.internal:${this.engine().hostAddress()}`,
      "-v", `${this.guest(this.paths.root)}:${CONTAINER_PATH}`,
      // .ressac holds what restricts the agent (launch profiles, MCP configs): read-only, and a mount point cannot be renamed
      // away. Only the logs, which the apps write from the container, are writable (both folders are made just above).
      // The instruction files stay writable on purpose: the CLIs load many override files the agent could write anyway.
      "-v", `${this.guest(this.paths.internal)}:${CONTAINER_PATH}/.ressac:ro`,
      "-v", `${this.guest(this.paths.logs)}:${CONTAINER_PATH}/.ressac/logs`,
      "-v", `${VOLUME_HOME}:/home/node`,
      // Navigateur: the agent cannot write tier-3 code (actions, site apps, components); a mount point cannot be renamed away.
      ...(browser ? TIER3_FOLDERS.flatMap((f) => ["-v", `${this.guest(this.paths[f])}:${CONTAINER_PATH}/${f}:ro`]) : []),
      "--label", `${SHAPE_LABEL}=${shape}`,
      "-p", `127.0.0.1:${ports}:${ports}`,
      // AGENTS.md tells the agent to keep its hand-run servers in this range.
      "-e", `RESSAC_PORTS=${ports}`,
      // The CLIs the host downloads into .ressac/cli (read-only here) come before any the image brings.
      "-e", `PATH=${CONTAINER_PATH}/.ressac/cli/claude:${CONTAINER_PATH}/.ressac/cli/codex:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
      "--memory", String(this.memory()),
      // The agent reaches the web only through the allowlist proxy (see secureNetwork); the rules need NET_ADMIN.
      ...RUN_FLAGS,
      "-w", CONTAINER_PATH,
      IMAGE,
      "sleep", "infinity",
    ], PROBE_DELAY_MS);
    if (run.code !== 0) {
      // A failed run (port already taken…) can leave the container created without network: the next start must not reuse it.
      await this.launch(["rm", "-f", containerName()], PROBE_DELAY_MS);
      throw new Error(say(this.locale(), "kernel-container-start-failed", { name: containerName(), error: run.stderr }));
    }
    return this.state();
  }

  /**
   * Run of a workflow, in a disposable container with no network: it sees only the files folder and the
   * engine folder (that of the harvester and its modules), read-only, and talks to the kernel only through its standard input and
   * output (`-i`). `delayS`: the container is stopped after this delay (+5 s to finish).
   */
  harvestCommand(owner: string | Owner, filesFolder: string, engine: string, delayS: number = HARVEST_DELAY_S): string[] {
    const e = this.engine();
    if (!e.binary()) throw new Error(say(this.locale(), "kernel-workshop-no-engine"));
    filesFolder = this.guest(filesFolder);
    engine = this.guest(engine);
    // « : » would change the meaning of -v (target, options): such a path cannot be mounted safely.
    for (const c of [filesFolder, engine]) if (c.includes(":")) throw new Error(say(this.locale(), "kernel-workshop-path-unmountable", { path: c }));
    return [
      e.binary()!, ...e.args(), "run", "-i", "--rm",
      "--name", harvestName(owner),
      "--network", "none",
      "--read-only",
      "--tmpfs", "/tmp",
      "-v", `${filesFolder}:/widget:ro`,
      "-v", `${engine}:/opt/ressac/engine:ro`,
      "--memory", "512m",
      "--pids-limit", "128",
      "--cpus", "1",
      "--cap-drop", "ALL",
      "--security-opt", "no-new-privileges",
      IMAGE,
      "timeout", "-k", "5", String(delayS),
      "node", "/opt/ressac/engine/harvester.mjs", "/widget",
    ];
  }

  /**
   * The owner's top-level files (every regular one but the widget's `data.json`; folders and links left out), read by the
   * confined child (never through a link), copied
   * into a kernel folder under `.ressac` (read-only to the agent); the run mounts that copy. Docker resolves links in a
   * mount source on the Mac at `docker run`, and the agent can rename any folder of the path in between: a check before
   * it, even of the real path, would leave that race open.
   */
  async stageHarvest(owner: string | Owner, filesFolder: string): Promise<string> {
    await this.engine().wake("harvest");
    const names = relative(this.paths.root, filesFolder).split(sep);
    if (names.some((n) => n === "" || n === "..")) throw new Error(say(this.locale(), "kernel-harvest-folder-refused"));
    const listed = await inFolder<string[]>(this.paths.root, names, listFolder, []);
    if (!listed) throw new Error(say(this.locale(), "kernel-harvest-folder-refused"));
    // display.html is the host's to show, never the harvest's: left out, a restyle of it changes no code hash (codeHash).
    const wanted = listed.filter((n) => n !== "data.json" && n !== "display.html");
    const r = await inFolder<ReadFiles>(this.paths.root, names, readFiles, [wanted, STAGED_FILE_MAX, STAGED_TOTAL_MAX, true, "base64"]);
    if (!r || !("files" in r)) throw new Error(say(this.locale(), "kernel-harvest-folder-refused"));
    // Never left out silently: the code would then fail on a missing file, a misleading error.
    const big = Object.entries(r.skipped ?? {}).find(([, why]) => why === "big");
    if (big) throw new Error(say(this.locale(), "kernel-harvest-file-too-big", { name: wanted[Number(big[0])]! }));
    // The harvests wait for the first ensureStarted, which removes an older container: no process is left to link .ressac again.
    await realInternal(this.paths);
    const staged = join(this.paths.internal, "harvests", harvestName(owner));
    await rm(staged, { recursive: true, force: true });
    await mkdir(staged, { recursive: true });
    await Promise.all(r.files.map((f, i) => f && writeFile(join(staged, wanted[i]!), Buffer.from(f.text, "base64"))));
    return staged;
  }

  /** Killing the `docker run` client is not enough: the container is force-deleted. */
  async deleteHarvest(owner: string | Owner): Promise<void> {
    if (this.docker) await this.launch(["rm", "-f", harvestName(owner)], PROBE_DELAY_MS);
  }

  /**
   * Interactive agent session: the shell notes its PID in the container before becoming the agent (exec), so
   * that `stopSession` can kill it there. Killing the local `docker exec` client would leave the agent running.
   * `interactive: false`: a pipe session (the chat's engines), stdin kept open without a terminal.
   */
  sessionCommand(id: string, argv: string[], passEnv: string[] = [], o: { interactive?: boolean } = {}): string[] {
    const f = sessionFile(id);
    return this.execCommand(["sh", "-c", `echo $$ > ${f}; exec "$@"`, "ressac-session", ...argv], { interactive: o.interactive === false ? "stdin" : true, env: { [VARIABLE_SESSION]: id }, passEnv: passEnv });
  }

  async stopSession(id: string): Promise<void> {
    if (!this.docker) return;
    await this.launch(["exec", containerName(), "sh", "-c", sessionStopScript(sessionFile(id), id)], PROBE_DELAY_MS);
  }

  /**
   * Before a session when none runs: every process of the agent's user but the container's PID 1 is killed. A process the
   * agent detached with a new group and an empty environment (`setsid env -i …`) escapes both marks of `stopSession` and
   * would keep reading `.ressac` tokens for later conversations. The apps go too (the host stops them first, refuses
   * agent launches until the sweep ends, then starts the running ones again).
   * shortcut: an app the user launches afterwards runs agent code as the same user, with the same reach on the tokens;
   * only a per-conversation token the container cannot read closes it.
   */
  async stopAgentProcesses(): Promise<void> {
    if (!this.docker) return;
    await this.afterWrites(async () => {
      const r = await this.launch(["exec", "-u", "node", containerName(), "sh", "-c", "kill -KILL -1 2>/dev/null; true"], PROBE_DELAY_MS);
      if (r.code !== 0) throw new Error(`Arrêt des processus de l'agent impossible : ${tail(r.stderr) || `code ${r.code}`}`);
    });
  }

  /**
   * Runs a sweep once the writer's calls in flight end (WRITER_TIMEOUT_MS at most, like a sign-in the host waits for):
   * a background sort or summary is never killed by a chat opening. Writes asked meanwhile start after it.
   */
  private afterWrites(sweep: () => Promise<void>): Promise<void> {
    const run = (this.sweeping ?? Promise.resolve())
      .catch(() => {})
      .then(() => Promise.allSettled([...this.writing]))
      .then(sweep);
    const mine: Promise<void> = run.finally(() => {
      if (this.sweeping === mine) this.sweeping = null;
    });
    this.sweeping = mine;
    return mine;
  }

  /**
   * At app launch: the agents (and their servers) of a previous app that could not stop them (killed outright,
   * crashed) have no window anymore. Only one app runs at a time on the workshop.
   */
  async stopOrphanSessions(): Promise<void> {
    if (this.docker) await this.afterWrites(async () => void (await this.launch(["exec", containerName(), "sh", "-c", orphanStopScript()], PROBE_DELAY_MS)));
  }

  /**
   * Application of a project, launched in its folder with its mark and its port. The shell redirects everything to the
   * log (rewritten at each launch) then evaluates the manifest's command: the folder and the command go as
   * arguments ($1, $2), never pasted into the script.
   */
  appCommand(folder: string, command: string, port: number): string[] {
    appFolder(folder);
    const logs = `${CONTAINER_PATH}/.ressac/logs`;
    return this.execCommand(
      ["sh", "-c", `mkdir -p ${logs}; exec >"${logs}/$1.log" 2>&1; eval "$2"`, "ressac-app", folder, command.replaceAll("{port}", String(port))],
      { interactive: false, env: { [VARIABLE_APPLICATION]: folder, PORT: String(port) }, folder: `${CONTAINER_PATH}/projects/${folder}` },
    );
  }

  /** Stops app `dossier`: any process that carries its mark, even detached from the shell that launched it. */
  async stopApp(folder: string): Promise<void> {
    if (this.docker) await this.launch(["exec", containerName(), "sh", "-c", escalate(marks(`${VARIABLE_APPLICATION}=${literal(appFolder(folder))}`)).join("\n")], PROBE_DELAY_MS);
  }

  /** At browser launch: apps of a previous life have nobody left to follow them. */
  async stopOrphanApps(): Promise<void> {
    if (this.docker) await this.launch(["exec", containerName(), "sh", "-c", escalate(marks(`${VARIABLE_APPLICATION}=.*`)).join("\n")], PROBE_DELAY_MS);
  }

  /**
   * True while a harvest or action container runs, or a session or app process lives in the workshop. Never wakes the
   * engine (a down one is idle). `e`: the engine to look at, the current one by default. `agentSessions: false` leaves
   * the interactive agent sessions out (their ids are hex; a write's, still counted, is a UUID). `ownStart: false` leaves
   * this launch's own start or rebuild out: only what already runs in the engine counts.
   */
  async busy(e: ContainerEngine = this.engine(), o: { agentSessions?: boolean; ownStart?: boolean } = {}): Promise<boolean> {
    // A start or rebuild in progress (container, build, network rules) uses the engine before any process shows in it.
    if (o.ownStart !== false && (this.startup || this.rebuilding)) return true;
    const binary = e.binary();
    if (!binary || !(await e.up())) return false;
    const run = (args: string[]) => this.run(binary, [...e.args(), ...args], { delayMs: PROBE_DELAY_MS });
    const ps = await run(["ps", "-q", "--filter", "name=ressac-harvest-", "--filter", "name=ressac-action-"]);
    if (ps.code !== 0 || ps.stdout.trim()) return true; // a doubt stops nothing
    const running = await run(["inspect", "-f", "{{.State.Running}}", containerName()]);
    // Unreadable storage cannot run anything: idle, so the machine may still sleep before the next start removes it.
    if (running.code !== 0) return !/no such (container|object)/i.test(running.stderr) && !BROKEN_STORAGE.test(running.stderr); // a doubt stops nothing
    if (running.stdout.trim() !== "true") return false; // no workshop running: nothing lives in it
    // `; true`: the scan's for loop exits with its last grep's status; a failure now is the exec's own, a doubt.
    const sessions = o.agentSessions === false ? `${VARIABLE_SESSION}=.*-.*` : `${VARIABLE_SESSION}=.*`;
    const found = await run(["exec", containerName(), "sh", "-c", `${marks(sessions)}; ${marks(`${VARIABLE_APPLICATION}=.*`)}; true`]);
    return found.code !== 0 || found.stdout.trim() !== "";
  }

  /** `passEnv`: names only (`-e NAME`), the value comes from the caller's environment, so a token never shows in the arguments. */
  execCommand(argv: string[], o: { interactive: boolean | "stdin"; env?: Record<string, string>; passEnv?: string[]; folder?: string }): string[] {
    const e = this.engine();
    if (!e.binary()) throw new Error(say(this.locale(), "kernel-workshop-no-engine"));
    const env = Object.entries(o.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]).concat((o.passEnv ?? []).flatMap((k) => ["-e", k]));
    return [e.binary()!, ...e.args(), "exec", ...(o.interactive === true ? ["-it"] : o.interactive === "stdin" ? ["-i"] : []), ...env, "-w", o.folder ?? CONTAINER_PATH, containerName(), ...argv];
  }
}
