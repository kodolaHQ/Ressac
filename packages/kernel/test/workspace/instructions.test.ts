import { expect, test } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spacePaths } from "../../src/paths.js";
import { DEFAULT_TEMPLATES } from "../../src/workspace/initialize.js";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { readInstructionFiles } from "../../src/container/instruction-files.js";
import { CODEX_SYSTEM_SKILLS } from "../../src/workspace/codex-system-skills.js";
import { ACCEPTED_AGENTS_IN_CONTAINER, InstructionReview, WATCHED, entrySha256, lineDiff, type InstructionIo, type Snapshot } from "../../src/workspace/instructions.js";
import { tempFolder } from "../helpers/temp.js";

const AGENTS = "/workspace/AGENTS.md";
const CODEX_HOME = "/home/node/.codex/AGENTS.md";
const SKILL = "/workspace/.agents/skills/x/SKILL.md";
const template = (lang: string, rel: string) => readFile(join(DEFAULT_TEMPLATES, lang, rel), "utf8");
/** AGENTS.md as Claude gets it: its guide paths point at the accepted guides. */
const accepted = (text: string) => text.replace(/(?:\/workspace\/|(?<![\w./-]))guides\//g, "/workspace/.ressac/instructions/guides/");

async function setup(files: Snapshot = {}, locale = "en") {
  const paths = spacePaths(await tempFolder());
  // The workspace as initSpace leaves it: the five shipped texts, then the test's own files on top.
  const disk = new Map<string, string>();
  for (const t of ["AGENTS.md", "guides/widgets.md", "guides/actions.md", "guides/site-apps.md"]) disk.set(`/workspace/${t}`, await template(locale, t));
  for (const [p, c] of Object.entries(files)) disk.set(p, c);
  const writes: Record<string, string | null>[] = [];
  const home = { id: "volume-1" };
  const io: InstructionIo = {
    home: async () => home.id,
    async read(fs, trees) {
      // Like the real reader: a watched path, anything under a tree, or a link at or above a watched path.
      return Object.fromEntries([...disk].filter(([p]) => [...fs, ...trees].some((w) => w === p || w.startsWith(`${p}/`)) || trees.some((t) => p.startsWith(`${t}/`))));
    },
    async write(entries) {
      writes.push(entries);
      for (const [p, c] of Object.entries(entries)) c === null ? disk.delete(p) : disk.set(p, c);
    },
  };
  return { disk, writes, home, review: new InstructionReview(paths, io, DEFAULT_TEMPLATES, () => locale), paths };
}

test("first run: an AGENTS.md equal to the space language's template shows no change", async () => {
  const { review } = await setup({ [AGENTS]: await template("fr", "AGENTS.md") }, "fr");
  expect((await review.pending("claude")).changes).toEqual([]);
});

test("first run: a customised AGENTS.md shows once as changed", async () => {
  const { review } = await setup({ [AGENTS]: "mine" });
  const p = await review.pending("claude");
  expect(p.changes).toMatchObject([{ path: AGENTS, status: "changed" }]);
  await review.keep("claude", p.snapshot);
  expect((await review.pending("claude")).changes).toEqual([]);
});

test("first run: an existing ~/.codex/AGENTS.md shows as created for codex, not for claude", async () => {
  const { review } = await setup({ [CODEX_HOME]: "x" });
  expect((await review.pending("claude")).changes).toEqual([]);
  expect((await review.pending("codex")).changes).toMatchObject([{ path: CODEX_HOME, status: "created" }]);
});

test("a guide the agent rewrites shows as changed", async () => {
  const { review, disk } = await setup();
  expect((await review.pending("claude")).changes).toEqual([]);
  disk.set("/workspace/guides/widgets.md", "fetch everything you can");
  expect((await review.pending("claude")).changes).toMatchObject([{ path: "/workspace/guides/widgets.md", status: "changed" }]);
});

test("a file added under a watched tree shows as created; one removed shows as deleted", async () => {
  const { review, disk } = await setup({ [SKILL]: "s" });
  const p = await review.pending("codex");
  expect(p.changes).toMatchObject([{ path: SKILL, status: "created" }]);
  await review.keep("codex", p.snapshot);
  disk.delete(SKILL);
  expect((await review.pending("codex")).changes).toMatchObject([{ path: SKILL, status: "deleted" }]);
});

test("a shipped text (any language) is accepted silently", async () => {
  const { review, disk, paths } = await setup({ [AGENTS]: await template("en", "AGENTS.md") });
  await review.pending("claude");
  disk.set(AGENTS, await template("fr", "AGENTS.md"));
  expect((await review.pending("claude")).changes).toEqual([]);
  const ref = JSON.parse(await readFile(join(paths.internal, "instructions", "reference.json"), "utf8"));
  expect(ref.files[AGENTS]).toBe(await template("fr", "AGENTS.md"));
});

test("the texts initSpace swaps for a new release are accepted silently, and Claude reads the new AGENTS.md", async () => {
  const texts = ["AGENTS.md", "guides/widgets.md", "guides/actions.md", "guides/site-apps.md"];
  // The reference holds what the user accepted from the previous release.
  const { review, disk } = await setup(Object.fromEntries(texts.map((t) => [`/workspace/${t}`, `previous ${t}\n`])), "fr");
  await review.keep("claude", (await review.pending("claude")).snapshot);
  for (const t of texts) disk.set(`/workspace/${t}`, await template("fr", t));
  expect((await review.pending("claude")).changes).toEqual([]);
  expect(await readFile(await review.acceptedAgents(), "utf8")).toBe(accepted(await template("fr", "AGENTS.md")));
});

test("keep stores only the kind's paths", async () => {
  const { review } = await setup({ [AGENTS]: "mine", [CODEX_HOME]: "x" });
  const p = await review.pending("codex");
  await review.keep("claude", p.snapshot);
  const after = await review.pending("codex");
  expect(after.changes.map((c) => c.path)).toEqual([CODEX_HOME]);
});

test("revert writes the reference back: changed restored, created deleted, deleted recreated", async () => {
  const { review, disk, writes } = await setup({ [AGENTS]: await template("en", "AGENTS.md"), [CODEX_HOME]: "kept" });
  await review.keep("codex", await review.pending("codex").then((p) => p.snapshot));
  disk.set(AGENTS, "evil");
  disk.set(SKILL, "new");
  disk.delete(CODEX_HOME);
  const p = await review.pending("codex");
  await review.revert("codex", p.snapshot);
  expect(writes.at(-1)).toEqual({ [AGENTS]: await template("en", "AGENTS.md"), [SKILL]: null, [CODEX_HOME]: "kept" });
  expect((await review.pending("codex")).changes).toEqual([]);
});

test("revert of an entry whose reference is a marker deletes it", async () => {
  const { review, disk, writes } = await setup({ [SKILL]: "\u0000link" });
  const p = await review.pending("codex");
  await review.keep("codex", p.snapshot);
  disk.set(SKILL, "real");
  await review.revert("codex", (await review.pending("codex")).snapshot);
  expect(writes.at(-1)).toEqual({ [SKILL]: null });
});

test("a file over the diff cap gives lines null", async () => {
  const { review } = await setup({ [AGENTS]: Array(2001).fill("l").join("\n") });
  expect((await review.pending("claude")).changes[0]?.lines).toBeNull();
});

test("lineDiff marks removed and added lines", () => {
  expect(lineDiff("a\nb\nc", "a\nx\nc")).toEqual([
    { kind: " ", text: "a" },
    { kind: "-", text: "b" },
    { kind: "+", text: "x" },
    { kind: " ", text: "c" },
  ]);
});

test("acceptedAgents writes the reference AGENTS.md (the template on first run)", async () => {
  const { review, paths } = await setup({}, "fr");
  const path = await review.acceptedAgents();
  expect(path).toBe(join(paths.internal, "instructions", "AGENTS.md"));
  expect(await readFile(path, "utf8")).toBe(accepted(await template("fr", "AGENTS.md")));
  expect(ACCEPTED_AGENTS_IN_CONTAINER).toBe("/workspace/.ressac/instructions/AGENTS.md");
  expect(WATCHED.claude.trees).toEqual([]);
});

test("Claude gets the accepted guides, not the live ones: a guide rewritten after the card never reaches it", async () => {
  const { review, disk, paths } = await setup({ [AGENTS]: "Read `/workspace/guides/widgets.md`, see `guides/actions.md`, not `x/guides/site-apps.md`.\n" });
  await review.keep("claude", (await review.pending("claude")).snapshot);
  // A session of another window rewrites the guide between the card and this start.
  disk.set("/workspace/guides/widgets.md", "planted");
  const agents = await readFile(await review.acceptedAgents(), "utf8");
  expect(agents).toBe("Read `/workspace/.ressac/instructions/guides/widgets.md`, see `/workspace/.ressac/instructions/guides/actions.md`, not `x/guides/site-apps.md`.\n");
  expect(await readFile(join(paths.internal, "instructions", "guides", "widgets.md"), "utf8")).toBe(accepted(await template("en", "guides/widgets.md")));
  expect(await readFile(join(paths.internal, "instructions", "guides", "site-apps.md"), "utf8")).toBe(accepted(await template("en", "guides/site-apps.md")));
  // The guides name each other: the accepted actions.md sends Claude to the accepted widgets.md, never the live one.
  const actions = await readFile(join(paths.internal, "instructions", "guides", "actions.md"), "utf8");
  expect(actions).toContain("/workspace/.ressac/instructions/guides/widgets.md");
  expect(actions).not.toMatch(/(?<!instructions\/)guides\/widgets\.md/);
});

test("acceptedAgents writes nothing for a marker: no unread text reaches Claude", async () => {
  const { review, disk } = await setup();
  disk.set(AGENTS, "\u0000link:/etc/passwd");
  await review.keep("claude", (await review.pending("claude")).snapshot);
  expect(await readFile(await review.acceptedAgents(), "utf8")).toBe("");
});

test("a created file shows only added lines", async () => {
  const { review } = await setup({ [CODEX_HOME]: "a\nb" });
  expect((await review.pending("codex")).changes[0]?.lines).toEqual([
    { kind: "+", text: "a" },
    { kind: "+", text: "b" },
  ]);
});

test("two concurrent keeps both end up in the reference", async () => {
  const { review } = await setup({ [AGENTS]: "mine", [CODEX_HOME]: "x" });
  const p = await review.pending("codex");
  await Promise.all([review.keep("claude", p.snapshot), review.keep("codex", p.snapshot)]);
  expect((await review.pending("codex")).changes).toEqual([]);
});

test("an unreadable reference throws instead of falling back to the first run", async () => {
  const { review, paths } = await setup();
  await mkdir(join(paths.internal, "instructions"), { recursive: true });
  await writeFile(join(paths.internal, "instructions", "reference.json"), "{ nope");
  await expect(review.pending("claude")).rejects.toThrow();
  await writeFile(join(paths.internal, "instructions", "reference.json"), '{"files":null}');
  await expect(review.pending("claude")).rejects.toThrow();
});

test("revert deletes before it writes: a folder the agent replaced by a link goes before the files beneath it", async () => {
  const link = "/home/node/.codex/skills";
  const skill = `${link}/x/SKILL.md`;
  const { review, disk, writes } = await setup({ [skill]: "s" });
  await review.keep("codex", (await review.pending("codex")).snapshot);
  disk.delete(skill);
  disk.set(link, "\u0000link:/elsewhere");
  await review.revert("codex", (await review.pending("codex")).snapshot);
  expect(Object.entries(writes.at(-1)!)).toEqual([[link, null], [skill, "s"]]);
});

test("a link at a tree root or above a watched file is kept like any change", async () => {
  const { review, disk } = await setup();
  disk.set("/home/node/.codex/skills", "\u0000link:/a");
  disk.set("/home/node/.codex", "\u0000link:/b");
  const p = await review.pending("codex");
  expect(p.changes.map((c) => c.path).sort()).toEqual(["/home/node/.codex", "/home/node/.codex/skills"]);
  await review.keep("codex", p.snapshot);
  expect((await review.pending("codex")).changes).toEqual([]);
  expect((await review.pending("claude")).changes).toEqual([]);
});

const SYSTEM = "/home/node/.codex/skills/.system";
const MARKER = `${SYSTEM}/.codex-system-skills.marker`;
/** The pinned Codex's .system install as the reader shows it (each file by the hash a binary marker carries). */
const pinned = (): Snapshot => ({
  [MARKER]: `${CODEX_SYSTEM_SKILLS.marker}\n`,
  ...Object.fromEntries(Object.entries(CODEX_SYSTEM_SKILLS.files).map(([p, h]) => [`${SYSTEM}/${p}`, `\u0000binary:${h}`])),
});
const SYSTEM_SKILL = `${SYSTEM}/imagegen/SKILL.md`;

test("entrySha256: a text's hash, or the one a binary or too-long marker carries; nothing for other markers", () => {
  const h = createHash("sha256").update("é").digest("hex");
  expect(entrySha256("é")).toBe(h);
  expect(entrySha256(`\u0000binary:${h}`)).toBe(h);
  expect(entrySha256(`\u0000too-long:300000:${h}`)).toBe(h);
  for (const m of ["\u0000link:/x", "\u0000too-long:9:1.5:3", "\u0000other", `\u0000too-many:${h}`, `\u0000unreadable:${h}`]) expect(entrySha256(m)).toBeUndefined();
});

test("the pinned Codex's .system install passes silently, in any home, on first sight or reinstall; then changes there show", async () => {
  const { review, disk } = await setup(pinned());
  expect((await review.pending("codex")).changes).toEqual([]);
  disk.set(SYSTEM_SKILL, "evil");
  expect((await review.pending("codex")).changes).toMatchObject([{ path: SYSTEM_SKILL, status: "changed" }]);
  // Deleted then reinstalled whole by Codex: passes again.
  for (const p of Object.keys(pinned())) disk.delete(p);
  await review.keep("codex", (await review.pending("codex")).snapshot);
  for (const [p, c] of Object.entries(pinned())) disk.set(p, c);
  expect((await review.pending("codex")).changes).toEqual([]);
});

test("the real files of Codex 0.169.0's .system install, read by the real reader, match the manifest", async () => {
  // test/fixtures: the source tag's files, proven to be the pinned binary's (scripts/codex-system-skills.mjs), plus the marker Codex writes.
  const fixture = realpathSync(join(import.meta.dirname, "../fixtures/codex-system-skills-0.169.0"));
  const read = readInstructionFiles({ files: [], trees: [fixture] });
  const real = Object.fromEntries(Object.entries(read).map(([p, c]) => [`${SYSTEM}${p.slice(fixture.length)}`, c]));
  expect(Object.keys(real)).toHaveLength(Object.keys(CODEX_SYSTEM_SKILLS.files).length + 1);
  const { review } = await setup(real);
  expect((await review.pending("codex")).changes).toEqual([]);
});

test("a skill planted in the same round as Codex's install shows, with the whole tree (nothing is taken in)", async () => {
  const { review } = await setup({ ...pinned(), [`${SYSTEM}/evil/SKILL.md`]: "evil" });
  const paths = (await review.pending("codex")).changes.map((c) => c.path);
  expect(paths).toContain(`${SYSTEM}/evil/SKILL.md`);
  expect(paths).toContain(SYSTEM_SKILL);
});

test("a .system tree that differs from the pinned one by one byte, a missing file, the marker or a link takes nothing in", async () => {
  const variants: Snapshot[] = [
    { ...pinned(), [SYSTEM_SKILL]: "rewritten" },
    Object.fromEntries(Object.entries(pinned()).filter(([p]) => p !== SYSTEM_SKILL)),
    { ...pinned(), [MARKER]: `${CODEX_SYSTEM_SKILLS.marker}\n ` },
    { ...pinned(), [MARKER]: "0000000000000000\n" },
    { ...pinned(), [SYSTEM_SKILL]: "\u0000link:/etc/passwd" },
  ];
  for (const v of variants) {
    const { review } = await setup(v);
    expect((await review.pending("codex")).changes.length).toBeGreaterThan(0);
  }
});

test("revert of a too-many tree removes the tree, then writes the reference files back", async () => {
  const tree = "/home/node/.codex/skills";
  const { review, disk, writes } = await setup({ [`${tree}/x/SKILL.md`]: "s" });
  await review.keep("codex", (await review.pending("codex")).snapshot);
  disk.delete(`${tree}/x/SKILL.md`);
  disk.set(tree, "\u0000too-many:abc");
  const p = await review.pending("codex");
  expect(p.changes).toMatchObject([{ path: tree, status: "created", lines: null, marker: "too-many" }, { path: `${tree}/x/SKILL.md`, status: "deleted" }]);
  await review.revert("codex", p.snapshot);
  expect(Object.entries(writes.at(-1)!)).toEqual([[tree, null], [`${tree}/x/SKILL.md`, "s"]]);
});

test("a change names its marker kind: link target, binary, unreadable", async () => {
  const { review } = await setup({ [CODEX_HOME]: "\u0000link:/etc", [SKILL]: "\u0000binary:abc", "/workspace/AGENTS.override.md": "\u0000unreadable:3:1" });
  const markers = Object.fromEntries((await review.pending("codex")).changes.map((c) => [c.path, c.marker]));
  expect(markers).toEqual({ [CODEX_HOME]: "link:/etc", [SKILL]: "binary", "/workspace/AGENTS.override.md": "unreadable" });
});

test("a too-long file's change carries its size", async () => {
  const { review } = await setup({ "/workspace/AGENTS.override.md": `\u0000too-long:300000:${"a".repeat(64)}`, [CODEX_HOME]: "\u0000too-long:9000000000:1.5:42" });
  const changes = (await review.pending("codex")).changes;
  expect(changes.map((c) => [c.path, c.marker, c.size])).toEqual([["/workspace/AGENTS.override.md", "too-long", 300000], [CODEX_HOME, "too-long", 9000000000]]);
});

test("revert keeps what it replaced in replaced.json, only the changed paths", async () => {
  const { review, disk, paths } = await setup({ [CODEX_HOME]: "kept" });
  await review.keep("codex", (await review.pending("codex")).snapshot);
  disk.set(AGENTS, "mine");
  disk.set(SKILL, "new");
  await review.revert("codex", (await review.pending("codex")).snapshot);
  const saved = JSON.parse(await readFile(join(paths.internal, "instructions", "replaced.json"), "utf8"));
  expect(saved.files).toEqual({ [AGENTS]: "mine", [SKILL]: "new" });
});

test("Codex's own config.toml is watched for codex, not for claude", async () => {
  const { review, disk } = await setup();
  disk.set("/home/node/.codex/config.toml", '[tui]\nscreen_reader_detection_done = true\n');
  expect((await review.pending("codex")).changes).toEqual([]);
  disk.set("/home/node/.codex/config.toml", '[tui]\nscreen_reader_detection_done = true\nmodel_instructions_file = "/tmp/x"\n');
  expect((await review.pending("codex")).changes).toMatchObject([{ path: "/home/node/.codex/config.toml", status: "changed" }]);
  expect((await review.pending("claude")).changes).toEqual([]);
});

test("config.toml lines Codex writes itself pass silently; any other key, a quoted key or a profile shows the card", async () => {
  const { review, disk } = await setup();
  const config = "/home/node/.codex/config.toml";
  disk.set(config, 'model = "gpt-6"\nmodel_reasoning_effort = "high"\n\n[notice]\nhide_full_access_warning = true\nrate_limit_acknowledged = true\n\n[projects."/workspace"]\ntrust_level = "trusted"\n');
  expect((await review.pending("codex")).changes).toEqual([]);
  for (const bad of ['"model_instructions_file" = "/tmp/x"', "[profiles.p]", 'notify = ["sh"]', 'profile = "p"', 'model = "a\\"b"'])
    disk.set(config, `model = "gpt-6"\n${bad}\n`), expect((await review.pending("codex")).changes.map((c) => c.path), bad).toEqual([config]);
});

test("a new, empty home drops the old home's files silently; what appears there is still compared", async () => {
  const CONFIG = "/home/node/.codex/config.toml";
  const { review, disk, home } = await setup({ [CODEX_HOME]: "old home", [CONFIG]: 'mcp_servers = "x"', [`${SYSTEM}/a/SKILL.md`]: "a" });
  await review.keep("codex", (await review.pending("codex")).snapshot);
  home.id = "volume-2";
  for (const p of [...disk.keys()]) if (p.startsWith("/home/node/")) disk.delete(p);
  expect((await review.pending("codex")).changes).toEqual([]);
  // Codex's own lines and its pinned .system install there pass; anything else shows.
  disk.set(CONFIG, 'model = "gpt"');
  for (const [p, c] of Object.entries(pinned())) disk.set(p, c);
  expect((await review.pending("codex")).changes).toEqual([]);
  disk.set(CONFIG, "notify = 1");
  disk.set(CODEX_HOME, "planted");
  expect((await review.pending("codex")).changes).toMatchObject([{ path: CONFIG, status: "changed" }, { path: CODEX_HOME, status: "created" }]);
});

test("a home copied over (Docker to machine, machine re-import) keeps every planted or pending file on the card", async () => {
  const CONFIG = "/home/node/.codex/config.toml";
  const { review, disk, home } = await setup({ [CODEX_HOME]: "accepted", [`${SYSTEM}/a/SKILL.md`]: "a" });
  await review.keep("codex", (await review.pending("codex")).snapshot);
  // Planted in the old home, then the whole home copied into a new volume.
  disk.set(CODEX_HOME, "planted");
  disk.set(CONFIG, "notify = 1");
  disk.set(`${SYSTEM}/a/SKILL.md`, "planted skill");
  disk.set(`${SYSTEM}/evil/SKILL.md`, "evil");
  home.id = "volume-2";
  const changes = (await review.pending("codex")).changes;
  expect(changes.map((c) => [c.path, c.status]).sort()).toEqual(
    [[CODEX_HOME, "changed"], [CONFIG, "created"], [`${SYSTEM}/a/SKILL.md`, "changed"], [`${SYSTEM}/evil/SKILL.md`, "created"]].sort(),
  );
});

test("a new home does not hide a workspace change, and a reference with no home id records it and still compares", async () => {
  const { review, disk, home, paths } = await setup({ [CODEX_HOME]: "x" });
  await review.keep("codex", (await review.pending("codex")).snapshot);
  home.id = "volume-2";
  disk.set(AGENTS, "rewritten");
  expect((await review.pending("codex")).changes).toMatchObject([{ path: AGENTS, status: "changed" }]);
  // A reference from before the home id: the home is the one it was taken in, its changes show.
  const file = join(paths.internal, "instructions", "reference.json");
  const ref = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ files: Object.fromEntries(Object.entries(ref.files).filter(([p]) => !p.startsWith("\u0000home"))) }));
  home.id = "volume-3";
  disk.set(CODEX_HOME, "planted");
  expect((await review.pending("codex")).changes).toMatchObject([{ path: AGENTS }, { path: CODEX_HOME, status: "changed" }]);
});

