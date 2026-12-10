import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { callMcpTool } from "../test/mcp";
import { dispatch, state, waitFor, waitReady } from "./firefox";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { AGENT_WIDTH_MIN } from "../shared/model";
import { writePassport } from "./passport-file";
import { startServer } from "./server";
import { click, inUi, pressKeys, typeText, waitUi } from "./ui";

// The agent panel's chat (agent view « Discussion »): the fake docker runs test/tools/fake-claude-stream.mjs or
// fake-codex-app-server.cjs for a pipe session; each logs its argv and every line it receives to the workspace
// (fake-chat-claude.jsonl, fake-chat-codex.jsonl). A « Bonjour » turn streams « Bonjour, » then holds until the test
// writes fake-chat-go; any other text gets « Bien reçu. », « ask » asks a question, « wait » runs until interrupted.
const EMAIL = "camille.aubrac@example.org";
const CARD = '[data-testid="permission-request"]';

let w: LaunchedRessac | undefined;
let m: Marionette;
/** A profile folder a test made itself: launchRessac keeps folders passed in. */
let ownProfile: string | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
  if (ownProfile) await rm(ownProfile, { recursive: true, force: true });
  ownProfile = undefined;
});

const root = () => join(w!.dataDir, "workspace");
type Line = { argv?: string[]; type?: string; method?: string; params?: any; message?: any; request?: any; response?: any };
const trace = (engine: "claude" | "codex" = "claude"): Line[] => {
  const f = join(root(), `fake-chat-${engine}.jsonl`);
  return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
/** The user texts the fake Claude received. */
const said = () => trace().flatMap((l) => (l.type === "user" ? [typeof l.message.content === "string" ? l.message.content : l.message.content.map((b: { text?: string }) => b.text ?? "").join("")] : []));
const go = () => writeFileSync(join(root(), "fake-chat-go"), "");

async function launch(o: { writer?: "claude" | "codex"; profile?: string; env?: Record<string, string> } = {}): Promise<void> {
  w = await launchRessac({ agentView: "chat", writer: o.writer, profile: o.profile, env: o.env });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await click(m, '[data-testid="agent-button"]');
}
/** RESSAC_E2E_SHOTS: the window as it looks, light then dark, to a folder (a look, not a check). */
async function shot(name: string): Promise<void> {
  const dir = process.env.RESSAC_E2E_SHOTS;
  if (!dir) return;
  try {
    for (const [theme, dark] of [["light", 0], ["dark", 1]] as const) {
      await m.execute(`Services.prefs.setIntPref('ui.systemUsesDarkTheme', ${dark});`);
      await new Promise((r) => setTimeout(r, 800));
      const png = (await m.command<{ value: string }>("WebDriver:TakeScreenshot", { full: false, hash: false })).value;
      writeFileSync(join(dir, `${name}-${theme}.png`), Buffer.from(png, "base64"));
    }
  } finally {
    await m.execute("Services.prefs.clearUserPref('ui.systemUsesDarkTheme');");
  }
}
const waitAgent = <T>(body: string, args: unknown[] = [], ms = 20_000) => waitUi<T>(m, body, args, ms, "agent");
const textOf = (testid: string) => waitAgent<string>(`return [...doc.querySelectorAll('[data-testid="${testid}"]')].map((e) => e.textContent).join("\\n")`);
/** The composer takes the keyboard, `text` is typed key by key (typed, not pasted). */
async function type(text: string): Promise<void> {
  // The discussion is open (its header shows it): before that, the composer has nowhere to send.
  await waitAgent("return !!doc.querySelector('[data-testid=\"chat-mode-chip\"]')");
  await click(m, '[data-testid="chat-input"]', { frame: "agent" });
  await waitAgent("return doc.activeElement?.dataset.testid === 'chat-input'");
  await typeText(m, text);
}
async function send(text: string): Promise<void> {
  await type(text);
  // Enter only once « Envoyer » takes it.
  await waitAgent("return doc.querySelector('[data-testid=\"chat-send\"]')?.disabled === false");
  await pressKeys(m, "Enter");
  // Sent: the composer is empty again.
  await waitAgent("return doc.querySelector('[data-testid=\"chat-input\"]')?.value === ''");
}
const agentSays = (text: string) => waitAgent("return [...doc.querySelectorAll('[data-testid=\"chat-agent\"]')].some((e) => e.textContent.includes(arguments[0]))", [text]);
const sessionIds = () => trace().flatMap((l) => (l.argv?.includes("--session-id") ? [l.argv[l.argv.indexOf("--session-id") + 1]!] : []));

it("une réponse s'affiche en direct puis la discussion se termine", async () => {
  await launch({ writer: "claude" });
  await send("Bonjour");
  // Held by the fake until seen: the streamed start.
  expect(await waitAgent<string>("return doc.querySelector('[data-testid=\"chat-streaming\"]')?.textContent")).toContain("Bonjour,");
  expect(said().some((s) => s.includes("Bonjour"))).toBe(true);
  go();
  await agentSays("Bonjour, Camille.");
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-streaming\"]') && !doc.querySelector('[data-testid=\"chat-stop\"]')");
  expect(await textOf("chat-user")).toContain("Bonjour");
});

/** A trusted mouse drag across `part` of the first `selector`'s text (press before its first letter, release after its
 *  last), as a person picks a few words; returns what the document then holds as its selection. */
const dragSelect = (selector: string, part: string) =>
  inUi<string>(
    m,
    `const el = doc.querySelector(arguments[0]);
     const walk = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
     let node;
     while ((node = walk.nextNode()) && !node.data.includes(arguments[1]));
     const at = (i) => { const r = doc.createRange(); r.setStart(node, i); r.setEnd(node, i + 1); return r.getBoundingClientRect(); };
     const from = node.data.indexOf(arguments[1]), to = from + arguments[1].length - 1;
     const a = at(from), b = at(to);
     doc.getSelection().removeAllRanges();
     ui.synthesizeMouseEvent("mousedown", a.left + 1, a.top + a.height / 2, { button: 0, clickCount: 1 });
     for (let i = 1; i <= 8; i++) ui.synthesizeMouseEvent("mousemove", a.left + 1 + ((b.right - 1 - a.left - 1) * i) / 8, a.top + a.height / 2, { button: 0, buttons: 1 });
     ui.synthesizeMouseEvent("mouseup", b.right - 1, b.top + b.height / 2, { button: 0, clickCount: 1 });
     return doc.getSelection().toString();`,
    [selector, part],
    "agent",
  );

it("une partie d'une réponse ou de son propre message se sélectionne à la souris", async () => {
  await launch({ writer: "claude" });
  await send("Salut le monde entier");
  await agentSays("Bien reçu.");
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-streaming\"]')");
  // Not the whole message: only the words dragged over (body is user-select: none, the chat's text is not).
  expect(await dragSelect('[data-testid="chat-user"]', "le monde")).toBe("le monde");
  expect(await dragSelect('[data-testid="chat-agent"] .md', "reçu")).toBe("reçu");
  // Copied and pasted in the composer as it is (headless Firefox keeps its own clipboard).
  await pressKeys(m, "Meta+c");
  await click(m, '[data-testid="chat-input"]', { frame: "agent" });
  await pressKeys(m, "Meta+v");
  await waitAgent("return doc.querySelector('[data-testid=\"chat-input\"]')?.value === 'reçu'");
});

it("une adresse du passeport tapée part masquée", async () => {
  const profile = (ownProfile = mkdtempSync(join(tmpdir(), "ressac-firefox-")));
  await writePassport(profile, [{ id: "e", field: "email", value: { text: EMAIL }, origins: [] }]);
  await launch({ writer: "claude", profile, env: { RESSAC_TEST_PASSPORT_CIPHER: "memory" } });
  await type(`écris à ${EMAIL}`);
  // Before the send: the chip says what will be masked.
  expect(await textOf("chat-chip")).toContain("e-mail masqué");
  await pressKeys(m, "Enter");
  await expect.poll(() => said().join("\n"), { timeout: 20_000 }).toContain("⟨email-");
  expect(said().join("\n")).not.toContain(EMAIL.split("@")[0]);
  await agentSays("Bien reçu.");
  // The user's bubble shows a chip; a click shows the value here only.
  const before = trace().length;
  await click(m, '[data-testid="chat-user"] .masked[data-label]', { frame: "agent" });
  // The label stands for the address's local part: the domain is never masked (the passport's « email-domain » warning).
  expect(await waitAgent<string>("return doc.querySelector('[data-testid=\"mask-bubble-value\"]')?.textContent")).toBe(EMAIL.split("@")[0]);
  // Must not happen: the reveal reaches the agent. Anything the click caused went before the host answered the reveal;
  // this window covers the host's write to the fake.
  await new Promise((r) => setTimeout(r, 500));
  expect(trace().length).toBe(before);
});

it("une question de l'agent devient une carte", async () => {
  await launch({ writer: "claude" });
  await send("ask");
  expect(await textOf("chat-question")).toContain("Quel train ?");
  // The card is what to look at: no « working » line under it.
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-working\"]')");
  await click(m, '[data-testid="chat-question-option"]', { frame: "agent", text: "8 h 04" });
  await expect
    .poll(() => trace().some((l) => l.type === "control_response" && JSON.stringify(l.response).includes("8 h 04")), { timeout: 20_000 })
    .toBe(true);
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-question\"]')");
  expect(await textOf("chat-question-answered")).toContain("8 h 04");
});

it("deux discussions gardent chacune leur contexte", async () => {
  await launch({ writer: "claude" });
  await send("première");
  await agentSays("Bien reçu.");
  await click(m, '[data-testid="chat-new"]', { frame: "agent" });
  // The new discussion's thread: empty.
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-user\"]')");
  await send("deuxième");
  await agentSays("Bien reçu.");
  await expect.poll(() => new Set(sessionIds()).size, { timeout: 20_000 }).toBe(2);
  expect(said()).toEqual(expect.arrayContaining([expect.stringContaining("première"), expect.stringContaining("deuxième")]));
  await click(m, '[data-testid="chat-picker"]', { frame: "agent" });
  await waitAgent("const t = doc.querySelector('[data-testid=\"chat-list\"]')?.textContent ?? ''; return t.includes('Terminé') && t.includes('Chaque discussion a son propre contexte : elle ne voit pas les autres.')");
  // Both live, under « En cours », none paused.
  await waitAgent(
    `const list = doc.querySelector('[data-testid="chat-list"]');
     return list?.textContent.includes("En cours") && list.querySelectorAll('[data-testid="chat-row"]:not(.paused)').length === 2 && !list.querySelector(".row.paused");`,
  );
});

it("Supprimer une discussion la retire après confirmation, l'historique de l'agent aussi si la case est cochée", async () => {
  await launch({ writer: "claude" });
  go();
  await send("Bonjour");
  await agentSays("Bonjour, Camille.");
  await click(m, '[data-testid="chat-new"]', { frame: "agent" });
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-user\"]')");
  await send("deuxième");
  await agentSays("Bien reçu.");
  await expect.poll(() => new Set(sessionIds()).size, { timeout: 20_000 }).toBe(2);
  const [first, second] = [...new Set(sessionIds())];
  const erased = (id: string) => readFileSync(join(root(), "fake-docker-all.log"), "utf8").split("\n").filter((l) => l.split(" ").includes("find") && l.split(" ").includes(`${id}.jsonl`));
  const rows = () => waitAgent<string[]>("return [...doc.querySelectorAll('[data-testid=\"chat-row\"]')].map((e) => e.textContent)");
  const openList = async () => {
    await click(m, '[data-testid="chat-picker"]', { frame: "agent" });
    await waitAgent("return doc.querySelector('[data-testid=\"chat-list\"]')");
  };
  await openList();
  // Both ran a turn: each row offers its engine history. The most recent first: « deuxième », then « Bonjour ».
  await waitAgent("return doc.querySelectorAll('[data-testid=\"chat-row\"]').length === 2");
  // « Bonjour » with the box left ticked (the default): the fake docker gets the deletion, the id as its own argument.
  await click(m, '.rows > .item:nth-of-type(2) [data-testid="chat-row-delete"]', { frame: "agent" });
  await waitAgent("return doc.querySelector('[data-testid=\"chat-delete-history\"]')?.checked === true");
  expect(await textOf("chat-delete-dialog")).toContain("Supprimer aussi l'historique dans Claude Code");
  await click(m, '[data-testid="chat-delete-confirm"]', { frame: "agent" });
  await expect.poll(() => erased(first!).length, { timeout: 20_000 }).toBe(1);
  await waitAgent("return doc.querySelectorAll('[data-testid=\"chat-row\"]').length === 1 && !doc.querySelector('[data-testid=\"chat-delete-dialog\"]')");
  // « deuxième », the window's active one, with the box unticked: no deletion in the workshop.
  await click(m, '[data-testid="chat-row-delete"]', { frame: "agent" });
  await click(m, '[data-testid="chat-delete-history"]', { frame: "agent" });
  await waitAgent("return doc.querySelector('[data-testid=\"chat-delete-history\"]')?.checked === false");
  await click(m, '[data-testid="chat-delete-confirm"]', { frame: "agent" });
  // The window moves on once the host has answered (here a new discussion: none is left): any deletion ran before.
  await waitAgent("return doc.querySelector('[data-testid=\"chat-list\"]') && !doc.querySelector('[data-testid=\"chat-user\"]') && [...doc.querySelectorAll('[data-testid=\"chat-row\"]')].every((e) => !e.textContent.includes('deuxième'))");
  expect(erased(second!)).toEqual([]);
  // Reopened, the list still lacks both.
  await click(m, '[data-testid="chat-list-close"]', { frame: "agent" });
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-list\"]')");
  await openList();
  await waitAgent("return doc.querySelectorAll('[data-testid=\"chat-row\"]').length <= 1");
  expect((await rows()).join(" ")).not.toMatch(/Bonjour|deuxième/);
  // Deleted during its first turn (no turn ended yet): its engine history goes too, by the uuid it was started with.
  await click(m, '[data-testid="chat-list-close"]', { frame: "agent" });
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-list\"]')");
  await send("wait");
  await waitAgent("return doc.querySelector('[data-testid=\"chat-stop\"]')");
  await expect.poll(() => new Set(sessionIds()).size, { timeout: 20_000 }).toBe(3);
  const third = [...new Set(sessionIds())][2]!;
  await openList();
  await click(m, '[data-testid="chat-row-delete"]', { frame: "agent" });
  await waitAgent("return doc.querySelector('[data-testid=\"chat-delete-history\"]')?.checked === true");
  await click(m, '[data-testid="chat-delete-confirm"]', { frame: "agent" });
  await expect.poll(() => erased(third).length, { timeout: 20_000 }).toBe(1);
});

it("un tour en cours montre qu'il avance : Réfléchit… sans texte, Écrit… pendant le texte, rien après la fin ni après Arrêter", async () => {
  await launch({ writer: "claude" });
  // « wait »: the fake runs the turn with no text until interrupted.
  await send("wait");
  expect(await textOf("chat-working")).toContain("Réfléchit…");
  await shot("chat-working");
  await click(m, '[data-testid="chat-stop"]', { frame: "agent" });
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-working\"]') && !doc.querySelector('[data-testid=\"chat-stop\"]')");
  // « Bonjour » streams its start then holds: the line says it writes.
  await send("Bonjour");
  await waitAgent("return doc.querySelector('[data-testid=\"chat-streaming\"]')?.textContent.includes('Bonjour,') && doc.querySelector('[data-testid=\"chat-working\"]')?.textContent.includes('Écrit…')");
  go();
  await agentSays("Bonjour, Camille.");
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-working\"]')");
});

it("Arrêter coupe le tour", async () => {
  await launch({ writer: "claude" });
  await send("Bonjour");
  // The fake holds the turn (no fake-chat-go): it is running until interrupted.
  await waitAgent("return doc.querySelector('[data-testid=\"chat-streaming\"]')?.textContent.includes('Bonjour,')");
  await click(m, '[data-testid="chat-stop"]', { frame: "agent" });
  await expect.poll(() => trace().some((l) => l.type === "control_request" && l.request?.subtype === "interrupt"), { timeout: 20_000 }).toBe(true);
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-stop\"]')");
  // Ready again: the next message gets its answer.
  await send("encore");
  await agentSays("Bien reçu.");
});

it("Mode avancé ouvre le terminal sur la même conversation", async () => {
  await launch({ writer: "claude" });
  go();
  await send("Bonjour");
  await agentSays("Bonjour, Camille.");
  const [uuid] = sessionIds();
  expect(uuid).toMatch(/^[0-9a-f-]{36}$/);
  await click(m, '[data-testid="chat-advanced"]', { frame: "agent" });
  // The terminal's TTY session resumes the same conversation (fake-agent.mjs notes its argv).
  const args = join(root(), "fake-agent-args.json");
  await expect
    .poll(() => (existsSync(args) ? (JSON.parse(readFileSync(args, "utf8")) as string[]) : []), { timeout: 20_000 })
    .toEqual(expect.arrayContaining(["claude", "--resume", uuid]));
  const resumed = JSON.parse(readFileSync(args, "utf8")) as string[];
  expect(resumed[resumed.indexOf("--resume") + 1]).toBe(uuid);
  // A TTY exec (`docker exec -it`), not a chat pipe (`-i`).
  const execs = readFileSync(join(root(), "fake-docker-all.log"), "utf8").split("\n").filter((l) => l.includes(` --resume ${uuid}`));
  expect(execs.length).toBeGreaterThan(0);
  expect(execs.every((l) => l.startsWith("exec -it "))).toBe(true);
  await waitAgent("return doc.querySelector('.xterm-rows')?.textContent.includes('ready>')");
  await click(m, '[data-testid="chat-back"]', { frame: "agent" });
  // The discussion resumes its own conversation by id.
  await expect.poll(() => trace().some((l) => !!l.argv?.includes("--resume") && l.argv[l.argv.indexOf("--resume") + 1] === uuid), { timeout: 20_000 }).toBe(true);
  await send("encore");
  await expect.poll(() => said().some((s) => s.includes("encore")), { timeout: 20_000 }).toBe(true);
  await waitAgent("return [...doc.querySelectorAll('[data-testid=\"chat-agent\"]')].filter((e) => e.textContent.includes('Bien reçu.')).length === 1");
});

it("le sélecteur de modèle : la liste de Claude, un changement dès le message suivant, gardé par le Mode avancé et les nouvelles discussions", async () => {
  await launch({ writer: "claude" });
  await send("salut");
  await agentSays("Bien reçu.");
  await click(m, '[data-testid="chat-model-chip"]', { frame: "agent" });
  // The engine's own list, its default first (with what it runs).
  await waitAgent("return !!doc.querySelector('[data-testid=\"chat-model-sonnet\"]')");
  expect(await textOf("chat-model-default")).toContain("Par défaut");
  expect(await textOf("chat-model-default")).toContain("Opus 5.5");
  await click(m, '[data-testid="chat-model-sonnet"]', { frame: "agent" });
  await waitAgent("return doc.querySelector('[data-testid=\"chat-model-chip\"]')?.textContent.trim() === 'Sonnet' && !doc.querySelector('[data-testid=\"chat-model-menu\"]')");
  await send("encore");
  await waitAgent("return [...doc.querySelectorAll('[data-testid=\"chat-agent\"]')].filter((e) => e.textContent.includes('Bien reçu.')).length === 2");
  // Same process, set_model before the next message.
  const order = trace().flatMap((l) => (l.request?.subtype === "set_model" ? [`model:${l.request.model}`] : l.type === "user" ? ["user"] : []));
  expect(order).toEqual(["user", "model:sonnet", "user"]);
  expect(trace().filter((l) => l.argv)).toHaveLength(1);
  // « Mode avancé » goes on with the discussion's model.
  await click(m, '[data-testid="chat-advanced"]', { frame: "agent" });
  const args = join(root(), "fake-agent-args.json");
  await expect.poll(() => (existsSync(args) ? (JSON.parse(readFileSync(args, "utf8")) as string[]) : []), { timeout: 20_000 }).toEqual(expect.arrayContaining(["claude", "--resume", "--model=sonnet"]));
  await waitAgent("return doc.querySelector('.xterm-rows')?.textContent.includes('ready>')");
  await click(m, '[data-testid="chat-back"]', { frame: "agent" });
  await waitAgent("return !!doc.querySelector('[data-testid=\"chat-input\"]')");
  // A new discussion starts on it: the engine's default for new ones.
  const before = trace().filter((l) => l.argv).length;
  await click(m, '[data-testid="chat-new"]', { frame: "agent" });
  await expect.poll(() => trace().filter((l) => l.argv).length, { timeout: 20_000 }).toBeGreaterThan(before);
  expect(trace().filter((l) => l.argv).at(-1)!.argv).toContain("--model=sonnet");
  await waitAgent("return doc.querySelector('[data-testid=\"chat-model-chip\"]')?.textContent.trim() === 'Sonnet'");
});

it("panneau étroit : le modèle est en bas, l'en-tête laisse sa place à la liste des discussions, rien ne déborde", async () => {
  await launch({ writer: "claude" });
  await dispatch(m, { type: "agentPanelWidth", width: 340 });
  await waitAgent("return ui.innerWidth <= 345 && !!doc.querySelector('[data-testid=\"chat-model-chip\"]')");
  const box = await waitAgent<Record<string, number | boolean>>(`
    const r = (s) => doc.querySelector(s).getBoundingClientRect();
    const foot = doc.querySelector('[data-testid="chat-send"]').closest('.foot');
    const chip = r('[data-testid="chat-model-chip"]'), send = r('[data-testid="chat-send"]'), composer = r('[data-testid="chat-composer"]');
    return { inFoot: foot.contains(doc.querySelector('[data-testid="chat-model-chip"]')), inHeader: !!doc.querySelector('header [data-testid="chat-model-chip"]'),
      picker: r('[data-testid="chat-picker"]').width, overflow: foot.scrollWidth - foot.clientWidth, gap: send.left - chip.right, sendOut: send.right - composer.right };
  `);
  expect(box).toMatchObject({ inFoot: true, inHeader: false, overflow: 0 });
  // The discussion picker keeps room for its title; the chip sits before Send, inside the composer.
  expect(box.picker as number).toBeGreaterThan(120);
  expect(box.gap as number).toBeGreaterThanOrEqual(0);
  expect(box.sendOut as number).toBeLessThanOrEqual(0);
  // The menu opens upward, above the chip (its list is the started discussion's engine's).
  await send("salut");
  await agentSays("Bien reçu.");
  // A short title shows whole: the mode chip gives way first.
  expect(await waitAgent<boolean>("const t = doc.querySelector('[data-testid=\"chat-picker\"] .title'); return t.textContent === 'salut' && t.scrollWidth <= t.clientWidth")).toBe(true);
  await click(m, '[data-testid="chat-model-chip"]', { frame: "agent" });
  await waitAgent("return !!doc.querySelector('[data-testid=\"chat-model-sonnet\"]')");
  expect(await waitAgent<boolean>("return doc.querySelector('[data-testid=\"chat-model-menu\"]').getBoundingClientRect().bottom <= doc.querySelector('[data-testid=\"chat-model-chip\"]').getBoundingClientRect().top")).toBe(true);
  // Inside the narrow panel: never past its left or right edge.
  expect(await waitAgent<boolean>("const r = doc.querySelector('[data-testid=\"chat-model-menu\"]').getBoundingClientRect(); return r.left >= 0 && r.right <= doc.defaultView.innerWidth")).toBe(true);
  // Mode avancé: the terminal's header keeps « Revenir au chat » whole inside the panel, next to the mode switch.
  await pressKeys(m, "Escape");
  await click(m, '[data-testid="chat-advanced"]', { frame: "agent" });
  await waitAgent("return !!doc.querySelector('[data-testid=\"agent-mode\"]') && !!doc.querySelector('[data-testid=\"chat-back\"]')");
  expect(await waitAgent<boolean>("const b = doc.querySelector('[data-testid=\"chat-back\"]'), r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= doc.defaultView.innerWidth && b.scrollWidth <= b.clientWidth")).toBe(true);
  if (process.env.RESSAC_E2E_SHOTS) {
    const png = (await m.command<{ value: string }>("WebDriver:TakeScreenshot", { full: false, hash: false })).value;
    writeFileSync(join(process.env.RESSAC_E2E_SHOTS, "chat-model-340.png"), Buffer.from(png, "base64"));
  }
});

// Card quality/journeys/agent/agent-retry-narrow-panel.md (0.1.41, 0.1.13).
it("panneau étroit au minimum : une longue erreur de démarrage se coupe, « Réessayer » reste entier et relance, Navigateur et Atelier restent visibles", async () => {
  // An id-like message with no space: what pushed « Réessayer » out of the panel.
  const LONG = `sha256:${"9f3c2a7b".repeat(16)}/var/lib/containers/storage/overlay/${"ab12".repeat(12)}/diff`;
  await launch({ writer: "claude", env: { FAKE_DOCKER_FAILURE: "1", FAKE_DOCKER_FAILURE_MESSAGE: LONG } });
  // « Largeur du panneau agent » at its minimum: a smaller width is clamped to it.
  await dispatch(m, { type: "agentPanelWidth", width: 0 });
  await waitFor(m, "return Math.round(document.getElementById('ressac-agent').getBoundingClientRect().width)", (v) => v === AGENT_WIDTH_MIN);
  const RETRY = '[data-testid="chat-retry"], [data-testid="chat-open-retry"]';
  await waitAgent("return !!doc.querySelector(arguments[0])", [RETRY], 60_000);
  const layout = await inUi<{ text: string; scroll: boolean; retry: { left: number; right: number; top: number; bottom: number; label: string }; width: number; height: number }>(
    m,
    `const b = doc.querySelector(arguments[0]);
     const r = b.getBoundingClientRect();
     // Every element of the panel: none scrolls sideways.
     const scroll = [...doc.querySelectorAll("*")].some((e) => e.scrollWidth > e.clientWidth + 1 && !["visible", "hidden"].includes(getComputedStyle(e).overflowX));
     return { text: b.closest(".line").querySelector("[role=alert]").textContent, scroll, retry: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, label: b.textContent }, width: doc.documentElement.clientWidth, height: doc.documentElement.clientHeight };`,
    [RETRY],
    "agent",
  );
  expect(layout.text).toMatch(/n'a pas pu|s'est arrêtée/);
  expect(layout.text).toContain(LONG.slice(0, 30));
  expect(layout.scroll).toBe(false);
  expect(layout.retry.label).toBe("Réessayer");
  const r = layout.retry;
  expect(r.left >= 0 && r.right <= layout.width && r.top >= 0 && r.bottom <= layout.height, `« Réessayer » at ${Math.round(r.left)}-${Math.round(r.right)} px in a ${layout.width} px panel`).toBe(true);
  // Réessayer starts again: a new build call on the fake docker.
  const calls = join(root(), "fake-docker-calls.log");
  const builds = () => (existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter((l) => l.startsWith("build")).length : 0);
  const before = builds();
  await click(m, RETRY, { frame: "agent" });
  await expect.poll(builds, { timeout: 30_000 }).toBeGreaterThan(before);
  // « Mode de l'agent »: the header's chip opens Navigateur and Atelier, both inside the panel.
  await click(m, '[data-testid="chat-mode-chip"]', { frame: "agent" });
  const modes = await waitAgent<string[]>(
    `const w = doc.documentElement.clientWidth;
     const b = [...doc.querySelectorAll('[data-testid="chat-mode-browser"], [data-testid="chat-mode-workshop"]')];
     const t = b.map((x) => { const r = x.getBoundingClientRect(); return r.left >= 0 && r.right <= w && r.width > 0 ? x.textContent.trim() : ""; });
     return b.length === 2 && t.every(Boolean) && t;`,
  );
  expect(modes).toEqual(expect.arrayContaining(["Navigateur", "Atelier"]));
});

it("carte des consignes, panneau étroit et fenêtre basse : le détail défile seul, les choix restent visibles et cliquables", async () => {
  await launch({ writer: "claude" });
  await send("première");
  await agentSays("Bien reçu.");
  // Nothing changed yet: the first session asks nothing.
  expect(await inUi<boolean>(m, "return !!doc.querySelector('[data-testid=\"agent-review\"]')", [], "agent")).toBe(false);
  const file = join(root(), "AGENTS.md");
  const before = readFileSync(file, "utf8");
  // A long rewrite (like a whole LICENSE): its diff is far taller than the panel.
  writeFileSync(file, `${before}\n${Array.from({ length: 400 }, (_, i) => `PLANTED ${i}`).join("\n")}\n`);
  await dispatch(m, { type: "agentPanelWidth", width: 340 });
  await m.execute("window.resizeTo(1000, 560)");
  await click(m, '[data-testid="chat-new"]', { frame: "agent" });
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-user\"]')");
  await type("deuxième");
  await pressKeys(m, "Enter");
  await waitAgent("return !!doc.querySelector('[data-testid=\"agent-review-detail\"]')");
  for (const text of ["Les réglages de l'agent ont changé", "Consignes de l'agent", "Je l'ai demandé, garder", "Annuler les changements"]) expect(await textOf("agent-review")).toContain(text);
  await click(m, '[data-testid="agent-review-detail"]', { frame: "agent" });
  await waitAgent("return doc.querySelector('#agent-review-detail')?.textContent.includes('PLANTED 399')");
  // Both choices inside the panel's visible height, the detail scrolling on its own.
  // Not clipped either: inside the card's own box, hints included.
  const inView = `const h = ui.innerHeight, card = doc.querySelector('[data-testid="agent-review"]').getBoundingClientRect();
    return [...doc.querySelectorAll('[data-testid="agent-review"] .choice')].every((c) => { const r = c.getBoundingClientRect(); return r.height > 0 && r.top >= card.top && r.bottom <= Math.min(card.bottom, h); })
    && doc.querySelector('#agent-review-detail').scrollHeight > doc.querySelector('#agent-review-detail').clientHeight;`;
  await waitAgent(inView);
  await shot("instruction-review-chat-detail");
  await click(m, '[data-testid="agent-review-revert"]', { frame: "agent" });
  await agentSays("Bien reçu.");
  expect(readFileSync(file, "utf8")).toBe(before);
});

it("compte déconnecté : la carte de connexion", async () => {
  await launch();
  await waitAgent("return !!doc.querySelector('[data-testid=\"chat-login\"]')");
  for (const text of ["Connectez votre compte Claude", "Pas d'abonnement ?"]) expect(await textOf("chat-login")).toContain(text);
  await click(m, '[data-testid="chat-login-start"]', { frame: "agent" });
  // The CLI's own sign-in runs in the login card's terminal; the fake holds it until the test signs in.
  await waitAgent("return doc.querySelector('[data-testid=\"chat-login\"] .xterm-rows')?.textContent.includes('fake login: waiting')");
  expect(readFileSync(join(root(), "fake-docker-all.log"), "utf8")).toContain("claude auth login");
  // The whole output in view, first line to last (the long sign-in address wraps), at the default width and a narrow one.
  const whole = `const rows = doc.querySelector('[data-testid="chat-login"] .xterm-rows'), term = doc.querySelector('[data-testid="chat-login"] .term');
    const last = [...rows.children].filter((r) => r.textContent.trim()).at(-1);
    return rows.textContent.includes('fake login: waiting') && last?.textContent.includes('Paste code here if prompted >')
      && last.getBoundingClientRect().bottom <= term.getBoundingClientRect().bottom && term.getBoundingClientRect().bottom <= ui.innerHeight;`;
  await waitAgent(whole);
  await shot("chat-login-default");
  await dispatch(m, { type: "agentPanelWidth", width: 340 });
  await waitAgent("return ui.innerWidth <= 345");
  await waitAgent(whole);
  await shot("chat-login-340");
  go();
  writeFileSync(join(root(), "fake-claude-login-go"), "");
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-login\"]') && !!doc.querySelector('[data-testid=\"chat-input\"]')");
  await send("Bonjour");
  await agentSays("Bonjour, Camille.");
});

const PANEL_OPEN = `return (async () => (await ChromeUtils.importESModule("chrome://browser/content/ressac/store.sys.mjs").ready).state.windows[0].agentPanelOpen)();`;
it("déconnecté dans Réglages : la carte de connexion sans rien envoyer, et « Se connecter » ouvre le panneau dessus", async () => {
  await launch({ writer: "claude" });
  await send("salut");
  await agentSays("Bien reçu.");
  await click(m, '[data-testid="settings-button"]');
  await click(m, '[data-testid="settings-nav-agent"]');
  await click(m, '[data-testid="agent-claude"] [data-testid="agent-logout"]');
  // Nothing sent: the open discussion learns the sign-out from Réglages.
  await waitAgent("return !!doc.querySelector('[data-testid=\"chat-login\"]')");
  await dispatch(m, { type: "toggleAgentPanel", windowId: (await state(m)).windows[0]!.id });
  await waitFor(m, PANEL_OPEN, (v) => v === false);
  await click(m, '[data-testid="agent-claude"] [data-testid="agent-login"]');
  await waitFor(m, PANEL_OPEN, (v) => v === true);
  await click(m, '[data-testid="chat-login-start"]', { frame: "agent" });
  await waitAgent("return doc.querySelector('[data-testid=\"chat-login\"] .xterm-rows')?.textContent.includes('fake login: waiting')");
  writeFileSync(join(root(), "fake-claude-login-go"), "");
  // Signed in again: back to the discussion, its messages kept.
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-login\"]') && !!doc.querySelector('[data-testid=\"chat-input\"]')");
  await agentSays("Bien reçu.");
});

it("Codex répond dans le chat", async () => {
  await launch({ writer: "codex" });
  // The window's first discussion is Claude's: the menu switches to Codex, in a new discussion.
  await click(m, '[data-testid="chat-mode-chip"]', { frame: "agent" });
  await click(m, '[data-testid="chat-profile-codex"]', { frame: "agent" });
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-login\"]') && !!doc.querySelector('[data-testid=\"chat-input\"]')");
  await send("Bonjour");
  expect(await waitAgent<string>("return doc.querySelector('[data-testid=\"chat-streaming\"]')?.textContent")).toContain("Bonjour,");
  expect(trace("codex").some((l) => l.method === "turn/start" && l.params.input[0].text.includes("Bonjour"))).toBe(true);
  go();
  await agentSays("Bonjour, Camille.");
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-streaming\"]')");
  // Never Claude's pipe: the discussion went to Codex.
  expect(said()).toEqual([]);
  // Started under masking: its thread is covered, so a resume (a fourth discussion, a restart) is too.
  const covered = join(w!.dataDir, "masking", "covered.json");
  await expect.poll(() => (existsSync(covered) ? JSON.parse(readFileSync(covered, "utf8")) : []), { timeout: 20_000 }).toContain("thr_new");
  // The model picker: model/list's visible models; the next turn/start carries the one picked.
  await click(m, '[data-testid="chat-model-chip"]', { frame: "agent" });
  await waitAgent("return !!doc.querySelector('[data-testid=\"chat-model-gpt-5.4\"]') && !doc.querySelector('[data-testid=\"chat-model-old\"]')");
  await click(m, '[data-testid="chat-model-gpt-5.4"]', { frame: "agent" });
  await waitAgent("return doc.querySelector('[data-testid=\"chat-model-chip\"]')?.textContent.trim() === 'GPT-5.4'");
  await send("encore");
  await expect.poll(() => trace("codex").filter((l) => l.method === "turn/start").map((l) => l.params.model ?? null), { timeout: 20_000 }).toEqual([null, "gpt-5.4"]);
});

const menuKeys = () => waitAgent<string[]>("return [...doc.querySelectorAll('[data-testid=\"chat-menu-item\"]')].map((e) => e.dataset.key)");
const activeKey = () => waitAgent<string>("return doc.querySelector('[data-testid=\"chat-menu-item\"].active')?.dataset.key ?? 'none'");
const inputIs = (v: string) => waitAgent("return doc.querySelector('[data-testid=\"chat-input\"]')?.value === arguments[0]", [v]);

it("le menu « / » : filtré à la frappe, au clavier, /modèle ouvre le choix du modèle et Échap rend le focus, /cherche lance la recherche", async () => {
  await launch({ writer: "claude" });
  await send("salut");
  await agentSays("Bien reçu.");
  await type("/");
  await expect.poll(menuKeys, { timeout: 10_000 }).toEqual(["model", "new", "mode", "agent", "terminal", "search", "read", "tabs", "history", "bookmarks"]);
  // ↑ from the first row wraps to the last: the list scrolls with it, the chosen row stays in sight.
  await pressKeys(m, "ArrowUp");
  await expect.poll(activeKey).toBe("bookmarks");
  const inSight = "const r = doc.querySelector('[data-testid=\"chat-menu-item\"].active').getBoundingClientRect(), b = doc.querySelector('[data-testid=\"chat-command-menu\"]').getBoundingClientRect(); return r.top >= b.top - 1 && r.bottom <= b.bottom + 1";
  await waitAgent(inSight);
  await pressKeys(m, "ArrowDown");
  await expect.poll(activeKey).toBe("model");
  await waitAgent(inSight);
  await typeText(m, "mod");
  await expect.poll(menuKeys, { timeout: 10_000 }).toEqual(["model", "mode"]);
  await pressKeys(m, "ArrowDown");
  await expect.poll(activeKey).toBe("mode");
  await pressKeys(m, "ArrowUp");
  await expect.poll(activeKey).toBe("model");
  await pressKeys(m, "Enter");
  // The model menu takes the keyboard on the current model; Échap closes it and focus goes back to the composer.
  await waitAgent("return !!doc.querySelector('[data-testid=\"chat-model-menu\"]') && doc.activeElement?.getAttribute('role') === 'menuitemradio'");
  await inputIs("");
  await pressKeys(m, "ArrowDown");
  await pressKeys(m, "Escape");
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-model-menu\"]') && doc.activeElement?.dataset.testid === 'chat-input'");
  // Échap closes the « / » menu too, and the text stays.
  await typeText(m, "/ch");
  await expect.poll(menuKeys, { timeout: 10_000 }).toEqual(["search"]);
  await pressKeys(m, "Escape");
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-command-menu\"]')");
  await typeText(m, "e");
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-command-menu\"]')");
  // Back to « / »: the token changed, the menu comes back; Entrée takes /cherche, the query follows.
  for (let i = 0; i < 4; i++) await pressKeys(m, "Backspace");
  await inputIs("");
  await typeText(m, "/ch");
  await expect.poll(menuKeys, { timeout: 10_000 }).toEqual(["search"]);
  await pressKeys(m, "Enter");
  await inputIs("/cherche ");
  await typeText(m, "chats noirs");
  await pressKeys(m, "Enter");
  await inputIs("");
  // The agent gets the command's words, then the query: the search tool runs as the engine's own tool call.
  await expect.poll(() => said().at(-1), { timeout: 20_000 }).toBe("Cherchez sur le web avec search_web : chats noirs");
});

let pages: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => {
  const page = (title: string) => (_req: unknown, res: import("node:http").ServerResponse) => void res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<title>${title}</title><p>Contenu de ${title}</p>`);
  pages = await startServer({ routes: { "/lue": page("Page citee"), "/autre": page("Page voisine"), "/ici": page("Page ici") } });
});
afterAll(() => pages?.close());

it("@onglet : une puce dans le message, l'agent lit cet onglet sans carte dans cette discussion, un autre onglet demande toujours", { timeout: 90_000 }, async () => {
  w = await launchRessac({ agentView: "chat", writer: "claude" });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  // Each loaded once; the user then looks at a third one, the tab they speak from (which gives the agent nothing).
  const win = (await state(m)).windows[0]!.id;
  const tabOf = async (title: string) => {
    await expect.poll(async () => Object.values((await state(m)).tabs).some((t) => t.title === title), { timeout: 20_000 }).toBe(true);
    return Object.values((await state(m)).tabs).find((t) => t.title === title)!.id;
  };
  const ids: string[] = [];
  for (const [path, title] of [["/lue", "Page citee"], ["/autre", "Page voisine"], ["/ici", "Page ici"]] as const) {
    await dispatch(m, { type: "openTab", windowId: win, url: `${pages.url}${path}`, agentReached: false });
    ids.push(await tabOf(title));
  }
  const [cited, other] = ids as [string, string];
  await click(m, '[data-testid="agent-button"]');
  // The discussion's engine has started: its session's token is there for the reads below.
  await expect.poll(() => trace().some((l) => l.argv), { timeout: 30_000 }).toBe(true);
  await type("@ong");
  await expect.poll(menuKeys, { timeout: 10_000 }).toEqual(["tab"]);
  await pressKeys(m, "Enter");
  await inputIs("@onglet ");
  await typeText(m, "citee");
  await expect.poll(menuKeys, { timeout: 10_000 }).toEqual([cited]);
  await pressKeys(m, "Enter");
  await inputIs("");
  expect(await textOf("chat-ref")).toContain("Page citee");
  await typeText(m, "resume");
  await pressKeys(m, "Enter");
  await inputIs("");
  // Title, address and id as data after the text; the chip is gone with the message.
  await expect.poll(() => said().at(-1) ?? "", { timeout: 20_000 }).toContain(`"tab":"${cited}","title":"Page citee"`);
  expect(said().at(-1)).toMatch(/^resume — Pages que je cite/);
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-ref\"]')");
  // The bubble and the title are the user's words; the cited tab is a line under it, never the data; the tab spoken from is not.
  await waitAgent("return doc.querySelector('[data-testid=\"chat-user\"]')?.textContent === 'resume'");
  await waitAgent("return doc.querySelector('[data-testid=\"chat-picker\"] .title')?.textContent === 'resume'");
  expect(await textOf("chat-user-pages")).toContain("Page citee");
  expect(await textOf("chat-user-pages")).not.toContain("Page ici");
  expect(await textOf("chat-user-pages")).not.toContain("{");
  // The discussion's own agent, with its session's token.
  const folder = join(root(), ".ressac", "sessions");
  const config = join(folder, readdirSync(folder).find((f) => f.endsWith(".json"))!);
  const read = await callMcpTool(root(), "read_tab", { id: cited }, config);
  expect(read.text).toContain("Contenu de Page citee");
  // The other tab still asks (refused here), and so does the cited tab with the main token (no discussion).
  const asked = callMcpTool(root(), "read_tab", { id: other }, config);
  // A tab's card shows on that tab: put on screen after the call (showing it grants nothing).
  await dispatch(m, { type: "activateTab", id: other });
  await waitUi(m, "return doc.querySelector(arguments[0])?.textContent.includes('L\\'agent veut lire')", [CARD], 30_000);
  await click(m, `${CARD} button`, { text: "Refuser" });
  expect((await asked).text).toContain("Accès refusé");
  const main = callMcpTool(root(), "read_tab", { id: cited });
  await dispatch(m, { type: "activateTab", id: cited });
  await waitUi(m, "return doc.querySelector(arguments[0])?.textContent.includes('L\\'agent veut lire')", [CARD], 30_000);
  await click(m, `${CARD} button`, { text: "Refuser" });
  expect((await main).text).toContain("Accès refusé");
  // Readable in the discussion: its badge shows, and « Couper l'accès » takes it back (the next read asks).
  const badge = `[data-testid="tab-${cited}"] [data-testid="access-pill"]`;
  await waitUi(m, "return !!doc.querySelector(arguments[0])", [badge]);
  await click(m, badge);
  await click(m, '[data-testid="access-bubble"] button', { text: "Couper l'accès" });
  await waitUi(m, "return !doc.querySelector(arguments[0]) && !doc.querySelector('[data-testid=\"access-bubble\"]')", [badge]);
  const again = callMcpTool(root(), "read_tab", { id: cited }, config);
  await waitUi(m, "return doc.querySelector(arguments[0])?.textContent.includes('L\\'agent veut lire')", [CARD], 30_000);
  await click(m, `${CARD} button`, { text: "Refuser" });
  expect((await again).text).toContain("Accès refusé");
});

it("@page proposée : la page à l'écran est suggérée sans être ajoutée, suit l'onglet actif, disparaît sur une page Ressac ; un clic l'ajoute comme « @page »", { timeout: 90_000 }, async () => {
  w = await launchRessac({ agentView: "chat", writer: "claude" });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  const win = (await state(m)).windows[0]!.id;
  const tabOf = async (title: string) => {
    await expect.poll(async () => Object.values((await state(m)).tabs).some((t) => t.title === title), { timeout: 20_000 }).toBe(true);
    return Object.values((await state(m)).tabs).find((t) => t.title === title)!.id;
  };
  await dispatch(m, { type: "openTab", windowId: win, url: `${pages.url}/autre`, agentReached: false });
  const other = await tabOf("Page voisine");
  await dispatch(m, { type: "openTab", windowId: win, url: `${pages.url}/ici`, agentReached: false });
  const here = await tabOf("Page ici");
  await dispatch(m, { type: "activateTab", id: here });
  await click(m, '[data-testid="agent-button"]');
  // Read once (inUi, not waitUi): an empty answer is a state the polls below wait for.
  const suggestion = () => inUi<string>(m, "return doc.querySelector('[data-testid=\"chat-page-suggestion\"]')?.textContent ?? ''", [], "agent");
  await expect.poll(suggestion, { timeout: 20_000 }).toContain("Page ici");
  // Offered, not given: no chip in the message.
  expect(await waitAgent<boolean>("return doc.querySelectorAll('[data-testid=\"chat-ref\"]').length === 0")).toBe(true);
  await dispatch(m, { type: "activateTab", id: other });
  await expect.poll(suggestion, { timeout: 20_000 }).toContain("Page voisine");
  // A Ressac page is never given to the agent: no suggestion.
  await dispatch(m, { type: "openTab", windowId: win, url: "ressac://settings" });
  await expect.poll(suggestion, { timeout: 20_000 }).toBe("");
  await dispatch(m, { type: "activateTab", id: here });
  await expect.poll(suggestion, { timeout: 20_000 }).toContain("Page ici");
  await click(m, '[data-testid="chat-page-suggestion"]', { frame: "agent" });
  // The same chip as « @page », and the suggestion goes once the page is in the message.
  await expect.poll(() => textOf("chat-ref"), { timeout: 10_000 }).toContain("Page ici");
  await expect.poll(suggestion, { timeout: 10_000 }).toBe("");
  await expect.poll(() => trace().some((l) => l.argv), { timeout: 30_000 }).toBe(true);
  await typeText(m, "resume");
  await pressKeys(m, "Enter");
  await expect.poll(() => said().at(-1) ?? "", { timeout: 20_000 }).toContain(`"tab":"${here}","title":"Page ici"`);
  // Sent: the page is the discussion's, so its suggestion is back for the next message.
  await expect.poll(suggestion, { timeout: 10_000 }).toContain("Page ici");
});

const chipText = () => waitAgent<string>("return doc.querySelector('[data-testid=\"chat-mode-chip\"]')?.textContent ?? ''");
/** Runs « /<typed> » from the menu: its single entry, then Entrée. */
async function command(typed: string, key: string): Promise<void> {
  await type(`/${typed}`);
  await expect.poll(menuKeys, { timeout: 10_000 }).toContain(key);
  // Bounded: a menu that closed would take the arrows forever.
  for (let i = 0; (await activeKey()) !== key; i++) {
    if (i > 20) throw new Error(`/${typed}: « ${key} » never became the active entry`);
    await pressKeys(m, "ArrowDown");
  }
  await pressKeys(m, "Enter");
}
/** The ids of the menu's entries the UI shows as unavailable. */
const offKeys = () => waitAgent<string[]>("return [...doc.querySelectorAll('[data-testid=\"chat-menu-item\"][aria-disabled]')].map((e) => e.dataset.key)");

it("/nouvelle ouvre une nouvelle discussion, /mode passe en Atelier (labo actif), /terminal ouvre le Mode avancé sur la même conversation", { timeout: 90_000 }, async () => {
  await launch({ writer: "claude" });
  go();
  await send("Bonjour");
  await agentSays("Bonjour, Camille.");
  const [first] = sessionIds();
  await command("nouv", "new");
  // A new discussion: an empty thread, a second engine start under another conversation id.
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-user\"]')");
  await expect.poll(() => sessionIds().length, { timeout: 20_000 }).toBe(2);
  await inputIs("");
  // /mode: both modes offered with the lab on; Atelier starts a new discussion in it.
  await command("mode", "mode");
  await inputIs("/mode ");
  await expect.poll(menuKeys, { timeout: 10_000 }).toEqual(["browser", "workshop"]);
  expect(await offKeys()).toEqual([]);
  await typeText(m, "at");
  await expect.poll(menuKeys, { timeout: 10_000 }).toEqual(["workshop"]);
  await pressKeys(m, "Enter");
  await expect.poll(chipText, { timeout: 20_000 }).toContain("Atelier");
  await inputIs("");
  await send("Bonjour");
  await agentSays("Bonjour, Camille.");
  const uuid = sessionIds().at(-1)!;
  expect(uuid).not.toBe(first);
  // /terminal: the terminal resumes this discussion's conversation.
  await command("term", "terminal");
  const args = join(root(), "fake-agent-args.json");
  await expect.poll(() => (existsSync(args) ? (JSON.parse(readFileSync(args, "utf8")) as string[]) : []), { timeout: 20_000 }).toEqual(expect.arrayContaining(["claude", "--resume", uuid]));
  await waitAgent("return doc.querySelector('.xterm-rows')?.textContent.includes('ready>')");
});

it("/mode sans le labo : Atelier est proposé mais indisponible", async () => {
  w = await launchRessac({ agentView: "chat", writer: "claude", lab: false });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await click(m, '[data-testid="agent-button"]');
  await command("mode", "mode");
  await expect.poll(menuKeys, { timeout: 10_000 }).toEqual(["browser", "workshop"]);
  await expect.poll(offKeys, { timeout: 10_000 }).toEqual(["workshop"]);
  expect(await textOf("chat-menu-item")).toContain("Atelier (labo)");
  // Entrée on it does nothing: the mode stays.
  await typeText(m, "at");
  await expect.poll(menuKeys, { timeout: 10_000 }).toEqual(["workshop"]);
  await pressKeys(m, "Enter");
  await inputIs("/mode at");
  expect(await chipText()).toContain("Navigateur");
});

it("/agent passe à Codex dans une nouvelle discussion", async () => {
  // Both accounts signed in: a Claude discussion found signed out swaps its composer for the login card, so typing
  // « /agent » would race the account check.
  await launch({ writer: "claude" });
  writeFileSync(join(root(), "fake-codex-auth"), "");
  await command("agent", "agent");
  await inputIs("/agent ");
  await expect.poll(menuKeys, { timeout: 10_000 }).toEqual(expect.arrayContaining(["claude", "codex"]));
  await typeText(m, "co");
  await expect.poll(menuKeys, { timeout: 10_000 }).toEqual(["codex"]);
  await pressKeys(m, "Enter");
  await expect.poll(chipText, { timeout: 20_000 }).toContain("Codex");
  await waitAgent("return !doc.querySelector('[data-testid=\"chat-login\"]') && !!doc.querySelector('[data-testid=\"chat-input\"]')");
  await send("Bonjour");
  await expect.poll(() => trace("codex").some((l) => l.method === "turn/start" && l.params.input[0].text.includes("Bonjour")), { timeout: 20_000 }).toBe(true);
  expect(said()).toEqual([]);
});
