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
