/** The OS key store's item that seals the host's secrets (API keys) outside macOS: libsecret on Linux, Credential Manager on Windows. */
export const SECRETS_KEY_LABEL = "Ressac Secrets";
/** A build that is not packaged never reads nor replaces the packaged app's key. */
export const SECRETS_KEY_LABEL_DEV = "Ressac Secrets (dev)";

const dev = () => typeof __RESSAC_PACKAGED__ !== "undefined" && __RESSAC_PACKAGED__ === false;

/** Marks a text sealed by the profile's NSS database instead of the OS key store (base64, which the latter gives, has no `:`). */
const NSS = "nss:";

/**
 * The host's `secrets.seal` / `secrets.open` (host/keychain.ts `sealedKeychain`): AES-GCM through the native nsIOSKeyStore,
 * whose key lives in the system's secret store. Where that store does not answer (a Linux desktop with libsecret but no
 * Secret Service running: Gecko then fails rather than fall back), the secret is sealed by the profile's NSS database, as
 * Firefox does its saved passwords; never under a primary password, which would prompt. The host keeps only the sealed
 * text on disk. `open` never creates a key: a missing one is an error, never a silent new key that would orphan what was
 * sealed. Errors carry no secret.
 */
export function sealedSecretsHandlers(): Record<string, (params: [string]) => Promise<string>> {
  const label = dev() ? SECRETS_KEY_LABEL_DEV : SECRETS_KEY_LABEL;
  const keystore = () => Cc["@mozilla.org/security/oskeystore;1"].getService(Ci.nsIOSKeyStore);
  // One check-then-create at a time: two first seals at once would each make a key, the second orphaning the first's text.
  let creating: Promise<unknown> = Promise.resolve();
  const ensureKey = (ks: ReturnType<typeof keystore>) =>
    (creating = creating.catch(() => {}).then(async () => {
      if (!(await ks.asyncSecretAvailable(label))) await ks.asyncGenerateSecret(label);
    }));
  const sdr = () => Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
  const utf8 = (s: string) => String.fromCharCode(...new TextEncoder().encode(s));
  return {
    "secrets.seal": async ([plain]) => {
      if (typeof plain !== "string") throw new Error("invalid secret");
      const ks = keystore();
      // Only a store that does not answer at all falls back: a locked one or a refusal stays an error, never a quiet downgrade.
      const silent = await ks.asyncSecretAvailable(label).then(() => null, (e: unknown) => e);
      if (silent) {
        const { LoginHelper } = ChromeUtils.importESModule("resource://gre/modules/LoginHelper.sys.mjs");
        if (LoginHelper.isPrimaryPasswordSet()) throw silent;
        console.warn("Ressac: no OS key store answering, secret sealed by the profile's NSS database");
        return NSS + sdr().encryptString(utf8(plain));
      }
      await ensureKey(ks);
      return ks.asyncEncryptBytes(label, Array.from(new TextEncoder().encode(plain)));
    },
    "secrets.open": async ([sealed]) => {
      if (typeof sealed !== "string") throw new Error("invalid sealed secret");
      if (sealed.startsWith(NSS)) {
        const raw = sdr().decryptString(sealed.slice(NSS.length));
        return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(String(raw), (c) => c.charCodeAt(0)));
      }
      const ks = keystore();
      if (!(await ks.asyncSecretAvailable(label))) throw new Error("no sealing key");
      return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(await ks.asyncDecryptBytes(label, sealed)));
    },
  };
}
