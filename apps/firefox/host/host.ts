import type { BuildProgress, HostLaunch, InstructionChange, Kernel, LaunchSpec, TabInfo } from "../../../packages/kernel/src/index.ts";
import type { OpenOptions } from "../core/agent/chats.ts";
import type { AskReply, ChatModel, ChatView } from "../shared/chat.ts";
import type { EngineModel } from "../core/agent/chat/engine.ts";
import type { FrameBounds } from "../shared/model.ts";
import type { AgentAccount, ClaudeEngine, CodexEngine, DockerStatus, OwnEngine, WriterChoice } from "../shared/settings.ts";
import type { BuilderSelection, TerminalSize } from "../shared/api.ts";
import { hostLocale, hostSay, setHostLocale } from "./locale.ts";
import type { OwnKey } from "./own-model.ts";
import type { z } from "zod";

// The agent host: Firefox spawns it and talks JSON-RPC over stdin/stdout, one JSON message per line.
// stdout carries only the RPC: anything else written there would corrupt it, so it goes to stderr.
const writeStdout = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
console.log = console.info = console.debug = console.error;
// Firefox gone: its pipe breaks, and the end of stdin stops everything below.
process.stdout.on("error", () => {});
process.on("unhandledRejection", (e) => console.error("[ressac] unhandled rejection:", e));
// Firefox's kill after its 5 s stop delay: a clean exit runs the "exit" handler that kills the llama-servers' groups (runner.ts).
process.on("SIGTERM", () => process.exit(0));

process.env.RESSAC_CONTAINER ||= "ressac-workshop-firefox";
// The existing container's name and host ports: renaming them would orphan it.
process.env.RESSAC_CONTAINER_PORTS ||= "5300-5319";
// A packaged host never honours the e2e hooks nor the dev overrides that pick a binary, a model or a download to run:
// dropped before any module reads them, so neither the kernel nor the processes it starts see one. The dev host runs
// from source under tsx, where the build flag is absent. (RESSAC_LLAMA_SERVER and RESSAC_KERNEL_RESOURCES are set by
// the browser itself, over the inherited ones.)
declare const __RESSAC_PACKAGED__: boolean | undefined;
const DEV_OVERRIDES = ["RESSAC_GIT", "RESSAC_EMBED_URL", "RESSAC_EMBED_SHA256", "RESSAC_EMBED_SERVER_URL", "RESSAC_ROOT", "RESSAC_HOST_TEST", "RESSAC_MEMORY_LOOP"];
if (typeof __RESSAC_PACKAGED__ !== "undefined" && __RESSAC_PACKAGED__)
  for (const k of Object.keys(process.env)) if (k.startsWith("RESSAC_TEST_") || DEV_OVERRIDES.includes(k)) delete process.env[k];

const { join } = await import("node:path");
const { hostname } = await import("node:os");
const { createInterface } = await import("node:readline");
const { appendFileSync, existsSync, readFileSync } = await import("node:fs");
const { mkdir, rm, stat, writeFile } = await import("node:fs/promises");
const { FEED_CATALOGUE } = await import("../shared/feed-catalogue.ts");
// Imported after the env is set and stdout redirected: nothing in the kernel can write to stdout at load time.
const { passportReady, ACTION_UNKNOWN, Workshop, DEFAULT_DOCKER_FOLDER, containerName, createRunner, dockerEngine, blockCatalog, loadProfiles, spacePaths, createKernel, LocalAi, readHome, readFreeLayout, Pacing, handOffText, removeGrant, createAgentWriter, deleteData, dropShowData, watchActions, createRecaps, ID_RECAP, removeReads, freeReservedFolders, EMBED_FILE, WorkspaceLock, tweaksPaused, isTier3Widget, askScope } = await import("../../../packages/kernel/src/index.ts");
const { SessionsAgent } = await import("../core/agent/sessions.ts");
const { Chats, ResumeError, SignedOutError } = await import("../core/agent/chats.ts");
const { ChatStore } = await import("../core/agent/chat-store.ts");
const { claudeEngine: claudeChat } = await import("../core/agent/chat/claude.ts");
const { codexEngine: codexChat } = await import("../core/agent/chat/codex.ts");
const { ownEngine: ownChat, STEP_MAX } = await import("../core/agent/chat/own.ts");
const { checkOwnModel, listOwnModels, ollamaClient, openAiClient, readOwnKey } = await import("./own-model.ts");
const { cleanDraft, createChatSend, DRAFT_MAX } = await import("./chat-send.ts");
const { createEngineHistory } = await import("./chat-history.ts");
const { createLoginTerminals } = await import("./chat-login.ts");
const { chatToTerminal } = await import("./chat-terminal.ts");
const { callingChat } = await import("./calling-chat.ts");
const { LABEL_SOURCE } = await import("../../../packages/kernel/src/mask/table.ts");
const { labInUse } = await import("./tiers.ts");
const { History } = await import("../core/history.ts");
const { createRpc } = await import("../shared/rpc.ts");
const { RemoteBridge } = await import("./remote-bridge.ts");
const { asksLog } = await import("./asks-log.ts");
const { hostPassport, maskGuess, maskingStatus, maskPaste, maskRuns, revealLocal } = await import("./masking.ts");
const { createSites } = await import("./sites.ts");
const { copyComponentRequest, copyHomeRequest } = await import("./home-copy.ts");
const { createAsk } = await import("./ask.ts");
const { createPageIndexer, llamaEmbed } = await import("./page-indexer.ts");
const { createDesignHost, DESIGN_METHODS, externalMcpPort } = await import("./design.ts");
const { AGENT_ACCOUNTS, createSettingsHandlers, SETTINGS_METHODS } = await import("./settings.ts");
const { createHostWriter, createWriterChoice } = await import("./writer.ts");
const { createAgentCli, NAMES: AGENT_NAMES, profileCli } = await import("./agent-cli.ts");
const { createDockerRuntime } = await import("./docker-runtime.ts");
const { MACHINE_HOME, MACHINE_TOOLS, needsStorageConf, podmanWithStorageConf, createMachine, engineCopy, shippedVmTools, VM_DRIVERS, vmToolsCopy, fakeMachine, createWakeGrace, memoryAllows, memoryLevel, vmImage } = await import("./machine.ts");
const { copyLogins, createEngines } = await import("./engines.ts");
const { createApplicationsHost } = await import("./applications.ts");
const { createActionsHost } = await import("./actions.ts");
const { removeAgentExtensions } = await import("./extensions-removal.ts");
const { CLAUDE_KEY, OWN_KEY, SYNC_KEY, SYNC_SEAL_KEY, keychain } = await import("./keychain.ts");
const { startRelay } = await import("./relay.ts");
const { codexEngineArgs } = await import("./codex-engine.ts");
const { listOllamaModels, ollamaRelayTarget } = await import("./ollama-models.ts");
const { claudeEngineEnv, withoutV1 } = await import("./claude-engine.ts");
const { ClaudeEngineSchema, CodexEngineSchema, DEFAULT_CLAUDE_ENGINE, DEFAULT_CODEX_ENGINE, DEFAULT_OWN_ENGINE, OwnEngineSchema, apiUrlProblem, isOnMac, onLan, remoteHost, MachineIdleSchema, WriterChoiceSchema, modelField, SEARCH_MODEL, cleanAgentDomains } = await import("../shared/settings.ts");
const { CONNECTION_KINDS, builtinShown, connectionsView, countEvents, profileOf, startConnections } = await import("./connections.ts");
const { SOURCE_IDS, sourcesView, startHomeSources, sourceSettings, writeSynced } = await import("./home-sources.ts");
const { addBuiltinWidget, agentMeteoView, meteoLeftOut, copyBuiltinWidget, ensureBrowserHome, browserHomeView, addJournee, executionWidget, executionsWidget, pinJournee, placeWidgets, removeWidget, setJourneePeriod, setOnHome, setShowData, validatePlacements, toShownWidgets, hiddenIds, oldStyleIds, migrationPrompt, migrationDismissed, dismissMigration, invitesDismissed, dismissInvite, JOURNEE_ID } = await import("./widgets.ts");
const { ACTION_ALREADY_RUNNING } = await import("../shared/actions.ts");
const {
  readActionCode,
  readActionEdit,
  readCode,
  readEdit,
  saveActionCode,
  saveActionEdit,
  saveCode,
  saveEdit,
  workflowOpen,
  WriteQueue,
} = await import("./workflow.ts");
const {
  GrantSchema,
  ReadsApprovalSchema,
  SchemaActionSite,
  WorkflowBlockSchema,
  DraftSchema,
  TargetSchema,
  SchemaCodeWorkflow,
  SchemaIdAction,
  SchemaIdExecution,
  NameCodeSchema,
  ActionInputSchema,
  builderSelection,
} = await import("../shared/api.ts");

const dataDir = process.env.RESSAC_DATA_DIR;
if (!dataDir) {
  console.error("[ressac] RESSAC_DATA_DIR manquant");
  process.exit(2);
}
const root = join(dataDir, "workspace");
const paths = spacePaths(root);
// Widgets' data, states and grants: outside the space.
const widgetsFolder = join(dataDir, "widgets");
// Agenda and Mails' data: outside the space and outside the widgets' folders (no harvest nor agent tool reads it).
const connectionsFolder = join(dataDir, "connections");
// Agenda and Mails' harvester (harvester() below); declared here, homeView reads its reads in flight.
let connections: ReturnType<typeof startConnections> | undefined;
// A 0.1.29 agent widget in a folder now reserved for Ressac's moves aside, before anything reads the home.
await freeReservedFolders(paths, widgetsFolder).catch((e) => console.error("[ressac] reserved widget folders not freed:", e));
// The home's clock (« Votre journée »'s day and period); an e2e fixes it.
const homeNow = () => {
  const fixed = new Date(process.env.RESSAC_TEST_HOME_NOW ?? NaN);
  return Number.isNaN(fixed.getTime()) ? new Date() : fixed;
};
/**
 * The home as the space shows it, for home.read and the layouts home.place checks: Agenda and Mails show the space's
 * login profile, its harvested entry, never a read started here; Météo and Flux their collected data. AI off: Ressac's
 * own widgets only (`aiNeeded`: the others).
 */
async function homeView(space: unknown) {
  const linked = await connectionsView(await readHome(paths, widgetsFolder, hostLocale()), await profileOf(bridge, space), connectionsFolder, undefined, (k, p) => connections?.reading(k, p) ?? false);
  const collected = await sourcesView(linked.state, connectionsFolder);
  const view = { state: collected.state, connections: linked.connections, sources: collected.settings };
  return aiOn ? { ...view, state: agentMeteoView(view.state) } : { ...view, ...browserHomeView(view.state) };
}
/** Navigateur mode remembers a removed Météo here (outside the space): the home does not bring it back. */
const meteoRemovedFile = join(connectionsFolder, "meteo-removed");
/** A home write from the UI: the home re-reads once it lands (or failed, to drop the gesture's preview). */
function homeChange(what: string, write: Promise<unknown>): void {
  void write.catch((e) => console.error(`[ressac] home ${what} not written:`, e)).finally(() => rpc.notify("home.change"));
}
// Outside the agent's kernel: the history works even when the kernel does not start.
const MEMORY_LOOP = process.env.RESSAC_MEMORY_LOOP === "1";
// The pages whose text the history keeps for the agent's memory: http(s), never the machine (unless RESSAC_MEMORY_LOOP).
const keepable = (url: string) => {
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && (MEMORY_LOOP || !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
  } catch {
    return false;
  }
};
// A broken database must not take the agent down: no history then (empty answers, no agent tools).
const hist = (() => {
  try {
    const h = new History(join(dataDir, "history.sqlite"), { vectorModel: EMBED_FILE });
    h.purge();
    return h;
  } catch (e) {
    console.error("[ressac] the history could not open:", e);
    return undefined;
  }
})();
const purge = setInterval(() => {
  hist?.purge();
  void historySync.refresh();
}, 6 * 60 * 60 * 1000);
purge.unref();
const duckduckgo = process.env.RESSAC_TEST_DUCKDUCKGO_URL;
// Shown when the widgets service has no kernel.
const AGENT_STOPPED_MESSAGE = () => hostSay("host-widgets-no-kernel");
// The answer to a bad builder argument.
const INVALID_ARGUMENT = () => ({ ok: false as const, error: hostSay("host-invalid-argument") });
// The workflow builder: the block selected in each window, the workflow page each window shows (chrome's mirror).
const selections = new Map<string, BuilderSelection>();
let actives = new Map<string, string>();
const writes = new WriteQueue();
const idAction = (v: unknown): v is string => SchemaIdAction.safeParse(v).success;
const executionAction = (v: unknown): v is string => SchemaIdExecution.safeParse(v).success;
// A link's bound.
const urlAction = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 8192;
const widgetsContext = { paths: paths, widgetsFolder: widgetsFolder };
// Actions' runs, results, grants and refusals: outside the space.
const actionsFolder = join(dataDir, "actions");
const actionsContext = { paths: paths, actionsFolder: actionsFolder };
// The agent's recaps: the kernel publishes, this instance (same folder) serves the pages and erases, kernel or not.
const recapsFolder = join(dataDir, "recaps");
// The workspace lock after a reveal: the kernel writes it, this instance (same file, read at each call) cuts the container's
// network, refuses the site apps' memory writes and the external MCP, kernel or not.
const maskingFolder = join(dataDir, "masking");
const workspaceLock = new WorkspaceLock(join(maskingFolder, "lock.json"));
/** The kernel's notice for each conversation (session id), shown in its window's panel: a new conversation has none. */
// shortcut: entries of ended conversations stay (a few short texts per conversation); drop them on session close if it grows.
const maskNotices = new Map<string, string>();
/** The user's passports, pushed by the chrome at each host start; every kernel of this process gets this one (ruling F1). */
const passport = hostPassport(process.env);
/** Any failure of a passport.* call: a fixed text, never the value (invariant 7). */
const PASSPORT_INVALID = "invalid passport";
/** The panels read their masking status again (a reveal, a lift, a session opened or closed, a notice). */
const maskingChanged = () => rpc.notify("agent.masking");
/** The workspace lock to the chrome's agent page guard (chrome/agent/page-guard.ts), locked there until told. */
const pushPagesLock = () => rpc.request("agent.pagesLocked", [workspaceLock.locked()]);
const recaps = createRecaps({ folder: recapsFolder });
const idRecap = (v: unknown): v is string => typeof v === "string" && ID_RECAP.test(v);
// One container for the agent (whatever its profile) and the apps it launches: the kernel's own default (kernel.ts:389).
// The user's extra domains (Settings), sent by the chrome at start and on change.
let agentDomains: string[] = [];
// How long the idle machine keeps running (Settings), sent by the chrome at start and on change.
let machineIdleMinutes = 5;
// « Économiser la mémoire » (told by the chrome): scheduled harvests and page indexing wait for calm memory.
let saveMemory = false;
// After the Mac wakes, Firefox reloads and reconnects its pages: harvests (which may boot the machine) and page indexing
// (the embedding server) wait 2 min, whatever the memory looks like in those first seconds.
const wakeGrace = createWakeGrace(2 * 60_000);
setInterval(wakeGrace.tick, 5_000).unref();
const calm = async () => wakeGrace.ok() && memoryAllows(saveMemory);
// Critical pressure while saving memory: the chrome unloads tabs now, and again every 10 s while it lasts (warn is left
// to Firefox's own unloading). On entering it the models unload and an unused machine stops too, at once; later in the
// episode only the tab unloads relieve again (chrome/window/tabs.ts, at most every 60 s). memoryLevel (sysctl, /proc), not Firefox's
// topic: Firefox does not tell warn from critical.
let critical = false;
setInterval(() => {
  if (!saveMemory) return void (critical = false);
  void memoryLevel().then((l) => {
    if (!saveMemory) return; // turned off while the level was read
    if (l >= 4 && !critical) relieveMemory();
    critical = l >= 4;
    if (critical) rpc.notify("memory.critical");
  });
}, 10_000).unref();
// An apply while the kernel is down leaves the MCP port closed on purpose: openAgentSession applies again before any session.
// Without `network` the kernel applies no firewall: it must stay passed. The MCP port is known once the kernel is up, read at each apply.
// The workshop's engines: Ressac's machine, Docker while the machine is not ready (or for good where it cannot run).
const runTool = createRunner(() => hostLocale());
const dockerContainers = dockerEngine({ run: runTool });
// The host is Node and cannot call Cc: in tests it writes the file, otherwise the chrome store shows the alert.
// RESSAC_TEST_DOCKER_KIND (e2e): a fixed status and a start that touches nothing.
const fakeDocker = process.env.RESSAC_TEST_DOCKER_KIND;
// RESSAC_TEST_REAL_MACHINE (quality runs, dropped when packaged): the agent's runtime is real (the machine, a managed Docker); every other NO_SYSTEM guard stays.
const noSystemRuntime = !!process.env.RESSAC_TEST_NO_SYSTEM && process.env.RESSAC_TEST_REAL_MACHINE !== "1";
const docker = fakeDocker
  ? { status: async () => ({ kind: fakeDocker, app: "OrbStack" }) as DockerStatus, start: async () => {} }
  : createDockerRuntime({ running: () => dockerContainers.up(), managed: process.platform === "darwin" && !noSystemRuntime });
// Packaged: ressac-host/vm (Lima's bin/ and share/, podman, lima.yaml); dev: what scripts/vm-tools.sh caches.
// Our Lima driver: ressac-vz on macOS, ressac-ch on Linux (Cloud Hypervisor, its tools in ch-tools/ next to it), ressac-hcs
// on Windows (Hyper-V).
const vmTools = (() => {
  const shipped = process.env.RESSAC_KERNEL_RESOURCES;
  if (shipped) {
    let vm = join(shipped, "..", "vm");
    let unusable: { id: string; args?: Record<string, string> } | undefined;
    // From an AppImage (this one: its mount holds this host, not one an AppImage terminal passed on), a copy that stays
    // (vmToolsCopy); none, and the machine does not run.
    const appDir = process.env.APPDIR;
    if (process.env.APPIMAGE && appDir && vm.startsWith(appDir + "/")) {
      const copy = vmToolsCopy(vm, MACHINE_TOOLS);
      if (copy) vm = copy;
      else unusable = { id: "host-machine-tools-copy", args: { path: MACHINE_TOOLS } };
    }
    return { ...shippedVmTools(vm), unusable };
  }
  const app = join(import.meta.dirname, "..");
  const pins = readFileSync(join(app, "scripts", "vm-tools.sh"), "utf8");
  const version = (tool: string) => new RegExp(`^${tool}_version=(\\S+)`, "m").exec(pins)?.[1];
  const cache = join(app, "dist", "cache", "vm-tools");
  const driverName = VM_DRIVERS[process.platform];
  return {
    limactl: join(cache, `lima-${version("lima")}`, "bin", "limactl"),
    podman: join(cache, `podman-${version("podman")}`, "podman"),
    template: join(app, "scripts", "vm", "lima.yaml"),
    storageConf: join(app, "scripts", "vm", "podman-storage.conf"),
    driver: driverName && join(cache, driverName, `lima-driver-${driverName}`),
    hyperVScript: join(app, "scripts", "windows", "hyperv-setup.ps1"),
  };
})();
// Ressac's Podman reads Ressac's storage.conf where the host's own names no driver (scripts/vm/podman-storage.conf), and
// only Ressac's: through a script, never process-wide.
if (needsStorageConf()) vmTools.podman = podmanWithStorageConf(vmTools.podman, vmTools.storageConf, MACHINE_TOOLS);
// Tests never touch a real machine. RESSAC_TEST_MACHINE (e2e): a fake one with a fixed status (or removed), that never
// takes over from the fake Docker (no hand-over nor Docker start, its own marker).
const testMachine = process.env.RESSAC_TEST_MACHINE;
// The machine mounts the engine folder by its path, and the harvests name that path: a translocated app (opened from
// the DMG or Downloads) moves at each launch, so the packaged one runs a copy at a path that stays (outside the workspace).
const engineFolder = process.env.RESSAC_KERNEL_RESOURCES ? engineCopy(join(DEFAULT_DOCKER_FOLDER, "engine"), dataDir) : join(DEFAULT_DOCKER_FOLDER, "engine");
// In use (spec § 4): a chat turn or open, a terminal or sign-in session, then the workshop's own uses; an idle chat engine is
// not one (it closes before a pause, beforePause). Every name is read at poll time, after the module set them up.
const machineBusy = async () => chats.busy() || sessions.live() || logins.active() || (await workshop.busy(machine, { agentSessions: false }));
// Inside the machine's serial chain: closing a chat engine stops its process (podman exec) and never wakes the machine.
// A message sent since the poll's busy check (to a live discussion: no wake) keeps its turn: the pause is cancelled.
const beforePause = async () => {
  await chats.pauseIdle();
  return !(chats.busy() || sessions.live() || logins.active());
};
const fakeIdleMs = Number(process.env.RESSAC_TEST_MACHINE_IDLE_MS) || 0;
const machine: ReturnType<typeof createMachine> = testMachine
  ? fakeMachine(testMachine, join(root, "fake-machine-calls.log"), Number(process.env.RESSAC_TEST_MACHINE_DELAY_MS) || 0, fakeIdleMs ? { busy: machineBusy, beforePause, idleMs: fakeIdleMs, holdPause: process.env.RESSAC_TEST_MACHINE_HOLD_PAUSE === "1" } : {})
  : createMachine({
      ...vmTools,
      engine: engineFolder,
      ressacRoot: root,
      run: runTool,
      // Not pausable: today's rule unchanged (a stop would cut an idle chat engine, nothing closes it first).
      busy: () => (machine.pausable() ? machineBusy() : workshop.busy(machine)),
      // Booted with other mounts: only what runs in it counts, never this launch's start or the chat it is opening.
      inUse: () => workshop.busy(machine, { ownStart: false }),
      beforePause,
      idleMs: () => machineIdleMinutes * 60_000,
      image: vmImage(),
      ...(noSystemRuntime ? { supported: async () => false } : {}),
    });
const engines = createEngines({
  machine,
  // Docker starts its app for the user, never for a background harvest.
  docker: { ...dockerContainers, start: () => docker.start(), wake: (reason) => (reason === "user" ? docker.start() : Promise.resolve()) },
  // Sessions nobody typed in (a panel opened, left empty) do not hold the hand-over: they restart in the machine.
  workshopIdle: async () => !(await workshop.busy(dockerContainers)) || (!(await workshop.busy(dockerContainers, { agentSessions: false })) && !sessions.touched() && "untouched"),
  relaunchSessions: () => sessions.relaunchAll(),
  stopDocker: async () => {
    const r = await runTool(dockerContainers.binary()!, ["stop", "-t", "10", containerName()], { delayMs: 60_000 });
    if (r.code !== 0 && !/no such container/i.test(r.stderr)) throw new Error(`docker stop: ${r.stderr.trim()}`);
  },
  copyLogins: () => copyLogins({ docker: dockerContainers.binary()!, podman: machine.binary(), podmanArgs: machine.args(), run: runTool }),
  marker: join(testMachine ? dataDir : MACHINE_HOME, "logins-copied"),
});
const workshop = new Workshop({ paths: paths, locale: () => hostLocale(), engine: () => engines.current(), browserMode: () => agentMode === "browser", network: () => ({ ports: [kernel?.mcpPort, relay.port].filter((p): p is number => typeof p === "number"), domains: agentDomains, locked: workspaceLock.locked() }) });

// The agents' CLIs, downloaded on first use into .ressac/cli (first on the container's PATH).
const cli = createAgentCli({ internal: paths.internal });

let kernel: Kernel | null = null;
let error: string | null = null;
let ready: Promise<Kernel | null> = Promise.resolve(null);
let unsubscribe: (() => void) | undefined;
let homeStop: (() => Promise<void>) | undefined;
let accessTimer: NodeJS.Timeout | undefined;

const accessState = () => ({ agent: kernel?.agent ?? "L'agent", tabs: kernel?.policy.state() ?? {}, readOn: kernel?.policy.readOn() ?? [] });
// Tabs a tool ran on in the last notification.
let notifiedRunning = new Set<string>();
const notifyAccess = (state = accessState()) => {
  clearTimeout(accessTimer);
  accessTimer = undefined;
  notifiedRunning = new Set(Object.keys(state.tabs).filter((id) => state.tabs[id]!.running));
  rpc.notify("access", state);
};
// A burst of policy changes gives one notification per 50 ms, except a tool starting on a tab: sent at once, or a
// read shorter than the 50 ms would never show (the window's halo).
const broadcastAccess = () => {
  const state = accessState();
  if (Object.keys(state.tabs).some((id) => state.tabs[id]!.running && !notifiedRunning.has(id))) return notifyAccess(state);
  accessTimer ??= setTimeout(() => notifyAccess(), 50);
};

// The local AI: the search model (⌘T) runs in the llama-server shipped with Ressac (RESSAC_LLAMA_SERVER, set by
// chrome/agent/command.ts). RESSAC_EMBED_URL / RESSAC_EMBED_SHA256, RESSAC_EMBED_SERVER_URL (a search server already
// running): dev and tests only.
// The agent that writes (host/writer.ts): the default profile's, else the other, by its API key, its Ollama or its signed-in CLI.
const profileAgents = new Map<string, "claude" | "codex">();
// Best effort (the space may not exist yet): a profile read late leaves the default "claude" until agent.profiles runs.
const refreshProfileAgents = () => void loadProfiles(paths).then(({ profiles }) => { for (const x of profiles) profileAgents.set(x.id, profileCli(x)); }, () => {});
/** The CLI a profile needs downloaded: a shipped one's, a custom one's by its command; null for a profile that is gone. */
const cliOfProfile = async (id: string): Promise<"claude" | "codex" | null> => {
  if (id === "claude" || id === "codex") return id;
  const p = (await loadProfiles(paths)).profiles.find((x) => x.id === id);
  return p ? profileCli(p) : null;
};
// Codex's and Claude's engines (Settings › Agent) and their API keys: declared before the writer that reads them.
let engine = DEFAULT_CODEX_ENGINE;
let claudeEngine = DEFAULT_CLAUDE_ENGINE;
/** « Votre modèle » (Réglages › Agent), checked by `agent.ownEngine`. */
let ownSetting: OwnEngine = DEFAULT_OWN_ENGINE;
/** The model new Claude and Codex discussions take on their subscription (the state's `chatModels`): the last one picked in the chat. */
let chatModels = { claude: "", codex: "" };
// Outside macOS the keys are sealed by the OS key store, which the chrome holds (chrome/store/sealed-secrets.ts).
const sealed = { dir: join(dataDir, "secrets"), sealer: { seal: (plain: string) => rpc.request("secrets.seal", [plain]) as Promise<string>, open: (s: string) => rpc.request("secrets.open", [s]) as Promise<string> } };
const keys = { codex: keychain({ sealed }), claude: keychain({ ...CLAUDE_KEY, sealed }), own: keychain({ ...OWN_KEY, sealed }) };
const syncKey = keychain({ ...SYNC_KEY, sealed });
const { createSync, inspectFolder } = await import("./sync/engine.ts");
const { SyncPutSchema, SyncRecordsSchema, SyncFolderSchema, SyncDeviceSchema, SyncApproveSchema, SyncRecoverSchema } = await import("../shared/sync.ts");
const { createChatsSync } = await import("./sync-chats.ts");
const { CHAT_KINDS } = await import("../core/sync/chats.ts");
/** Conversations through the vault: made once the chat store and the chats exist; until the chrome's gate, it does nothing. */
let chatsSync: ReturnType<typeof createChatsSync> | null = null;
const { createHistorySync } = await import("./sync-history.ts");
const { HISTORY_KINDS } = await import("../core/sync/history.ts");
/** Visits through the vault; until the chrome's gate, it does nothing. Made after `sync` (below): `apply` only runs once the host is up. */
let historySync: ReturnType<typeof createHistorySync>;
const { createHomeSourcesSync, HOME_SOURCE_KIND } = await import("./sync-home-sources.ts");
/** The home's Météo place and Flux feeds; made after `sync`, like `historySync`. */
let homeSourcesSync: ReturnType<typeof createHomeSourcesSync>;
// A host started without its version gets 0.0.0: the vault's minWriter then refuses every write.
const sync = createSync({
  dataDir,
  appVersion: process.env.RESSAC_VERSION || "0.0.0",
  key: syncKey,
  seal: keychain({ ...SYNC_SEAL_KEY, sealed }),
  apply: (records) => {
    const isChat = (r: (typeof records)[number]) => (CHAT_KINDS as readonly string[]).includes(r.kind);
    const isVisit = (r: (typeof records)[number]) => (HISTORY_KINDS as readonly string[]).includes(r.kind);
    const chat = records.filter(isChat);
    const visits = records.filter(isVisit);
    const homeSourceRecords = records.filter((r) => r.kind === HOME_SOURCE_KIND);
    const rest = records.filter((r) => !isChat(r) && !isVisit(r) && r.kind !== HOME_SOURCE_KIND);
    // Before the bridge exists nothing is linked yet: the gate's refresh installs what came meanwhile.
    if (chat.length) void chatsSync?.arrived(chat);
    if (visits.length) void historySync?.arrived(visits);
    if (homeSourceRecords.length) void homeSourcesSync?.arrived(homeSourceRecords);
    if (rest.length) rpc.notify("sync.apply", rest);
  },
  // RESSAC_TEST_DEVICE_NAME: two test devices on one machine would both show its hostname.
  device: { name: process.env.RESSAC_TEST_DEVICE_NAME || hostname(), platform: process.platform },
  onChange: () => {
    rpc.notify("sync.changed");
    void chatsSync?.refresh();
    void homeSourcesSync?.retry();
  },
});
// RESSAC_TEST_VISITS_EVERY_MS (e2e): a shorter batch window.
historySync = createHistorySync({
  sync,
  history: () => hist ?? null,
  dir: join(dataDir, "history-sync"),
  ...(Number(process.env.RESSAC_TEST_VISITS_EVERY_MS) > 0 ? { everyMs: Number(process.env.RESSAC_TEST_VISITS_EVERY_MS) } : {}),
});
homeSourcesSync = createHomeSourcesSync({
  sync,
  local: (id) => sourceSettings(connectionsFolder, id),
  apply: async (id, s) => {
    // Only the settings file: where the widgets sit on the home is each device's own.
    await writeSynced(connectionsFolder, id, s);
    rpc.notify("home.change");
    // Read even with its widget off this home: the data is ready once the widget is added.
    void homeSourcesNow().refetch(id);
  },
  dir: join(dataDir, "home-sources-sync"),
});
/** A sync RPC whose params pass `schema`; reauth for approve, remove and the recovery key is the chrome's. Params and results are never logged: they carry the pairing code and the recovery words. */
const syncRpc = <S extends z.ZodType, R>(schema: S, f: (p: z.infer<S>) => Promise<R>) => (p: unknown) => {
  const r = schema.safeParse(p);
  return r.success ? f(r.data) : INVALID_ARGUMENT();
};
const cachedKeys: { codex?: string; claude?: string; own?: OwnKey } = {};
/** Bumped by forgetKey: a read that started before a key was written or removed is not cached, it reads again. */
let keysChanged = 0;
// Only a value is kept: a failed read (Keychain locked) is tried again.
async function cachedKey<K extends keyof typeof cachedKeys>(kind: K, read: () => Promise<(typeof cachedKeys)[K] | null>): Promise<NonNullable<(typeof cachedKeys)[K]> | null> {
  for (;;) {
    const c = cachedKeys[kind];
    if (c !== undefined) return c!;
    const before = keysChanged;
    const v = (await read()) ?? undefined;
    if (before !== keysChanged) continue;
    cachedKeys[kind] = v;
    return v ?? null;
  }
}
const readKey = (kind: "codex" | "claude"): Promise<string | null> => cachedKey(kind, () => keys[kind].read());
/** The own model's key with the origin it was saved for (never sent elsewhere); null when none. */
const readOwn = () => cachedKey("own", () => readOwnKey(keys.own));
// The profile of windows that have not chosen their agent. One kernel serves every profile: it starts once.
let defaultProfile = "claude";
const preferredWriter = (): "claude" | "codex" => profileAgents.get(defaultProfile) ?? (defaultProfile === "codex" ? "codex" : "claude");
/** « Rédaction » chosen in Réglages › Agent; null: « Automatique ». */
let writerSetting: WriterChoice | null = null;
/** « Modèle de rédaction »: the model « Votre modèle » writes with; "": the agent's. */
let writerModel = "";
const writerChoice = createWriterChoice({ workshop, preferred: preferredWriter, installed: cli.installed });
// Each agent's engine (Réglages › Agent): its API key or its Ollama first, its CLI only on its subscription.
const engineOf = (a: "claude" | "codex"): ClaudeEngine | CodexEngine => (a === "claude" ? claudeEngine : engine);
/** Claude or Codex on its own subscription: the chat's model picker applies (on Ollama or an API, Réglages' model does). */
const onSubscription = (a: string): a is "claude" | "codex" => (a === "claude" ? claudeEngine.kind === "subscription" : a === "codex" && engine.kind === "chatgpt");
/** A discussion's model as it may reach a command line (--model=…, -c model=…): on the subscription, a strict name; else undefined. */
const usableModel = (a: string, model: string | undefined): string | undefined => (model && onSubscription(a) && modelField.safeParse(model).success ? model : undefined);
const hostWriter = createHostWriter({
  preferred: preferredWriter,
  engine: engineOf,
  readKey,
  // The other agent is excluded: the CLI writes as the agent picked, never as one the user put on a key or Ollama.
  cli: (only) =>
    createAgentWriter({
      exec: async (argv, x) => {
        const started = Date.now();
        await cli.ensure(argv[0] as "claude" | "codex", undefined, x);
        return workshop.execWrite(argv, { ...x, delayMs: Math.max(1, x.delayMs - (Date.now() - started)) });
      },
      agent: (exclude) => writerChoice.wakeAgent(new Set([...(exclude ?? []), only === "claude" ? "codex" : "claude"])),
      signedOut: writerChoice.signedOut,
      log: (l) => console.log("[writer]", l),
      locale: () => hostLocale(),
    }),
  cliUsable: writerChoice.usable,
  chosen: () => writerSetting,
  own: () => ownSetting,
  ownWriterModel: () => writerModel,
  ownCloud: (e) => checkOwnModel(e, { key: null }),
  readOwnKey: readOwn,
  // As the own agent's « en ligne »: the last check's cloud host, else the cloud name.
  ownOnline: (e) => remoteOf(e) !== null || (e.kind === "ollama" && /[-:]cloud$/.test(e.ollamaModel)),
  locale: () => hostLocale(),
});
const ai = new LocalAi({
  writer: hostWriter,
  folder: join(dataDir, "local-ai"),
  llamaServer: process.env.RESSAC_LLAMA_SERVER,
  embedUrl: process.env.RESSAC_EMBED_URL,
  embedSha256: process.env.RESSAC_EMBED_SHA256,
  locale: () => hostLocale(),
});
// The decision model (d1) is gone: its folder, left by an older Ressac, is removed once. A plain rm of the path: a link in
// its place is unlinked, never followed outside the data folder. Idempotent, so retried at each launch if it failed.
void rm(join(dataDir, "local-ai", "d1"), { recursive: true, force: true }).catch((e) => console.error("[ressac] the old d1 folder was not removed:", e));

// The ⌘T bar's Demander mode: rules and the search model, outside the workflows' dispatcher queue.
const ask = createAsk({ embed: ai.embed, history: () => hist ?? null });
// The pages' vectors for ⌘T Demander, computed in the background while AI is on and the search model is installed.
// RESSAC_TEST_INDEX_IDLE_MS (e2e): pages seeded after launch get their vectors without waiting for a pass.
const testIndexIdle = Number(process.env.RESSAC_TEST_INDEX_IDLE_MS);
const indexer = hist && createPageIndexer({ history: hist, embed: llamaEmbed(() => ai.embed.ready()), calm, ...(testIndexIdle ? { idleMs: testIndexIdle, passEveryMs: 0 } : {}) });
const startIndexer = () => {
  if (aiOn && ai.embed.installed()) indexer?.start();
};

// AI on (settings.aiEnabled, told by the chrome's `start` and `ai.enabled`): off, nothing below touches Docker or the local models.
let aiOn = false;
// The lab as the chrome stores it (`start`, `lab.enabled`), and the effective lab: stored on and AI on (shared/tiers.ts),
// held here too, whatever the chrome sends.
let labWanted = false;
let labOn = false;
let aiWoken = false;
// Once per off → on: the machine is installed (downloaded once) and the logins move over from Docker; where it cannot
// run, an installed container app that is not running is started, and left running at quit (nothing of it is downloaded
// without a click); Ollama, the agents' optional engine, is the user's to start. The search model (⌘T), small, is downloaded at once when missing; a failure shows in Réglages and is retried at the next launch.
const wakeAi = () => {
  if (aiWoken) return;
  aiWoken = true;
  void ai.check().then((v) => aiOn && !v.embed && settings.downloadModels([SEARCH_MODEL]), () => {});
  // A machine the user removed stays so: only their « Installer la machine » brings it back.
  void machine.install({ auto: true }).then(
    // AI turned off meanwhile (machine.cancel): no hand-over, nor Docker start, until it is on again.
    () => (aiOn && !testMachine ? engines.settle() : Promise.resolve()).catch((e) => console.error("[ressac] the logins did not move to the machine:", e)),
    (e) => {
      console.error("[ressac] the machine is not ready:", e);
      if (aiOn && !testMachine && engines.current().kind === "docker")
        void docker.status().then((s) => (s.kind === "stopped" ? docker.start() : undefined)).catch((e) => console.error("[ressac] Docker did not start:", e));
    },
  );
};
/** Wraps a handler that reaches Docker or Ollama: refused while AI is off, whatever the UI shows. */
const aiOnly =
  <P, R>(f: (p: P) => R) =>
  (p: P): R => {
    if (!aiOn) throw new Error("ai-off");
    return f(p);
  };
/** Wraps a tier-3 handler: refused while the effective lab is off, whatever the UI shows. */
const labOnly =
  <P, R>(f: (p: P) => R) =>
  (p: P): R => {
    if (!labOn) throw new Error("lab-off");
    return f(p);
  };
// Every workflow.*, actions.*, design mode and sites.* handler but the chrome's shutdown paths (a window closing notes its frame).
const LAB_FREE = new Set(["sites.ready", "sites.closed", "sites.tabDetached", "sites.note"]);
const labRpc = (k: string) => !LAB_FREE.has(k) && (/^(workflow|actions|sites)\./.test(k) || (DESIGN_METHODS as readonly string[]).includes(k));
const gateLab = <H extends Record<string, (p: never) => unknown>>(h: H): H =>
  Object.fromEntries(Object.entries(h).map(([k, f]) => [k, labRpc(k) ? labOnly(f) : f])) as H;
// `start` and `ai.enabled` run one after the other (the RPC runs each message in its own microtask): a quick off → on
// must not see on's wake undone by off's stops still in flight. An off waits for a kernel launch in flight, then stops it.
let aiSwitch: Promise<unknown> = Promise.resolve();
const serialAi = <R,>(f: () => Promise<R>): Promise<R> => {
  const run = aiSwitch.then(f);
  aiSwitch = run.catch(() => {});
  return run;
};
const notify = (n: { title: string; text: string }) => {
  const file = process.env.RESSAC_TEST_NOTIFICATIONS;
  if (file) return void appendFileSync(file, JSON.stringify({ title: n.title, text: n.text }) + "\n");
  rpc.notify("home.notification", { title: n.title, text: n.text });
};

const launchKernel = (profileId: string): Promise<Kernel | null> => {
  error = null;
  return createKernel({
    bridge: bridge,
    lab: () => labOn,
    profileId: profileId,
    locale: () => hostLocale(),
    engine: engineFolder,
    root: root,
    widgetsFolder: widgetsFolder,
    actionsFolder: actionsFolder,
    recapsFolder: recapsFolder,
    maskingFolder: maskingFolder,
    passport,
    ...(process.env.RESSAC_TEST_RECAP_DAY_MS ? { recapsDayMs: Number(process.env.RESSAC_TEST_RECAP_DAY_MS) } : {}),
    onRecapChange: (id) => rpc.notify("recaps.changed", { id }),
    onActivity: (a) => rpc.notify("agent.activity", a),
    ai: ai,
    profilingFolder: join(dataDir, "profiling"),
    sites: sites.tools,
    workshop: workshop,
    apps: apps.manager,
    // Before the revealed value leaves: no agent app keeps running, no CDN or WebRTC for agent pages.
    onLock: async () => {
      await Promise.all([apps.manager.stopAll(), pushPagesLock()]);
    },
    // The sweep before a first session kills every process of the agent's user: a sign-in by code in progress ends first
    // (the session waits for it, 2 min at most), then the apps stop cleanly (« arrêtée »).
    // shortcut: a sign-in started in the few ms between its end and the sweep is still killed; serialize them if it shows.
    // The chat's login terminals too: they run as the agent's user (chat-login.ts).
    aroundSweep: (sweep) => Promise.all([settings.loginEnded(), logins.settled()]).then(() => apps.whileStopped(sweep)),
    openWorkflow: (f) => workflowOpen(actives.get(f), selections.get(f)),
    // Widgets and actions wrote something, or a grant changed: the page reads again.
    onChange: () => rpc.notify("home.change"),
    notify: notify,
    // Scheduled harvests may boot the workshop machine: not under memory pressure.
    calm,
    ...(process.env.RESSAC_TEST_LOCAL_ADDRESSES === "1" ? { localAddresses: true } : {}),
    ...(duckduckgo ? { searchUrl: duckduckgo } : {}),
  }).then(
    (n) => {
      kernel = n;
      const offPolicy = n.policy.onChange(broadcastAccess);
      const offDirect = n.onLive((e) => rpc.notify("workflow.live", e));
      const offActions = n.actions.onLive((e) => {
        rpc.notify("actions.live", e);
        actions.directSeen(e);
      });
      const offMasker = n.masker.onChange(maskingChanged);
      // A lift: the panels read the status again, the site apps whose tweaks the lock held back get them.
      const offLock = n.workspaceLock.onChange(() => {
        maskingChanged();
        void pushPagesLock().catch((e) => console.error("[ressac] agent pages' lock not sent:", e));
        if (!workspaceLock.locked()) sites.lockLifted();
      });
      unsubscribe = () => (offPolicy(), offDirect(), offActions(), offMasker(), offLock());
      maskingChanged();
      // A widget added or rewritten, a placement made in another window: the page reads again.
      // Unguarded, a watch failure would reject `ready` and every host method with it.
      try {
        homeStop = n.watchHome(() => rpc.notify("home.change"));
      } catch (e) {
        console.error("[ressac] the home watch did not start:", e);
      }
      broadcastAccess();
      // Each kernel start (a restart included): what the pages read while it was down is read again.
      rpc.notify("home.change");
      return n;
    },
    (e: Error) => {
      error = e.message;
      console.error("[ressac] the kernel failed to start:", e);
      return null;
    },
  );
};

const stopKernel = async (n: Kernel | null) => {
  kernel = null;
  unsubscribe?.();
  unsubscribe = undefined;
  await homeStop?.();
  homeStop = undefined;
  broadcastAccess();
  maskingChanged();
  await n?.stop();
};

/** The kernel, or the reason it is not there. */
const liveKernel = async () => {
  const n = await ready;
  if (!n) throw new Error(error ?? hostSay("host-kernel-not-started"));
  return n;
};
const start = async () => ({ agent: (await liveKernel()).agent });

// Through the kernel, which also writes the grants; without it, the files directly.
const denyWidget = async (w: string) => {
  const n = await ready;
  if (n) return n.denyGrant(w);
  await removeGrant(widgetsFolder, w);
  await removeReads(widgetsFolder, w);
  await deleteData(widgetsFolder, w);
  await dropShowData(widgetsFolder, w);
};

// Settings: « browser » takes the agent's shell away at its next session (the panel relaunches it on a change).
// `wantedMode` is the chrome's; the Atelier is tier 3, so `agentMode` is browser while the lab is off.
let wantedMode: "browser" | "workshop" = "browser";
let agentMode: "browser" | "workshop" = "browser";
let kernelLaunched = false;

// The relay adds each engine's compatible API key, which stays on the Mac.
let relocalized = 0;
// Called after a key is written or removed (Settings › Agent).
const forgetKey = (kind: "codex" | "claude" | "own") => {
  keysChanged++;
  delete cachedKeys[kind];
  writerChoice.reset();
};
const relay = await startRelay({ readKey });

let stopping: Promise<void> | undefined;
const stop = () =>
  (stopping ??= (async () => {
    sync.stop();
    // First: nothing else needs them, and a slow stop below must not leave them running when Firefox kills the host.
    void ai.stopServers().catch(() => {});
    // Detached, after a short grace for the sessions and apps in it: the machine's stop outlives Firefox's kill.
    void machine.close().catch((e) => console.error("[ressac] the machine did not stop:", e));
    // Started first (spike S8) but not awaited before the others: a slow docker must not eat the 5 s quit delay
    // before the history is closed. Settled alone:
    // its failure never skips the stops below. RESSAC_TEST_APPS_STOP_FAILS: tests only.
    const appsStopped = (process.env.RESSAC_TEST_APPS_STOP_FAILS === "1" ? Promise.reject(new Error("simulated apps stop")) : apps.stop()).catch((e) =>
      console.error("[ressac] the apps did not stop:", e),
    );
    indexer?.stop();
    connections?.stop();
    homeSources?.stop();
    settings.stopLogins();
    await Promise.all([sessions.stopAll(), chats.stopAll(), logins.stopAll()]);
    await relay.stop();
    await sites.stop();
    await design.stop();
    await actionsStop?.();
    await stopKernel(await ready);
    await ai.close().catch(() => {});
    clearInterval(purge);
    hist?.close();
    await appsStopped;
  })());

// The settings handlers that reach Docker (the workshop, the agents' accounts) or Ollama.
const AI_SETTINGS = new Set<string>([
  "settings.agents",
  "settings.login",
  "settings.logout",
  "settings.ollamaModels",
  "settings.ownModels",
  "settings.workshop",
  "settings.docker",
  "settings.startDocker",
  "settings.restartWorkshop",
  "settings.machineInstall",
  "settings.machineRemove",
  "settings.machineSwitchNow",
  "settings.machineHyperV",
  "ai.state",
  "ai.writer",
  "settings.pullModel",
  "settings.pullInBackground",
]);
type StartParams = { agentProfile: string; locale?: string; aiEnabled?: boolean; lab?: boolean };
// Brings the host to `aiOn`, the latest wanted state (set at once by `start` and `ai.enabled`, before their turn in
// serialAi): a step queued behind a newer switch converges to it. On: Docker, the apps and the kernel (once; a
// failed start is retried). Off: the sessions, the apps and the kernel stop (after a launch in flight, chained on `ready`).
const applyAi = async () => {
  if (aiOn) {
    wakeAi();
    startIndexer();
    apps.wake();
    if (!kernelLaunched || !(await ready)) {
      kernelLaunched = true;
      ready = ready.then(stopKernel).then(() => launchKernel(defaultProfile));
    }
    await ready;
    return;
  }
  indexer?.stop();
  await ai.stopServers();
  if (!aiWoken && !kernelLaunched) return;
  aiWoken = false;
  kernelLaunched = false;
  settings.cancelDownloads();
  cli.cancel();
  void machine.cancel().catch((e) => console.error("[ressac] the machine did not stop:", e));
  // The kernel first: its widget scheduler must not start a harvest while the sessions and apps stop. Its stop only
  // drops the sessions' MCP tokens (idempotent with their own end); the sessions themselves stop below.
  ready = ready.then(async (n) => (await stopKernel(n), null));
  await Promise.all([sessions.stopAll(), chats.stopAll(), logins.stopAll()]);
  await apps.stop().catch((e) => console.error("[ressac] the apps did not stop:", e));
  await ready;
};

/** The mode the sessions open in: the chrome's, browser while the lab is off. */
const applyMode = () => {
  const was = agentMode;
  agentMode = labOn && wantedMode === "workshop" ? "workshop" : "browser";
  // A change recreates the container with the mode's mounts (Workshop's shape): no session or app stays in the one removed.
  // To Navigateur, too, no session (custom profiles too) keeps its shell, nor app agent-written code (with the lab going off,
  // relab stops them: one call). AI off: applyAi stops the sessions instead.
  if (was !== agentMode) {
    if (labOn) void apps.manager.stopAll().catch((e) => console.error("[ressac] the apps did not stop:", e));
    // After the relaunch (its start already recreated the container): with no session, the old shape (Atelier's writable
    // folders) must not keep running. removeOutdated keeps it under the lock.
    const outdated = () => workshop.removeOutdated().catch((e) => console.error("[ressac] the outdated workshop was not removed:", e));
    // The discussions resting in the old container pause (a running turn ends with it and shows « Réessayer »).
    return aiOn ? Promise.all([sessions.relaunchActive(), chats.modeChanged()]).finally(outdated) : outdated();
  }
  sessions.engineChanged("claude");
  sessions.engineChanged("codex");
};
/** `labWanted` or `aiOn` changed: the effective lab follows; off, no agent app keeps running agent-written code (site app windows: the chrome closes them). */
const relab = (force = false) => {
  const was = labOn;
  labOn = labWanted && aiOn;
  if (was === labOn && !force) return;
  if (was && !labOn) void apps.manager.stopAll().catch((e) => console.error("[ressac] the apps did not stop:", e));
  return applyLab();
};
/** Brings the lab's parts to `labOn`: the kernel's gate, the external MCP, the actions watch and the agent's mode. */
const applyLab = async () => {
  const on = labOn;
  if (on) watchActionsNow();
  else {
    const s = actionsStop;
    actionsStop = undefined;
    void s?.().catch(() => {});
  }
  await Promise.all([
    design.setLab(on),
    applyMode(),
    kernel?.setLab(on).catch((e) => console.error(`[ressac] lab ${on ? "on" : "off"} failed:`, e)),
  ]);
};

/** AI on, the passports, the kernel: what a host session needs (no machine, no CLI). */
async function kernelReady(): Promise<Kernel> {
  if (!aiOn) throw new Error("ai-off");
  await aiSwitch;
  // Ressac's own texts to the session (prefills, the ⌘T question) are masked as they are written, once it runs: with
  // the passports, never before them (design § 5.2). At the cap: as without a kernel.
  if (!(await passportReady(passport))) throw new Error(hostSay("host-kernel-not-started"));
  const n = await ready;
  if (!n) throw new Error(error ?? hostSay("host-kernel-not-started"));
  // AI turned off while waiting: no further docker command.
  if (!aiOn) throw new Error("ai-off");
  return n;
}

/**
 * What every agent start needs first, terminal or chat: AI on, the passports, the kernel, the machine awake, the profile's
 * CLI downloaded (its progress through `onBuildProgress`).
 */
async function readyToStart(profile: string, onBuildProgress?: (p: BuildProgress) => void): Promise<Kernel> {
  const n = await kernelReady();
  // The machine or a container app Ressac is starting (or can start): the panel stays on « Préparation » until it answers.
  await engines.current().wake("user").catch(() => {});
  if (!aiOn) throw new Error("ai-off");
  // A custom profile runs a pinned CLI too (by its command): the image carries none. A profile gone: the kernel says so.
  const needs = await cliOfProfile(profile);
  if (needs) {
    // The kernel refuses this anyway: before a download nobody can use yet.
    if (workspaceLock.locked() && (await workshop.shapeChanged())) throw new Error(hostSay("kernel-err-shape-locked"));
    const since = Date.now();
    const agent = AGENT_NAMES[needs];
    const label = (p: number | null) => (p === null ? hostSay("host-cli-downloading-size", { agent }) : hostSay("host-cli-downloading", { agent, percent: p }));
    await cli.ensure(needs, (p) => onBuildProgress?.({ step: 1, of: 1, label: label(p), since }));
    if (!aiOn) throw new Error("ai-off");
  }
  return n;
}

/** The engine relay's env and args for a shipped profile (Réglages › Agent), and its token: the caller closes it when the session ends. */
async function engineRelay(profile: "claude" | "codex"): Promise<{ extra: { args: string[]; env: Record<string, string> }; token: string | null }> {
  const e = profile === "claude" ? claudeEngine : engine; // one snapshot: the env must match the relay token
  const claude = profile === "claude";
  // Ollama is relayed without a key: the agent reaches inference paths only, never /api/pull. Codex's target ends in /v1.
  const token =
    e.kind === "api" && (await keys[profile].has())
      ? relay.openSession(claude ? withoutV1(e.apiUrl) : e.apiUrl, profile)
      : e.kind === "ollama" && e.ollamaUrl
        ? relay.openSession(ollamaRelayTarget(e.ollamaUrl, profile), `${profile}-ollama`)
        : null;
  try {
    const relayed = token ? { url: relay.containerUrl, token } : null;
    return { extra: claude ? claudeEngineEnv(e as ClaudeEngine, relayed) : codexEngineArgs(e as CodexEngine, relayed), token };
  } catch (err) {
    if (token) relay.closeSession(token);
    throw err;
  }
}

/** Ressac's own text for a window's agent, as it goes to it: masked with its session's table (nothing to mask without a kernel). */
const maskForAgent = (win: string, text: string) => kernel?.masker.maskTyped(win, text).text ?? text;
const sessions = new SessionsAgent({
  defaultProfile: () => defaultProfile,
  mask: maskForAgent,
  // The mode counts as part of the engine: a change offers « Relancer » in the other windows' panels.
  engineOf: (p) => (p === "claude" ? JSON.stringify([claudeEngine, agentMode]) : p === "codex" ? JSON.stringify([engine, agentMode]) : ""),
  async open(f, t, { profile, resume, conversation, thread, model, onBuildProgress, review }) {
    const n = await readyToStart(profile, onBuildProgress);
    if (profile !== "codex" && profile !== "claude") return n.openAgentSession({ ...t, window: f, profile, resume, mode: agentMode, onBuildProgress, review });
    const relayed = await engineRelay(profile);
    const { token } = relayed;
    // « Mode avancé » of a chat: the discussion's model, on the subscription only (Réglages' model otherwise). One argv token each.
    const m = usableModel(profile, model);
    const picked = m ? (profile === "claude" ? [`--model=${m}`] : ["-c", `model=${JSON.stringify(m)}`]) : [];
    const extra = { ...relayed.extra, args: [...relayed.extra.args, ...picked] };
    try {
      const session = await n.openAgentSession({ ...t, window: f, profile, resume, ...(profile === "claude" ? { conversation } : thread ? { conversation: thread } : {}), extra, mode: agentMode, onBuildProgress, review });
      if (token) session.onEnd(() => relay.closeSession(token));
      return session;
    } catch (err) {
      if (token) relay.closeSession(token);
      throw err;
    }
  },
  // The user talks to the agent: refused rights are askable again. The tab on screen is not given (only @ or a card gives one).
  onSend: () => kernel?.policy.userSpoke(),
  send: (win, channel, v) => rpc.notify(channel === "data" ? "agent.data" : "agent.state", channel === "data" ? { window: win, data: v } : { window: win, state: v }),
});

// The chat (spec §4-§7): discussions over pipe sessions, the terminal above stays for « Mode avancé » and custom profiles.
const CHAT_CUSTOM_PROFILE = "Ce profil s'utilise dans le terminal (Mode avancé).";
const CHAT_WINDOW_CLOSED = "La fenêtre de cette discussion est fermée.";
const CHAT_LABEL = new RegExp(`^${LABEL_SOURCE}$`);
/** Réglages › Agent « Affichage de l'agent », told by the chrome. */
let agentView: "chat" | "terminal" = "chat";
/** Windows whose panel shows the terminal for now (« Mode avancé ») whatever the setting. */
const terminalWindows = new Set<string>();
/** A custom profile stays in the terminal: the chat speaks the shipped CLIs only. */
const viewOf = (win: string) => {
  const profile = sessions.profileOf(win);
  return agentView === "terminal" || terminalWindows.has(win) || (profile !== "claude" && profile !== "codex") ? "terminal" : "chat";
};
/** Each window's active space, as its UI last said: where a discussion made for it belongs. */
const windowSpaces = new Map<string, string>();
/** Gates in the order they came: each waits for the previous one's moves. */
let gateTurn: Promise<unknown> = Promise.resolve();
/**
 * Spaces « Fusionner » merged into a vault's (the state's `spaceRemap`): their history and conversations follow.
 * Idempotent, and run at every gate (rare: a change of spaces or link), so a late save under an old id moves at the next.
 */
async function moveSpaces(remap: [string, string][]): Promise<void> {
  for (const [from, to] of remap) {
    if (from === to) continue; // would rewrite and put again every chat of the space
    hist?.moveSpace(from, to);
    const moved = await chats.moveSpace(from, to);
    for (const [win, space] of windowSpaces) if (space === from) windowSpaces.set(win, to);
    // Every window's list reads again.
    if (moved.length) rpc.notify("chat.synced", { chatId: moved[0] });
  }
}
/** Page titles the agent saw (list_tabs), for its read_tab lines. */
const tabTitles = new Map<string, string>();
const rememberTabs = (l: readonly TabInfo[]) => {
  for (const t of l) tabTitles.set(t.id, t.title);
  if (tabTitles.size > 500) for (const k of [...tabTitles.keys()].slice(0, tabTitles.size - 500)) tabTitles.delete(k);
};
/** An engine start in flight: aborted, with its review card, when its discussion pauses or fails meanwhile. */
type ChatOpen = { abort: AbortController; review?: { id: number; resolve: (c: "keep" | "revert") => void; reject: (e: Error) => void } };
const chatOpens = new Map<string, ChatOpen>();
const chatPrep = new Map<string, NonNullable<ChatView["preparing"]>>();
/** The last view each discussion pushed, to push it again with its preparing state. */
const chatViews = new Map<string, { win: string; view: ChatView }>();
let chatReviews = 0;
/** Accounts seen signed in by their status command: the next opens skip the check (a later sign-out shows at its turn). */
const signedIn = new Set<"claude" | "codex">();
const chatStore = new ChatStore(join(dataDir, "chats"));
void chatStore
  .sweep(Date.now())
  .then((ids) => void chatsSync?.swept(ids))
  .catch((e) => console.error("[ressac] old discussions not removed:", e));
/** Deleted discussions' histories inside the engines (not `.json`: the store reads every `.json` there as a discussion). */
const engineHistory = createEngineHistory({ file: join(dataDir, "chats", "engine-history.pending"), workshop });

/** The view with what the host adds: the start's progress, the drafts waiting, the window's prefix. */
const decorated = (win: string, view: ChatView): ChatView => {
  const id = view.summary.id;
  const preparing = chatPrep.get(id);
  const waiting = chatSend.waiting(id);
  const prefix = chats.active(win)?.summary.id === id ? chatSend.prefixOf(win) : null;
  const remote = view.summary.engine === "own" ? (ownOpens.get(id)?.remote ?? remoteOf(ownSetting)) : null;
  const model = shownModel(view.summary.engine, id);
  return { ...view, ...(preparing ? { preparing } : {}), ...(waiting ? { waiting } : {}), ...(prefix ? { prefix } : {}), ...(terminalWindows.has(win) ? { advanced: true as const } : {}), ...(remote ? { remote } : {}), ...(model ? { model } : {}) };
};
const ownModelOf = (e: OwnEngine): string => (e.kind === "ollama" ? e.ollamaModel : e.apiModel);
/** The picker's choice: the own model the next message goes to, or the discussion's on a subscription (named from the engine's list once read). */
function shownModel(engine: "claude" | "codex" | "own", id: string): { value: string; name: string } | null {
  if (engine === "own") {
    const v = ownOpens.get(id)?.model ?? ownModelOf(ownSetting);
    return { value: v, name: v };
  }
  if (!onSubscription(engine)) return null;
  const v = chats.modelOf(id) ?? "";
  return { value: v, name: v && (engineModels.get(engine)?.find((m) => m.value === v)?.name ?? v) };
}
/** Claude's and Codex's own model lists, read once per app run from a live discussion. */
const engineModels = new Map<"claude" | "codex", EngineModel[]>();
type ModelList = { ok: true; models: ChatModel[] } | { ok: false; error: string };
/** What the chat's picker offers: the engine's own list (its default first, value ""), or the own model's server's. */
async function chatModelList(chat: { id: string; engine: "claude" | "codex" | "own" }): Promise<ModelList> {
  if (chat.engine === "own") {
    const e = ownSetting;
    if (e.kind === "ollama") {
      const r = await listOllamaModels(e.ollamaUrl);
      return r.ok ? { ok: true, models: r.models.map((m) => ({ value: m.name, name: m.name, ...(m.cloud ? { cloud: m.cloud } : {}) })) } : r;
    }
    const r = await listOwnModels(e, { key: await readOwn() });
    return r.ok ? { ok: true, models: r.models.filter((m) => modelField.safeParse(m).success).map((m) => ({ value: m, name: m })) } : { ok: false, error: r.error };
  }
  if (!onSubscription(chat.engine)) return { ok: false, error: hostSay("chat-models-settings") };
  let list = engineModels.get(chat.engine);
  if (!list) {
    const asked = chats.models(chat.id);
    if (!asked) return { ok: false, error: hostSay("chat-models-starting") };
    try {
      list = await asked;
    } catch {
      return { ok: false, error: hostSay("chat-models-failed") };
    }
    engineModels.set(chat.engine, list);
  }
  const d = list.find((m) => m.default);
  const description = d?.value === "" ? d.description : d?.name;
  // Only names a command line can take as one value (they go as --model=… or -c model=…).
  const listed = list.filter((m) => m.value !== "" && modelField.safeParse(m.value).success).map(({ value, name, description: about }) => ({ value, name, ...(about ? { description: about } : {}) }));
  return { ok: true, models: [{ value: "", name: "", ...(description ? { description } : {}) }, ...listed] };
}
/** The own model picked in the chat: the setting changes, this discussion goes on with it from its next message, the other open ones pause. */
async function switchOwnModel(chatId: string, model: string) {
  const next: OwnEngine = { ...ownSetting, [ownSetting.kind === "ollama" ? "ollamaModel" : "apiModel"]: model };
  let remote: string | null;
  try {
    remote = await checkOwn(next);
  } catch (err) {
    return { ok: false as const, error: (err as Error).message };
  }
  ownSetting = next;
  const mark = ownOpens.get(chatId);
  // Until the next message the running turn may still use the old model: the mark names whichever is off this Mac.
  if (mark) Object.assign(mark, { remote: remote ?? mark.remote, model, next, nextRemote: remote });
  for (const id of [...ownOpens.keys()]) if (id !== chatId) void chats.pause(id).catch((err) => console.error("[chat] own pause:", (err as Error).name));
  repushChat(chatId);
  return { ok: true as const, own: next };
}
/** The own model's host when it is off this Mac (the chip's « en ligne », the composer's line); else null. An Ollama cloud model is known once checked (open or Réglages). */
const remoteOf = (e: OwnEngine): string | null => (e.kind === "api" ? remoteHost(e.apiUrl) : checkedCloud?.setting === JSON.stringify(e) ? checkedCloud.host : null);
/** The last check's Ollama cloud host, for the setting it checked: a paused discussion's chip shows it before the next open. */
// shortcut: in memory only, a restart forgets it until the next check.
let checkedCloud: { setting: string; host: string | null } | null = null;
const checkOwn = async (e: OwnEngine): Promise<string | null> => {
  const host = await checkOwnModel(e, { key: e.kind === "api" ? await readOwn() : null });
  if (e.kind === "ollama") checkedCloud = { setting: JSON.stringify(e), host };
  return host;
};
/** Own discussions opening or open: the host and model their messages go to; `next`, a model picked in the chat, used from the next message. */
const ownOpens = new Map<string, OwnMark>();
/** `next`/`nextRemote`: a model picked in the chat and its host, taken at the next message (switchOwnModel). */
type OwnMark = { remote: string | null; model: string; next?: OwnEngine; nextRemote?: string | null };
const pushChat = (win: string, view: ChatView) => {
  chatViews.set(view.summary.id, { win, view });
  rpc.notify("chat.view", { window: win, view: decorated(win, view) });
};
const repushChat = (id: string) => {
  const v = chatViews.get(id);
  if (v) pushChat(v.win, v.view);
};
const abortChatOpen = (id: string) => {
  const o = chatOpens.get(id);
  o?.abort.abort();
  o?.review?.reject(new Error("closed"));
};

/** The account's status command in the workshop (Réglages' check); unreadable counts as signed in: the engine's own error shows then. */
async function accountSignedIn(agent: "claude" | "codex"): Promise<boolean> {
  const e = engineOf(agent);
  if (e.kind !== (agent === "claude" ? "subscription" : "chatgpt") || signedIn.has(agent)) return true;
  const a = AGENT_ACCOUNTS.find((x) => x.id === agent)!;
  try {
    const s = a.parse(await workshop.exec(a.status));
    if (s.loggedIn) signedIn.add(agent);
    return s.loggedIn;
  } catch {
    return true;
  }
}

const LIVE_STATES = new Set(["starting", "ready", "running", "waiting", "error"]);
/**
 * An account seen signed out (Réglages' « Se déconnecter », /logout in a terminal) puts its live discussions on the login
 * card at once, not at their next message; seen signed in, its discussions on the card go back to the discussion.
 */
function accountsSeen(accounts: readonly AgentAccount[]): void {
  for (const a of accounts) {
    if (a.id !== "claude" && a.id !== "codex") continue;
    if (a.state === "logged-out") signedIn.delete(a.id);
    // On Ollama or an API the account does not matter: those discussions stay.
    const out = a.state === "logged-out" && onSubscription(a.id);
    if (!out && a.state !== "logged-in") continue;
    for (const { view } of chatViews.values())
      if (view.summary.engine === a.id && (out ? LIVE_STATES.has(view.summary.state) : view.summary.state === "signed-out")) void chats.retry(view.summary.id);
  }
}

/** Chats' open: the kernel's pipe session, then the engine on it. Any failure once the session exists stops it (its slot blocks a lift). */
async function openChat(o: OpenOptions) {
  if (o.windowId === null) throw new Error(CHAT_WINDOW_CLOSED);
  const win = o.windowId;
  const slot: ChatOpen = { abort: new AbortController() };
  const signal = slot.abort.signal;
  chatOpens.set(o.chatId, slot);
  const onBuildProgress = (p: BuildProgress) => {
    if (slot.review) return;
    chatPrep.set(o.chatId, { state: "preparing", ...p });
    repushChat(o.chatId);
  };
  const review = (files: InstructionChange[]) =>
    new Promise<"keep" | "revert">((resolve, reject) => {
      if (signal.aborted) return reject(new Error("closed"));
      const id = ++chatReviews;
      slot.review = { id, resolve, reject };
      chatPrep.set(o.chatId, { state: "review", id, files });
      repushChat(o.chatId);
    });
  try {
    if (o.engine === "own") return await openOwnChat(o, win, signal);
    if (o.profile !== "claude" && o.profile !== "codex") throw new Error(CHAT_CUSTOM_PROFILE);
    const n = await readyToStart(o.profile, onBuildProgress);
    if (signal.aborted) throw new Error("closed");
    // Before the kernel session when the workshop runs: a signed-out retry resets no window's grants. A cold workshop
    // starts with the session (the kernel's own start order), and is checked right after it.
    const checked = (await workshop.state().catch(() => null)) === "started";
    if (checked && !(await accountSignedIn(o.engine))) throw new SignedOutError();
    const { extra, token } = await engineRelay(o.profile);
    let launch: LaunchSpec;
    try {
      launch = await n.openAgentSession({
        transport: "pipe",
        window: o.windowId,
        profile: o.profile,
        mode: o.mode,
        resume: o.resumeId !== undefined,
        // Claude by uuid: the covered set and the terminal's resume keep working by id. Codex resumes by thread id in the adapter.
        ...(o.profile === "claude" ? { conversation: o.resumeId ?? o.sessionId } : o.engine === "codex" && o.resumeId ? { conversation: o.resumeId } : {}),
        extra,
        onBuildProgress,
        review,
      });
    } catch (err) {
      if (token) relay.closeSession(token);
      throw err;
    }
    // The workshop runs now: the engine histories erased while it was stopped go.
    void engineHistory.replay();
    try {
      if (signal.aborted) throw new Error("closed");
      if (!checked && !(await accountSignedIn(o.engine))) throw new SignedOutError();
      // The discussion's model on the subscription, unless the engine's list (once read) no longer has it: its default then.
      const listed = engineModels.get(o.engine);
      const usable = usableModel(o.engine, o.model);
      const model = usable && (!listed || listed.some((m) => m.value === usable)) ? usable : undefined;
      // Dropped on the subscription: the record and the chip follow what runs.
      if (o.model && !model && onSubscription(o.engine)) await chats.setModel(o.chatId, "");
      const conversation = await (o.engine === "claude" ? claudeChat : codexChat)
        .open({
          ...(o.resumeId ? { resumeId: o.resumeId } : {}),
          ...(o.sessionId ? { sessionId: o.sessionId } : {}),
          ...(model ? { model } : {}),
          launch,
          signal,
          tabTitle: (id) => (typeof id === "string" ? tabTitles.get(id) : undefined),
        })
        // Only the engine's own resume failing lets Chats open fresh; an abort stays an abort.
        .catch((err) => {
          throw o.resumeId && !signal.aborted ? new ResumeError(err) : err;
        });
      if (token) conversation.onEnd(() => relay.closeSession(token));
      // A new Codex thread under masking: its later resumes are covered too.
      if (o.engine === "codex" && !o.resumeId) await launch.covers(conversation.engineSessionId);
      // Read once per app run: the chip names the model, the picker opens at once.
      if (onSubscription(o.engine) && !engineModels.has(o.engine))
        conversation.models?.().then(
          (l) => (engineModels.set(o.engine as "claude" | "codex", l), repushChat(o.chatId)),
          () => {},
        );
      return { conversation, launch };
    } catch (err) {
      await launch.stop();
      if (token) relay.closeSession(token);
      throw err;
    }
  } finally {
    // A newer open (select, retry) owns the slot and its « preparing » state then: left as they are.
    if (chatOpens.get(o.chatId) === slot) {
      chatOpens.delete(o.chatId);
      chatPrep.delete(o.chatId);
      repushChat(o.chatId);
    }
  }
}

/**
 * « Votre modèle »: a host session (no container, no CLI) and the loop in this process. The model is checked at every open
 * (the setting or the server may have changed since Réglages); any failure once the session exists stops it. It runs in
 * Navigateur mode whatever the discussion's mode: the host session has no Atelier tools.
 */
async function openOwnChat(o: OpenOptions, win: string, signal: AbortSignal) {
  const e = ownSetting; // one snapshot: the check, the client and the view's host use the same address and model
  const mark: OwnMark = { remote: remoteOf(e), model: ownModelOf(e) };
  ownOpens.set(o.chatId, mark);
  const forget = () => {
    if (ownOpens.get(o.chatId) === mark) ownOpens.delete(o.chatId);
  };
  let launch: HostLaunch;
  /** fill_field for the model the next turn uses: only one off this Mac and the local network, from the host's own check of it (never the model's word). */
  let fill = false;
  try {
    const n = await kernelReady();
    // The model may have become a cloud one since Réglages: the view names where its messages go.
    const checked = await checkOwn(e);
    // A switch made meanwhile (switchOwnModel) owns the mark: this answer is the old model's.
    if (!mark.next) mark.remote = checked;
    if (signal.aborted) throw new Error("closed");
    fill = checked !== null && !onLan(checked);
    const raw = await n.openHostSession({ window: win, resume: (o.transcript?.length ?? 0) > 0, agent: hostSay("own-agent-name"), fill });
    // Closed or ended: the view names the current setting again (the next open uses it).
    launch = { ...raw, ended: () => (raw.ended(), forget()), stop: () => (forget(), raw.stop()) };
  } catch (err) {
    forget();
    throw err;
  }
  try {
    if (signal.aborted) throw new Error("closed");
    const client = (x: OwnEngine) => (x.kind === "ollama" ? ollamaClient(x) : openAiClient(x, { key: readOwn }));
    let current = client(e);
    const conversation = await ownChat.open({
      launch,
      signal,
      tabTitle: (id) => (typeof id === "string" ? tabTitles.get(id) : undefined),
      model: { step: (messages, schema, s) => current.step(messages, schema, s) },
      locale: hostLocale() === "en" ? "en" : "fr",
      ...(o.transcript ? { transcript: o.transcript } : {}),
      texts: { badFormat: hostSay("own-bad-format"), steps: hostSay("own-steps", { count: STEP_MAX }), timeout: hostSay("own-timeout") },
      fills: () => fill,
    });
    // A model picked in the chat (switchOwnModel): from the next message, the same conversation and history.
    const prompt = conversation.prompt;
    conversation.prompt = (text) => {
      if (mark.next) {
        [current, mark.next, mark.remote] = [client(mark.next), undefined, mark.nextRemote ?? null];
        mark.nextRemote = undefined;
        // Before the turn starts: a model on this Mac loses fill_field from its first step.
        fill = mark.remote !== null && !onLan(mark.remote);
        launch.setFill(fill);
      }
      prompt(text);
    };
    return { conversation, launch };
  } catch (err) {
    await launch.stop();
    throw err;
  }
}

const chats = new Chats({
  store: chatStore,
  open: openChat,
  mode: () => agentMode,
  forget: (h) => engineHistory.forget(h),
  saved: (rec, turnEnded) => chatsSync?.saved(rec, turnEnded),
  removed: (chatId) => void chatsSync?.removed(chatId),
  notify: (win, view) => {
    // Pushed before the flush: a prompt it sends pushes a newer view, which must arrive last.
    pushChat(win, view);
    const s = view.summary.state;
    if (s === "paused" || s === "error" || s === "signed-out") abortChatOpen(view.summary.id);
    chatSend.flush(view.summary.id);
  },
  stream: (win, chatId, streaming) => {
    // The last view keeps the text so far: a repush (the start's progress) carries it.
    const v = chatViews.get(chatId);
    if (v) v.view = { ...v.view, streaming };
    rpc.notify("chat.stream", { window: win, chatId, streaming });
  },
});

/** A discussion leaves every window: its drafts, its start in flight (`drop` waits for it), its views; null from `drop`: it was unknown. */
async function dropChat<T>(id: string, drop: () => Promise<T>): Promise<T> {
  chatSend.drop(id);
  abortChatOpen(id);
  const r = await drop();
  chatViews.delete(id);
  chatPrep.delete(id);
  // Every window (window null): one showing it moves on, the lists and the sidebar's « Agent » groups drop it.
  if (r !== null) rpc.notify("chat.removed", { window: null, chatId: id });
  return r;
}
chatsSync = createChatsSync({
  sync,
  store: chatStore,
  chats: {
    install: (rec) => chats.install(rec),
    dropRemote: (chatId) => dropChat(chatId, () => chats.dropRemote(chatId)),
  },
  deviceName: async (id) => (await sync.devices()).find((d) => d.id === id)?.name ?? null,
  // Every window's list reads again, once per pull: conversations came or changed from another device.
  installed: (ids) => rpc.notify("chat.synced", { chatId: ids[0] }),
  hiddenFile: join(dataDir, "chats", "sync-hidden.ids"),
  deletesFile: join(dataDir, "chats", "sync-deletes.ids"),
});

const chatSend = createChatSend({
  chats,
  masker: () => kernel?.masker ?? null,
  outflow: () => kernel?.outflow ?? null,
  interacted: () => kernel?.policy.userSpoke(),
  create: (win) => createChat(win, {}),
  // The kernel's own list (`bridge` is set up below, before any send).
  tabs: () => bridge.listTabs(),
  point: (session, tab) => kernel?.policy.pointTab(session, tab),
  cuts: (id) => kernel?.policy.readCuts(id) ?? 0,
  say: (id) => hostSay(id),
});

/**
 * A new discussion's engine when none is asked: the window's agent, unless it was never set up (on its subscription with
 * its CLI never downloaded) while another is: Claude Code, Codex, then « Votre modèle ».
 */
async function defaultChatProfile(win: string): Promise<string> {
  const profile = sessions.profileOf(win);
  const ready = async (a: "claude" | "codex") => !onSubscription(a) || (await cli.downloaded(a));
  if ((profile !== "claude" && profile !== "codex") || (await ready(profile))) return profile;
  const other = profile === "claude" ? "codex" : "claude";
  if (await ready(other)) return other;
  return ownModelOf(ownSetting) ? "own" : profile;
}

async function createChat(win: string, c: { profile?: unknown; mode?: unknown; space?: unknown }): Promise<ChatView> {
  const profile = typeof c.profile === "string" ? c.profile : await defaultChatProfile(win);
  if (profile !== "claude" && profile !== "codex" && profile !== "own") throw new Error(CHAT_CUSTOM_PROFILE);
  if (profile === "own" && c.mode === "workshop") throw new Error(hostSay("own-workshop-off"));
  const mode = profile === "own" ? "browser" : c.mode === "workshop" || c.mode === "browser" ? c.mode : agentMode;
  if (typeof c.space === "string") windowSpaces.set(win, c.space);
  const model = profile !== "own" && onSubscription(profile) ? chatModels[profile] : "";
  return chats.create(win, { profile, mode, engine: profile, spaceId: windowSpaces.get(win) ?? "", ...(model ? { model } : {}) });
}

/**
 * Ressac's own text for the window's agent (a site app's or an app's prefix, design remarks): the terminal's prefill, or in
 * chat view a message to the active discussion (`submit`) or the prefix of the window's next one, shown in its composer.
 */
function prefillAgent(win: string, text: string, written?: () => void, submit = false): void {
  if (viewOf(win) === "terminal") return sessions.prefill(win, text, written, submit);
  void chatSend
    .prefill(win, text, { submit, ...(written ? { written } : {}) })
    .then(() => {
      const id = activeChat(win)?.id;
      if (id) repushChat(id);
    })
    .catch((e) => console.error("[ressac] text for the discussion not sent:", e));
}

const activeChat = (win: unknown) => (typeof win === "string" ? (chats.active(win)?.summary ?? null) : null);
/**
 * In chat view, the window's active discussion's session (null: none live): several discussions share a window, so its
 * latest session may be another one's. undefined in terminal view: the window's own session applies.
 */
const chatSessionOf = (win: unknown): string | null | undefined =>
  typeof win === "string" && viewOf(win) === "chat" ? chats.sessionIdOf(activeChat(win)?.id ?? "") : undefined;

// The CLI's own sign-in for the chat's login card; a first session's sweep waits for it (launchKernel's aroundSweep).
const logins = createLoginTerminals({
  open: async (program, size) => (await liveKernel()).openLoginSession({ ...size, program }),
  data: (win, d) => rpc.notify("agent.data", { window: win, data: d }),
  ended: (win, code) => {
    rpc.notify("agent.state", { window: win, state: { state: "done", code } });
    // Signed in (or not): the window's signed-out discussions check again.
    for (const { win: w, view } of chatViews.values()) if (w === win && view.summary.state === "signed-out") void chats.retry(view.summary.id);
  },
});

/** macOS runs short of memory: the local models unload, idle agent sessions sleep, the machine stops unless in use. */
function relieveMemory(): void {
  void ai.stopServers().catch(() => {});
  void Promise.all([sessions.sleepIdle(Number(process.env.RESSAC_TEST_AGENT_SLEEP_MS) || 2 * 60_000), chats.pauseIdle()])
    .catch((e) => console.error("[ressac] the agent sessions did not sleep:", e))
    .then(() => machine.relieve())
    .catch((e) => console.error("[ressac] the machine did not stop:", e));
}

const rpc = createRpc({
  send: (line) => void writeStdout(line + "\n"),
  // Tier-3 handlers refused while the lab is off (labRpc).
  handlers: gateLab({
    // Sets the default profile and AI's state; with AI on the kernel starts once (its sessions stay).
    start: (p: StartParams) => {
      defaultProfile = p.agentProfile;
      refreshProfileAgents();
      if (typeof p.locale === "string") setHostLocale(p.locale);
      aiOn = p.aiEnabled === true;
      labWanted = p.lab === true;
      // Forced: a first start brings every part to the lab; a later one that turns it off stops the apps too.
      void relab(true)?.catch((e) => console.error("[ressac] lab at start failed:", e));
      return serialAi(async () => {
        await applyAi();
        return aiOn ? start() : null;
      });
    },
    // Live switch (Réglages). Docker and OrbStack are left running when off: they may serve the user's own work.
    "ai.enabled": (p: { on?: unknown }) => {
      aiOn = p?.on === true;
      void relab()?.catch((e) => console.error("[ressac] lab with AI failed:", e));
      return serialAi(applyAi).catch((e) => console.error(`[ressac] AI ${aiOn ? "on" : "off"} failed:`, e));
    },
    "lab.enabled": (p: { on?: unknown }) => {
      labWanted = p?.on === true;
      return relab();
    },
    // Once, for a session saved before tiers: does the user already use the lab? The chrome sends its saved mode (no
    // `agent.mode` has come yet).
    "lab.decide": async (p: { agentMode?: unknown }) => ({ on: await labInUse(paths, p?.agentMode === "workshop" ? "workshop" : "browser", isTier3Widget) }),
    // macOS runs short of memory (Firefox's memory-pressure): the local models unload, idle agent sessions sleep, the
    // machine stops unless in use.
    "memory.pressure": () => relieveMemory(),
    // Only new windows take the new default: open agents stay.
    changeProfile: (p: { agentProfile: string }) => {
      defaultProfile = p.agentProfile;
      refreshProfileAgents();
    },
    "agent.start": (p: { window: string; size: TerminalSize }) => sessions.start(p.window, p.size),
    "agent.relaunch": (p: { window: string }) => sessions.relaunch(p.window),
    "agent.review": (p: { window: string; id: unknown; choice: unknown }) => {
      if (typeof p.id === "number" && (p.choice === "keep" || p.choice === "revert")) sessions.answerReview(p.window, p.id, p.choice);
    },
    "agent.switch": async (p: { window: string; profile: unknown }) => {
      if (typeof p.profile === "string" && /^[\w-]{1,64}$/.test(p.profile)) await sessions.switchProfile(p.window, p.profile);
    },
    "agent.current": (p: { window: string }) => sessions.profileOf(p.window),
    // The welcome's « Télécharger en arrière-plan »: the profile's CLI downloads while the user goes on (a custom one's by its command).
    "cli.prepare": aiOnly((p: { agent?: unknown }) => {
      if (typeof p?.agent !== "string") return;
      void cliOfProfile(p.agent)
        .then((a) => a && cli.ensure(a))
        .catch((e) => console.error("[ressac] the agent CLI did not download:", e));
    }),
    "agent.mode": (p: { mode: unknown }) => {
      wantedMode = p?.mode === "workshop" ? "workshop" : "browser";
      return applyMode();
    },
    "agent.codexEngine": (p: { engine: unknown }) => {
      const r = CodexEngineSchema.safeParse(p?.engine);
      if (r.success) engine = r.data;
      sessions.engineChanged("codex");
    },
    "settings.locale": (p: { locale: unknown }) => {
      if (typeof p?.locale !== "string" || p.locale === hostLocale()) return;
      setHostLocale(p.locale);
      relocalized++;
      // `ready` also covers a kernel being created or restarted: the change is applied once it is up.
      void ready.then((n) => n?.relocalize()).catch((e) => console.error("[ressac] relocalize failed:", e));
    },
    "settings.agentDomains": (p: { domains: unknown }) => {
      agentDomains = Array.isArray(p?.domains) ? cleanAgentDomains(p.domains) : [];
      // New connections follow the list; a running session is not killed. A stopped container has no rules to refresh.
      // AI off: Docker is never touched; turning AI on starts the workshop, which applies the list then.
      if (!aiOn) return;
      // Not applied: the running sessions start again, so each one applies the list or shows why it cannot.
      void workshop
        .state()
        .then((s) => (s === "started" ? workshop.secureNetwork() : undefined))
        .catch((e) => {
          console.error("[ressac] agent domains not applied:", e);
          return sessions.relaunchActive();
        });
    },
    "settings.saveMemory": (p: { on?: unknown }) => {
      saveMemory = p?.on === true;
    },
    "settings.writer": (p: { writer: unknown; model?: unknown }) => {
      const r = WriterChoiceSchema.nullable().safeParse(p?.writer);
      writerSetting = r.success ? r.data : null;
      const m = modelField.safeParse(p?.model);
      writerModel = m.success ? m.data : "";
    },
    "settings.machineIdle": (p: { minutes: unknown }) => {
      const r = MachineIdleSchema.safeParse(p?.minutes);
      if (r.success) machineIdleMinutes = r.data;
    },
    "agent.claudeEngine": (p: { engine: unknown }) => {
      const r = ClaudeEngineSchema.safeParse(p?.engine);
      if (r.success) claudeEngine = r.data;
      sessions.engineChanged("claude");
    },
    // Asked by Réglages before saving, and told the saved one at start: an address refused here is never used.
    "agent.ownEngine": (p: { engine: unknown }) => {
      const r = OwnEngineSchema.safeParse(p?.engine);
      if (!r.success) return INVALID_ARGUMENT();
      const { kind, ollamaUrl, apiUrl } = r.data;
      if (kind === "ollama" && ollamaUrl && !isOnMac(ollamaUrl)) return { ok: false as const, error: hostSay("own-url-refused") };
      // Credentials in the address would sit in the settings and show in Réglages: the key has its own field.
      if (kind === "api" && apiUrl && (apiUrlProblem(apiUrl) || new URL(apiUrl).username || new URL(apiUrl).password)) return { ok: false as const, error: hostSay("host-engine-url-invalid") };
      const changed = JSON.stringify(r.data) !== JSON.stringify(ownSetting);
      ownSetting = r.data;
      // An open discussion keeps the client it opened with: it pauses, so its next message goes where Réglages now says.
      if (changed) for (const id of [...ownOpens.keys()]) void chats.pause(id).catch((err) => console.error("[chat] own pause:", (err as Error).name));
      return { ok: true as const };
    },
    "settings.chatModels": (p: { models?: { claude?: unknown; codex?: unknown } }) => {
      const pick = (v: unknown) => (typeof v === "string" && modelField.safeParse(v).success ? v : "");
      chatModels = { claude: pick(p?.models?.claude), codex: pick(p?.models?.codex) };
    },
    "settings.ownCheck": aiOnly(async (_p: unknown) => {
      const e = ownSetting;
      try {
        await checkOwn(e);
        return { ok: true as const, model: e.kind === "api" ? e.apiModel : e.ollamaModel };
      } catch (err) {
        return { ok: false as const, error: (err as Error).message };
      }
    }),
    "agent.profiles": async () => {
      // After the kernel's start (removeOutdated, initSpace): .ressac/profiles is read once no older container can move .ressac.
      await aiSwitch;
      await ready;
      try {
        const { profiles } = await loadProfiles(paths);
        refreshProfileAgents();
        return profiles.map((x) => ({ id: x.id, name: x.name }));
      } catch {
        return [];
      }
    },
    "access.state": accessState,
    // Home page: the widgets of workspace/home/widgets, their data and state,
    // with the free placement (version 3).
    "home.read": async (p: { space?: unknown }) => {
      // AI off: no kernel; the home is read from the disk, made first if needed (the tile and Météo).
      const browser = !aiOn;
      if (browser) {
        try {
          await ensureBrowserHome(paths, { locale: hostLocale(), meteoRemoved: existsSync(meteoRemovedFile) });
        } catch (e) {
          console.error("[ressac] home without AI not made:", e);
        }
      } else if (!(await ready)) return { widgets: [] };
      try {
        const view = await homeView(p?.space);
        const state = view.state;
        const mtimes: Record<string, number> = {};
        await Promise.all(
          state.widgets.map(async (w) => {
            if ("error" in w || !w.hasDisplay) return;
            try {
              mtimes[w.id] = Math.round((await stat(join(w.folder, "display.html"))).mtimeMs);
            } catch {
              // display.html deleted in the meantime: the next read will tell
            }
          }),
        );
        // AI off: no « nouveau style » card (only the agent could redo a display).
        const [placements, oldStyle, dismissed, invites] = await Promise.all([readFreeLayout(paths), browser ? undefined : oldStyleIds(state), migrationDismissed(dataDir), invitesDismissed(dataDir)]);
        const shown = toShownWidgets({ state: state, placements, mtimes, now: homeNow(), connections: view.connections, sources: view.sources, oldStyle, locale: hostLocale() });
        // The tile carries its hidden invitation rows: « Votre journée » reads them from its own widget.
        if (invites.length) shown.widgets = shown.widgets.map((w) => (w.id === JOURNEE_ID ? { ...w, invitesDismissed: invites } : w));
        return { ...shown, ...(dismissed ? { migrationDismissed: true } : {}), ...("aiNeeded" in view ? { aiNeeded: view.aiNeeded } : {}) };
      } catch (e) {
        console.error("[ressac] home page unreadable:", e);
        return { widgets: [] };
      }
    },
    "home.place": async (p: { placements?: unknown; space?: unknown }) => {
      try {
        // A placement needs no kernel: the space's folders are enough.
        // A hidden widget has no place: a layout that places one is refused, judged on what home.read showed.
        const view = await homeView(p?.space);
        const home = view.state;
        const hidden = hiddenIds(home, homeNow());
        const ids = home.widgets.map((w) => w.id).filter((id) => !hidden.has(id));
        await placeWidgets(paths, validatePlacements(p?.placements, ids), "aiNeeded" in view ? new Set(home.widgets.map((w) => w.id)) : undefined);
      } catch (e) {
        console.error("[ressac] layout not written:", e);
        // The UI already showed the gesture's preview: it re-reads the old layout instead of leaving it on screen.
        rpc.notify("home.change");
      }
    },
    "home.remove": (p: { id?: unknown }) => {
      const id = typeof p?.id === "string" ? p.id : "";
      // A removed Météo stays removed in Navigateur mode: remembered before it goes, so no home read brings it back between.
      const remembered = id === "meteo-ressac" ? mkdir(connectionsFolder, { recursive: true }).then(() => writeFile(meteoRemovedFile, "")) : Promise.resolve();
      // The grant and the data read with the account leave with the widget (through the kernel, which also writes the grants).
      void remembered
        .then(() => removeWidget(paths, id, denyWidget))
        // Flux's feeds live outside its folder: kept, a new first feed would bring all the old ones back.
        .then(() => (id === "flux" ? homeSourcesNow().forgetFeeds() : undefined))
        .then(
          () => rpc.notify("home.change"),
          (e) => console.error(`[ressac] widget ${id} not removed:`, e),
        );
    },
    // The tile's own state and the widgets' « Montrer les données à l'agent »: outside the space, no kernel needed.
    "home.journee.period": (p: { id?: unknown; period?: unknown }) => homeChange("period", setJourneePeriod(paths, widgetsFolder, p?.id, p?.period, homeNow())),
    "home.journee.pin": (p: { id?: unknown; source?: unknown }) => homeChange("pin", pinJournee(paths, widgetsFolder, p?.id, p?.source)),
    "home.journee.add": () => homeChange("add", addJournee(paths)),
    // Agenda and Mails (Réglages › Connexions); adding, listing and removing a calendar is the UI's, straight to the chrome.
    // Réglages counts a calendar's events here (ical.js is not in the UI bundle); its text is neither kept nor logged.
    "connections.count": (p: { ics?: unknown }) => countEvents(p?.ics, homeNow()),
    "connections.refresh": (p: { profile?: unknown }) => harvester().refresh(typeof p?.profile === "string" ? p.profile : undefined),
    "connections.state": () => harvester().state(),
    "connections.detectGmail": (p: { profile?: unknown }) => {
      if (typeof p?.profile !== "string") throw new Error(hostSay("host-invalid-params"));
      return harvester().detectGmail(p.profile);
    },
    "connections.forgetGmail": (p: { profile?: unknown }) => {
      if (typeof p?.profile !== "string") throw new Error(hostSay("host-invalid-params"));
      return harvester().forgetGmail(p.profile);
    },
    "connections.detectOutlook": (p: { profile?: unknown }) => {
      if (typeof p?.profile !== "string") throw new Error(hostSay("host-invalid-params"));
      return harvester().detectOutlook(p.profile);
    },
    "connections.forgetOutlook": (p: { profile?: unknown; kind?: unknown }) => {
      if (typeof p?.profile !== "string" || (p.kind !== "perso" && p.kind !== "pro")) throw new Error(hostSay("host-invalid-params"));
      return harvester().forgetOutlook(p.profile, p.kind);
    },
    "connections.showOnHome": (p: { kind?: unknown }) => addBuiltin(p?.kind),
    // « Ajouter la météo / Agenda / Mails » from the home's menu.
    "home.builtin.add": (p: { id?: unknown }) => addBuiltin(p?.id),
    // Météo and Flux's settings: no kernel, no AI.
    "home.meteo.search": (p: { query?: unknown }) => homeSourcesNow().searchCity(p?.query),
    "home.meteo.place": (p: { place?: unknown }) => homeChange("meteo", homeSourcesNow().setPlace(p?.place)),
    "home.flux.add": async (p: { address?: unknown }) => {
      const r = await homeSourcesNow().addFeed(p?.address);
      if (!r.ok) return r;
      // The first feed brings the widget, hidden under the tile by the default rule.
      homeChange("flux", copyBuiltinWidget(paths, "flux", hostLocale()));
      return r;
    },
    // « Ajouter un flux »'s known sources; an e2e gives its own (local fake feeds, never the real web).
    "home.flux.catalogue": () => (process.env.RESSAC_TEST_FEED_CATALOGUE ? JSON.parse(process.env.RESSAC_TEST_FEED_CATALOGUE) : FEED_CATALOGUE),
    "home.flux.remove": (p: { url?: unknown }) => homeChange("flux", homeSourcesNow().removeFeed(p?.url)),
    // The « nouveau style » card: the request names the widgets still without the kit at the click; AI off, the UI only opens the panel.
    "home.migrate": async (p: { window?: unknown }) => {
      if (typeof p?.window !== "string") return;
      const ids = [...(await oldStyleIds(await readHome(paths, widgetsFolder, hostLocale(), false)))].sort();
      // The chat sends it at once: its composer cannot send a waiting prefix alone. The terminal types it; Entrée sends it.
      if (ids.length) prefillAgent(p.window, migrationPrompt(ids, hostLocale()), undefined, viewOf(p.window) === "chat");
    },
    "home.migration.dismiss": () => homeChange("migration", dismissMigration(dataDir)),
    "home.invite.dismiss": (p: { kind?: unknown } | undefined) => homeChange("invitation", dismissInvite(dataDir, p?.kind)),
    "home.widget.showData": (p: { id?: unknown; on?: unknown }) => homeChange("showData", setShowData(paths, widgetsFolder, p?.id, p?.on)),
    "home.widget.onHome": (p: { id?: unknown; on?: unknown }) => homeChange("onHome", setOnHome(paths, widgetsFolder, p?.id, p?.on)),
    "home.grant": async (p: { id: string; profile: string; account: string[]; public: string[] }) => {
      const n = await ready;
      if (!n) return { ok: false as const, error: AGENT_STOPPED_MESSAGE() };
      try {
        // The kernel refuses if the declaration is no longer the one the card showed.
        await n.grant(p);
        return { ok: true as const };
      } catch (e) {
        console.error(`[ressac] grant of widget ${p?.id}:`, e);
        // The UI re-reads the page: the new request is displayed.
        rpc.notify("home.change");
        return { ok: false as const, error: (e as Error).message };
      }
    },
    "home.approveReads": async (p: unknown) => {
      const r = ReadsApprovalSchema.safeParse(p);
      if (!r.success) return { ok: false as const, error: hostSay("host-invalid-grant-request") };
      const n = await ready;
      if (!n) return { ok: false as const, error: AGENT_STOPPED_MESSAGE() };
      try {
        // The kernel refuses if the declaration is no longer the one the banner showed.
        await n.approveReads(r.data);
        return { ok: true as const };
      } catch (e) {
        rpc.notify("home.change");
        return { ok: false as const, error: (e as Error).message };
      }
    },
    "home.denyGrant": async (p: { id?: unknown }) => {
      const n = await ready;
      if (!n || typeof p?.id !== "string") return;
      await n.denyGrant(p.id).catch((e) => console.error(`[ressac] grant removal of widget ${p.id}:`, e));
    },
    "home.harvest": async (p: { id?: unknown; space?: unknown }) => {
      // Météo and Flux: collected by the host again.
      if (SOURCE_IDS.includes(p?.id as never)) return homeSourcesNow().refresh(p.id as (typeof SOURCE_IDS)[number]);
      // Agenda and Mails have no harvest: « Mettre à jour maintenant » reads the open space's profile again (none if private).
      if (CONNECTION_KINDS.includes(p?.id as never)) {
        const profile = await profileOf(bridge, p?.space);
        if (profile !== null) await harvester().refresh(profile);
        return;
      }
      const n = await ready;
      if (!n || typeof p?.id !== "string") return;
      await n.harvestNow(p.id).catch((e) => console.error(`[ressac] harvest of widget ${p.id}:`, e));
    },
    // Read without the kernel, like the home page: the executions, outside the space.
    "home.runs": (p: { id?: unknown }) => executionsWidget(widgetsFolder, typeof p?.id === "string" ? p.id : ""),
    "home.run": (p: { id?: unknown; run?: unknown }) =>
      executionWidget(widgetsFolder, typeof p?.id === "string" ? p.id : "", typeof p?.run === "string" ? p.run : ""),
    // The workflow builder: inputs checked with the shared
    // schemas, a bad one answered with INVALID_ARGUMENT's shape. The private-space refusal of an action is the chrome's (api.ts).
    "workflow.catalog": () => blockCatalog(hostLocale()),
    "workflow.read": (p: { target?: unknown }) => {
      const target = TargetSchema.safeParse(p?.target);
      if (!target.success) return null;
      return target.data.type === "widget" ? readEdit(widgetsContext, target.data.id) : readActionEdit(actionsContext, target.data.id);
    },
    "workflow.save": (p: { target?: unknown; draft?: unknown }) => {
      const target = TargetSchema.safeParse(p?.target);
      const draft = DraftSchema.safeParse(p?.draft);
      if (!target.success || !draft.success) return { ...INVALID_ARGUMENT(), warnings: [] };
      const id = target.data.id;
      if (target.data.type === "action") return writes.inSeries(`action:${id}`, () => saveActionEdit(actionsContext, id, draft.data));
      return writes.inSeries(id, () => saveEdit(widgetsContext, id, draft.data));
    },
    "workflow.readCode": (p: { target?: unknown; name?: unknown }) => {
      const target = TargetSchema.safeParse(p?.target);
      const name = NameCodeSchema.safeParse(p?.name);
      if (!target.success || !name.success) return { error: INVALID_ARGUMENT().error };
      return target.data.type === "widget" ? readCode(paths, target.data.id, name.data) : readActionCode(paths, target.data.id, name.data);
    },
    "workflow.saveCode": (p: { target?: unknown; name?: unknown; text?: unknown }) => {
      const target = TargetSchema.safeParse(p?.target);
      const name = NameCodeSchema.safeParse(p?.name);
      const text = SchemaCodeWorkflow.safeParse(p?.text);
      if (!target.success || !name.success || !text.success) return INVALID_ARGUMENT();
      const id = target.data.id;
      if (target.data.type === "action") return writes.inSeries(`action:${id}`, () => saveActionCode(paths, id, name.data, text.data));
      return writes.inSeries(id, () => saveCode(paths, id, name.data, text.data));
    },
    "workflow.replay": async (p: { target?: unknown; run?: unknown; block?: unknown }) => {
      const target = TargetSchema.safeParse(p?.target);
      const execution = SchemaIdExecution.safeParse(p?.run);
      const block = WorkflowBlockSchema.safeParse(p?.block);
      if (!target.success || !execution.success || !block.success) return INVALID_ARGUMENT();
      const n = await ready;
      if (!n) return { ok: false as const, error: AGENT_STOPPED_MESSAGE() };
      if (target.data.type === "widget") return n.replay(target.data.id, execution.data, block.data);
      // A trial: its result shows in the builder's preview, never as the last result.
      const l = n.actions.replay(target.data.id, execution.data, block.data);
      if (l.already) return { ok: false as const, error: ACTION_ALREADY_RUNNING };
      const r = await l.end;
      return r.status !== "invalid" && r.run !== undefined
        ? { ok: true as const, run: r.run, status: r.status }
        : { ok: false as const, error: r.error ?? "Rejeu impossible" };
    },
    // Bad input or no kernel: {} (the page then selects no run); a failed run throws nothing.
    "workflow.run": async (p: { target?: unknown; input?: unknown }) => {
      const target = TargetSchema.safeParse(p?.target);
      const input = ActionInputSchema.safeParse(p?.input ?? null);
      if (!target.success || !input.success) return {};
      const n = await ready;
      if (!n) return {};
      const id = target.data.id;
      if (target.data.type === "action") {
        // A different input while the action runs is not lost silently.
        const l = n.actions.launch(id, { ...(input.data?.trim() ? { input: input.data } : {}), trigger: "manual" });
        if (l.already) return { error: ACTION_ALREADY_RUNNING };
        const r = await l.end;
        if (r.run !== undefined) return { run: r.run };
        return r.error !== undefined ? { error: r.error } : {};
      }
      try {
        const r = await n.harvestNow(id, "manual");
        return r.run === undefined ? {} : { run: r.run };
      } catch (e) {
        console.error(`[ressac] run of widget ${id}:`, e);
        return {};
      }
    },
    "workflow.live": async () => (await ready)?.direct() ?? { running: [], waiting: [] },
    // A bad selection is ignored.
    "workflow.selection": (p: { window?: unknown; target?: unknown; block?: unknown }) => {
      const s = builderSelection(p);
      if (s && typeof p?.window === "string") selections.set(p.window, s);
    },
    // Replaces the whole mirror: a window absent or without a workflow page is forgotten.
    "windows.active": (p: Record<string, unknown> | null) => {
      actives = new Map(Object.entries(p ?? {}).filter((e): e is [string, string] => typeof e[1] === "string"));
    },
    // Actions: what touches the kernel and the disk (the chrome keeps the window state). Inputs checked with the shared
    // schemas; a bad one gets an empty answer.
    "actions.list": () => actions.list(),
    "actions.prepare": (p: { id?: unknown; input?: unknown }) =>
      idAction(p?.id) && ActionInputSchema.safeParse(p.input ?? null).success ? actions.prepare(p.id, (p.input ?? null) as string | null) : { ok: false, error: ACTION_UNKNOWN(hostLocale()) },
    "actions.name": (p: { id?: unknown }) => (idAction(p?.id) ? actions.name(p.id) : null),
    "actions.copyComponent": (p: { root?: unknown; name?: unknown; token?: unknown }) => copyComponentRequest(p?.root, paths.components, p),
    "actions.launch": (p: { id?: unknown; input?: unknown }) =>
      idAction(p?.id) && ActionInputSchema.safeParse(p.input ?? null).success
        ? actions.launch(p.id, (p.input ?? null) as string | null)
        : { status: "invalid", error: hostSay("host-invalid-request") },
    "actions.stop": (p: { id?: unknown }) => void (idAction(p?.id) && actions.stop(p.id)),
    "actions.page": (p: { id?: unknown; run?: unknown }) =>
      idAction(p?.id) && (p.run === null || executionAction(p.run)) ? actions.page(p.id, p.run) : null,
    "actions.runs": (p: { id?: unknown }) => (idAction(p?.id) ? actions.runs(p.id) : []),
    "actions.run": (p: { id?: unknown; run?: unknown }) => (idAction(p?.id) && executionAction(p.run) ? actions.run(p.id, p.run) : null),
    "actions.live": () => actions.direct(),
    "actions.linkAllowed": (p: { id?: unknown; run?: unknown; url?: unknown }) =>
      idAction(p?.id) && executionAction(p.run) && urlAction(p.url) ? actions.linkAllowed(p.id, p.run, p.url) : false,
    "actions.imageAllowed": (p: { id?: unknown; run?: unknown; url?: unknown }) =>
      idAction(p?.id) && executionAction(p.run) && urlAction(p.url) ? actions.imageAllowed(p.id, p.run, p.url) : false,
    // Recaps: `{ gone: true }` goes to the page as is (closed or swept, not « not ready »).
    "recaps.page": (p: { id?: unknown }) => (idRecap(p?.id) ? recaps.page(p.id) : null),
    "recaps.linkAllowed": (p: { id?: unknown; url?: unknown }) => (idRecap(p?.id) && urlAction(p.url) ? recaps.linkAllowed(p.id, p.url) : false),
    "recaps.imageAllowed": (p: { id?: unknown; url?: unknown }) => (idRecap(p?.id) && urlAction(p.url) ? recaps.imageAllowed(p.id, p.url) : false),
    "recaps.closed": (p: { id?: unknown }) => (idRecap(p?.id) ? recaps.remove(p.id) : undefined),
    "actions.grant": (p: unknown) => {
      const r = GrantSchema.safeParse(p);
      return r.success && idAction(r.data.id) ? actions.grant(r.data) : { ok: false, error: hostSay("host-invalid-grant-request") };
    },
    "actions.approveReads": (p: unknown) => {
      const r = ReadsApprovalSchema.safeParse(p);
      return r.success && idAction(r.data.id) ? actions.approveReads(r.data) : { ok: false, error: hostSay("host-invalid-grant-request") };
    },
    "actions.denyGrant": (p: { id?: unknown }) => (idAction(p?.id) ? actions.denyGrant(p.id) : undefined),
    "actions.delete": (p: { id?: unknown }) => (idAction(p?.id) ? actions.delete(p.id) : { ok: false, error: hostSay("host-invalid-request") }),
    // Site apps (the window is the chrome's). A bad action is ignored.
    // The open apps are known again: the Applications page reads them (it read « fermée » while the host was down).
    // The chrome's handlers are up: its agent page guard learns the lock, its site windows are listed.
    "sites.ready": () => {
      // The chrome answers now: Agenda and Mails' first harvest, Météo and Flux's first collect.
      harvester();
      homeSourcesNow();
      void pushPagesLock().catch((e) => console.error("[ressac] agent pages' lock not sent:", e));
      return sites.resync().then(() => rpc.notify("sites.change"));
    },
    "sites.list": () => sites.list(),
    "sites.act": (p: { id?: unknown; action?: unknown; window?: unknown }) => {
      const a = SchemaActionSite.safeParse(p);
      if (a.success && typeof p?.window === "string") return sites.dispatch(a.data.id, a.data.action, p.window);
    },
    "sites.homeMemory": (p: { id?: unknown }) => (typeof p?.id === "string" ? sites.homeMemory(p.id) : null),
    "sites.note": (p: { id?: unknown; frame?: FrameBounds; favicon?: unknown }) => {
      if (typeof p?.id === "string") sites.note(p.id, { ...(p.frame ? { frame: p.frame } : {}), ...(typeof p.favicon === "string" ? { favicon: p.favicon } : {}) });
    },
    "sites.memoryOp": (p: unknown) => sites.memoryOp(p),
    "sites.tabSite": (p: { id?: unknown }) => (typeof p?.id === "string" ? sites.tabSite(p.id) : null),
    "sites.tabDetached": (p: { id?: unknown }) => {
      if (typeof p?.id === "string") sites.tabDetached(p.id);
    },
    "sites.position": (p: unknown) => sites.position(p),
    "sites.resume": (p: unknown) => sites.resume(p),
    "sites.copyHome": (p: { root?: unknown; id?: unknown; token?: unknown }) => copyHomeRequest(p?.root, paths.sites, p),
    "sites.lookup": (p: { id?: unknown; url?: unknown }) => {
      if (typeof p?.id === "string" && (p.url === null || typeof p.url === "string")) return sites.lookupAddress(p.id, p.url);
    },
    "sites.grant": (p: { id?: unknown; yes?: unknown; hash?: unknown }) => {
      if (typeof p?.id === "string" && typeof p.yes === "boolean" && typeof p.hash === "string") return sites.grant(p.id, p.yes, p.hash);
    },
    "sites.closed": (p: { id?: unknown }) => {
      if (typeof p?.id === "string") sites.closed(p.id);
    },
    "history.record": (p: Parameters<InstanceType<typeof History>["note"]>[0]) => {
      hist?.note(p);
      if (!p.private && p.byAgent === false) historySync.touched(p.url, p.spaceId);
    },
    "history.import": (p: { visits?: unknown }) => {
      // No history (unreadable database): a failure, so the importer says the history did not come in.
      if (!hist) throw new Error("history.import: no history");
      if (!Array.isArray(p?.visits) || p.visits.length > 50_000) throw new Error("history.import: invalid visits");
      const visits: { url: string; title: string; date: Date }[] = [];
      for (const v of p.visits) {
        const date = new Date(v?.date);
        // A long title is cut by importVisits (TITLE_MAX), never a reason to drop the visit.
        if (typeof v?.url === "string" && v.url.length <= 2048 && typeof v.title === "string" && !isNaN(date.getTime()))
          visits.push({ url: v.url, title: v.title, date });
      }
      return { count: hist.importVisits(visits) };
    },
    "history.title": (p: { url: string; spaceId: string; title: string }) => {
      hist?.updateTitle(p.url, p.spaceId, p.title);
      historySync.touched(p.url, p.spaceId);
    },
    "history.icon": (p: { url: string; spaceId: string; icon: string }) => hist?.noteIcon(p.url, p.spaceId, p.icon),
    "history.keep": (p: { url: string; spaceId: string; title: string; text: string; byAgent: boolean }) => {
      if (keepable(p.url)) hist?.keep({ ...p, text: String(p.text) });
    },
    "history.makePrivate": (p: { spaceId: string }) => {
      hist?.makePrivate(p.spaceId);
      void historySync.refresh();
    },
    "history.search": (p: { text: string; limit?: number; distinct?: boolean }) => hist?.search(p.text, p.limit, p.distinct) ?? [],
    "history.recent": () => hist?.recents() ?? [],
    "history.clear": (p: { since?: string }) => {
      const since = p.since ? new Date(p.since) : null;
      if (!hist) return;
      hist.erase(since ?? undefined);
      void historySync.cleared(since);
    },
    "history.forgetText": (p: { url: string; spaceId: string }) => hist?.forgetText(p.url, p.spaceId),
    "ask.usable": () => aiOn && ask.usable(),
    "ask.warm": () => void (aiOn && ask.warm()),
    "ask.find": aiOnly((p: { question?: unknown }) => {
      if (typeof p?.question !== "string") throw new Error("ask.find: invalid question");
      return ask.find(p.question.slice(0, 2000));
    }),
    "ask.handOff": aiOnly((p: { window?: unknown; question?: unknown; shown?: unknown; space?: unknown }) => {
      if (typeof p?.window !== "string" || typeof p.question !== "string" || !Array.isArray(p.shown)) throw new Error("ask.handOff: invalid params");
      const str = (x: unknown) => typeof x === "string";
      const shown = (p.shown as Partial<Record<"url" | "title" | "lastVisit", unknown>>[])
        .filter((h): h is { url: string; title: string; lastVisit: string } => str(h?.url) && str(h?.title) && str(h?.lastVisit))
        .slice(0, 3);
      const question = p.question.slice(0, 2000);
      const win = p.window;
      if (viewOf(win) === "chat") {
        if (typeof p.space === "string") windowSpaces.set(win, p.space);
        // The question is the user's own text (typed); the pages shown with it go after it, masked, never typed.
        const q = handOffText(question, [], "");
        return chatSend.handOff(win, q, handOffText(question, shown, hostSay("host-ask-shown-pages")).slice(q.length), shown.map((h) => ({ title: h.title, url: h.url })));
      }
      // Outflow rules: only the question is the user's own text, not the page titles shown with it. Fed as it is written,
      // after a fresh session's reset (⌘T usually opens the window's agent), not when it is queued; masked as it is written
      // (the same value gets the same label in the session's table).
      sessions.prefill(win, handOffText(question, shown, hostSay("host-ask-shown-pages")), () => kernel?.outflow.typed(win, maskForAgent(win, question) + "\r"), true);
    }),
    "sync.status": () => sync.status(),
    "sync.enable": (p: { folder?: unknown }) => (typeof p?.folder === "string" && p.folder ? sync.enable(p.folder) : INVALID_ARGUMENT()),
    "sync.disable": async () => {
      await sync.disable();
      return null;
    },
    "sync.devices": () => sync.devices(),
    "sync.requests": () => sync.requests(),
    "sync.records": syncRpc(SyncRecordsSchema, (p) => sync.records(p.kinds)),
    "sync.inspect": syncRpc(SyncFolderSchema, (p) => inspectFolder(p.folder)),
    "sync.join": syncRpc(SyncFolderSchema, (p) => sync.join(p.folder)),
    "sync.approve": syncRpc(SyncApproveSchema, (p) => sync.approve(p.deviceId, p.code)),
    "sync.remove": syncRpc(SyncDeviceSchema, (p) => sync.remove(p.deviceId)),
    "sync.confirm": syncRpc(SyncDeviceSchema, (p) => sync.confirm(p.deviceId)),
    "sync.recovery.create": () => sync.createRecovery(),
    "sync.recovery.regenerate": () => sync.regenerateRecovery(),
    "sync.recover": syncRpc(SyncRecoverSchema, (p) => sync.recover(p.folder, p.words)),
    "sync.put": async (p: { changes?: unknown; ifAbsent?: unknown }) => {
      const r = SyncPutSchema.safeParse(p);
      if (!r.success) return INVALID_ARGUMENT();
      await sync.put(r.data.changes, { ifAbsent: r.data.ifAbsent });
      return null;
    },
    stop: async () => {
      try {
        await stop();
      } finally {
        // Exit once the answer (or the error) is flushed: stdout is an asynchronous pipe on macOS.
        setImmediate(() => writeStdout("", () => process.exit(0)));
      }
    },
    // The user's keystrokes and pastes: what they type is theirs to send, not what they paste (outflow rules). Prefills never come through here.
    "agent.write": (p: { window: string; data: string; paste?: unknown }) => {
      // The login terminal's keys (a sign-in code) reach no agent: not the outflow's.
      if (logins.write(p.window, p.data)) return;
      kernel?.outflow.typed(p.window, p.data, { pasted: p.paste === true });
      sessions.write(p.window, p.data);
    },
    "agent.resize": (p: { window: string; size: TerminalSize }) => void (logins.resize(p.window, p.size) || sessions.resize(p.window, p.size)),
    "agent.masking": async (p: { window?: unknown }) => {
      const win = String(p?.window);
      return maskingStatus(kernel?.masker ?? null, workspaceLock, maskNotices, win, passport, chatSessionOf(win));
    },
    // The chrome's passports (design § 5.2, § 5.3): kept by this process whether a kernel runs or not.
    "passport.replace": async (p: { profile?: unknown; entries?: unknown }) => {
      try {
        if (typeof p?.profile !== "string" || !Array.isArray(p.entries)) throw new Error();
        const { uncovered } = kernel ? await kernel.replacePassport(p.profile, p.entries) : (passport.replace(p.profile, p.entries), { uncovered: 0 });
        return { ok: true, uncovered };
      } catch {
        throw new Error(PASSPORT_INVALID);
      } finally {
        maskingChanged();
      }
    },
    "passport.drop": (p: { profile?: unknown }) => {
      try {
        if (typeof p?.profile !== "string") throw new Error();
        passport.drop(p.profile);
        return { ok: true };
      } catch {
        throw new Error(PASSPORT_INVALID);
      } finally {
        maskingChanged();
      }
    },
    "passport.ready": (p: { unreadable?: unknown }) => {
      if (!Array.isArray(p?.unreadable)) throw new Error(PASSPORT_INVALID);
      passport.markReady(p.unreadable.filter((x): x is string => typeof x === "string"));
      maskingChanged();
      return { ok: true };
    },
    // Lifting the workspace lock (spec § 3). Touch ID ran in the chrome before « masking.lift » (ui/api.ts): a refusal sends nothing.
    "masking.changed": async () => (await liveKernel()).masking.changedFiles(),
    "masking.file": async (p: { path?: unknown }) => {
      if (typeof p?.path !== "string") throw new Error(hostSay("host-invalid-params"));
      return (await liveKernel()).masking.file(p.path);
    },
    "masking.lift": async (p: { choice?: unknown; remove?: unknown }) => {
      const choice = p?.choice;
      if (choice !== "quarantine" && choice !== "keep" && choice !== "delete") throw new Error(hostSay("host-invalid-params"));
      const remove = Array.isArray(p.remove) ? p.remove.filter((x): x is string => typeof x === "string") : [];
      const n = await liveKernel();
      // Idle discussions pause first (R7); a running turn keeps its session open, so the kernel refuses the lift.
      await chats.pauseIdle();
      await n.masking.lift({ choice, remove });
    },
    "masking.quarantine.list": async () => (await liveKernel()).masking.quarantine.list(),
    "masking.quarantine.restore": async (p: { id?: unknown }) => {
      if (typeof p?.id !== "string") throw new Error(hostSay("host-invalid-params"));
      await (await liveKernel()).masking.quarantine.restore(p.id);
    },
    // The value goes back to the window's own UI only: never logged, never in a card's request.
    "agent.revealLocal": (p: { window?: unknown; label?: unknown }) => revealLocal(kernel?.masker ?? null, p?.window, p?.label, chatSessionOf(p?.window)),
    // A paste held by the terminal: the masked text and what it hid, never the original (the UI keeps it for « Coller en clair »).
    "agent.maskPaste": (p: { window?: unknown; text?: unknown }) => maskPaste(() => kernel?.masker ?? null, passport, p?.window, p?.text),
    // Chrome's « Cacher pour l'agent » marks: where the window's agent sees labels, never a label or a value.
    "mask.runs": (p: unknown) => maskRuns(kernel ?? null, p, chatSessionOf((p as { window?: unknown } | null)?.window)),
    "mask.guess": (p: unknown) => maskGuess(p),
    "agent.revealLogins": (p: { window?: unknown; ref?: unknown }) => bridge.loginsFor(p?.ref, p?.window),
    // A fill card's passport value (ruling F10): to that card's own window only, never logged.
    "agent.revealPassport": (p: { window?: unknown; ref?: unknown }) => bridge.passportFor(p?.ref, p?.window),
    // Chrome's « Le site n'a pas pu être retenu. » after a fill card's « Retenir ce site » (task 13b).
    "mask.notice": (p: { window?: unknown; text?: unknown }) => maskNotice({ text: p?.text ?? "" }, typeof p?.window === "string" ? p.window : undefined, true),
    "agent.closeWindow": (p: { window: string }) => {
      selections.delete(p.window);
      actives.delete(p.window);
      terminalWindows.delete(p.window);
      windowSpaces.delete(p.window);
      chatSend.dropWindow(p.window);
      void logins.stop(p.window).catch((e) => console.error("[ressac] login terminal stop:", e));
      void chats.closeWindow(p.window).catch((e) => console.error("[ressac] chat window close:", e));
      kernel?.outflow.forget(p.window);
      // Again once the agent is stopped: a tool call answered while it stopped would have made the window's memory anew.
      // Not if the window reopened on the same id meanwhile (chrome/store/windows.ts reuses it): that memory is the new session's.
      void sessions
        .closeWindow(p.window)
        .catch((e) => console.error("[ressac] agent window close:", e))
        .finally(() => {
          if (!sessions.has(p.window)) kernel?.outflow.forget(p.window);
        });
    },
    privateTabs: (p: { privateTabs: string[]; activePrivate: boolean }) => bridge.setPrivate(p),
    syncChatsGate: (p: { vaultId?: unknown; spaces?: unknown; remap?: unknown }) => {
      const spaces = Array.isArray(p?.spaces) ? p.spaces.filter((s): s is string => typeof s === "string") : [];
      const remap = p?.remap && typeof p.remap === "object" ? Object.entries(p.remap).filter((e): e is [string, string] => typeof e[1] === "string") : [];
      // The merged spaces' data moves before the gate opens: their conversations then go out under the new ids.
      gateTurn = gateTurn
        .then(() => moveSpaces(remap))
        .catch((e) => console.error("[ressac] merged space not moved:", e))
        .then(() => {
          const g = { vaultId: typeof p?.vaultId === "string" ? p.vaultId : null, spaces };
          return Promise.all([historySync.gate(g), chatsSync?.gate(g), homeSourcesSync.gate(g.vaultId)]);
        });
    },
    "policy.navigated": (p: { id: string; url: string }) => { kernel?.policy.tabNavigated(p.id, p.url); kernel?.search.tabNavigated(p.id, p.url); },
    "policy.closed": (p: { id: string }) => { kernel?.policy.tabClosed(p.id); kernel?.search.tabClosed(p.id); },
    "search.continue": (p: { id: string }) => kernel?.search.continue(p.id),
    "search.stop": (p: { id: string }) => kernel?.search.stop(p.id),
    "search.dismiss": (p: { id: string }) => kernel?.search.dismiss(p.id),
    "policy.cut": (p: { id: string; right?: Parameters<Kernel["policy"]["cut"]>[1] }) => kernel?.policy.cut(p.id, p.right),
    "settings.agentView": (p: { view?: unknown }) => {
      agentView = p?.view === "terminal" ? "terminal" : "chat";
    },
    // The chat (shared/api.ts `chat`): always the window's own discussions; the UI names no other window.
    "chat.list": aiOnly(async (p: { window?: unknown; space?: unknown }) => {
      if (typeof p?.window !== "string" || typeof p.space !== "string") return [];
      windowSpaces.set(p.window, p.space);
      return chats.list(p.space);
    }),
    "chat.open": aiOnly(async (p: { window?: unknown; space?: unknown; chatId?: unknown }) => {
      if (typeof p?.window !== "string") throw new Error(hostSay("host-invalid-params"));
      if (typeof p.space === "string") windowSpaces.set(p.window, p.space);
      if (typeof p.chatId === "string") {
        const v = await chats.select(p.window, p.chatId);
        if (!v) throw new Error("Cette discussion n'existe plus.");
        return decorated(p.window, v);
      }
      return decorated(p.window, chats.active(p.window) ?? (await createChat(p.window, p)));
    }),
    "chat.create": aiOnly((p: { window?: unknown; space?: unknown; profile?: unknown; mode?: unknown }) => {
      if (typeof p?.window !== "string") throw new Error(hostSay("host-invalid-params"));
      return createChat(p.window, p).then((v) => decorated(p.window as string, v));
    }),
    "chat.send": aiOnly(async (p: { window?: unknown; draft?: unknown }) => {
      const draft = cleanDraft(p?.draft);
      const chat = activeChat(p?.window);
      if (!draft) return { ok: false, error: "Ce message est vide ou trop long." };
      if (!chat) return { ok: false, error: "Aucune discussion n'est ouverte." };
      return chatSend.send(p.window as string, chat.id, draft);
    }),
    // « Reprendre ici »: the window's discussion, last written by another device, goes on here.
    "chat.resume": aiOnly(async (p: { window?: unknown }) => {
      const chat = activeChat(p?.window);
      if (chat) await chats.resume(p.window as string, chat.id);
    }),
    // « Supprimer »: the discussion goes from Ressac; with `engineHistory`, the engine's own session files in the workshop too.
    "chat.remove": async (p: { window?: unknown; chatId?: unknown; engineHistory?: unknown }) => {
      if (typeof p?.window !== "string" || typeof p.chatId !== "string" || !/^[\w-]{1,100}$/.test(p.chatId)) throw new Error(hostSay("host-invalid-params"));
      const id = p.chatId;
      const removed = await dropChat(id, () => chats.remove(id));
      if (p.engineHistory !== true || !removed?.historyIds.length || removed.engine === "own") return { history: null };
      const results = [];
      for (const hid of removed.historyIds) results.push(await engineHistory.forget({ engine: removed.engine, id: hid }));
      return { history: results.includes("failed") ? "failed" : results.includes("pending") ? "pending" : "done" };
    },
    // Chips while typing: masked with the discussion's table (the labels it issues are the ones the send gives); never typed, never sent.
    "chat.preview": (p: { window?: unknown; text?: unknown }) => {
      const chat = activeChat(p?.window);
      // Typing pre-warms a paused discussion where the machine pauses: its engine (and the machine) resume ahead of the send.
      if (chat && machine.pausable()) chats.warm(chat.id);
      const session = chat && chats.sessionIdOf(chat.id);
      if (!session || !kernel || typeof p?.text !== "string" || p.text.length > DRAFT_MAX) return null;
      try {
        return kernel.masker.maskTypedFor(session, p.text);
      } catch {
        return null;
      }
    },
    // The model picker (chat header): the engine's own list, read when the menu opens.
    "chat.models": aiOnly(async (p: { window?: unknown }) => {
      const chat = activeChat(p?.window);
      return chat ? chatModelList(chat) : { ok: false as const, error: hostSay("host-invalid-params") };
    }),
    "chat.model": aiOnly(async (p: { window?: unknown; model?: unknown }) => {
      const chat = activeChat(p?.window);
      const model = p?.model;
      // It reaches a command line (--model=…, -c model=…): the strict name charset, then the engine's own list.
      if (!chat || typeof model !== "string" || !modelField.safeParse(model).success) return { ok: false as const, error: hostSay("host-invalid-params") };
      const list = await chatModelList(chat);
      if (!list.ok) return list;
      if (!list.models.some((m) => m.value === model)) return { ok: false as const, error: hostSay("chat-model-unknown") };
      if (chat.engine === "own") return switchOwnModel(chat.id, model);
      await chats.setModel(chat.id, model);
      return { ok: true as const };
    }),
    "chat.cancel": (p: { window?: unknown }) => {
      const chat = activeChat(p?.window);
      if (!chat) return;
      chatSend.drop(chat.id);
      chats.cancel(chat.id);
    },
    "chat.answer": (p: { window?: unknown; requestId?: unknown; reply?: unknown }) => {
      const chat = activeChat(p?.window);
      const r = (p?.reply ?? {}) as Record<string, unknown>;
      const answers = r.answers && typeof r.answers === "object" ? Object.entries(r.answers as object) : null;
      const reply: AskReply | null =
        r.cancelled === true ? { cancelled: true } : answers?.every(([, v]) => typeof v === "string") ? { answers: Object.fromEntries(answers) as Record<string, string> } : null;
      if (chat && typeof p.requestId === "string" && reply) chats.answer(chat.id, p.requestId, reply);
    },
    "chat.dropPrefix": (p: { window?: unknown }) => {
      if (typeof p?.window !== "string") return;
      chatSend.dropPrefix(p.window);
      const chat = activeChat(p.window);
      if (chat) repushChat(chat.id);
    },
    "chat.retry": (p: { window?: unknown }) => {
      const chat = activeChat(p?.window);
      if (chat) void chats.retry(chat.id);
    },
    "chat.review": (p: { window?: unknown; id?: unknown; choice?: unknown }) => {
      const chat = activeChat(p?.window);
      const r = chat && chatOpens.get(chat.id)?.review;
      if (!chat || !r || r.id !== p.id || (p.choice !== "keep" && p.choice !== "revert")) return;
      chatOpens.get(chat.id)!.review = undefined;
      chatPrep.set(chat.id, { state: "preparing" });
      repushChat(chat.id);
      r.resolve(p.choice);
    },
    // The value goes back to the window's own UI only: never logged, never sent. A paused discussion's labels resolve nothing (R2).
    "chat.reveal": (p: { window?: unknown; label?: unknown }) => {
      const chat = activeChat(p?.window);
      const session = chat && chats.sessionIdOf(chat.id);
      if (!session || typeof p?.label !== "string" || !CHAT_LABEL.test(p.label)) return null;
      return kernel?.masker.lookupForSession(session, p.label)?.value ?? null;
    },
    // « Mode avancé »: the discussion pauses, the window's terminal resumes its conversation (Claude by id, Codex its latest).
    "chat.toTerminal": aiOnly(async (p: { window?: unknown }) => {
      if (typeof p?.window !== "string") throw new Error(hostSay("host-invalid-params"));
      if (activeChat(p.window)?.engine === "own") throw new Error(hostSay("own-no-terminal")); // the loop runs in the host
      await chatToTerminal(p.window, {
        stopLogin: (w) => logins.stop(w),
        active: activeChat,
        pause: (id) => chats.pause(id),
        resumeIdOf: (id) => chats.resumeIdOf(id),
        // The terminal goes on with the discussion's model.
        resumeNext: (w, profile, id) => sessions.resumeNext(w, profile, id, chats.modelOf(activeChat(w)?.id ?? "")),
        switchProfile: (w, profile) => sessions.switchProfile(w, profile),
        terminal: terminalWindows,
        repush: repushChat,
      });
    }),
    "chat.toChat": aiOnly(async (p: { window?: unknown }) => {
      if (typeof p?.window !== "string") throw new Error(hostSay("host-invalid-params"));
      terminalWindows.delete(p.window);
      await sessions.closeWindow(p.window);
      const chat = activeChat(p.window);
      if (!chat) return;
      // The engine has what was said in the terminal; this transcript does not.
      await chats.notice(chat.id, "Échanges faits dans le terminal");
      await chats.select(p.window, chat.id);
    }),
    // The login card: the CLI's own sign-in in a small terminal; the window's signed-out discussions retry when it ends.
    "chat.login": aiOnly(async (p: { window?: unknown }) => {
      if (typeof p?.window !== "string") throw new Error(hostSay("host-invalid-params"));
      const engine = activeChat(p.window)?.engine;
      if (engine === "own") return; // no sign-in of its own
      const program = engine ?? (sessions.profileOf(p.window) === "codex" ? "codex" : "claude");
      signedIn.delete(program);
      await readyToStart(program);
      await logins.start(p.window, program, { cols: 80, rows: 24 });
      rpc.notify("agent.state", { window: p.window, state: { state: "active" } });
    }),
    // The RPC signal is ignored on purpose: the kernel's Pacing hands the lane back (partie=false) when the read has already ended, and rpc.ts drops a late answer.
    "read.changeHost": (p: { read: string; host: string }) => bridge.changeHost(p.read, p.host),
    // Tests only: a paced read through a Pacing shared by the calls, as a workflow's web widget does.
    ...(process.env.RESSAC_TEST_PACED_READ === "1"
      ? {
          "test.pacedRead": ({ url }: { url: string }) =>
            testPacing.read(new URL(url).hostname, (ch) => bridge.readPageInvisible(url, { profile: null, changeHost: ch })),
        }
      : {}),
    // The agent's applications (host/applications.ts): `apps` is made after the RPC, below.
    ...Object.fromEntries(["apps.list", "apps.windowClosed", "apps.navigation", "apps.note"].map((k) => [k, (p: unknown) => apps.handlers[k]!(p)])),
    "apps.act": aiOnly(labOnly((p: unknown) => apps.handlers["apps.act"]!(p))),
    // Design mode's host side (host/design.ts): `design` is made after `sites`, below.
    // The settings page (host/settings.ts): `settings` is made after `sites` and `actions`, below.
    ...Object.fromEntries(SETTINGS_METHODS.map((k) => [k, AI_SETTINGS.has(k) ? aiOnly((p: unknown) => settings[k]!(p)) : (p: unknown) => settings[k]!(p)])),
    ...Object.fromEntries(DESIGN_METHODS.map((k) => [k, (p: unknown) => design.handlers[k]!(p)])),
    ...(process.env.RESSAC_HOST_TEST === "1"
      ? {
          "debug.locale": () => ({ locale: hostLocale(), relocalized }),
          "debug.log": (p: { text: string }) => console.log(p.text),
          "debug.outflowCheck": (p: { window: string; text: string }) => kernel?.outflow.check(p.window, p.text) ?? null,
        }
      : {}),
  }),
});
// Errors go to Firefox, which reports them (chrome/store/telemetry.ts), on top of the stderr log.
const reportError = (e: unknown) => {
  console.error("[ressac] uncaught:", e);
  const err = e instanceof Error ? e : new Error(String(e));
  rpc.notify("telemetryError", { source: "host", type: err.name, message: err.message, stack: err.stack });
};
process.on("unhandledRejection", reportError);
process.on("uncaughtException", (e) => {
  reportError(e);
  // Exit once the notification is flushed: stdout is an asynchronous pipe on macOS.
  writeStdout("", () => process.exit(1));
});
/**
 * A notice on the window's conversation banner, never the agent's: the kernel's lock notice, or chrome's « site non
 * retenu » (`unless`: never over a notice already there, so a lock notice stays).
 */
function maskNotice(o: { text: unknown }, win: string | undefined, unless = false) {
  const chat = chatSessionOf(win);
  const session = win === undefined ? null : chat !== undefined ? chat : (kernel?.masker.sessionOf(win) ?? null);
  if (session === null || (unless && maskNotices.has(session))) return;
  maskNotices.set(session, String(o.text).slice(0, 300));
  maskingChanged();
}
const callingChatNow = () =>
  callingChat(askScope.getStore(), {
    chatOfSession: (s) => chats.chatOfSession(s),
    advanced: (w) => terminalWindows.has(w),
    terminalSession: (w) => kernel?.masker.sessionOf(w) ?? null,
    activeChat: (w) => activeChat(w)?.id,
  });
// Agenda and Mails, harvested per login profile outside the VM; started once the chrome answers (sites.ready).
const harvester = () =>
  (connections ??= startConnections({
    bridge,
    folder: connectionsFolder,
    profiles: () => bridge.loginProfiles().then((r) => r.readable),
    say: hostSay,
    clock: homeNow,
    onChange: () => rpc.notify("home.change"),
    shown: (kind) => builtinShown(paths, widgetsFolder, kind),
  }));
// Météo and Flux, collected on the Mac from open-meteo and the user's feeds; started with the connections (sites.ready).
let homeSources: ReturnType<typeof startHomeSources> | undefined;
const homeSourcesNow = () =>
  (homeSources ??= startHomeSources({
    folder: connectionsFolder,
    widgetsFolder,
    space: paths,
    openMeteo: process.env.RESSAC_TEST_OPEN_METEO_URL || undefined,
    localAddresses: process.env.RESSAC_TEST_LOCAL_ADDRESSES === "1",
    locale: hostLocale,
    say: hostSay,
    clock: homeNow,
    onChange: () => rpc.notify("home.change"),
    chose: (id, how) => void homeSourcesSync.changed(id, how),
    shown: async (id) => (await builtinShown(paths, widgetsFolder, id)) && !(id === "meteo-ressac" && aiOn && (await meteoLeftOut(paths, widgetsFolder))),
  }));
/** « Ajouter … » a built-in: copied and shown, then read at once (it was not read without its widget). */
function addBuiltin(id: unknown): void {
  const added = (id === "meteo-ressac" ? rm(meteoRemovedFile, { force: true }) : Promise.resolve()).then(() => addBuiltinWidget(paths, widgetsFolder, id, hostLocale()));
  homeChange("builtin", added);
  void added.then(() => (SOURCE_IDS.includes(id as never) ? homeSourcesNow().refresh(id as (typeof SOURCE_IDS)[number]) : harvester().refresh()), () => {});
}
const bridge = new RemoteBridge(rpc, hist, (site, url) => sites.urlAllowed(site, url), maskNotice, asksLog(join(dataDir, "logs", "asks.jsonl")), callingChatNow);
// The titles the agent's list_tabs gives, for the chat's « Lit la page « … » » lines (read_tab's input has the id only).
const listTabs = bridge.listTabs;
bridge.listTabs = () => listTabs().then((l) => (rememberTabs(l), l));
const testPacing = new Pacing();
// Agent-written extensions are gone (0.1.27): their leftovers go once, without holding the start.
void removeAgentExtensions({ dataDir, workspace: root }).catch((e: unknown) => console.error("[ressac] agent extensions' leftovers not removed:", e));
// Site apps: the Node side (list, memory, deletion); the windows are the chrome's, asked through the RPC.
const sites = createSites({
  paths: paths,
  dataDir,
  locked: () => workspaceLock.locked(),
  tweaksPaused: (id, t) => tweaksPaused(workspaceLock, id, t),
  pausedText: () => hostSay("kernel-mask-run-paused"),
  localAddresses: process.env.RESSAC_TEST_LOCAL_ADDRESSES === "1",
  chrome: {
    open: (s, frame, tweaks) => rpc.request("sites.open", [s, frame, tweaks]),
    close: (id) => rpc.request("sites.close", [id]),
    erase: (id) => rpc.request("sites.erase", [id]),
    update: (s, tweaks) => rpc.request("sites.update", [s, tweaks]),
    reloadView: (id) => rpc.request("sites.reloadView", [id]),
    errors: (id) => rpc.request("sites.errors", [id]),
    view: (id) => rpc.request("sites.view", [id]),
    afterGrant: (id, s) => rpc.request("sites.afterGrant", [id, s]),
    rebroadcast: (id) => rpc.request("sites.rebroadcast", [id]),
    openSites: () => rpc.request("sites.openIds"),
    homeChange: (id) => rpc.notify("sites.homeChange", [id]),
    tabsChange: (id) => rpc.notify("sites.tabsChange", [id]),
    search: (id, yes) => rpc.notify("sites.lookingUp", [id, yes]),
    notice: (id, a) => rpc.notify("sites.notice", [id, a]),
    urlChanged: (id, domains, start, to) => rpc.notify("sites.urlChanged", [id, domains, start, to]),
  },
  // The public read (a throwaway container, no profile): never the app's cookies nor the user's.
  readLinks: async (page, signal) =>
    (await bridge.readPageInvisible(page, { profile: null, ...(process.env.RESSAC_TEST_LOCAL_ADDRESSES === "1" ? { localAddresses: true } : {}), ...(signal ? { signal } : {}) })).links.map((l) => l.url),
  // The review takes a new app's first snapshot.
  broadcast: () => {
    rpc.notify("sites.change");
    design.sitesChanged();
  },
  prefill: (f, t) => prefillAgent(f, t),
  notifyMemory: (id, message) => rpc.notify("sites.memory", { id, message }),
  // The agent loses its dev tools on the closed window; the app's grant holds for the conversation, until « Supprimer »
  // (an app made again under the same id asks for its card again).
  onClosed: (id) => kernel?.policy.tabClosed(`site:${id}`),
  // Its remarks, review repository and comments go with it.
  onDeleted: (id) => {
    kernel?.policy.removeSiteRead(id);
    design.siteDeleted(id);
  },
  // A snapshot taken between the start and the end of the deletion is erased again (an app made again starts afresh).
  afterDelete: (id) => design.siteDeleted(id),
});
// The agent's applications: the gestionnaire, the Docker probe, the memory; the windows are the chrome's.
const apps = createApplicationsHost({
  locale: () => hostLocale(),
  paths: paths,
  dataDir,
  workshop: workshop,
  chrome: {
    open: (a, frame) => rpc.request("apps.open", [a, frame]),
    close: (folder) => rpc.request("apps.close", [folder]),
    show: (folder) => rpc.request("apps.show", [folder]),
    erase: (folder) => rpc.request("apps.erase", [folder]),
  },
  // The user's « Déboguer » gives the agent its app window when the text is written, then the panel opens.
  debug: (f, text, access) => {
    prefillAgent(
      f,
      text,
      access &&
        (() => {
          const tab = access();
          if (tab) kernel?.policy.grant(tab);
        }),
    );
    rpc.notify("design.giveAgent", [f]);
  },
  policy: () => kernel?.policy ?? null,
  lab: () => labOn,
  // Its remarks, review repository and comments go with it.
  erased: (folder) => design.appDeleted(folder),
  // The Applications page reads the list again; design mode too (the running apps' ports may have changed); the review
  // takes a new app's first snapshot.
  broadcast: () => {
    rpc.notify("apps.change");
    rpc.notify("design.change");
    design.appsChanged();
  },
});
// Design mode: remarks, the external MCP server and the review, without waiting for the kernel.
const design = createDesignHost({
  dataDir,
  paths: paths,
  port: externalMcpPort(process.env.RESSAC_PORT_MCP_EXTERNAL),
  sites: () => sites.list().then((l) => l.map(({ id, name }) => ({ id, name: name }))),
  // Every app (apps.liste() keeps the running ones only).
  siteApps: () => apps.manager.list(),
  // Remarks from the cart and comments from the review: already reviewed by the user, so sent right away.
  // AI off: no agent will read it, nothing is kept for a later session.
  prefill: (f, t) => {
    if (aiOn) prefillAgent(f, t, undefined, true);
  },
  chrome: { agentWindow: () => rpc.request("design.agentWindow"), giveAgent: (f) => rpc.notify("design.giveAgent", [f]) },
  notify: notify,
  broadcast: () => (rpc.notify("external.change"), rpc.notify("design.change")),
  refuse: () => (workspaceLock.locked() ? hostSay("kernel-mask-design-locked") : null),
});
// Actions: the kernel and disk half; the chrome keeps the window state (private spaces, tabs, pace of links).
const actions = createActionsHost({ paths: paths, actionsFolder: actionsFolder, kernel: () => kernel, onChange: () => rpc.notify("actions.change") });
// The actions and components folders, watched outside the kernel: the page lists even without it.
// While the lab is on (applyLab).
let actionsStop: (() => Promise<void>) | undefined;
function watchActionsNow() {
  if (actionsStop) return;
  try {
    actionsStop = watchActions(paths, () => rpc.notify("actions.change"));
  } catch (e) {
    console.error("[ressac] the actions watch did not start:", e);
  }
}
let fakeSwitched = false;
const settings = createSettingsHandlers({
  workshop,
  cli,
  writer: { shown: hostWriter.shown, reset: writerChoice.reset },
  ai,
  docker,
  machine: {
    status: machine.status,
    usage: machine.usage,
    remove: machine.remove,
    pausable: machine.pausable,
    hyperV: machine.hyperV,
    // A retry from Réglages: once installed, the workshop moves over as at AI start (in the background, it waits for Docker's to idle).
    install: async () => {
      await machine.install();
      if (!testMachine) void engines.settle().catch((e) => console.error("[ressac] the logins did not move to the machine:", e));
    },
    // e2e: « running:waiting » plays a hand-over waiting for Docker's sessions, which « Passer maintenant » ends.
    waiting: () => (testMachine ? testMachine === "running:waiting" && !fakeSwitched : engines.waiting()),
    switchNow: async () => {
      if (testMachine) fakeSwitched = true;
      else await engines.switchNow();
    },
  },
  stopApps: () => apps.manager.stopAll(),
  relaunchSessions: () => sessions.relaunchAll(),
  accountsSeen,
  dataDir,
  widgetsFolder,
  actionsFolder,
  names: async (kind) => {
    if (kind === "widget") return Object.fromEntries((await readHome(paths, widgetsFolder)).widgets.flatMap((w) => ("declaration" in w ? [[w.id, w.declaration.name]] : [])));
    const l = kind === "action" ? await actions.list() : await sites.list();
    return Object.fromEntries(l.map((x) => [x.id, x.name]));
  },
  denyWidget,
  denyAction: async (id) => void (await actions.denyGrant(id)),
  revokeSite: (id) => sites.revokeGrant(id),
  deviceCommand: (argv) => workshop.execCommand(argv, { interactive: false }),
  keychain: keys.codex,
  claudeKeychain: keys.claude,
  ownKeychain: keys.own,
  forgetKey,
  notify,
  modelInstalled: (name) => name === SEARCH_MODEL && startIndexer(),
});
// The chrome may not answer yet (its handlers come up later): it calls "sites.ready" once it does.
void sites.resync().catch(() => {});

void sync.start().catch((e) => console.error("[ressac] sync did not start:", e));
createInterface({ input: process.stdin, crlfDelay: Infinity })
  .on("line", (l) => rpc.receive(l))
  .on("close", () => {
    rpc.close("Firefox s'est arrêté");
    // A stop that hangs (docker, a session) must not keep an orphan host alive.
    setTimeout(() => process.exit(0), 5_000).unref();
    void stop().finally(() => process.exit(0));
  });
