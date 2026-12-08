import { expect, it } from "vitest";

// A Firefox 162 containers store: the identities live in a document it serializes; init opens a new store on one.
type Doc = { lastUserContextId: number; identities: { userContextId: number; public: boolean; name?: string }[] };
const storeOf = (doc: Doc) => ({
  doc,
  serialize: () => new TextEncoder().encode(JSON.stringify(doc)),
  unsetCallback() {},
});
let current = storeOf({ lastUserContextId: 5, identities: [{ userContextId: 4294967295, public: false, name: "userContextIdInternal.webextStorageLocal" }] });
const service = {
  get _store() { return current; },
  set _store(s) { current = s; },
  getPrivateIdentity: (name: string) => current.doc.identities.find((i) => !i.public && i.name === name),
  ensureDataReady() {},
  saveSoon() {},
};
const modules = {
  ContextualIdentityService: service,
  ContainersCallback: class {},
  ContainersStore: { init: (bytes: Uint8Array) => storeOf(JSON.parse(new TextDecoder().decode(bytes))) },
};
(globalThis as any).ChromeUtils = { importESModule: () => modules };
(globalThis as any).Services = { clearData: { deleteDataFromOriginAttributesPattern() {} } };
const containers = await import("../chrome/store/containers");

// containerFor tells its listeners only when it creates a container (sync then writes that profile's decisions).
it("a container created here is told once; the default profile and an existing one are not", () => {
  const told: string[] = [];
  containers.onContainerCreated((p) => told.push(p));
  expect(containers.containerFor("default")).toBe(0);
  expect(containers.containerFor("p2")).toBe(6);
  expect(containers.containerFor("p2")).toBe(6);
  expect(told).toEqual(["p2"]);
  // Firefox's reserved identity is kept, and the new one is private.
  expect(current.doc.identities.map((i) => i.userContextId)).toEqual([4294967295, 6]);
  expect(current.doc.lastUserContextId).toBe(6);
});

it("a site container is recognised by its id, then removed with its identity only", () => {
  const id = containers.siteContainer("mail");
  expect(containers.isSiteContainer(id)).toBe(true);
  expect(containers.isAppContainer(id)).toBe(false);
  containers.removeContainer("site-mail");
  expect(containers.existingContainer("site-mail")).toBe(null);
  expect(containers.isSiteContainer(id)).toBe(false);
  expect(current.doc.identities.some((i) => i.userContextId === 4294967295)).toBe(true);
});
