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
 * Linux: Firefox has no OS prompt there (OSKeyStore answers success_unsupported_platform, bug 1527745). Without
 * polkit's dialog (polkitReauth), the session's password, checked by PAM's unix_chkpwd as the Mac checks its own: three tries. No helper, or an account it cannot check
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

/**
 * The groups that polkit's default rules make administrators, by distribution (wheel: Arch, Fedora; sudo, admin: Debian,
 * Ubuntu). Polkit asks an administrator for their own password, anyone else for an administrator's.
 */
const POLKIT_ADMIN_GROUPS = ["wheel", "sudo", "admin"];
/** pkexec's action, present wherever polkit is: auth_admin, run nothing. No action asks the user for their own password everywhere. */
export const POLKIT_ACTION = "org.freedesktop.policykit.exec";
/** pkcheck's exit codes: authorized, not authorized, a challenge needed (or no agent to put it), dismissed. */
const PK_YES = 0;
const PK_CHALLENGE = 2;

export interface PolkitDeps {
  /** The user's groups; null when unknown. */
  groups(): Promise<string[] | null>;
  /** pkcheck's exit code on POLKIT_ACTION for this process, with or without a prompt; null when there is no pkcheck. */
  pkcheck(interactive: boolean): Promise<number | null>;
}

/**
 * Linux, first choice: polkit's own dialog, drawn by the desktop outside Ressac's windows, so a page cannot imitate it to
 * catch the password. Only when it proves someone typed a password: `fallback` (the session password prompt) when the
 * user is no administrator (polkit would ask another account's password), when polkit grants the action without asking
 * (a rule, a kept authorization: no proof), or when there is no pkcheck or no agent to show the dialog.
 */
export async function polkitReauth(deps: PolkitDeps): Promise<boolean | "fallback"> {
  const groups = await deps.groups();
  if (!groups?.some((g) => POLKIT_ADMIN_GROUPS.includes(g))) return "fallback";
  if ((await deps.pkcheck(false)) !== PK_CHALLENGE) return "fallback";
  const code = await deps.pkcheck(true);
  if (code === PK_YES) return true;
  // 1: refused (wrong passwords), 3: dismissed. 2 here: no agent; anything else: pkcheck failed.
  return code === 1 || code === 3 ? false : "fallback";
}

/** `/proc/<pid>/stat`'s start time (field 22), after the command name, which may hold spaces and parentheses. */
export const procStartTime = (stat: string): string | null => stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;

/** The first of these programs that exists: fixed places, as CHKPWD, never a PATH a user's folder could come first in. */
async function firstOf(paths: string[]): Promise<string | undefined> {
  for (const p of paths) if (await IOUtils.exists(p)) return p;
  return undefined;
}

async function run(paths: string[], args: string[]): Promise<{ code: number; stdout: string } | null> {
  const command = await firstOf(paths);
  if (!command) return null;
  const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
  const proc = await Subprocess.call({ command, arguments: args, stdout: "pipe", stderr: "pipe" });
  let stdout = "";
  for (let chunk; (chunk = await proc.stdout.readString()); ) stdout += chunk;
  return { code: (await proc.wait()).exitCode, stdout };
}

const polkitDeps: PolkitDeps = {
  async groups() {
    const r = await run(["/usr/bin/id", "/bin/id"], ["-Gn"]);
    return r?.code === 0 ? r.stdout.trim().split(/\s+/) : null;
  },
  async pkcheck(interactive) {
    // The subject is Ressac's own process, named by pid, start time and uid (a bare pid could be reused).
    const pid = Services.appinfo.processID;
    const start = procStartTime(await IOUtils.readUTF8(`/proc/${pid}/stat`));
    const uid = /^Uid:\s+(\d+)/m.exec(await IOUtils.readUTF8(`/proc/${pid}/status`))?.[1];
    if (!start || !uid) return null;
    const r = await run(["/usr/bin/pkcheck", "/bin/pkcheck"], ["--action-id", POLKIT_ACTION, "--process", `${pid},${start},${uid}`, ...(interactive ? ["--allow-user-interaction"] : [])]);
    return r?.code ?? null;
  },
};

let prompting = false;

async function linuxReauth(reason: string, parent: Window | null): Promise<boolean> {
  // As OSKeyStore.isUIBusy: one prompt at a time, a second asker is a no.
  if (prompting) return false;
  prompting = true;
  try {
    const polkit = await polkitReauth(polkitDeps).catch((e) => (console.error("[ressac] polkit reauth failed:", (e as Error)?.name), "fallback" as const));
    if (polkit !== "fallback") return polkit;
    const win = parent ?? Services.wm.getMostRecentWindow("navigator:browser");
    // The account of Ressac's uid, not USER (stale after a `su` without `-`): unix_chkpwd checks only the caller's own.
    const id = await run(["/usr/bin/id", "/bin/id"], ["-un"]);
    const user = id?.code === 0 ? id.stdout.trim() : null;
    return await sessionPasswordReauth({
      async prompt(wrong) {
        const text = format(locale() ?? "fr", wrong ? "chrome-reauth-password-wrong" : "chrome-reauth-password", { reason });
        const bag = await Services.prompt.asyncPromptPassword(win?.browsingContext ?? null, Ci.nsIPromptService.MODAL_TYPE_WINDOW, "Ressac", text, "");
        return bag.getProperty("ok") ? String(bag.getProperty("pass")) : null;
      },
      async check(password) {
        const helper = await firstOf(CHKPWD);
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
