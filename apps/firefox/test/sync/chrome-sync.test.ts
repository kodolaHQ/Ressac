import { expect, it, vi } from "vitest";
import { createSettingsSync } from "../../chrome/store/sync.ts";
import { initialState } from "../../core/state/initial-state";
import type { BrowserState } from "../../shared/model";

const base = initialState(() => "x");
const withSettings = (o: Record<string, unknown>) => ({ ...base, settings: { ...base.settings, ...o } }) as BrowserState;
const setup = (reject = false) => {
  const request = vi.fn(() => (reject ? Promise.reject(new Error("off")) : Promise.resolve({})));
  const dispatch = vi.fn();
  return { request, dispatch, sync: createSettingsSync({ request, dispatch }) };
};

it("sends a changed synced setting", () => {
  const { sync, request } = setup();
  sync.changed(withSettings({ vimMode: true }), base, { type: "setVimMode", enabled: true });
  expect(request).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith("sync.put", { changes: [{ kind: "setting", id: "vimMode", data: true }] });
});

it("an action that leaves settings untouched costs no comparison", () => {
  const { sync, request } = setup();
  const stringify = vi.spyOn(JSON, "stringify");
  try {
    sync.changed({ ...base }, base, { type: "setVimMode", enabled: false });
    expect(stringify).not.toHaveBeenCalled();
  } finally { stringify.mockRestore(); }
  expect(request).not.toHaveBeenCalled();
});

it("ignores a local setting", () => {
  const { sync, request } = setup();
  sync.changed(withSettings({ sidebarWidth: 999 }), base, { type: "setVimMode", enabled: false });
  expect(request).not.toHaveBeenCalled();
});

it("does not echo what arrived", () => {
  const { sync, request } = setup();
  sync.changed(withSettings({ vimMode: true }), base, { type: "applySyncedSettings", settings: { vimMode: true } });
  expect(request).not.toHaveBeenCalled();
});

it("dispatches arrived settings once, skipping deleted and other kinds", () => {
  const { sync, dispatch } = setup();
  const v = { c: 1, d: "a" };
  sync.arrived([
    { kind: "setting", id: "vimMode", v, data: true },
    { kind: "setting", id: "sidebarSide", v, data: "right" },
    { kind: "setting", id: "language", v, del: true },
    { kind: "other", id: "x", v, data: 1 },
  ]);
  expect(dispatch).toHaveBeenCalledOnce();
  expect(dispatch).toHaveBeenCalledWith({ type: "applySyncedSettings", settings: { vimMode: true, sidebarSide: "right" } });
});

it("all sends every synced key, and a rejected request is swallowed", async () => {
  const { sync, request } = setup(true);
  sync.all(base);
  expect((request.mock.calls[0] as unknown[])[1]).toMatchObject({ ifAbsent: true });
  expect((request.mock.calls[0] as unknown[])[1]).toMatchObject({ changes: expect.arrayContaining([{ kind: "setting", id: "engine", data: base.settings.engine }]) });
  await new Promise((r) => setTimeout(r, 0)); // no unhandled rejection
});

it("an engine's Ollama address stays on this device: changing only it puts nothing", () => {
  const { sync, request } = setup();
  const local = withSettings({ ownEngine: { ...base.settings.ownEngine, ollamaUrl: "http://127.0.0.1:9999" } });
  sync.changed(local, base, { type: "setVimMode", enabled: false });
  expect(request).not.toHaveBeenCalled();
  const next = withSettings({ ownEngine: { ...local.settings.ownEngine, ollamaModel: "gemma3" } });
  sync.changed(next, local, { type: "setVimMode", enabled: false });
  expect(request).toHaveBeenCalledWith("sync.put", { changes: [{ kind: "setting", id: "ownEngine", data: next.settings.ownEngine }] });
});
