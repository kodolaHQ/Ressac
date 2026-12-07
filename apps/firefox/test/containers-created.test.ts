import { expect, it } from "vitest";

// containerFor tells its listeners only when it creates a container (sync then writes that profile's decisions).
it("a container created here is told once; the default profile and an existing one are not", async () => {
  const identities: { userContextId: number; public: boolean; name: string }[] = [];
  const service = {
    _identities: identities,
    _lastUserContextId: 5,
    getPrivateIdentity: (name: string) => identities.find((i) => i.name === name),
    ensureDataReady() {},
    saveSoon() {},
  };
  (globalThis as any).ChromeUtils = { importESModule: () => ({ ContextualIdentityService: service }) };
  const { containerFor, onContainerCreated } = await import("../chrome/store/containers");
  const told: string[] = [];
  onContainerCreated((p) => told.push(p));
  expect(containerFor("default")).toBe(0);
  expect(containerFor("p2")).toBe(6);
  expect(containerFor("p2")).toBe(6);
  expect(told).toEqual(["p2"]);
});
