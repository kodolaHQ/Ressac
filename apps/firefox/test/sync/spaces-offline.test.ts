import { rename } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { harness } from "./harness.ts";
import type { Sync } from "../../host/sync/engine.ts";
import { createSpacesSync } from "../../chrome/store/sync-spaces";
import { createStore } from "../../chrome/store/store";
import { initialState } from "../../core/state/initial-state";
import type { BrowserState } from "../../shared/model";

const h = harness("ressac-spaces-offline-");
let n = 0;

/** The chrome's bridge on a real engine, as host.ts wires `sync.records` and `sync.put`. */
function bridge(engine: Sync, state: BrowserState) {
  const store = createStore(state);
  const request = async (method: string, params?: unknown): Promise<unknown> => {
    if (method === "sync.records") return engine.records((params as { kinds: string[] }).kinds);
    if (method === "sync.put") return engine.put((params as { changes: never[] }).changes);
    throw new Error(method);
  };
  const sync = createSpacesSync({ request, dispatch: (a) => store.dispatch(a, () => `g${++n}`), state: () => store.state });
  store.subscribe(sync.changed);
  return { store, sync };
}

it("edits made while the folder is away, on a device that read the vault before, survive the restart that brings the folder back", async () => {
  const { B } = await h.two();
  const first = initialState(() => `g${++n}`);
  first.spaces[0]!.name = "Maison";
  const b = bridge(B, first);
  await b.sync.refresh();
  expect(b.store.state.syncLinked).not.toBeNull();
  await B.scan();
  B.stop();
  const away = join(h.root, "away");
  await rename(h.folder, away);
  const B2 = h.engine("B");
  await B2.start();
  B2.stop();
  const b2 = bridge(B2, b.store.state);
  await b2.sync.refresh();
  const id = b2.store.state.spaces[0]!.id;
  b2.store.dispatch({ type: "updateSpace", id, name: "Atelier", icon: "🌊", private: false, profile: "default" });
  // The put lands in the engine's saved state.
  await expect.poll(async () => (await h.state("B")).pending?.length).toBeGreaterThan(0);
  await rename(away, h.folder);
  const B3 = h.engine("B");
  await B3.start();
  B3.stop();
  const b3 = bridge(B3, b2.store.state);
  await b3.sync.refresh();
  expect(b3.store.state.spaces.map((s) => s.name)).toEqual(["Atelier"]);
});
