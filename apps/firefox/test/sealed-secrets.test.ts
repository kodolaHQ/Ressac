import { afterEach, expect, it, vi } from "vitest";
import { sealedSecretsHandlers } from "../chrome/store/sealed-secrets";

afterEach(() => vi.unstubAllGlobals());

it("two first seals at once make one key: both sealed texts open", async () => {
  // A fake nsIOSKeyStore whose calls take a turn, as the real one's do: a check-then-create race shows.
  const tick = () => new Promise((r) => setTimeout(r, 1));
  let key: number | null = null;
  let made = 0;
  const ks = {
    asyncSecretAvailable: async () => (await tick(), key !== null),
    asyncGenerateSecret: async () => (await tick(), (key = ++made)),
    asyncEncryptBytes: async (_: string, bytes: number[]) => `${key}:${String.fromCharCode(...bytes)}`,
    asyncDecryptBytes: async (_: string, sealed: string) => {
      const [k, plain] = sealed.split(":");
      if (Number(k) !== key) throw new Error("another key");
      return Array.from(new TextEncoder().encode(plain));
    },
  };
  vi.stubGlobal("Cc", { "@mozilla.org/security/oskeystore;1": { getService: () => ks } });
  vi.stubGlobal("Ci", { nsIOSKeyStore: {} });
  const h = sealedSecretsHandlers();
  const [a, b] = await Promise.all([h["secrets.seal"]!(["codex"]), h["secrets.seal"]!(["claude"])]);
  expect(made).toBe(1);
  expect(await h["secrets.open"]!([a])).toBe("codex");
  expect(await h["secrets.open"]!([b])).toBe("claude");
});

it("with no OS key store answering, secrets are sealed by the profile's NSS database, never under a primary password", async () => {
  const down = () => Promise.reject(new Error("no Secret Service"));
  const ks = { asyncSecretAvailable: down, asyncGenerateSecret: down, asyncEncryptBytes: down, asyncDecryptBytes: down };
  const sdr = { encryptString: (s: string) => btoa(s), decryptString: (s: string) => atob(s) };
  let primary = false;
  vi.stubGlobal("Cc", { "@mozilla.org/security/oskeystore;1": { getService: () => ks }, "@mozilla.org/security/sdr;1": { getService: () => sdr } });
  vi.stubGlobal("Ci", { nsIOSKeyStore: {}, nsISecretDecoderRing: {} });
  vi.stubGlobal("ChromeUtils", { importESModule: () => ({ LoginHelper: { isPrimaryPasswordSet: () => primary } }) });
  const h = sealedSecretsHandlers();
  const sealed = await h["secrets.seal"]!(["clé-é"]);
  expect(sealed.startsWith("nss:")).toBe(true);
  expect(sealed).not.toContain("clé");
  expect(await h["secrets.open"]!([sealed])).toBe("clé-é");
  primary = true;
  await expect(h["secrets.seal"]!(["codex"])).rejects.toThrow("no Secret Service");
});

it("a store that answers but refuses (locked, dismissed) is an error, never a fallback", async () => {
  const ks = { asyncSecretAvailable: async () => true, asyncEncryptBytes: () => Promise.reject(new Error("locked")) };
  vi.stubGlobal("Cc", { "@mozilla.org/security/oskeystore;1": { getService: () => ks } });
  vi.stubGlobal("Ci", { nsIOSKeyStore: {} });
  await expect(sealedSecretsHandlers()["secrets.seal"]!(["codex"])).rejects.toThrow("locked");
});
