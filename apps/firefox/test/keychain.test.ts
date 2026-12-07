import { chmod, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { AMO_SERVICE, CLAUDE_KEY, OWN_KEY, SYNC_KEY, keychain, removeAmoAccount, type Sealer } from "../host/keychain";

let dir: string;
let log: string;
let state: string;
let fake: string;

// The fake `security` appends {argv, stdin} to a journal and answers from a state file: "<code>\n<stdout>".
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "kc-"));
  log = path.join(dir, "log.json");
  state = path.join(dir, "state");
  fake = path.join(dir, "security");
  await writeFile(log, "[]");
  await writeFile(state, "0\n");
  await writeFile(
    fake,
    `#!/usr/bin/env node
const fs = require("fs");
let stdin = "";
const done = () => {
  const l = JSON.parse(fs.readFileSync(${JSON.stringify(log)}, "utf8"));
  l.push({ argv: process.argv.slice(2), stdin });
  fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(l));
  const [code, ...out] = fs.readFileSync(${JSON.stringify(state)}, "utf8").split("\\n");
  const rest = out.join("\\n");
  if (rest.startsWith("sleep")) return setTimeout(() => {}, 5000);
  process.stdout.write(rest);
  process.exit(Number(code));
};
if (process.argv[2] === "-i") { process.stdin.on("data", (d) => (stdin += d)); process.stdin.on("end", done); } else done();
`,
  );
  await chmod(fake, 0o755);
});

const journal = async () => JSON.parse(await readFile(log, "utf8")) as { argv: string[]; stdin: string }[];

describe("keychain", () => {
  it("write uses stdin only", async () => {
    await keychain({ platform: "darwin", command: fake }).write("sk-abc_123");
    const l = await journal();
    expect(l).toHaveLength(1);
    expect(l[0]!.argv).toEqual(["-i"]);
    expect(l[0]!.stdin).toBe('add-generic-password -U -s ressac-codex-api -a default -w "sk-abc_123" -j ""\n');
    expect(l.some((e) => e.argv.join(" ").includes("sk-abc_123"))).toBe(false);
  });

  it("the own key's origin rides in the item's comment, never in the secret", async () => {
    const kc = keychain({ platform: "darwin", command: fake, ...OWN_KEY });
    await kc.write("sk-own", "http://[::1]:8080");
    expect((await journal())[0]!.stdin).toBe('add-generic-password -U -s ressac-own-api -a default -w "sk-own" -j "http://[::1]:8080"\n');
    await kc.write("sk-own");
    expect((await journal())[1]!.stdin).toContain('-w "sk-own" -j ""\n');
    for (const bad of ['https://x" -w "y', "https://x y", "file:///etc"]) await expect(kc.write("sk-own", bad)).rejects.toThrow("Clé invalide");
    await writeFile(state, '0\nattributes:\n    "acct"<blob>="default"\n    "icmt"<blob>="https://api.example.com"\n');
    expect(await kc.origin()).toBe("https://api.example.com");
    await writeFile(state, '0\n    "icmt"<blob>=<NULL>\n');
    expect(await kc.origin()).toBeNull();
    await writeFile(state, "44\n");
    expect(await kc.origin()).toBeNull();
  });

  it("rejects odd keys", async () => {
    for (const k of ['sk "x', "sk\nx", "", "a".repeat(513)]) {
      await expect(keychain({ platform: "darwin", command: fake }).write(k)).rejects.toThrow("Clé invalide");
    }
    expect(await journal()).toEqual([]);
  });

  it("read", async () => {
    const kc = keychain({ platform: "darwin", command: fake, delayMs: 5000 });
    await writeFile(state, "0\nsk-abc\n");
    expect(await kc.read()).toBe("sk-abc");
    await writeFile(state, "44\n");
    expect(await kc.read()).toBeNull();
    await writeFile(state, "0\nsleep");
    expect(await keychain({ platform: "darwin", command: fake, delayMs: 50 }).read()).toBeNull();
  });

  it("has and remove", async () => {
    const kc = keychain({ platform: "darwin", command: fake });
    await writeFile(state, "0\nsecret-output");
    expect(await kc.has()).toBe(true);
    await writeFile(state, "44\n");
    expect(await kc.has()).toBe(false);
    await expect(kc.remove()).resolves.toBeUndefined();
    await writeFile(state, "1\n");
    await expect(kc.remove()).rejects.toThrow();
    await writeFile(state, "44\n");
    const l = await journal();
    expect(l[0]!.argv).not.toContain("-w");
    expect(l[2]!.argv).toEqual(["delete-generic-password", "-s", "ressac-codex-api", "-a", "default"]);
  });

  it("test file", async () => {
    const file = path.join(dir, "kc-file");
    const kc = keychain({ platform: "darwin", command: fake, env: { RESSAC_TEST_KEYCHAIN: file } });
    expect(await kc.has()).toBe(false);
    await kc.write("sk-1");
    expect(await kc.read()).toBe("sk-1");
    expect(await kc.has()).toBe(true);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await kc.remove();
    expect(await kc.read()).toBeNull();
    await kc.remove();
    expect(await journal()).toEqual([]);
  });

  it("Claude's key: its own service and its own test file", async () => {
    await keychain({ platform: "darwin", command: fake, service: CLAUDE_KEY.service }).write("sk-ant-1");
    expect((await journal())[0]!.stdin).toBe('add-generic-password -U -s ressac-claude-api -a default -w "sk-ant-1" -j ""\n');
    const file = path.join(dir, "kc-file");
    const env = { RESSAC_TEST_KEYCHAIN: file };
    await keychain({ platform: "darwin", command: fake, env }).write("sk-codex");
    await keychain({ platform: "darwin", command: fake, env, service: CLAUDE_KEY.service }).write("sk-claude");
    expect(await readFile(file, "utf8")).toBe("sk-codex");
    expect(await readFile(`${file}.claude`, "utf8")).toBe("sk-claude");
    expect(await keychain({ platform: "darwin", command: fake, env, service: CLAUDE_KEY.service }).read()).toBe("sk-claude");
    const ownKc = keychain({ platform: "darwin", command: fake, env, ...OWN_KEY });
    await ownKc.write("sk-own", "https://api.example.com");
    expect(await readFile(`${file}.own`, "utf8")).toBe("sk-own");
    expect(await ownKc.origin()).toBe("https://api.example.com");
    await ownKc.remove();
    expect(await ownKc.origin()).toBeNull();
    expect(await readFile(file, "utf8")).toBe("sk-codex");
  });

  it("removeAmoAccount deletes the old Mozilla account item; absent is done, another failure throws", async () => {
    await writeFile(state, "44\n");
    await removeAmoAccount({ platform: "darwin", command: fake, env: {} });
    expect((await journal()).map((j) => j.argv)).toEqual([["delete-generic-password", "-s", AMO_SERVICE]]);
    await writeFile(state, "1\n");
    await expect(removeAmoAccount({ platform: "darwin", command: fake, env: {} })).rejects.toThrow();
  });
});

describe("sealed keychain (Linux, Windows)", () => {
  /** A sealer standing in for the chrome's OS key store: reversible, and visibly not the plain key. */
  const sealer = (o: { refuse?: boolean } = {}): Sealer & { calls: string[] } => {
    const calls: string[] = [];
    return {
      calls,
      seal: async (plain) => {
        calls.push("seal");
        if (o.refuse) throw new Error("no key store");
        return Buffer.from(plain).toString("base64").split("").reverse().join("");
      },
      open: async (s) => {
        calls.push("open");
        if (o.refuse) throw new Error("no key store");
        return Buffer.from(s.split("").reverse().join(""), "base64").toString();
      },
    };
  };

  it("keeps only the sealed key on disk, for this user only, and reads it back", async () => {
    const kc = keychain({ platform: "linux", sealed: { dir: path.join(dir, "secrets"), sealer: sealer() } });
    expect(await kc.has()).toBe(false);
    expect(await kc.read()).toBeNull();
    await kc.write("sk-abc_123", "https://api.example.com");
    const file = path.join(dir, "secrets", "ressac-codex-api.default.json");
    const raw = await readFile(file, "utf8");
    expect(raw).not.toContain("sk-abc_123");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(path.join(dir, "secrets"))).mode & 0o777).toBe(0o700);
    expect(await kc.has()).toBe(true);
    expect(await kc.read()).toBe("sk-abc_123");
    expect(await kc.origin()).toBe("https://api.example.com");
    await kc.write("sk-def");
    expect(await kc.origin()).toBeNull();
    await kc.remove();
    expect(await kc.has()).toBe(false);
    await kc.remove(); // absent is done
  });

  it("each service has its own item", async () => {
    const s = { dir: path.join(dir, "secrets"), sealer: sealer() };
    await keychain({ platform: "win32", sealed: s }).write("sk-codex");
    await keychain({ platform: "win32", sealed: s, ...CLAUDE_KEY }).write("sk-claude");
    expect(await keychain({ platform: "win32", sealed: s }).read()).toBe("sk-codex");
    expect(await keychain({ platform: "win32", sealed: s, ...CLAUDE_KEY }).read()).toBe("sk-claude");
  });

  it("a key store that refuses: the read is null, the write fails, nothing is written", async () => {
    const s = { dir: path.join(dir, "secrets"), sealer: sealer({ refuse: true }) };
    const kc = keychain({ platform: "linux", sealed: s });
    await expect(kc.write("sk-abc")).rejects.toThrow("Écriture au trousseau impossible");
    expect(await kc.has()).toBe(false);
    // An item sealed earlier, while the key store is now locked or gone: absent, so Réglages asks for the key again.
    await mkdir(path.join(dir, "secrets"), { recursive: true });
    await writeFile(path.join(dir, "secrets", "ressac-codex-api.default.json"), JSON.stringify({ sealed: "x" }));
    expect(await kc.has()).toBe(false);
    expect(await kc.read()).toBeNull();
  });

  it("refuses odd keys before sealing", async () => {
    const sl = sealer();
    const kc = keychain({ platform: "linux", sealed: { dir: path.join(dir, "secrets"), sealer: sl } });
    await expect(kc.write("a b")).rejects.toThrow("Clé invalide");
    expect(sl.calls).toEqual([]);
  });

  it("only the sync service takes a long base64 value", async () => {
    const long = "QUJD".repeat(300);
    const sl = sealer();
    const sealed = { dir: path.join(dir, "secrets"), sealer: sl };
    const sync = keychain({ ...SYNC_KEY, platform: "linux", sealed });
    await sync.write(long);
    expect(await sync.read()).toBe(long);
    // `security -i` reads one 4096-byte line: a longer value would be cut silently.
    await sync.write("A".repeat(3800));
    await expect(sync.write("B".repeat(3801))).rejects.toThrow("Clé invalide");
    expect(await sync.read()).toBe("A".repeat(3800));
    await expect(keychain({ ...OWN_KEY, platform: "linux", sealed }).write(long)).rejects.toThrow("Clé invalide");
    await expect(sync.write("a b")).rejects.toThrow("Clé invalide");
  });

  it("the test file still stands in for it, and no sealed store is a mistake", async () => {
    const file = path.join(dir, "kc");
    await keychain({ platform: "linux", env: { RESSAC_TEST_KEYCHAIN: file } }).write("sk-t");
    expect(await readFile(file, "utf8")).toBe("sk-t");
    expect(() => keychain({ platform: "linux", env: {} })).toThrow();
  });

  it("removeAmoAccount has nothing to do outside macOS", async () => {
    await removeAmoAccount({ platform: "linux", command: path.join(dir, "absent"), env: {} });
  });
});
