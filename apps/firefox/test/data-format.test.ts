import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FORMAT_FILE, RESET_FILE, backupDate, checkDataFormat } from "../core/state/format";

const NEW = '{"format":2}';
const tmp = async () => join(await mkdtemp(join(tmpdir(), "format-")), "data");
async function seed(dir: string, marker?: string) {
  await mkdir(join(dir, "workspace/projects"), { recursive: true });
  await writeFile(join(dir, "session.json"), "{}");
  await writeFile(join(dir, "workspace/projects/a.txt"), "a");
  await mkdir(join(dir, "ollama/0.40.13"), { recursive: true });
  await mkdir(join(dir, "local-ai/d1"), { recursive: true });
  await mkdir(join(dir, "secrets"), { recursive: true });
  await writeFile(join(dir, "secrets/ressac-codex-api.default.json"), "{}");
  if (marker !== undefined) await writeFile(join(dir, FORMAT_FILE), marker);
}
async function expectSetAside(dir: string, result: { backup: string; reason: string } | null) {
  expect(result?.reason).toBe("format");
  const backup = result?.backup ?? null;
  expect(backup).toMatch(new RegExp(`^${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.backup-`));
  expect(await readFile(join(backup!, "session.json"), "utf8")).toBe("{}");
  expect(await readFile(join(dir, "workspace/projects/a.txt"), "utf8")).toBe("a");
  expect(await readdir(backup!)).not.toContain("workspace");
  expect(await readdir(backup!)).not.toContain("ollama");
  expect(await readdir(join(dir, "ollama"))).toEqual(["0.40.13"]);
  // The local models (1.4 GB) are a program, not data: a reset does not download them again.
  expect(await readdir(join(dir, "local-ai"))).toEqual(["d1"]);
  // The API keys sealed off macOS stay, as the macOS keychain does.
  expect(await readdir(join(dir, "secrets"))).toEqual(["ressac-codex-api.default.json"]);
  expect(await readFile(join(dir, FORMAT_FILE), "utf8")).toBe(NEW);
}

describe("checkDataFormat", () => {
  it("fresh folder", async () => {
    const dir = await tmp();
    expect(await checkDataFormat(dir)).toBeNull();
    expect(await readFile(join(dir, FORMAT_FILE), "utf8")).toBe(NEW);
  });
  it("known format", async () => {
    const dir = await tmp();
    await seed(dir, NEW);
    expect(await checkDataFormat(dir)).toBeNull();
    expect((await readdir(dir)).sort()).toEqual([FORMAT_FILE, "local-ai", "ollama", "secrets", "session.json", "workspace"]);
  });
  it("old marker", async () => {
    const dir = await tmp();
    await seed(dir, '{"store":2,"kernel":2}');
    const res = await checkDataFormat(dir);
    await expectSetAside(dir, res);
    const backup = res!.backup;
    expect(await readFile(join(backup!, FORMAT_FILE), "utf8")).toBe('{"store":2,"kernel":2}');
  });
  it("no marker", async () => {
    const dir = await tmp();
    await seed(dir);
    await expectSetAside(dir, await checkDataFormat(dir));
  });
  it("unreadable marker", async () => {
    const dir = await tmp();
    await seed(dir, "{");
    await expectSetAside(dir, await checkDataFormat(dir));
  });
  it("same instant twice", async () => {
    const dir = await tmp();
    const now = new Date("2026-01-01T00:00:00Z");
    await seed(dir);
    const first = await checkDataFormat(dir, now);
    await writeFile(join(dir, FORMAT_FILE), "{");
    const second = await checkDataFormat(dir, now);
    expect(second?.backup).toBe(`${first?.backup}-1`);
  });
  it("no workspace", async () => {
    const dir = await tmp();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "session.json"), "{}");
    const backup = (await checkDataFormat(dir))?.backup;
    expect(await readFile(join(backup!, "session.json"), "utf8")).toBe("{}");
    expect(await readdir(dir)).toEqual([FORMAT_FILE]);
  });
  it("an entry that cannot move stays in place; the rest is set aside and the backup is still named", async () => {
    const dir = await tmp();
    await seed(dir, "{");
    await mkdir(join(dir, "stuck"));
    await chmod(join(dir, "stuck"), 0o555); // a directory without write permission cannot be renamed across parents
    const r = await checkDataFormat(dir);
    await chmod(join(dir, "stuck"), 0o755);
    expect(r?.reason).toBe("format");
    expect(await readFile(join(r!.backup, "session.json"), "utf8")).toBe("{}");
    expect(await readFile(join(dir, "workspace/projects/a.txt"), "utf8")).toBe("a");
    expect((await readdir(dir)).sort()).toEqual([FORMAT_FILE, "local-ai", "ollama", "secrets", "stuck", "workspace"]);
    expect(await readFile(join(dir, FORMAT_FILE), "utf8")).toBe(NEW);
  });
  it("the same during a reset: the request is honoured once, under one backup", async () => {
    const dir = await tmp();
    await seed(dir, NEW);
    await writeFile(join(dir, RESET_FILE), "");
    await mkdir(join(dir, "stuck"));
    await chmod(join(dir, "stuck"), 0o555);
    const r = await checkDataFormat(dir);
    await chmod(join(dir, "stuck"), 0o755);
    expect(r?.reason).toBe("reset");
    expect(await readdir(dir)).not.toContain(RESET_FILE);
    expect(await checkDataFormat(dir)).toBeNull();
  });
  it("reset requested", async () => {
    const dir = await tmp();
    await seed(dir, NEW);
    await writeFile(join(dir, RESET_FILE), "");
    const res = await checkDataFormat(dir);
    expect(res?.reason).toBe("reset");
    expect((await readdir(res!.backup)).sort()).toEqual([FORMAT_FILE, "session.json"]);
    expect(await readFile(join(dir, "workspace/projects/a.txt"), "utf8")).toBe("a");
    expect(await readdir(dir)).not.toContain(RESET_FILE);
    expect(await checkDataFormat(dir)).toBeNull();
  });
});

describe("backupDate", () => {
  const ts = "2026-11-10T13-35-12-345Z";
  it("recognises what checkDataFormat writes", () => {
    expect(backupDate("/u/Ressac", `/u/Ressac.backup-${ts}`)).toBe("2026-11-10T13:35:12.345Z");
    expect(backupDate("/u/Ressac", `/u/Ressac.backup-${ts}-1`)).toBe("2026-11-10T13:35:12.345Z");
  });
  it("rejects anything else", () => {
    for (const p of ["/u/Ressac", "/u/Ressac.backup-x", `/u/Ressac.backup-${ts}/../x`, `/u/Autre.backup-${ts}`]) expect(backupDate("/u/Ressac", p)).toBeNull();
  });
});
