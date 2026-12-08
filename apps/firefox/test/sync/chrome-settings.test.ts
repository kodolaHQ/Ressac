import { expect, it, vi } from "vitest";
import { createSyncSettings, syncSuggestions } from "../../chrome/sync/settings.ts";
import type { SyncDevice } from "../../shared/sync";

const device = (o: Partial<SyncDevice>): SyncDevice => ({ id: "a", name: "Mac", platform: "darwin", self: false, joined: "pairing", confirmed: true, lastActive: null, ...o });

type Req = { id: string; name: string; platform: string };
const setup = (o: { allow?: boolean; devices?: SyncDevice[] } = {}) => {
  let devices = o.devices ?? [];
  let requests: Req[] = [];
  const request = vi.fn(async (method: string, _params?: unknown): Promise<unknown> => (method === "sync.devices" ? devices : method === "sync.requests" ? requests : "ok"));
  const reauth = vi.fn(async () => o.allow ?? true);
  const dispatch = vi.fn();
  const resend = vi.fn();
  const sync = createSyncSettings({ request, reauth, dispatch, resend, chooseSpaces: async () => {}, pick: async () => null, suggestions: async () => [], primaryPassword: () => false });
  return { request, reauth, dispatch, resend, sync, setDevices: (d: SyncDevice[]) => (devices = d), setRequests: (r: Req[]) => (requests = r) };
};

it("approve: a refused reauth sends nothing and says cancelled", async () => {
  const { sync, request, reauth } = setup({ allow: false });
  expect(await sync.approve("b", "1234")).toBe("cancelled");
  expect(reauth).toHaveBeenCalledWith("approve");
  expect(request).not.toHaveBeenCalled();
});

it("approve: an accepted reauth sends sync.approve", async () => {
  const { sync, request } = setup();
  expect(await sync.approve("b", "1234")).toBe("ok");
  expect(request).toHaveBeenCalledWith("sync.approve", { deviceId: "b", code: "1234" });
});

it("ticking « Mots de passe et passeport » asks reauth first; unticking does not", async () => {
  const refused = setup({ allow: false });
  expect(await refused.sync.secrets(true)).toBe("cancelled");
  expect(refused.reauth).toHaveBeenCalledWith("secrets");
  expect(refused.dispatch).not.toHaveBeenCalled();
  const allowed = setup();
  expect(await allowed.sync.secrets(true)).toBe("ok");
  expect(allowed.dispatch).toHaveBeenCalledWith({ type: "setSyncSecrets", on: true });
  const off = setup({ allow: false });
  expect(await off.sync.secrets(false)).toBe("ok");
  expect(off.reauth).not.toHaveBeenCalled();
  expect(off.dispatch).toHaveBeenCalledWith({ type: "setSyncSecrets", on: false });
});

it("remove, confirm, the recovery key and disable are gated; join, recover and inspect are not", async () => {
  const { sync, request, reauth } = setup({ allow: false });
  expect(await sync.remove("b")).toBe("cancelled");
  expect(await sync.confirm("b")).toBe("cancelled");
  expect(await sync.createRecovery()).toBe("cancelled");
  expect(await sync.regenerateRecovery()).toBe("cancelled");
  expect(await sync.disable()).toBe("cancelled");
  expect(request).not.toHaveBeenCalled();
  await sync.join("/f");
  await sync.recover("/f", Array(24).fill("abandon"));
  await sync.inspect("/f");
  expect(reauth).toHaveBeenCalledTimes(5);
  expect(request.mock.calls.map((c) => c[0])).toEqual(["sync.join", "sync.recover", "sync.inspect"]);
});

it("sync turned on at run time sends this device's settings up: enable and recover resend them, join and a failed call do not", async () => {
  const { sync, request, resend } = setup();
  request.mockResolvedValue({ kind: "on", folder: "/f" });
  await sync.enable("/f");
  expect(resend).toHaveBeenCalledTimes(1);
  // Not on join: the joiner may not see the vault yet, so its defaults could win.
  request.mockResolvedValueOnce({ kind: "joining", folder: "/f", code: "AAAA" });
  await sync.join("/f");
  expect(resend).toHaveBeenCalledTimes(1);
  await sync.recover("/f", Array(24).fill("abandon"));
  expect(resend).toHaveBeenCalledTimes(2);
  request.mockResolvedValueOnce("bad-words");
  await sync.recover("/f", Array(24).fill("abandon"));
  request.mockResolvedValueOnce({ kind: "error", message: "x" });
  await sync.enable("/f");
  request.mockRejectedValueOnce(new Error("boom"));
  await sync.enable("/f").catch(() => {});
  expect(resend).toHaveBeenCalledTimes(2);
});

it("a host error carrying the words loses them: only the method's failure is thrown", async () => {
  const { sync, request } = setup();
  const words = Array(24).fill("zebra");
  request.mockRejectedValueOnce(Object.assign(new Error("boom zebra"), { params: { words } }));
  const e = await sync.recover("/f", words).catch((x: unknown) => x as Error);
  expect(e).toBeInstanceOf(Error);
  expect(JSON.stringify({ m: (e as Error).message, s: (e as Error).stack, ...(e as object) })).not.toContain("zebra");
});

it("a sync.changed showing an unconfirmed recovery device dispatches the notice once; confirming it removes the notice", async () => {
  const { sync, dispatch, setDevices } = setup({ devices: [device({ id: "me", self: true }), device({ id: "r", name: "PC trouvé", joined: "recovery", confirmed: false })] });
  await sync.changed();
  await sync.changed();
  expect(dispatch.mock.calls).toEqual([[{ type: "showNotice", id: "sync-recovery-joined", deviceId: "r", name: "PC trouvé" }]]);
  expect(await sync.confirm("r")).toBe("ok");
  setDevices([device({ id: "me", self: true }), device({ id: "r", joined: "recovery", confirmed: true })]);
  await sync.changed();
  expect(dispatch).toHaveBeenLastCalledWith({ type: "dismissNotice", id: "sync-recovery-joined" });
  expect(dispatch).toHaveBeenCalledTimes(2);
});

const recovered = (id: string, name = "PC") => device({ id, name, joined: "recovery", confirmed: false });
const me = device({ id: "me", self: true });

it("removing the recovered device dismisses the notice", async () => {
  const { sync, dispatch, request, setDevices } = setup({ devices: [me, recovered("r")] });
  await sync.changed();
  expect(await sync.remove("r")).toBe("ok");
  expect(request).toHaveBeenCalledWith("sync.remove", { deviceId: "r" });
  setDevices([me]);
  await sync.changed();
  expect(dispatch.mock.calls.map((c) => c[0].type)).toEqual(["showNotice", "dismissNotice"]);
});

it("a newer unconfirmed recovery device replaces the notice", async () => {
  const { sync, dispatch, setDevices } = setup({ devices: [me, recovered("r1", "PC")] });
  await sync.changed();
  setDevices([me, recovered("r2", "Mac")]);
  await sync.changed();
  expect(dispatch).toHaveBeenLastCalledWith({ type: "showNotice", id: "sync-recovery-joined", deviceId: "r2", name: "Mac" });
});

it("an overtaken devices answer cannot bring back a dismissed notice", async () => {
  const { sync, dispatch, request } = setup();
  let slow!: (d: SyncDevice[]) => void;
  request.mockImplementationOnce(() => new Promise((done) => (slow = done as (d: SyncDevice[]) => void)));
  const first = sync.changed();
  await sync.changed(); // newer answer: no recovered device
  slow([me, recovered("r")]); // the older answer arrives last
  await first;
  expect(dispatch).not.toHaveBeenCalled();
});

it("this device's own unconfirmed recovery join shows no notice", async () => {
  const { sync, dispatch } = setup({ devices: [device({ id: "me", self: true, joined: "recovery", confirmed: false })] });
  await sync.changed();
  expect(dispatch).not.toHaveBeenCalled();
});

it("onChanged hears each sync.changed until unsubscribed", async () => {
  const { sync } = setup();
  const cb = vi.fn();
  const off = sync.onChanged(cb);
  await sync.changed();
  off();
  await sync.changed();
  expect(cb).toHaveBeenCalledOnce();
});

it("suggestions: the cloud folders that exist, Google Drive's per-account folders included", async () => {
  const dirs = new Set(["/h/Dropbox", "/h/Library/CloudStorage/GoogleDrive-a@b.fr/My Drive", "/h/Google Drive"]);
  const fs = { exists: async (p: string) => dirs.has(p), children: async (p: string) => (p === "/h/Library/CloudStorage" ? ["/h/Library/CloudStorage/GoogleDrive-a@b.fr", "/h/Library/CloudStorage/OneDrive-x"] : []) };
  expect(await syncSuggestions("/h", "mac", fs)).toEqual([
    { label: "Dropbox", path: "/h/Dropbox" },
    { label: "Google Drive", path: "/h/Library/CloudStorage/GoogleDrive-a@b.fr/My Drive" },
  ]);
  expect(await syncSuggestions("/h", "linux", fs)).toEqual([
    { label: "Dropbox", path: "/h/Dropbox" },
    { label: "Google Drive", path: "/h/Google Drive" },
  ]);
});

it("a join request is raised once for the dialog; refused here it does not come back, a new one does, none left clears it", async () => {
  const { sync, dispatch, setRequests } = setup();
  const r1 = { id: "r1", name: "PC", platform: "linux" }, r2 = { id: "r2", name: "Mac", platform: "darwin" };
  const raised = () => dispatch.mock.calls.map(([a]) => a).filter((a) => a.type === "setSyncRequest");
  await sync.changed();
  expect(raised()).toEqual([]);
  setRequests([r1]);
  await sync.changed();
  await sync.changed();
  expect(raised()).toEqual([{ type: "setSyncRequest", request: r1 }]);
  sync.refuse("r1");
  await sync.changed();
  expect(raised().slice(1)).toEqual([{ type: "setSyncRequest", request: null }]);
  setRequests([r1, r2]);
  await sync.changed();
  expect(raised().at(-1)).toEqual({ type: "setSyncRequest", request: r2 });
  setRequests([]);
  await sync.changed();
  await sync.changed();
  expect(raised().slice(3)).toEqual([{ type: "setSyncRequest", request: null }]);
});
