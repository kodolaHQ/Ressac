import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { hostSay } from "./locale.ts";

const run = promisify(execFile);

export const CODEX_KEY = { service: "ressac-codex-api", account: "default" };
export const CLAUDE_KEY = { service: "ressac-claude-api", account: "default" };
export const OWN_KEY = { service: "ressac-own-api", account: "default" };
export const SYNC_KEY = { service: "ressac-sync-vault", account: "default" };
/** The local key sealing saved passwords and the passport in the sync state (host/sync/seal.ts). */
export const SYNC_SEAL_KEY = { service: "ressac-sync-seal", account: "default" };
/** `security`'s exit code for an item not found. */
const ABSENT = 44;
/** How long a `security` call may take (a locked keychain asks for the password). */
export const KEYCHAIN_DELAY_MS = 10_000;
export const KEY_PATTERN = /^[A-Za-z0-9._~+/=:-]{1,512}$/;
/** The sync keyring (base64 of JSON: epochs and the device identity) outgrows an API key's 512 characters. On macOS the value goes as one stdin line to `security -i`, which cuts lines over 4096 bytes (silent keyring loss): capped below that. */
export const SYNC_KEY_MAX = 3800;
const SYNC_KEY_PATTERN = new RegExp(`^[A-Za-z0-9+/=]{1,${SYNC_KEY_MAX}}$`);
export const INVALID_KEY = () => hostSay("host-invalid-key");

export interface Keychain {
  read(): Promise<string | null>;
  has(): Promise<boolean>;
  /** `origin`: the address the key is for, kept beside it (the item's comment), never inside the secret. */
  write(key: string, origin?: string): Promise<void>;
  remove(): Promise<void>;
  /** The origin written with the key, or null (none, absent, locked). */
  origin(): Promise<string | null>;
}
/** An origin as `URL.origin` gives it: nothing that could break out of the quoted `security -i` line. */
const ORIGIN = /^https?:\/\/[A-Za-z0-9.:[\]-]{1,300}$/;

/** Seals and opens a secret with the OS key store, through the chrome (chrome/store/sealed-secrets.ts). */
export interface Sealer {
  seal(plain: string): Promise<string>;
  open(sealed: string): Promise<string>;
}

export interface KeychainOptions {
  service?: string;
  account?: string;
  command?: string;
  delayMs?: number;
  env?: NodeJS.ProcessEnv;
  /** `process.platform` by default: macOS uses its keychain (`security`), the others `sealed`. */
  platform?: NodeJS.Platform;
  /** Outside macOS: where the sealed items live (`<dataDir>/secrets`) and the chrome's sealer. */
  sealed?: { dir: string; sealer: Sealer };
}

/**
 * A compatible API key (Codex's by default), kept by the system. macOS: in the keychain; the key goes to `security` through
 * stdin only (never argv, visible in `ps`), and the output of `security` is never logged. Linux and Windows: `sealedKeychain`.
 * `env.RESSAC_TEST_KEYCHAIN` = a file standing in for the keychain (tests, e2e), on every platform.
 */
export function keychain(o: KeychainOptions = {}): Keychain {
  const command = o.command ?? "security";
  const timeout = o.delayMs ?? KEYCHAIN_DELAY_MS;
  const service = o.service ?? CODEX_KEY.service;
  const account = o.account ?? CODEX_KEY.account;
  const testFile = (o.env ?? process.env).RESSAC_TEST_KEYCHAIN;
  const file = testFile && (service === CLAUDE_KEY.service ? `${testFile}.claude` : service === OWN_KEY.service ? `${testFile}.own` : service === SYNC_KEY.service ? `${testFile}.sync` : service === SYNC_SEAL_KEY.service ? `${testFile}.seal` : testFile);
  if (!file && (o.platform ?? process.platform) !== "darwin") {
    if (!o.sealed) throw new Error("keychain: no sealed store outside macOS");
    return sealedKeychain({ ...o.sealed, service, account });
  }
  const ids = ["-s", service, "-a", account];
  /** The output, or `absent` (not found), or null (locked, refused or too slow). */
  const find = async (extra: string[]): Promise<string | "absent" | null> => {
    try {
      return (await run(command, ["find-generic-password", ...ids, ...extra], { timeout })).stdout;
    } catch (e) {
      // The error holds the command's output, so it is never logged.
      return (e as { code?: unknown }).code === ABSENT ? "absent" : null;
    }
  };
  const readFileKey = () => readFile(file!, "utf8").catch(() => null);
  const self: Keychain = {
    async read() {
      if (file) return readFileKey();
      const found = await find(["-w"]);
      return found === "absent" ? null : (found?.replace(/\r?\n$/, "") ?? null);
    },
    async has() {
      if (file) return (await readFileKey()) !== null;
      const found = await find([]);
      return found !== "absent" && found !== null;
    },
    async write(key, origin) {
      if (!(service === SYNC_KEY.service ? SYNC_KEY_PATTERN : KEY_PATTERN).test(key) || (origin !== undefined && !ORIGIN.test(origin))) throw new Error(INVALID_KEY());
      if (file) {
        await writeFile(file, key, { mode: 0o600 });
        return origin === undefined ? rm(`${file}.origin`, { force: true }) : writeFile(`${file}.origin`, origin);
      }
      await new Promise<void>((resolve, reject) => {
        const p = spawn(command, ["-i"], { stdio: ["pipe", "ignore", "ignore"], timeout });
        p.on("error", () => reject(new Error("Écriture au trousseau impossible")));
        p.on("close", (code) => (code === 0 ? resolve() : reject(new Error("Écriture au trousseau impossible"))));
        p.stdin.on("error", () => reject(new Error("Écriture au trousseau impossible")));
        p.stdin.end(`add-generic-password -U ${ids.join(" ")} -w "${key}" -j "${origin ?? ""}"\n`); // -j always: -U would keep an older origin
      });
    },
    async origin() {
      if (file) return readFile(`${file}.origin`, "utf8").catch(() => null);
      const found = await find([]);
      return (found && found !== "absent" && /"icmt"<blob>="([^"]*)"/.exec(found)?.[1]) || null;
    },
    async remove() {
      if (file) return Promise.all([rm(file, { force: true }), rm(`${file}.origin`, { force: true })]).then(() => undefined);
      await run(command, ["delete-generic-password", ...ids], { timeout }).catch((e: { code?: unknown }) => {
        if (e.code !== ABSENT) throw new Error("Suppression au trousseau impossible"); // absent = done
      });
    },
  };
  return self;
}

/** What a sealed item's file holds: never the plain key. */
interface SealedItem {
  sealed: string;
  origin?: string;
}

/**
 * A key sealed by the OS key store (through the chrome) in `<dir>/<service>.<account>.json`, readable by this user only.
 * Without a key store answering, a read gives null (as a locked keychain) and a write fails.
 */
export function sealedKeychain(o: { dir: string; sealer: Sealer; service: string; account: string }): Keychain {
  if (!/^[A-Za-z0-9._-]+$/.test(o.service) || !/^[A-Za-z0-9._-]+$/.test(o.account)) throw new Error("keychain: invalid item name");
  const file = join(o.dir, `${o.service}.${o.account}.json`);
  const item = async (): Promise<SealedItem | null> => {
    try {
      const v = JSON.parse(await readFile(file, "utf8")) as SealedItem;
      return typeof v?.sealed === "string" && v.sealed ? v : null;
    } catch {
      return null;
    }
  };
  return {
    async read() {
      const i = await item();
      if (!i) return null;
      return o.sealer.open(i.sealed).catch(() => null);
    },
    // A key the OS store can no longer open (a reset login keyring) is absent: Réglages then asks for it again.
    async has() {
      return (await this.read()) !== null;
    },
    async write(key, origin) {
      if (!(o.service === SYNC_KEY.service ? SYNC_KEY_PATTERN : KEY_PATTERN).test(key) || (origin !== undefined && !ORIGIN.test(origin))) throw new Error(INVALID_KEY());
      let sealed: string;
      try {
        sealed = await o.sealer.seal(key);
      } catch {
        throw new Error("Écriture au trousseau impossible");
      }
      await mkdir(o.dir, { recursive: true, mode: 0o700 });
      const part = `${file}.${process.pid}.part`;
      await writeFile(part, JSON.stringify({ sealed, ...(origin === undefined ? {} : { origin }) } satisfies SealedItem), { mode: 0o600 });
      await rename(part, file);
    },
    origin: async () => (await item())?.origin ?? null,
    remove: () => rm(file, { force: true }),
  };
}

/** The Mozilla (AMO) developer account the agent's extensions were signed with, until 0.1.26. */
export const AMO_SERVICE = "ressac-amo";

/**
 * Deletes every item under AMO_SERVICE (`delete-generic-password` removes one per call: until none is left, 44 = absent).
 * `env.RESSAC_TEST_KEYCHAIN` = its ".amo" file (tests, e2e).
 */
export async function removeAmoAccount(o: { command?: string; delayMs?: number; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}): Promise<void> {
  const file = (o.env ?? process.env).RESSAC_TEST_KEYCHAIN;
  if (file) return rm(`${file}.amo`, { force: true });
  // Those extensions only ever existed on macOS.
  if ((o.platform ?? process.platform) !== "darwin") return;
  for (let i = 0; i < 20; i++) {
    try {
      await run(o.command ?? "security", ["delete-generic-password", "-s", AMO_SERVICE], { timeout: o.delayMs ?? KEYCHAIN_DELAY_MS });
    } catch (e) {
      if ((e as { code?: unknown }).code === ABSENT) return;
      throw new Error("Suppression au trousseau impossible");
    }
  }
}
