import { afterEach, describe, expect, it, vi } from "vitest";
import { reauth, reauthAccepted, onNoLoginPassword, sessionPasswordReauth, polkitReauth, procStartTime } from "../chrome/agent/reauth";

const g = globalThis as { Services?: unknown; ChromeUtils?: unknown; __RESSAC_PACKAGED__?: boolean };
afterEach(() => {
  delete g.Services;
  delete g.ChromeUtils;
  delete g.__RESSAC_PACKAGED__;
});

/** A packaged build (no test seam) over a fake OSKeyStore. */
function keystore(o: { busy?: boolean; result?: unknown; throws?: boolean }) {
  g.Services = { env: { get: () => "pass" } };
  g.__RESSAC_PACKAGED__ = true;
  const ensureLoggedIn = vi.fn(async () => {
    if (o.throws) throw new Error("NS_ERROR_FAILURE");
    return o.result;
  });
  g.ChromeUtils = { importESModule: () => ({ OSKeyStore: { isUIBusy: o.busy === true, ensureLoggedIn } }) };
  return ensureLoggedIn;
}

it("a real success is a yes: the reason on the prompt, Ressac as its caption, no key generated", async () => {
  const ensure = keystore({ result: { authenticated: true, auth_details: "success" } });
  expect(await reauth("montrer votre code à l'agent")).toBe(true);
  expect(ensure).toHaveBeenCalledWith("montrer votre code à l'agent", "Ressac", null, false);
});

it("a cancel, an error, another prompt pending or a platform without prompt are a no", async () => {
  expect(await reauth("r")).toBe(false); // no ChromeUtils at all
  keystore({ result: { authenticated: false, auth_details: "fail" } });
  expect(await reauth("r")).toBe(false);
  keystore({ throws: true });
  expect(await reauth("r")).toBe(false);
  const ensure = keystore({ busy: true, result: { authenticated: true } });
  expect(await reauth("r")).toBe(false);
  expect(ensure).not.toHaveBeenCalled();
  keystore({ result: { authenticated: true, auth_details: "success_unsupported_platform" } });
  expect(await reauth("r")).toBe(false);
  keystore({ result: undefined });
  expect(await reauth("r")).toBe(false);
});

it("the e2e seam (dev builds only): pass is a yes, anything else a no, and OSKeyStore is never asked", async () => {
  const ensure = keystore({ result: { authenticated: true } });
  g.__RESSAC_PACKAGED__ = false;
  expect(await reauth("r")).toBe(true);
  g.Services = { env: { get: (n: string) => (n === "RESSAC_TEST_REAUTH" ? "fail" : "") } };
  expect(await reauth("r")).toBe(false);
  expect(ensure).not.toHaveBeenCalled();
});

it("no login password is a no", () => {
  expect(reauthAccepted({ authenticated: true, auth_details: "success_no_password" })).toBe(false);
});

it("a real success is a yes", () => {
  expect(reauthAccepted({ authenticated: true, auth_details: "success" })).toBe(true);
});

it("unsupported platform, disabled, a failure or nothing are a no", () => {
  for (const r of [{ authenticated: true, auth_details: "success_unsupported_platform" }, { authenticated: true, auth_details: "success_disabled" }, { authenticated: false, auth_details: "success" }, { authenticated: true }, null, undefined])
    expect(reauthAccepted(r)).toBe(false);
});

it("no login password tells the store why; a cancel stays silent", async () => {
  const told = vi.fn();
  onNoLoginPassword(told);
  keystore({ result: { authenticated: false, auth_details: "fail" } });
  expect(await reauth("r")).toBe(false);
  expect(told).not.toHaveBeenCalled();
  keystore({ result: { authenticated: true, auth_details: "success_no_password" } });
  expect(await reauth("r")).toBe(false);
  expect(told).toHaveBeenCalledTimes(1);
  onNoLoginPassword(() => {});
});

describe("Linux: the session password, checked by unix_chkpwd", () => {
  const run = (codes: (number | null)[], typed: (string | null)[]) => {
    const prompts: boolean[] = [];
    const checked: string[] = [];
    const noPassword = vi.fn();
    onNoLoginPassword(noPassword);
    const done = sessionPasswordReauth({
      prompt: async (wrong) => (prompts.push(wrong), typed.shift() ?? null),
      check: async (p) => (checked.push(p), codes.length ? codes.shift()! : 7),
    });
    return { done, prompts, checked, noPassword };
  };

  it("accepts the right password", async () => {
    const r = run([0], ["secret"]);
    expect(await r.done).toBe(true);
    expect(r.checked).toEqual(["secret"]);
  });

  it("asks again after a wrong one, three tries at most", async () => {
    const r = run([7, 0], ["nope", "secret"]);
    expect(await r.done).toBe(true);
    expect(r.prompts).toEqual([false, true]);
    const three = run([7, 7, 7, 0], ["a", "b", "c", "d"]);
    expect(await three.done).toBe(false);
    expect(three.checked).toEqual(["a", "b", "c"]);
    expect(three.noPassword).not.toHaveBeenCalled();
  });

  it("a cancel is a silent no", async () => {
    const r = run([], [null]);
    expect(await r.done).toBe(false);
    expect(r.checked).toEqual([]);
    expect(r.noPassword).not.toHaveBeenCalled();
  });

  it("no helper, or an account it cannot check, is a no that says why", async () => {
    for (const code of [null, 9]) {
      const r = run([code], ["secret"]);
      expect(await r.done).toBe(false);
      expect(r.noPassword).toHaveBeenCalledOnce();
    }
  });
});

describe("Linux: polkit's dialog first", () => {
  const run = (groups: string[] | null, codes: (number | null)[]) => {
    const asked: boolean[] = [];
    const result = polkitReauth({
      groups: async () => groups,
      pkcheck: async (interactive) => (asked.push(interactive), codes.shift() ?? null),
    });
    return { result, asked };
  };

  it("an administrator who types their password in polkit's dialog is a yes; a refusal or a dismissal a no", async () => {
    for (const [code, expected] of [[0, true], [1, false], [3, false]] as const) {
      const r = run(["thomas", "wheel"], [2, code]);
      expect(await r.result).toBe(expected);
      expect(r.asked).toEqual([false, true]);
    }
    expect(await run(["users", "sudo"], [2, 0]).result).toBe(true);
  });

  it("no administrator group: the session password, polkit never asked (it would want another account's password)", async () => {
    for (const groups of [["users", "video"], null]) {
      const r = run(groups, [2, 0]);
      expect(await r.result).toBe("fallback");
      expect(r.asked).toEqual([]);
    }
  });

  it("granted without a challenge (a rule, a kept authorization) proves nothing: the session password, no dialog", async () => {
    const r = run(["wheel"], [0, 0]);
    expect(await r.result).toBe("fallback");
    expect(r.asked).toEqual([false]);
    expect(await run(["wheel"], [1]).result).toBe("fallback");
    expect(await run(["wheel"], [null]).result).toBe("fallback"); // no pkcheck
  });

  it("no agent to show the dialog, or pkcheck failing: the session password", async () => {
    for (const code of [2, 127, null]) expect(await run(["wheel"], [2, code]).result).toBe("fallback");
  });

  it("reads the start time past a command name with spaces and parentheses", () => {
    const fields = Array.from({ length: 50 }, (_, i) => String(i + 3));
    expect(procStartTime(`1234 (Web (Content) x) ${fields.join(" ")}`)).toBe("22");
  });
});
