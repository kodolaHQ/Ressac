import { execFileSync } from "node:child_process";
import { link, mkdir, mkdtemp, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkDataFormat } from "../core/state/format";
import { DatabaseSync } from "node:sqlite";
import { EXPORT_EXCLUDED, deleteBackup, exportData, folderBytes, listBackups, systemTar } from "../host/data-folder";

const tmp = async () => join(await mkdtemp(join(tmpdir(), "folder-")), "Ressac");
const exists = (p: string) => stat(p).then(() => true, () => false);
async function seed(dir: string) {
  await mkdir(join(dir, "workspace/projects"), { recursive: true });
  await writeFile(join(dir, "session.json"), "{}");
  await writeFile(join(dir, "workspace/projects/a.txt"), "a");
}

describe("data folder", () => {
  it("folderBytes: every file under the folder, a hard-linked one once (Windows has no du)", async () => {
    const dir = await tmp();
    await mkdir(join(dir, "a/b"), { recursive: true });
    await writeFile(join(dir, "x"), Buffer.alloc(1000));
    await writeFile(join(dir, "a/b/y"), Buffer.alloc(500));
    await link(join(dir, "x"), join(dir, "a/x-link"));
    expect(await folderBytes(dir)).toBe(1500);
  });

  it("systemTar: Windows' own bsdtar, /usr/bin/tar elsewhere", () => {
    expect(systemTar("win32", "D:\\Win")).toBe(join("D:\\Win", "System32", "tar.exe"));
    expect(systemTar("darwin")).toBe("/usr/bin/tar");
  });

  it("lists backups", async () => {
    const dir = await tmp();
    await seed(dir);
    const a = (await checkDataFormat(dir, new Date("2026-01-01T00:00:00Z")))!.backup;
    await seed(dir);
    await writeFile(join(dir, ".format-version"), "{");
    const b = (await checkDataFormat(dir, new Date("2026-02-01T00:00:00Z")))!.backup;
    await mkdir(`${dir}.old`);
    const list = await listBackups(dir);
    expect(list.map((x) => x.path)).toEqual([b, a]);
    expect(list[0]?.date).toBe("2026-02-01T00:00:00.000Z");
    for (const x of list) {
      expect(x.bytes).toBeGreaterThan(0);
      expect(x.bytes % 1024).toBe(0);
    }
  });

  it("deletes only a backup", async () => {
    const dir = await tmp();
    await seed(dir);
    const backup = (await checkDataFormat(dir))!.backup;
    const link = `${dir}.backup-2026-01-01T00-00-00-000Z`;
    await symlink(dir, link);
    for (const p of [dir, join(dir, "workspace"), `${backup}/../x`, link]) await expect(deleteBackup(dir, p)).rejects.toThrow("Sauvegarde inconnue");
    expect(await exists(join(dir, "workspace/projects/a.txt"))).toBe(true);
    expect(await exists(backup)).toBe(true);
    await deleteBackup(dir, backup);
    expect(await exists(backup)).toBe(false);
  });

  it("export", async () => {
    const dir = await tmp();
    await seed(dir);
    for (const f of ["widgets/w/state.json", "local-ai/kev/x", "ollama/0.40.13/ollama", "ressac-widgets/y", "import-tmp/chrome/Login Data"]) {
      await mkdir(join(dir, f, ".."), { recursive: true });
      await writeFile(join(dir, f), "x");
    }
    const to = await mkdtemp(join(tmpdir(), "out-"));
    const now = new Date("2026-11-10T10:00:00Z");
    const out = await exportData(dir, to, now);
    const out2 = await exportData(dir, to, now);
    expect(out).toBe(join(to, "Ressac-donnees-2026-11-10.zip"));
    expect(out2).toBe(join(to, "Ressac-donnees-2026-11-10 (2).zip"));
    const entries = execFileSync("unzip", ["-Z1", out], { encoding: "utf8" }).split("\n").filter(Boolean);
    expect(entries).toContain("session.json");
    expect(entries).toContain("widgets/w/state.json");
    expect(entries.filter((e) => EXPORT_EXCLUDED.some((n) => e.startsWith(n)))).toEqual([]);
  });

  it("export: a damaged history goes in raw, the rest is still exported", async () => {
    const dir = await tmp();
    await seed(dir);
    await writeFile(join(dir, "history.sqlite"), "not a database");
    const out = await exportData(dir, await mkdtemp(join(tmpdir(), "out-")));
    const entries = execFileSync("unzip", ["-Z1", out], { encoding: "utf8" }).split("\n").filter(Boolean);
    expect(entries).toContain("session.json");
    expect(entries).toContain("history.sqlite");
  });

  it("export: the live history (WAL, still open) goes in as one consistent file with its last writes", async () => {
    const dir = await tmp();
    await seed(dir);
    const db = new DatabaseSync(join(dir, "history.sqlite"));
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('last write');");
    try {
      const out = await exportData(dir, await mkdtemp(join(tmpdir(), "out-")));
      const entries = execFileSync("unzip", ["-Z1", out], { encoding: "utf8" }).split("\n").filter(Boolean);
      expect(entries.filter((e) => e.startsWith("history.sqlite"))).toEqual(["history.sqlite"]);
      const back = await mkdtemp(join(tmpdir(), "back-"));
      execFileSync("unzip", ["-q", out, "history.sqlite", "-d", back]);
      const copy = new DatabaseSync(join(back, "history.sqlite"), { readOnly: true });
      expect(copy.prepare("SELECT v FROM t").all()).toEqual([{ v: "last write" }]);
      copy.close();
    } finally {
      db.close();
    }
  });
});
