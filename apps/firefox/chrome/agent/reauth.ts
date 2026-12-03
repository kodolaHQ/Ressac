import { testEnv } from "../test-env";
import { format } from "../../shared/i18n";
import { platform } from "../../shared/platform";

/**
 * Touch ID (or the Mac's password) after a masking card's « Oui », before its answer goes back (spec § 5.2). Anything
 * but a real success is a no: a cancel, an error, another prompt already pending. `RESSAC_TEST_REAUTH` (dev builds only):
 * `pass` stands in for a success, any other value for a failure, so an e2e never waits on the macOS prompt.
 */
let noPassword: () => void = () => {};
/** The store's hook: a Mac with no login password is a no that must say why (a cancel stays silent). */
export const onNoLoginPassword = (fn: () => void): void => void (noPassword = fn);
let locale: () => string | null | undefined = () => null;
/** The store's hook: the language of the Linux password prompt. */
export const reauthLocale = (fn: () => string | null | undefined): void => void (locale = fn);

/** Only a real success: `success_no_password` (a Mac with no login password) would let anyone press « Oui ». */
export const reauthAccepted = (r: { authenticated?: boolean; auth_details?: string } | null | undefined): boolean =>
  r?.authenticated === true && r.auth_details === "success";

/** PAM's helper that checks the calling user's own password (setuid), where distributions put it. */
const CHKPWD = ["/usr/bin/unix_chkpwd", "/usr/sbin/unix_chkpwd", "/sbin/unix_chkpwd"];
/** unix_chkpwd's exit code for a wrong password (PAM_AUTH_ERR); any other failure means it cannot check this account. */
const WRONG_PASSWORD = 7;
const ATTEMPTS = 3;

export interface SessionPasswordDeps {
  /** The password typed, or null when the prompt is cancelled. `wrong`: the previous one was refused. */
  prompt(wrong: boolean): Promise<string | null>;
  /** unix_chkpwd's exit code for this password; null when there is no helper. */
  check(password: string): Promise<number | null>;
}

/**
 * Linux: Firefox has no OS prompt there (OSKeyStore answers success_unsupported_platform, bug 1527745). The session's
 * password, checked by PAM's unix_chkpwd as the Mac checks its own: three tries. No helper, or an account it cannot check
 * (outside local PAM: LDAP, systemd-homed), is a no that says why; `nonull` refuses an empty password, as a Mac with
 * none.
 */
export async function sessionPasswordReauth(deps: SessionPasswordDeps): Promise<boolean> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const password = await deps.prompt(attempt > 0);
    if (password === null) return false;
    const code = await deps.check(password);
    if (code === 0) return true;
    if (code !== WRONG_PASSWORD) {
      noPassword();
      return false;
    }
  }
  return false;
}

let prompting = false;

async function linuxReauth(reason: string, parent: Window | null): Promise<boolean> {
  // As OSKeyStore.isUIBusy: one prompt at a time, a second asker is a no.
  if (prompting) return false;
  prompting = true;
  try {
    const win = parent ?? Services.wm.getMostRecentWindow("navigator:browser");
    const user = Services.env.get("USER") || Services.env.get("LOGNAME");
    return await sessionPasswordReauth({
      async prompt(wrong) {
        const text = format(locale() ?? "fr", wrong ? "chrome-reauth-password-wrong" : "chrome-reauth-password", { reason });
        const bag = await Services.prompt.asyncPromptPassword(win?.browsingContext ?? null, Ci.nsIPromptService.MODAL_TYPE_WINDOW, "Ressac", text, "");
        return bag.getProperty("ok") ? String(bag.getProperty("pass")) : null;
      },
      async check(password) {
        let helper: string | undefined;
        for (const p of CHKPWD) if (await IOUtils.exists(p)) (helper ??= p);
        if (!helper || !user) return null;
        const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
        const proc = await Subprocess.call({ command: helper, arguments: [user, "nonull"], stdin: "pipe", stdout: "pipe", stderr: "pipe" });
        // The password on stdin, NUL-terminated as pam_unix writes it: never on the command line, where any process reads it.
        await proc.stdin.write(new TextEncoder().encode(`${password}\0`));
        await proc.stdin.close();
        return (await proc.wait()).exitCode;
      },
    });
  } catch (e) {
    console.error("[ressac] reauth failed:", (e as Error)?.name);
    return false;
  } finally {
    prompting = false;
  }
}

export async function reauth(reason: string, parent: Window | null = null): Promise<boolean> {
  const seam = testEnv("RESSAC_TEST_REAUTH");
  if (seam !== undefined) return seam === "pass";
  if (platform() === "linux") return linuxReauth(reason, parent);
  try {
    const { OSKeyStore } = ChromeUtils.importESModule("resource://gre/modules/OSKeyStore.sys.mjs");
    // OSKeyStore hands a pending unlock's result to every caller: one started without a prompt would answer for this one.
    if (OSKeyStore.isUIBusy) return false;
    // No key generated (false): only the prompt is wanted. A platform without a prompt, or a Mac with no password, reports a success it did not ask.
    const r = await OSKeyStore.ensureLoggedIn(reason, "Ressac", parent, false);
    if (r?.auth_details === "success_no_password") noPassword();
    return reauthAccepted(r);
  } catch (e) {
    console.error("[ressac] reauth failed:", (e as Error)?.name);
    return false;
  }
}
