import { CODEX_WRITER_MODEL, WRITER_TIMEOUT_MS, parseWriterJson, say, writerSystemPrompt, type Workshop, type WriterAgent } from "../../../packages/kernel/src/index.ts";
import type { Writer } from "../../../packages/kernel/src/ai/writer.ts";
import { apiUrlProblem, isOnMac, macSideUrl, onLan, remoteHost, type ClaudeEngine, type CodexEngine, type OwnEngine, type WriterChoice } from "../shared/settings.ts";
import { withoutV1 } from "./claude-engine.ts";
import { keyOrThrow, ollamaBase, type OwnKey } from "./own-model.ts";
import { AGENT_ACCOUNTS, startedWithin } from "./settings.ts";

const TTL_MS = 5 * 60_000;
/** A chosen writer that got no answer is not asked again for this long: each write would first wait for its timeout. */
const SILENT_BACKOFF_MS = 60_000;
/** A writer on this Mac or the local network: a big model's cold load (20 GB read into memory) and a thinking model's hidden reasoning come before its first word. */
const LOCAL_WRITER_TIMEOUT_MS = 5 * 60_000;

/**
 * Which agent writes: the preferred one if signed in, else the other, else none; "workshop-stopped" when its accounts
 * cannot be read. `agent` never starts the workshop; `wakeAgent`, for a write, starts it when `harvestReady()` (Ressac's machine, stopped or up with its container stopped; never Docker).
 */
export function createWriterChoice(o: { workshop: Pick<Workshop, "state" | "exec" | "ensureStarted" | "harvestReady">; preferred(): WriterAgent; installed(a: WriterAgent): Promise<boolean>; now?(): number }) {
  const now = o.now ?? Date.now;
  // The in-flight promise is cached, so parallel cold calls share one status exec; a failed check is not kept.
  const cache = new Map<WriterAgent, { at: number; in: Promise<boolean> }>();
  // The image carries no CLI: one not downloaded yet is never exec'd for its status; its sign-in is unknown until the write's
  // own cli.ensure downloads it (not cached: a download may follow).
  const signedIn = (a: WriterAgent): Promise<boolean> => {
    const hit = cache.get(a);
    if (hit && now() - hit.at < TTL_MS) return hit.in;
    const account = AGENT_ACCOUNTS.find((x) => x.id === a)!;
    const entry = { at: now(), in: o.workshop.exec(account.status).then((r) => account.parse(r).loggedIn) };
    cache.set(a, entry);
    const forget = () => void (cache.get(a) === entry && cache.delete(a));
    entry.in = entry.in.catch(() => (forget(), false));
    return entry.in;
  };
  const choice = {
    /** `exclude`: agents whose call answered "not signed in" while their status still says signed in (a dead token). */
    async agent(exclude?: ReadonlySet<WriterAgent>): Promise<WriterAgent | "workshop-stopped" | null> {
      if ((await o.workshop.state()) !== "started") return "workshop-stopped";
      const first = o.preferred();
      const agents = ([first, first === "claude" ? "codex" : "claude"] as const).filter((a) => !exclude?.has(a));
      const absent: WriterAgent[] = [];
      for (const a of agents) {
        if (!(await o.installed(a))) absent.push(a);
        else if (await signedIn(a)) return a;
      }
      // Sign-in unknown: tried after the signed-in ones; a signed-out answer excludes it like a dead token. Only the
      // preferred agent's CLI downloads for a write: never ~170 MB for the other one, maybe signed in nowhere.
      return absent.includes(first) ? first : null;
    },
    async wakeAgent(exclude?: ReadonlySet<WriterAgent>): Promise<WriterAgent | "workshop-stopped" | null> {
      // A machine the user removed, or one failing, waits for them: a background write (a watch) never installs or boots it.
      // Ressac's machine up with its container stopped (a widget's harvest woke it) starts the workshop too; Docker's never.
      if ((await o.workshop.state()) !== "started" && (await o.workshop.harvestReady())) await startedWithin(o.workshop.ensureStarted(), null); // still stopped: agent says so
      return choice.agent(exclude);
    },
    /** For the host writer, without starting anything: signed in, unknown but the machine can wake for a write, or why not. */
    async usable(a: WriterAgent): Promise<CliState> {
      const s = await o.workshop.state();
      const installed = await o.installed(a);
      // Not downloaded: only the preferred agent's CLI downloads for a write (see `agent`).
      if (!installed && a !== o.preferred()) return "signed-out";
      if (s === "started" && !installed) return "wakeable"; // sign-in unknown, the write downloads it
      if (s === "started") return (await signedIn(a)) ? "signed-in" : "signed-out";
      // harvestReady: Ressac's machine stopped, or up with its container stopped; never Docker's.
      return (await o.workshop.harvestReady()) ? "wakeable" : "stopped";
    },
    reset: () => cache.clear(),
    signedOut: (a: WriterAgent) => void cache.delete(a),
  };
  return choice;
}

/** A CLI's state for the writer: `wakeable` = sign-in unknown, the machine can start for a write; `stopped` = it cannot. */
export type CliState = "signed-in" | "signed-out" | "wakeable" | "stopped";
type Via = "subscription" | "api" | "ollama";
type Path = { agent: WriterAgent; via: Via; e: ClaudeEngine | CodexEngine; key?: string } | { agent: "own"; via: "api" | "ollama"; e: OwnEngine; key?: string };
/** A writer as Réglages names it: `model` for « Votre modèle ». */
export type WriterShown = { agent: WriterChoice; via: Via; model?: string; online?: true };
/** « Votre modèle » off this Mac: an API elsewhere, or an Ollama cloud model (by its name when no check said so). */
const ownOnlineByRule = (e: OwnEngine) => (e.kind === "api" ? remoteHost(e.apiUrl) !== null : /[-:]cloud$/.test(e.ollamaModel));
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
};

/**
 * The writer with the agents' engines (Réglages › Agent). « Automatique »: first a path known to work on either agent
 * (its API key, its Ollama, its signed-in CLI), the preferred agent first; then a CLI whose machine can wake; then
 * « Votre modèle » when it is set and runs on this Mac (an online one writes only when chosen). A writer chosen in Réglages (`chosen`) goes first while usable; unusable, the write
 * goes on « Automatique » (never refused for the choice); not answering, see `writer`. The key goes in a header only, and
 * is cut out of any answer quoted in an error; « Votre modèle »'s key only to the origin it was saved for.
 */
export function createHostWriter(o: {
  preferred(): WriterAgent;
  engine(a: WriterAgent): ClaudeEngine | CodexEngine;
  readKey(a: WriterAgent): Promise<string | null>;
  /** The subscription CLI writing as this agent only. */
  cli(a: WriterAgent): Writer;
  cliUsable(a: WriterAgent): Promise<CliState>;
  /** The writer chosen in Réglages › Agent; null (or absent): « Automatique ». */
  chosen?(): WriterChoice | null;
  /** « Votre modèle » (Réglages › Agent) and its key with the origin it was saved for. */
  own?(): OwnEngine;
  readOwnKey?(): Promise<OwnKey | null>;
  /** « Modèle de rédaction »: the model « Votre modèle » writes with; "" (or absent): the agent's. */
  ownWriterModel?(): string;
  /** Ollama's own answer for « Votre modèle » on Ollama: the cloud host it sends to, null when on this Mac (host/own-model.ts checkOwnModel). */
  ownCloud?(e: OwnEngine): Promise<string | null>;
  /** « Votre modèle » sends its messages off this Mac (the own agent's « en ligne »); default: by its address or cloud name. */
  ownOnline?(e: OwnEngine): boolean;
  fetch?: typeof fetch;
  locale(): string;
  now?(): number;
}): Writer & {
  /** For Réglages: the path a write takes now, every usable writer (the choice), and the chosen one when it is unusable. */
  shown(): Promise<{ path: WriterShown | "workshop-stopped" | null; choices: WriterShown[]; unavailable: WriterChoice | null; silentLocal?: true }>;
} {
  const t = (id: string, args?: Record<string, string>) => new Error(say(o.locale(), id, args));
  const agentsInOrder = () => {
    const first = o.preferred();
    return [first, first === "claude" ? "codex" : "claude"] as const;
  };
  /** One agent's path when it works without waking anything, else its CLI's state (subscription) or null. */
  const pathOf = async (agent: WriterAgent): Promise<Path | CliState | null> => {
    const e = o.engine(agent);
    if (e.kind === "api") {
      // Off Anthropic's and OpenAI's own hosts, the user's model is needed.
      const known = !apiUrlProblem(e.apiUrl) && (e.apiModel || hostOf(e.apiUrl) === (agent === "claude" ? "api.anthropic.com" : "api.openai.com"));
      const key = known ? await o.readKey(agent) : null;
      return key ? { agent, via: "api", e, key } : null;
    }
    if (e.kind === "ollama") return hostOf(e.ollamaUrl) && e.ollamaModel ? { agent, via: "ollama", e } : null;
    const s = await o.cliUsable(agent);
    return s === "signed-in" ? { agent, via: "subscription", e } : s;
  };
  /** « Votre modèle » when set: Ollama on this Mac (its own rule), or an API with a valid address and a model. */
  const ownPath = (): Path | null => {
    const agentOwn = o.own?.();
    if (!agentOwn) return null;
    const model = o.ownWriterModel?.();
    const e = model ? { ...agentOwn, [agentOwn.kind === "ollama" ? "ollamaModel" : "apiModel"]: model } : agentOwn;
    if (e.kind === "ollama") return e.ollamaModel && isOnMac(e.ollamaUrl) ? { agent: "own", via: "ollama", e } : null;
    return e.apiModel && !apiUrlProblem(e.apiUrl) ? { agent: "own", via: "api", e } : null;
  };
  /** Ollama's answer per setting: a cloud model copied under a plain name passes the name rule. Not kept when the check fails. */
  const clouds = new Map<string, string | null>();
  const checkCloud = async () => {
    const p = ownPath();
    if (p?.agent !== "own" || p.via !== "ollama" || !o.ownCloud || clouds.has(JSON.stringify(p.e))) return;
    try {
      clouds.set(JSON.stringify(p.e), await o.ownCloud(p.e));
    } catch {
      // Ollama down or the model missing: the write fails the same way; the name rule meanwhile.
    }
  };
  const online = (e: OwnEngine) => (e.kind === "ollama" && !!clouds.get(JSON.stringify(e))) || (o.ownOnline ?? ownOnlineByRule)(e);
  const shownOf = (p: Path): WriterShown =>
    p.agent === "own" ? { agent: "own", via: p.via, model: p.via === "ollama" ? p.e.ollamaModel : p.e.apiModel, ...(online(p.e) ? { online: true as const } : {}) } : { agent: p.agent, via: p.via };
  /** « Votre modèle » for « Automatique »: only on this Mac. */
  const localOwn = (): Path | null => {
    const p = ownPath();
    return p?.agent === "own" && !online(p.e) ? p : null;
  };
  /** This Mac or the local network (`onLan`: .local, private and loopback addresses, by name and literal address only). */
  const localUrl = (url: string): boolean => {
    try {
      return isOnMac(url) || onLan(new URL(url).host);
    } catch {
      return false;
    }
  };
  /** The path keeps the prompt off the internet: this Mac or the local network, and not an Ollama cloud model. */
  const isLocal = (p: Path): boolean =>
    p.agent === "own"
      ? !online(p.e) || (p.via === "api" && localUrl(p.e.apiUrl))
      : p.via === "ollama"
        ? // shortcut: an agent's cloud model is known by its name only (« Votre modèle » has the host's real check); a cloud model copied under another name counts as local, check /api/show if that matters.
          localUrl(p.e.ollamaUrl) && !/[-:]cloud$/.test(p.e.ollamaModel)
        : p.via === "api" && localUrl(p.e.apiUrl);
  /** For a local chosen writer that does not answer: another local writer only (never online, never a waking CLI). */
  const localFallback = async (not: WriterChoice): Promise<Path | null> => {
    for (const agent of agentsInOrder()) {
      const p = agent === not ? null : await pathOf(agent);
      if (p && typeof p === "object" && isLocal(p)) return p;
    }
    const own = not === "own" ? null : ownPath();
    return own && isLocal(own) ? own : null;
  };
  const automatic = async (): Promise<Path | "workshop-stopped" | null> => {
    const clis = new Map<WriterAgent, CliState>();
    for (const agent of agentsInOrder()) {
      const p = await pathOf(agent);
      if (p && typeof p === "object") return p;
      if (p) clis.set(agent, p);
    }
    for (const agent of agentsInOrder()) if (clis.get(agent) === "wakeable") return { agent, via: "subscription", e: o.engine(agent) };
    return localOwn() ?? ([...clis.values()].includes("stopped") ? "workshop-stopped" : null);
  };
  /** The chosen writer's path while usable (a CLI whose machine can wake counts), else null. */
  const chosenPath = async (c: WriterChoice): Promise<Path | null> => {
    if (c === "own") return ownPath();
    const p = await pathOf(c);
    return p && typeof p === "object" ? p : p === "wakeable" ? { agent: c, via: "subscription", e: o.engine(c) } : null;
  };
  /** The chosen writer whose last write got no answer, until one through it succeeds: Réglages says it is unavailable. */
  let unanswered: WriterChoice | null = null;
  let unansweredAt = 0;
  let unansweredErr: unknown = null;
  /** The settings the silent writer had: changed in Réglages, it is asked again at once. */
  let unansweredEngine = "";
  const now = o.now ?? Date.now;
  /** The chosen writer is in its minute of silence, with the settings it had then. */
  const silent = (c: WriterChoice, p: Path) => unanswered === c && unansweredEngine === JSON.stringify(p.e) && now() - unansweredAt < SILENT_BACKOFF_MS;

  const call = async (p: Path, prompt: string, json: boolean, caller?: AbortSignal): Promise<unknown> => {
    const { agent, via, e } = p;
    const own = agent === "own" ? (via === "api" ? await ownKey(e.apiUrl) : "") : null;
    const key = own ?? p.key ?? "";
    const system = writerSystemPrompt(json);
    const trim = (u: string) => u.replace(/\/$/, "");
    const [url, headers, body] =
      own !== null
        ? via === "ollama"
          ? [`${ollamaBase(e.ollamaUrl)}/api/chat`, {}, { model: e.ollamaModel, stream: false, keep_alive: "1m", messages: [{ role: "system", content: system }, { role: "user", content: prompt }], ...(json ? { format: "json" } : {}) }]
          : [`${trim(e.apiUrl)}/chat/completions`, own ? { authorization: `Bearer ${own}` } : {}, { model: e.apiModel, messages: [{ role: "system", content: system }, { role: "user", content: prompt }] }]
        : via === "ollama"
        ? [`${trim(withoutV1(macSideUrl(e.ollamaUrl)))}/api/chat`, {}, { model: e.ollamaModel, stream: false, keep_alive: "1m", messages: [{ role: "system", content: system }, { role: "user", content: prompt }], ...(json ? { format: "json" } : {}) }]
        : agent === "claude"
          ? [`${trim(withoutV1(e.apiUrl))}/v1/messages`, { "x-api-key": key, "anthropic-version": "2023-06-01" }, { model: hostOf(e.apiUrl) === "api.anthropic.com" ? "claude-haiku-4-5" : e.apiModel, max_tokens: 4096, system, messages: [{ role: "user", content: prompt }] }]
          : [`${trim(e.apiUrl)}/responses`, { authorization: `Bearer ${key}` }, { model: hostOf(e.apiUrl) === "api.openai.com" ? CODEX_WRITER_MODEL : e.apiModel, instructions: system, input: prompt }];
    // shortcut: a hung (not stopped) local server holds each in-flight call its full 5 minutes, up to the kernel's 4 AI slots; abort the others on the first timeout if that shows.
    const signal = AbortSignal.any([...(caller ? [caller] : []), AbortSignal.timeout(isLocal(p) ? LOCAL_WRITER_TIMEOUT_MS : WRITER_TIMEOUT_MS)]);
    // Only the status and a key-free tail of the answer are quoted.
    const failed = (reason: string) => t("kernel-writer-failed", { reason: (key ? reason.split(key).join("…") : reason).trim().slice(-300) });
    let status = 0;
    let raw = "";
    let out: { content?: { text?: string }[]; output_text?: string; output?: { content?: { text?: string }[] }[]; message?: { content?: string }; choices?: { message?: { content?: string } }[] } = {};
    try {
      // No redirect: fetch keeps a custom header (x-api-key) on a cross-origin hop.
      const res = await (o.fetch ?? fetch)(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), redirect: "error", signal });
      status = res.status;
      if (res.ok) out = await res.json();
      else raw = await res.text();
    } catch (err) {
      // A caller's stop stays a stop; a timeout, a network error or an unreadable body reads as a failure.
      if (caller?.aborted) throw caller.reason ?? err;
      // No answer at all (refused, timed out): the chosen writer may yield to « Automatique ».
      throw Object.assign(failed(err instanceof Error ? err.message : String(err)), { unanswered: status === 0, timedOut: (err as Error)?.name === "TimeoutError" });
    }
    if (status === 401 || status === 403) throw failed(say(o.locale(), "kernel-writer-key-refused"));
    if (status === 429) throw t("kernel-writer-limit-api");
    if (status < 200 || status >= 300) throw Object.assign(failed(`HTTP ${status} ${raw}`), { unanswered: status >= 500 });
    const texts = (xs?: { text?: string }[]) => (xs ?? []).map((x) => x.text ?? "").join("");
    const text = (
      via === "ollama"
        ? (out.message?.content ?? "")
        : agent === "own"
          ? (out.choices?.[0]?.message?.content ?? "")
          : agent === "claude"
            ? texts(out.content)
            : (out.output_text ?? (out.output ?? []).map((x) => texts(x.content)).join(""))
    ).trim();
    return json ? parseWriterJson(text) : text;
  };

  /** « Votre modèle »'s key, only toward the origin it was saved for: saved for another one, the write fails and says so ("" when none is saved). */
  const ownKey = async (url: string): Promise<string> => keyOrThrow(url, (await o.readOwnKey?.()) ?? null) ?? "";
  const write = (p: Path, r: Parameters<Writer>[0]) => (p.agent !== "own" && p.via === "subscription" ? o.cli(p.agent)(r) : call(p, r.prompt, !!r.json, r.signal));
  const writer = async (r: Parameters<Writer>[0]) => {
    if (r.images?.length) throw t("kernel-writer-images");
    await checkCloud();
    const c = o.chosen?.() ?? null;
    const chosen = c ? await chosenPath(c) : null;
    if (chosen) {
      // A local choice never yields to an online writer (the prompt holds widget data, mail summaries): only to another
      // local one, else the write fails and says so. An online choice yields to « Automatique » (never an online « Votre modèle »).
      const fallback = async (err: unknown) => {
        if (isLocal(chosen)) {
          const l = await localFallback(c!);
          if (!l) throw (err as { timedOut?: boolean }).timedOut ? t("kernel-writer-local-slow", { minutes: String(LOCAL_WRITER_TIMEOUT_MS / 60_000) }) : t("kernel-writer-local-silent");
          return write(l, r);
        }
        const a = await automatic();
        if (!a || a === "workshop-stopped" || a.agent === chosen.agent) throw err;
        return write(a, r);
      };
      // shortcut: a fixed back-off, not exponential; enough for a stopped Ollama, upgrade if a server flaps for minutes.
      const engine = JSON.stringify(chosen.e);
      if (silent(c!, chosen)) return fallback(unansweredErr);
      try {
        const out = await write(chosen, r);
        if (unanswered === c) unanswered = null;
        return out;
      } catch (err) {
        // Configured but not answering (refused, timeout, 5xx): this write, and the next ones for a minute, take the
        // fallback. An answer about the request (4xx, bad JSON) stays its error.
        if (!(err as { unanswered?: boolean }).unanswered || r.signal?.aborted) throw err;
        [unanswered, unansweredAt, unansweredErr, unansweredEngine] = [c, now(), err, engine];
        return fallback(err);
      }
    }
    const p = await automatic();
    if (p === "workshop-stopped") throw t("kernel-writer-workshop-stopped");
    if (!p) throw t("kernel-writer-none");
    if (p.agent === "own" || p.via !== "subscription") return write(p, r);
    try {
      return await write(p, r);
    } catch (err) {
      // A CLI taken on its machine waking (sign-in unknown) may turn out signed out, or its workshop may not start:
      // « Votre modèle » on this Mac writes instead. Any other failure (limit, the CLI's own error) stays.
      const own = localOwn();
      const msg = (err as Error)?.message;
      if (!own || r.signal?.aborted || (msg !== t("kernel-writer-none").message && msg !== t("kernel-writer-workshop-stopped").message)) throw err;
      return write(own, r);
    }
  };
  return Object.assign(writer, {
    shown: async () => {
      await checkCloud();
      const c = o.chosen?.() ?? null;
      const usable = c ? await chosenPath(c) : null;
      // As the writes: silent only for its minute and with the settings it had (another model is asked at once).
      const quiet = !!usable && silent(c!, usable);
      const chosen = usable && !quiet ? usable : null;
      // A silent local choice yields only to another local writer (see `writer`), never to « Automatique ».
      const silentLocal = quiet && isLocal(usable!);
      const path = chosen ?? (silentLocal ? await localFallback(c!) : await automatic());
      const choices: WriterShown[] = [];
      for (const agent of agentsInOrder()) {
        const p = await chosenPath(agent);
        if (p) choices.push(shownOf(p));
      }
      const own = ownPath();
      if (own) choices.push(shownOf(own));
      return { path: path && typeof path === "object" ? shownOf(path) : path, choices, unavailable: c && !chosen ? c : null, ...(silentLocal ? { silentLocal: true as const } : {}) };
    },
  });
}
