import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { createHostWriter, createWriterChoice, type CliState } from "../host/writer";
import { CODEX_WRITER_MODEL, SYSTEM_PROMPT, say } from "../../../packages/kernel/src/index.ts";
import { DEFAULT_CLAUDE_ENGINE, DEFAULT_CODEX_ENGINE, DEFAULT_OWN_ENGINE, type ClaudeEngine, type CodexEngine, type OwnEngine } from "../shared/settings";

const setup = (state: string, loggedIn: Record<string, boolean>, preferred: "claude" | "codex" = "claude", harvestReady = true, installed = ["claude", "codex"]) => {
  const calls: string[] = [];
  let t = 0;
  const choice = createWriterChoice({
    workshop: {
      state: async () => state as never,
      harvestReady: async () => harvestReady,
      ensureStarted: async () => {
        calls.push("ensureStarted");
        state = "started";
        return "started";
      },
      exec: async (argv) => {
        calls.push(argv[0]!);
        const a = argv[0]!;
        return a === "claude"
          ? { code: 0, stdout: JSON.stringify({ loggedIn: loggedIn.claude }), stderr: "" }
          : { code: 0, stdout: loggedIn.codex ? "Logged in using ChatGPT" : "Not logged in", stderr: "" };
      },
    },
    preferred: () => preferred,
    installed: async (a) => installed.includes(a),
    now: () => t,
  });
  return { choice, calls, advance: (ms: number) => (t += ms) };
};

describe("writer choice", () => {
  it("takes the preferred agent when signed in", async () => {
    expect(await setup("started", { claude: true, codex: true }).choice.agent()).toBe("claude");
  });
  it("falls back to the other agent", async () => {
    expect(await setup("started", { claude: false, codex: true }).choice.agent()).toBe("codex");
  });
  it("skips the excluded agents even when their status says signed in (a dead token)", async () => {
    const s = setup("started", { claude: true, codex: true });
    expect(await s.choice.agent(new Set(["claude"]))).toBe("codex");
    expect(await s.choice.agent(new Set(["claude", "codex"]))).toBeNull();
  });
  it("a CLI not downloaded is never exec'd: sign-in unknown, after a signed-in one", async () => {
    const s = setup("started", { claude: true, codex: true }, "claude", true, ["codex"]);
    expect(await s.choice.agent()).toBe("codex");
    expect(await s.choice.usable("claude")).toBe("wakeable");
    expect(s.calls).toEqual(["codex"]);
    const none = setup("started", {}, "claude", true, []);
    expect(await none.choice.agent()).toBe("claude");
    expect(await none.choice.agent(new Set(["claude"]))).toBeNull(); // the other agent's CLI is never downloaded
    expect(none.calls).toEqual([]);
  });
  it("only the preferred agent's CLI counts when not downloaded", async () => {
    const s = setup("started", { claude: false }, "claude", true, ["claude"]);
    expect(await s.choice.usable("codex")).toBe("signed-out");
    expect(await s.choice.agent()).toBeNull();
    expect(await setup("machine-stopped", {}, "claude", true, []).choice.usable("codex")).toBe("signed-out");
  });
  it("a CLI not downloaded: wakeable when the machine can wake, else stopped", async () => {
    const m = setup("machine-stopped", {}, "claude", true, []);
    expect(await m.choice.usable("claude")).toBe("wakeable");
    expect(await m.choice.wakeAgent()).toBe("claude");
    expect(m.calls).toEqual(["ensureStarted"]);
    expect(await setup("machine-stopped", {}, "claude", false, []).choice.usable("claude")).toBe("stopped");
  });
  it("is null when both are signed out", async () => {
    expect(await setup("started", {}).choice.agent()).toBeNull();
  });
  it("says the workshop is stopped, without exec, when it is not running", async () => {
    const s = setup("stopped", { claude: true });
    expect(await s.choice.agent()).toBe("workshop-stopped");
    expect(s.calls).toEqual([]);
  });
  it("a stopped machine: the display never starts it, a write does", async () => {
    const s = setup("machine-stopped", { claude: true });
    expect(await s.choice.agent()).toBe("workshop-stopped");
    expect(s.calls).toEqual([]);
    expect(await s.choice.wakeAgent()).toBe("claude");
    expect(s.calls).toEqual(["ensureStarted", "claude"]);
  });
  it("a background write never reinstalls a removed machine nor boots a failing one: it says the workshop is stopped", async () => {
    const s = setup("machine-stopped", { claude: true }, "claude", false);
    expect(await s.choice.wakeAgent()).toBe("workshop-stopped");
    expect(s.calls).toEqual([]);
  });
  it("a write waits at most a minute for the machine (a first image build takes minutes), then says it is stopped", async () => {
    vi.useFakeTimers();
    try {
      const choice = createWriterChoice({
        workshop: { state: async () => "machine-stopped" as never, harvestReady: async () => true, ensureStarted: () => new Promise(() => {}), exec: async () => ({ code: 1, stdout: "", stderr: "" }) },
        preferred: () => "claude",
        installed: async () => true,
      });
      const answer = choice.wakeAgent();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await answer).toBe("workshop-stopped");
    } finally {
      vi.useRealTimers();
    }
  });
  it("a write on a stopped Docker workshop does not start it", async () => {
    const s = setup("stopped", { claude: true }, "claude", false);
    expect(await s.choice.wakeAgent()).toBe("workshop-stopped");
    expect(s.calls).toEqual([]);
  });
  it("does not keep a failed check, and shares one exec between parallel calls", async () => {
    let n = 0;
    const choice = createWriterChoice({
      workshop: { state: async () => "started" as never, harvestReady: async () => true, ensureStarted: async () => "started", exec: async (argv) => { if (argv[0] === "codex") return { code: 0, stdout: "Not logged in", stderr: "" }; n++; if (n === 1) throw new Error("boom"); return { code: 0, stdout: JSON.stringify({ loggedIn: true }), stderr: "" }; } },
      preferred: () => "claude",
      installed: async () => true,
    });
    expect(await choice.agent()).toBeNull();
    const two = await Promise.all([choice.agent(), choice.agent()]);
    expect(two).toEqual(["claude", "claude"]);
    expect(n).toBe(2);
  });
  it("usable: signed in or out when started, wakeable only when a write may start the machine, else stopped", async () => {
    expect(await setup("started", { claude: true }).choice.usable("claude")).toBe("signed-in");
    expect(await setup("started", { claude: false }).choice.usable("claude")).toBe("signed-out");
    const m = setup("machine-stopped", { claude: true });
    expect(await m.choice.usable("claude")).toBe("wakeable");
    expect(m.calls).toEqual([]);
    expect(await setup("machine-stopped", {}, "claude", false).choice.usable("claude")).toBe("stopped");
    expect(await setup("stopped", {}, "claude", false).choice.usable("claude")).toBe("stopped");
  });
  it("Ressac's machine up with its container stopped (after a widget's harvest woke it): a write starts the workshop, never « Votre modèle » first", async () => {
    for (const state of ["stopped", "absent"]) {
      const s = setup(state, { claude: true });
      expect(await s.choice.usable("claude")).toBe("wakeable");
      expect(s.calls).toEqual([]);
      expect(await s.choice.wakeAgent()).toBe("claude");
      expect(s.calls).toEqual(["ensureStarted", "claude"]);
    }
  });
  it("caches 5 minutes, then reset or signedOut check again", async () => {
    const s = setup("started", { claude: true });
    await s.choice.agent();
    await s.choice.agent();
    expect(s.calls).toEqual(["claude"]);
    s.choice.reset();
    await s.choice.agent();
    s.choice.signedOut("claude");
    await s.choice.agent();
    expect(s.calls).toHaveLength(3);
    s.advance(5 * 60_000 + 1);
    await s.choice.agent();
    expect(s.calls).toHaveLength(4);
  });
});

// A test key, not a secret: it must not leak into any error text.
const KEY = "test-key-camille-aubrac";
const hostWriter = (o: {
  claude?: Partial<ClaudeEngine>;
  codex?: Partial<CodexEngine>;
  keys?: Partial<Record<"claude" | "codex", string>>;
  clis?: Partial<Record<"claude" | "codex", CliState>>;
  preferred?: "claude" | "codex";
  answer?: (url: string, init: RequestInit) => Response | Promise<Response>;
  fetchFails?: Error;
  chosen?: "claude" | "codex" | "own" | null;
  own?: Partial<OwnEngine>;
  ownKey?: { secret: string; origin: string };
  writerModel?: string;
  ownCloud?: (e: OwnEngine) => Promise<string | null>;
  now?: () => number;
}) => {
  const requests: { url: string; headers: Record<string, string>; body: any }[] = [];
  const cli = vi.fn((a: "claude" | "codex") => async () => `from the ${a} cli`);
  const w = createHostWriter({
    preferred: () => o.preferred ?? "claude",
    engine: (a) => (a === "claude" ? { ...DEFAULT_CLAUDE_ENGINE, ...o.claude } : { ...DEFAULT_CODEX_ENGINE, ...o.codex }),
    readKey: async (a) => o.keys?.[a] ?? null,
    cli,
    cliUsable: async (a) => o.clis?.[a] ?? "signed-out",
    chosen: () => o.chosen ?? null,
    own: () => ({ ...DEFAULT_OWN_ENGINE, ...o.own }),
    readOwnKey: async () => o.ownKey ?? null,
    ownWriterModel: () => o.writerModel ?? "",
    ownCloud: o.ownCloud,
    fetch: (async (url: string, init: RequestInit) => {
      requests.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
      if (o.fetchFails) throw o.fetchFails;
      return (await o.answer?.(url, init)) ?? Response.json({});
    }) as typeof fetch,
    locale: () => "fr",
    now: o.now,
  });
  return { w, requests, cli };
};

describe("host writer", () => {
  it("a subscription CLI not downloaded yet: written via the subscription when the machine can wake, else the workshop text", async () => {
    for (const [harvestReady, expected] of [[true, "subscription"], [false, null]] as const) {
      const { choice, calls } = setup("machine-stopped", {}, "claude", harvestReady, []);
      const cli = vi.fn(() => async () => "ok");
      const w = createHostWriter({ preferred: () => "claude", engine: (a) => (a === "claude" ? DEFAULT_CLAUDE_ENGINE : DEFAULT_CODEX_ENGINE), readKey: async () => null, cli, cliUsable: choice.usable, locale: () => "fr" });
      if (expected) {
        expect((await w.shown()).path).toEqual({ agent: "claude", via: "subscription" });
        expect(await w({ prompt: "P" })).toBe("ok");
      } else {
        expect((await w.shown()).path).toBe("workshop-stopped");
        await expect(w({ prompt: "P" })).rejects.toThrow(say("fr", "kernel-writer-workshop-stopped"));
      }
      expect(calls.filter((c) => c !== "ensureStarted")).toEqual([]); // no status exec of a missing binary
    }
  });
  it("never downloads the other agent's CLI: preferred signed out, other not downloaded", async () => {
    const { choice } = setup("started", { claude: false }, "claude", true, ["claude"]);
    const cli = vi.fn(() => async () => "ok");
    const w = createHostWriter({ preferred: () => "claude", engine: (a) => (a === "claude" ? DEFAULT_CLAUDE_ENGINE : DEFAULT_CODEX_ENGINE), readKey: async () => null, cli, cliUsable: choice.usable, locale: () => "fr" });
    expect((await w.shown()).path).toBeNull();
    await expect(w({ prompt: "P" })).rejects.toThrow(say("fr", "kernel-writer-none"));
    expect(cli).not.toHaveBeenCalled();
  });
  it("Claude API uses Haiku on Anthropic and the user's model elsewhere", async () => {
    const answer = () => Response.json({ content: [{ type: "text", text: "Bon" }, { type: "text", text: "jour" }] });
    const a = hostWriter({ claude: { kind: "api", apiUrl: "https://api.anthropic.com/v1", apiModel: "claude-opus" }, keys: { claude: KEY }, answer });
    expect(await a.w({ prompt: "P" })).toBe("Bonjour");
    expect(a.requests[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(a.requests[0]!.headers).toMatchObject({ "x-api-key": KEY, "anthropic-version": "2023-06-01" });
    expect(a.requests[0]!.body).toEqual({ model: "claude-haiku-4-5", max_tokens: 4096, system: SYSTEM_PROMPT, messages: [{ role: "user", content: "P" }] });
    const b = hostWriter({ claude: { kind: "api", apiUrl: "https://llm.example.com", apiModel: "mon-modele" }, keys: { claude: KEY }, answer });
    await b.w({ prompt: "P" });
    expect(b.requests[0]!.url).toBe("https://llm.example.com/v1/messages");
    expect(b.requests[0]!.body.model).toBe("mon-modele");
  });
  it("Codex API posts to /responses", async () => {
    const s = hostWriter({
      preferred: "codex",
      codex: { kind: "api", apiUrl: "https://api.openai.com/v1", apiModel: "gpt-big" },
      keys: { codex: KEY },
      answer: () => Response.json({ output: [{ content: [{ text: '```json\n{"a":1}\n```' }] }] }),
    });
    expect(await s.w({ prompt: "P", json: true })).toEqual({ a: 1 });
    expect(s.requests[0]!.url).toBe("https://api.openai.com/v1/responses");
    expect(s.requests[0]!.headers).toMatchObject({ authorization: `Bearer ${KEY}` });
    expect(s.requests[0]!.body.model).toBe(CODEX_WRITER_MODEL);
    expect(s.requests[0]!.body.input).toBe("P");
    expect(s.requests[0]!.body.instructions.startsWith(SYSTEM_PROMPT)).toBe(true);
    expect(s.requests[0]!.body.instructions.length).toBeGreaterThan(SYSTEM_PROMPT.length);
  });
  it("Ollama posts format json when asked", async () => {
    const s = hostWriter({ claude: { kind: "ollama", ollamaUrl: "http://host.docker.internal:11434", ollamaModel: "gemma" }, answer: () => Response.json({ message: { content: '{"b":2}' } }) });
    expect(await s.w({ prompt: "P", json: true })).toEqual({ b: 2 });
    expect(s.requests[0]!.url).toBe("http://127.0.0.1:11434/api/chat");
    expect(s.requests[0]!.body).toMatchObject({ model: "gemma", stream: false, keep_alive: "1m", format: "json", messages: [{ role: "system" }, { role: "user", content: "P" }] });
    await s.w({ prompt: "Q" });
    expect(s.requests[1]!.body.format).toBeUndefined();
  });
  it("no key falls back to the other agent's subscription", async () => {
    const s = hostWriter({ claude: { kind: "api", apiUrl: "https://api.anthropic.com" }, clis: { codex: "signed-in" } });
    expect(await s.w({ prompt: "P" })).toBe("from the codex cli");
    expect(s.requests).toEqual([]);
    expect((await s.w.shown()).path).toEqual({ agent: "codex", via: "subscription" });
    await expect(hostWriter({}).w({ prompt: "P" })).rejects.toThrow("Connectez Claude Code ou Codex");
  });
  it("429 reads as the limit", async () => {
    const s = hostWriter({ claude: { kind: "api", apiUrl: "https://api.anthropic.com" }, keys: { claude: KEY }, answer: () => new Response("", { status: 429 }) });
    await expect(s.w({ prompt: "P" })).rejects.toThrow("Limite d'usage de votre clé d'API");
    const r = hostWriter({ claude: { kind: "api", apiUrl: "https://api.anthropic.com" }, keys: { claude: KEY }, answer: () => new Response("", { status: 401 }) });
    await expect(r.w({ prompt: "P" })).rejects.toThrow("clé refusée");
    const f = hostWriter({ claude: { kind: "api", apiUrl: "https://api.anthropic.com" }, keys: { claude: KEY }, answer: () => new Response("", { status: 403 }) });
    await expect(f.w({ prompt: "P" })).rejects.toThrow("clé refusée");
  });
  it("429 on a key or Ollama names the API limit, not the subscription", async () => {
    const s = hostWriter({ claude: { kind: "ollama", ollamaModel: "gemma" }, answer: () => new Response("", { status: 429 }) });
    await expect(s.w({ prompt: "P" })).rejects.toThrow("clé d'API ou de votre Ollama");
  });
  it("the key is in no error text", async () => {
    const s = hostWriter({ claude: { kind: "api", apiUrl: "https://api.anthropic.com" }, keys: { claude: KEY }, answer: () => new Response(`bad key ${KEY}`, { status: 500 }) });
    const e = (await s.w({ prompt: "P" }).catch((x: unknown) => x)) as Error;
    expect(e.message).toContain("500");
    expect(e.message).not.toContain(KEY);
    expect(String(e.stack)).not.toContain(KEY);
    const f = hostWriter({ claude: { kind: "api", apiUrl: "https://api.anthropic.com" }, keys: { claude: KEY }, fetchFails: new Error(`connect refused, header ${KEY}`) });
    const g = (await f.w({ prompt: "P" }).catch((x: unknown) => x)) as Error;
    expect(g.message).toContain("connect refused");
    expect(g.message).not.toContain(KEY);
  });
  it("a CLI of unknown sign-in yields to the other agent's key, and is taken when nothing else works", async () => {
    const s = hostWriter({ clis: { claude: "wakeable" }, codex: { kind: "api", apiUrl: "https://api.openai.com/v1" }, keys: { codex: KEY } });
    expect((await s.w.shown()).path).toEqual({ agent: "codex", via: "api" });
    const t = hostWriter({ clis: { claude: "stopped", codex: "wakeable" } });
    expect((await t.w.shown()).path).toEqual({ agent: "codex", via: "subscription" });
    expect(await t.w({ prompt: "P" })).toBe("from the codex cli");
  });
  it("« Automatique »: a woken CLI found signed out (or its workshop still stopped) yields to « Votre modèle » on this Mac", async () => {
    for (const id of ["kernel-writer-none", "kernel-writer-workshop-stopped"]) {
      const s = hostWriter({ clis: { claude: "wakeable" }, own: { kind: "ollama", ollamaUrl: "http://localhost:11434", ollamaModel: "qwen" }, answer: () => Response.json({ message: { content: "from ollama" } }) });
      s.cli.mockImplementation(() => async () => { throw new Error(say("fr", id)); });
      expect(await s.w({ prompt: "P" })).toBe("from ollama");
    }
    const failing = hostWriter({ clis: { claude: "wakeable" }, own: { kind: "ollama", ollamaUrl: "http://localhost:11434", ollamaModel: "qwen" } });
    failing.cli.mockImplementation(() => async () => { throw new Error("quota"); });
    await expect(failing.w({ prompt: "P" })).rejects.toThrow("quota");
    expect(failing.requests).toEqual([]);
  });
  it("a workshop that cannot start, with no key, says so", async () => {
    const s = hostWriter({ clis: { claude: "stopped", codex: "stopped" } });
    expect((await s.w.shown()).path).toBe("workshop-stopped");
    await expect(s.w({ prompt: "P" })).rejects.toThrow("L'atelier de l'agent n'est pas démarré");
  });
  it("an unparsable Ollama address is not configured", async () => {
    const s = hostWriter({ claude: { kind: "ollama", ollamaUrl: "pas une adresse", ollamaModel: "gemma" } });
    expect((await s.w.shown()).path).toBeNull();
    await expect(s.w({ prompt: "P" })).rejects.toThrow("Connectez Claude Code ou Codex");
  });
  it("a timeout or a stop during the body read is not swallowed; a non-JSON body is a failure", async () => {
    const slowBody = (_u: string, init: RequestInit) =>
      ({ ok: true, status: 200, json: () => new Promise((_, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason))) }) as unknown as Response;
    const timeout = new AbortController();
    const spy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    try {
      const s = hostWriter({ claude: { kind: "ollama", ollamaModel: "gemma" }, answer: slowBody });
      const p = s.w({ prompt: "P" });
      await vi.waitFor(() => expect(s.requests).toHaveLength(1));
      timeout.abort(new DOMException("timed out", "TimeoutError"));
      await expect(p).rejects.toThrow("L'IA n'a pas pu rédiger : timed out");
    } finally {
      spy.mockRestore();
    }
    const ctl = new AbortController();
    const c = hostWriter({ claude: { kind: "ollama", ollamaModel: "gemma" }, answer: slowBody });
    const q = c.w({ prompt: "P", signal: ctl.signal });
    await vi.waitFor(() => expect(c.requests).toHaveLength(1));
    ctl.abort(new Error("stopped by the caller"));
    await expect(q).rejects.toThrow("stopped by the caller");
    const n = hostWriter({ claude: { kind: "ollama", ollamaModel: "gemma" }, answer: () => new Response("pas du json") });
    await expect(n.w({ prompt: "P" })).rejects.toThrow("L'IA n'a pas pu rédiger");
  });
  it("a chosen writer goes first; unusable, « Automatique » writes and says which one is unavailable", async () => {
    const both = { clis: { claude: "signed-in", codex: "signed-in" } as const };
    const codex = hostWriter({ ...both, chosen: "codex" });
    expect(await codex.w({ prompt: "P" })).toBe("from the codex cli");
    expect(await codex.w.shown()).toEqual({
      path: { agent: "codex", via: "subscription" },
      choices: [{ agent: "claude", via: "subscription" }, { agent: "codex", via: "subscription" }],
      unavailable: null,
    });
    // Codex chosen, then signed out: Claude writes, the write is not refused.
    const gone = hostWriter({ clis: { claude: "signed-in" }, chosen: "codex" });
    expect(await gone.w({ prompt: "P" })).toBe("from the claude cli");
    expect(await gone.w.shown()).toMatchObject({ path: { agent: "claude" }, choices: [{ agent: "claude" }], unavailable: "codex" });
    // A CLI whose machine can wake still counts as usable for the choice.
    expect((await hostWriter({ clis: { claude: "signed-in", codex: "wakeable" }, chosen: "codex" }).w.shown()).path).toEqual({ agent: "codex", via: "subscription" });
  });
  it("« Votre modèle » writes when chosen (Ollama on this Mac, or its API with its key only toward its origin), and last in « Automatique »", async () => {
    const ollama = hostWriter({ ...{ clis: { claude: "signed-in" } as const }, chosen: "own", own: { kind: "ollama", ollamaUrl: "http://localhost:11434", ollamaModel: "qwen" }, answer: () => Response.json({ message: { content: '{"c":3}' } }) });
    expect(await ollama.w({ prompt: "P", json: true })).toEqual({ c: 3 });
    expect(ollama.requests[0]!.url).toBe("http://127.0.0.1:11434/api/chat");
    expect(ollama.requests[0]!.body).toMatchObject({ model: "qwen", format: "json", messages: [{ role: "system" }, { role: "user", content: "P" }] });
    expect(ollama.requests[0]!.body.messages[0].content.startsWith(SYSTEM_PROMPT)).toBe(true);
    expect((await ollama.w.shown()).choices).toEqual([{ agent: "claude", via: "subscription" }, { agent: "own", via: "ollama", model: "qwen" }]);
    // An Ollama off this Mac is not « Votre modèle »'s (its own rule): not usable, « Automatique » writes.
    expect((await hostWriter({ clis: { claude: "signed-in" }, chosen: "own", own: { kind: "ollama", ollamaUrl: "http://192.168.1.9:11434", ollamaModel: "qwen" } }).w.shown()).unavailable).toBe("own");
    const api = { kind: "api", apiUrl: "https://llm.example.com/v1", apiModel: "m" } as const;
    const answer = () => Response.json({ choices: [{ message: { content: "Résumé" } }] });
    const a = hostWriter({ chosen: "own", own: api, ownKey: { secret: KEY, origin: "https://llm.example.com" }, answer });
    expect(await a.w({ prompt: "P" })).toBe("Résumé");
    expect(a.requests[0]!.url).toBe("https://llm.example.com/v1/chat/completions");
    expect(a.requests[0]!.headers).toMatchObject({ authorization: `Bearer ${KEY}` });
    expect(a.requests[0]!.body).toMatchObject({ model: "m", messages: [{ role: "system" }, { role: "user", content: "P" }] });
    // A key saved for another origin is not sent, and the write is not sent unauthenticated either: it says why.
    const elsewhere = hostWriter({ chosen: "own", own: api, ownKey: { secret: KEY, origin: "https://other.example.com" }, answer });
    await expect(elsewhere.w({ prompt: "P" })).rejects.toThrow("n'est pas envoyée à llm.example.com");
    expect(elsewhere.requests).toEqual([]);
    // No key saved at all: asked without one (a local server may need none).
    expect(await hostWriter({ chosen: "own", own: api, answer }).w({ prompt: "P" })).toBe("Résumé");
    // « Automatique » takes « Votre modèle » last, and only on this Mac: an online one writes only when chosen.
    const local = { kind: "ollama", ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "qwen" } as const;
    expect((await hostWriter({ own: local }).w.shown()).path).toMatchObject({ agent: "own", via: "ollama" });
    expect((await hostWriter({ clis: { claude: "signed-in" }, own: local }).w.shown()).path).toEqual({ agent: "claude", via: "subscription" });
    expect((await hostWriter({ own: api, answer }).w.shown()).path).toBeNull();
    expect((await hostWriter({ own: { ...local, ollamaModel: "gpt-oss:120b-cloud" } }).w.shown()).path).toBeNull();
    expect((await hostWriter({ own: { kind: "api", apiUrl: "http://127.0.0.1:8080/v1", apiModel: "m" } }).w.shown()).path).toMatchObject({ agent: "own", via: "api" });
    // Chosen, the online one writes; Réglages marks it « en ligne ».
    expect((await hostWriter({ chosen: "own", own: api, answer }).w.shown()).path).toMatchObject({ agent: "own", via: "api" });
    expect((await hostWriter({ own: api }).w.shown()).choices).toEqual([{ agent: "own", via: "api", model: "m", online: true }]);
    expect((await hostWriter({ own: { kind: "api", apiUrl: "https://llm.example.com/v1", apiModel: "" } }).w.shown()).path).toBeNull();
  });
  it("a chosen writer that does not answer (refused, timeout, 5xx) yields once to « Automatique », and Réglages says so for that minute", async () => {
    let down: "refused" | 500 | 400 | null = "refused";
    const answer = (url: string) => {
      if (url.startsWith("https://llm.example.com")) {
        if (down === "refused") throw new TypeError("fetch failed");
        if (down) return new Response("busy", { status: down });
        return Response.json({ choices: [{ message: { content: "en ligne" } }] });
      }
      return Response.json({ message: { content: "local" } });
    };
    // Each write past the minute the dead writer is left alone (tested below).
    let t = 0;
    const s = hostWriter({ chosen: "codex", clis: { claude: "signed-in" }, codex: { kind: "api", apiUrl: "https://llm.example.com/v1", apiModel: "m" }, keys: { codex: KEY }, now: () => t, answer: (u) => (u.includes("/responses") ? answer("https://llm.example.com") : answer(u)) });
    expect((await s.w.shown()).unavailable).toBeNull();
    // Refused: Claude (« Automatique ») writes this one, the row says Codex is unavailable.
    const write = () => ((t += 60_000), s.w({ prompt: "P" }));
    expect(await write()).toBe("from the claude cli");
    expect(await s.w.shown()).toMatchObject({ path: { agent: "claude" }, unavailable: "codex" });
    // A 5xx too; a 4xx answer about the request stays its error, no fallback.
    down = 500;
    expect(await write()).toBe("from the claude cli");
    down = 400;
    await expect(write()).rejects.toThrow("L'IA n'a pas pu rédiger");
    // Back: the chosen one writes again and the row forgets the failure.
    down = null;
    await write().catch(() => {});
    expect((await s.w.shown()).unavailable).toBeNull();
    expect(s.cli).toHaveBeenCalledTimes(2);
    // « Automatique » never takes an online model on a fallback: nothing else, the chosen writer's error stays.
    const alone = hostWriter({ chosen: "codex", codex: { kind: "api", apiUrl: "https://llm.example.com/v1", apiModel: "m" }, keys: { codex: KEY }, own: { kind: "api", apiUrl: "https://llm.example.com/v1", apiModel: "m" }, fetchFails: new TypeError("fetch failed") });
    await expect(alone.w({ prompt: "P" })).rejects.toThrow("L'IA n'a pas pu rédiger");
    expect(alone.requests).toHaveLength(1);
  });
  it("a local chosen writer that does not answer never yields to an online one: another local writer, else it says so", async () => {
    const own = { kind: "ollama", ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "qwen" } as const;
    const refused = (u: string) => {
      if (u.startsWith("http://127.0.0.1:11434")) throw new TypeError("fetch failed");
      return Response.json({ message: { content: "autre local" } });
    };
    // Claude signed in online, Codex with a key online: neither writes this prompt.
    const alone = hostWriter({ chosen: "own", own, clis: { claude: "signed-in" }, codex: { kind: "api", apiUrl: "https://api.openai.com/v1" }, keys: { codex: KEY }, answer: refused });
    await expect(alone.w({ prompt: "P" })).rejects.toThrow(say("fr", "kernel-writer-local-silent"));
    expect(alone.cli).not.toHaveBeenCalled();
    expect(alone.requests.map((r) => r.url)).toEqual(["http://127.0.0.1:11434/api/chat"]);
    // A 5xx too.
    const busy = hostWriter({ chosen: "own", own, clis: { claude: "signed-in" }, answer: () => new Response("busy", { status: 503 }) });
    await expect(busy.w({ prompt: "P" })).rejects.toThrow(say("fr", "kernel-writer-local-silent"));
    expect(busy.cli).not.toHaveBeenCalled();
    // Another local writer (Codex on an Ollama of this Mac) takes it.
    const other = hostWriter({ chosen: "own", own, clis: { claude: "signed-in" }, codex: { kind: "ollama", ollamaUrl: "http://host.docker.internal:11500", ollamaModel: "g" }, answer: refused });
    expect(await other.w({ prompt: "P" })).toBe("autre local");
    expect(other.requests.at(-1)!.url).toBe("http://127.0.0.1:11500/api/chat");
    // An agent's local Ollama chosen: « Votre modèle » on this Mac takes it, Claude's subscription never.
    const agent = hostWriter({ chosen: "codex", codex: { kind: "ollama", ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "g" }, own: { ...own, ollamaUrl: "http://127.0.0.1:11500" }, clis: { claude: "signed-in" }, answer: refused });
    expect(await agent.w({ prompt: "P" })).toBe("autre local");
    expect(agent.cli).not.toHaveBeenCalled();
    // A model on the local network (or another loopback writing) is local too: down, it never yields to Claude online.
    for (const ollamaUrl of ["http://192.168.1.20:11434", "http://mac-studio.local:11434", "http://127.0.0.2:11434", "http://[::ffff:127.0.0.1]:11434"]) {
      const lan = hostWriter({ chosen: "codex", codex: { kind: "ollama", ollamaUrl, ollamaModel: "g" }, clis: { claude: "signed-in" }, fetchFails: new TypeError("fetch failed") });
      await expect(lan.w({ prompt: "P" }), ollamaUrl).rejects.toThrow(say("fr", "kernel-writer-local-silent"));
      expect(lan.cli).not.toHaveBeenCalled();
    }
    const lanApi = hostWriter({ chosen: "own", own: { kind: "api", apiUrl: "https://nas.local/v1", apiModel: "m" }, clis: { claude: "signed-in" }, fetchFails: new TypeError("fetch failed") });
    await expect(lanApi.w({ prompt: "P" })).rejects.toThrow(say("fr", "kernel-writer-local-silent"));
    expect(lanApi.cli).not.toHaveBeenCalled();
    // An Ollama cloud model is not local: chosen, it yields to « Automatique » as before.
    const cloud = hostWriter({ chosen: "codex", codex: { kind: "ollama", ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "gpt-oss:120b-cloud" }, clis: { claude: "signed-in" }, answer: refused });
    expect(await cloud.w({ prompt: "P" })).toBe("from the claude cli");
  });
  it("a chosen writer that did not answer is not asked again for a minute, then is", async () => {
    let t = 0;
    let up = false;
    const s = hostWriter({ chosen: "own", own: { kind: "ollama", ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "qwen" }, now: () => t, answer: () => {
      if (!up) throw new TypeError("fetch failed");
      return Response.json({ message: { content: "revenu" } });
    } });
    await expect(s.w({ prompt: "P" })).rejects.toThrow(say("fr", "kernel-writer-local-silent"));
    up = true;
    t += 59_000;
    await expect(s.w({ prompt: "P" })).rejects.toThrow(say("fr", "kernel-writer-local-silent"));
    expect(s.requests).toHaveLength(1);
    t += 1_000;
    expect(await s.w({ prompt: "P" })).toBe("revenu");
    expect(s.requests).toHaveLength(2);
    expect((await s.w.shown()).unavailable).toBeNull();
  });
  it("a silent writer whose settings change in Réglages is asked again at once", async () => {
    const own: { kind: "ollama"; ollamaUrl: string; ollamaModel: string } = { kind: "ollama", ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "qwen" };
    const requests: string[] = [];
    const w = createHostWriter({
      preferred: () => "claude",
      engine: (a) => (a === "claude" ? DEFAULT_CLAUDE_ENGINE : DEFAULT_CODEX_ENGINE),
      readKey: async () => null,
      cli: () => async () => "cli",
      cliUsable: async () => "signed-out",
      chosen: () => "own",
      own: () => ({ ...DEFAULT_OWN_ENGINE, ...own }),
      now: () => 0,
      fetch: (async (url: string) => {
        requests.push(url);
        if (url.includes(":11434")) throw new TypeError("fetch failed");
        return Response.json({ message: { content: "corrigé" } });
      }) as typeof fetch,
      locale: () => "fr",
    });
    await expect(w({ prompt: "P" })).rejects.toThrow(say("fr", "kernel-writer-local-silent"));
    own.ollamaUrl = "http://127.0.0.1:11500";
    expect(await w({ prompt: "P" })).toBe("corrigé");
    expect(requests).toEqual(["http://127.0.0.1:11434/api/chat", "http://127.0.0.1:11500/api/chat"]);
  });
  it("Réglages' « ne répond pas » lasts the minute of the skip, and ends at once when the settings change", async () => {
    let t = 0;
    let up = false;
    const own = { kind: "ollama" as const, ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "ornith:35b" };
    const s = hostWriter({ chosen: "own", own, now: () => t, answer: () => {
      if (!up) throw new TypeError("fetch failed");
      return Response.json({ message: { content: "ok" } });
    } });
    // Ollama not started yet when a background write ran (Ressac's launch): refused.
    await expect(s.w({ prompt: "P" })).rejects.toThrow(say("fr", "kernel-writer-local-silent"));
    // Local and no other local writer: no « Automatique » to name, the row says so.
    expect(await s.w.shown()).toMatchObject({ path: null, unavailable: "own", silentLocal: true });
    up = true;
    // Another model picked: asked again, so not shown as silent.
    own.ollamaModel = "ornith:9b";
    expect((await s.w.shown()).unavailable).toBeNull();
    own.ollamaModel = "ornith:35b";
    // Same settings: silent for the minute only, as the writes.
    t += 60_000;
    expect((await s.w.shown()).unavailable).toBeNull();
    expect(s.requests).toHaveLength(1);
  });
  it("a silent local choice with another local writer: the row names that one, never « Automatique »", async () => {
    const s = hostWriter({
      chosen: "own",
      own: { kind: "ollama", ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "qwen" },
      codex: { kind: "ollama", ollamaUrl: "http://127.0.0.1:11500", ollamaModel: "g" },
      clis: { claude: "signed-in" },
      answer: (u) => (u.includes(":11434") ? Promise.reject(new TypeError("fetch failed")) : Response.json({ message: { content: "autre" } })),
    });
    expect(await s.w({ prompt: "P" })).toBe("autre");
    expect(await s.w.shown()).toMatchObject({ path: { agent: "codex", via: "ollama" }, unavailable: "own", silentLocal: true });
  });
  it("a local writer gets 5 minutes (a big model's cold load), an online one 2; a local timeout says so", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    try {
      const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
      const local = hostWriter({ chosen: "own", own: { kind: "ollama", ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "ornith:35b" }, clis: { claude: "signed-in" }, fetchFails: timeout });
      await expect(local.w({ prompt: "P" })).rejects.toThrow(say("fr", "kernel-writer-local-slow", { minutes: "5" }));
      expect(spy).toHaveBeenLastCalledWith(300_000);
      // Skipped for the minute: the same clear message.
      await expect(local.w({ prompt: "P" })).rejects.toThrow(say("fr", "kernel-writer-local-slow", { minutes: "5" }));
      await hostWriter({ claude: { kind: "api", apiUrl: "https://api.anthropic.com" }, keys: { claude: KEY } }).w({ prompt: "P" });
      expect(spy).toHaveBeenLastCalledWith(120_000);
    } finally {
      spy.mockRestore();
    }
  });
  it("« Modèle de rédaction »: « Votre modèle » writes with it, the agent's model untouched; unset, the agent's", async () => {
    const own = { kind: "ollama" as const, ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "ornith:35b" };
    const small = hostWriter({ chosen: "own", own, writerModel: "ornith:9b", answer: () => Response.json({ message: { content: "ok" } }) });
    expect(await small.w({ prompt: "P" })).toBe("ok");
    expect(small.requests[0]!.body.model).toBe("ornith:9b");
    expect((await small.w.shown()).choices).toEqual([{ agent: "own", via: "ollama", model: "ornith:9b" }]);
    const api = hostWriter({ chosen: "own", own: { kind: "api", apiUrl: "http://127.0.0.1:8080/v1", apiModel: "grand" }, writerModel: "petit", answer: () => Response.json({ choices: [{ message: { content: "ok" } }] }) });
    await api.w({ prompt: "P" });
    expect(api.requests[0]!.body.model).toBe("petit");
    const same = hostWriter({ chosen: "own", own, answer: () => Response.json({ message: { content: "ok" } }) });
    await same.w({ prompt: "P" });
    expect(same.requests[0]!.body.model).toBe("ornith:35b");
  });
  it("a writing model that Ollama says is a cloud model (renamed, no -cloud) is online: never local, never « Automatique »", async () => {
    const checked: string[] = [];
    const ownCloud = async (e: OwnEngine) => (checked.push(e.ollamaModel), e.ollamaModel === "renomme" ? "ollama.com" : null);
    const own = { kind: "ollama" as const, ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "grand:35b" };
    const cloud = hostWriter({ own, writerModel: "renomme", ownCloud });
    expect(await cloud.w.shown()).toMatchObject({ path: null, choices: [{ agent: "own", model: "renomme", online: true }] });
    // Chosen and down: online, so it yields to « Automatique » (Claude), never the local-only rule.
    const chosen = hostWriter({ chosen: "own", own, writerModel: "renomme", ownCloud, clis: { claude: "signed-in" }, fetchFails: new TypeError("fetch failed") });
    expect(await chosen.w({ prompt: "P" })).toBe("from the claude cli");
    // Checked once per setting; a local writing model stays local.
    const local = hostWriter({ own, writerModel: "petit:9b", ownCloud });
    await local.w.shown();
    await local.w.shown();
    expect((await local.w.shown()).path).toMatchObject({ agent: "own", model: "petit:9b" });
    expect(checked.filter((m) => m === "petit:9b")).toHaveLength(1);
  });
  it("shown() names the path", async () => {
    expect((await hostWriter({ claude: { kind: "api", apiUrl: "https://api.anthropic.com" }, keys: { claude: KEY } }).w.shown()).path).toEqual({ agent: "claude", via: "api" });
    expect((await hostWriter({ preferred: "codex", codex: { kind: "ollama", ollamaModel: "gemma" } }).w.shown()).path).toEqual({ agent: "codex", via: "ollama" });
    expect((await hostWriter({ clis: { claude: "signed-in" } }).w.shown()).path).toEqual({ agent: "claude", via: "subscription" });
    expect((await hostWriter({}).w.shown()).path).toBeNull();
  });
  it("never follows a redirect: a 307 to another host does not carry the key", async () => {
    const seen: (string | undefined)[] = [];
    const listen = (h: Parameters<typeof createServer>[1]) => new Promise<Server>((ok) => { const s = createServer(h); s.listen(0, "127.0.0.1", () => ok(s)); });
    const port = (s: Server) => (s.address() as AddressInfo).port;
    const other = await listen((req, res) => { seen.push(req.headers["x-api-key"] as string | undefined); res.end("{}"); });
    // localhost vs 127.0.0.1: another origin for fetch.
    const first = await listen((_req, res) => res.writeHead(307, { location: `http://localhost:${port(other)}/v1/messages` }).end());
    try {
      const w = createHostWriter({
        preferred: () => "claude",
        engine: () => ({ ...DEFAULT_CLAUDE_ENGINE, kind: "api", apiUrl: `http://127.0.0.1:${port(first)}`, apiModel: "m" }),
        readKey: async () => KEY,
        cli: () => async () => "",
        cliUsable: async () => "signed-out",
        locale: () => "fr",
      });
      await expect(w({ prompt: "P" })).rejects.toBeTruthy();
      expect(seen).toEqual([]);
    } finally {
      first.close();
      other.close();
    }
  });
  it("honours the caller's signal", async () => {
    const ctl = new AbortController();
    const w = createHostWriter({
      preferred: () => "claude",
      engine: () => ({ ...DEFAULT_CLAUDE_ENGINE, kind: "api", apiUrl: "https://api.anthropic.com" }),
      readKey: async () => KEY,
      cli: () => async () => "",
      cliUsable: async () => "signed-out",
      fetch: ((_u: string, init: RequestInit) => new Promise((_, no) => (init.signal!.aborted ? no(init.signal!.reason) : init.signal!.addEventListener("abort", () => no(init.signal!.reason))))) as typeof fetch,
      locale: () => "fr",
    });
    const p = w({ prompt: "P", signal: ctl.signal });
    ctl.abort(new Error("stopped by the caller"));
    await expect(p).rejects.toThrow("stopped by the caller");
  });
});
