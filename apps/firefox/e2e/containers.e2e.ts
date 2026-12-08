import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleanupXpis, identities, installAddon } from "./addons";
import { dispatch, state, waitFor, waitReady } from "./firefox";
import { launchRessac } from "./launch";
import { startServer } from "./server";

const STORE = "chrome://browser/content/ressac/store.sys.mjs";
const CIS = 'ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs").ContextualIdentityService';

let server: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => (server = await startServer()));
afterAll(async () => {
  await server?.close();
  await cleanupXpis();
});

describe("profile containers", () => {
  it("a profile container survives an enterprise-policy sweep", async () => {
    const w = await launchRessac();
    try {
      const m = w.marionette;
      await m.setContext("chrome");
      await waitReady(m);
      const r = await m.execute<{ policy: number; kept: boolean }>(`return (async () => {
        const store = await ChromeUtils.importESModule("${STORE}").ready;
        const cis = ${CIS};
        const id = store.containerFor("p1");
        const tab = gBrowser.addTab("${server.url}/cookie", { userContextId: id, triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
        const cookies = () => Services.cookies.getCookiesFromHost("127.0.0.1", { userContextId: id }).length;
        // Until the response's cookie is stored, not a fixed pause.
        for (let i = 0; i < 100 && !cookies(); i++) await new Promise((r) => setTimeout(r, 100));
        gBrowser.removeTab(tab);
        // SitePolicies.onMissing: removes every policy identity.
        for (const i of cis.getPolicyIdentities()) cis.removePolicyIdentity(i.userContextId);
        const out = { policy: cis.getPolicyIdentities().filter((i) => i.name.includes("webaios-")).length, kept: !!cis.getPrivateIdentity("userContextIdInternal.webaios-p1") && cookies() === 1 };
        return out;
      })();`);
      expect(r).toMatchObject({ policy: 0, kept: true });
    } finally {
      await w.close();
    }
  });

  // Firefox 162 keeps containers in a Rust store that containerFor swaps (chrome/store/containers.ts): it must reach disk.
  it("a profile container keeps its id, its privacy and its cookies across a restart", async () => {
    const profile = await mkdtemp(path.join(os.tmpdir(), "ressac-firefox-"));
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "ressac-data-"));
    const look = `return (async () => {
      const store = await ChromeUtils.importESModule("${STORE}").ready;
      const cis = ${CIS};
      const id = store.containerFor("p1");
      return { id, private: !cis.getPublicIdentities().some((i) => i.userContextId === id), cookies: Services.cookies.getCookiesFromHost("127.0.0.1", { userContextId: id }).length };
    })();`;
    try {
      let w = await launchRessac({ profile, dataDir });
      let m = w.marionette;
      await m.setContext("chrome");
      await waitReady(m);
      await m.execute(`return (async () => {
        const store = await ChromeUtils.importESModule("${STORE}").ready;
        const id = store.containerFor("p1");
        const tab = gBrowser.addTab("${server.url}/cookie", { userContextId: id, triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
        const cookies = () => Services.cookies.getCookiesFromHost("127.0.0.1", { userContextId: id }).length;
        // Until the response's cookie is stored, not a fixed pause.
        for (let i = 0; i < 100 && !cookies(); i++) await new Promise((r) => setTimeout(r, 100));
        gBrowser.removeTab(tab);
      })();`);
      const before = await m.execute<{ id: number; private: boolean; cookies: number }>(look);
      expect(before).toMatchObject({ private: true, cookies: 1 });
      await w.close();
      w = await launchRessac({ profile, dataDir });
      m = w.marionette;
      await m.setContext("chrome");
      await waitReady(m);
      try {
        expect(await m.execute(look)).toEqual(before);
      } finally {
        await w.close();
      }
    } finally {
      await Promise.all([rm(profile, { recursive: true, force: true }), rm(dataDir, { recursive: true, force: true })]);
    }
  });

  it("a public ressac container whose internal name exists is left untouched at start", async () => {
    const profile = await mkdtemp(path.join(os.tmpdir(), "ressac-firefox-"));
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "ressac-data-"));
    try {
      let w = await launchRessac({ profile, dataDir });
      let m = w.marionette;
      await m.setContext("chrome");
      await waitReady(m);
      const ids = await m.execute<number[]>(`return (async () => {
        const store = await ChromeUtils.importESModule("${STORE}").ready;
        return [store.containerFor("p1"), ${CIS}.create("ressac-p1", "fence", "blue").userContextId];
      })();`);
      await w.close();
      w = await launchRessac({ profile, dataDir });
      m = w.marionette;
      await m.setContext("chrome");
      await waitReady(m);
      const r = await m.execute<{ internal?: number; twin: boolean }>(`return (async () => {
        await ChromeUtils.importESModule("${STORE}").ready;
        return { internal: ${CIS}.getPrivateIdentity("userContextIdInternal.webaios-p1")?.userContextId,
          twin: ${CIS}.getPublicIdentities().some((i) => i.userContextId === arguments[0] && i.name === "ressac-p1") };
      })();`, [ids[1]]);
      expect(r).toEqual({ internal: ids[0], twin: true });
      await w.close();
    } finally {
      await Promise.all([rm(profile, { recursive: true, force: true }), rm(dataDir, { recursive: true, force: true })]);
    }
  });

  it("an add-on with contextualIdentities sees no profile container", async () => {
    const w = await launchRessac();
    try {
      const m = w.marionette;
      await m.setContext("chrome");
      await waitReady(m);
      const windowId = (await state(m)).windows[0]!.id;
      await dispatch(m, { type: "createSpace", name: "B", icon: "🅱", private: false, profile: "new", windowId: windowId });
      await dispatch(m, { type: "openTab", windowId: windowId, url: `${server.url}/a.html` });
      const names = `const s = ${CIS}; s.ensureDataReady(); return JSON.parse(new TextDecoder().decode(s._store.serialize())).identities.filter((i) => i.name?.startsWith("userContextIdInternal.webaios-")).length;`;
      await waitFor(m, names, (n) => n === 1);
      await installAddon(m, identities(server.url));
      for (let i = 0; i < 150 && !server.paths.some((p) => p.startsWith("/note/ci-")); i++) await new Promise((r) => setTimeout(r, 100));
      const note = server.paths.find((p) => p.startsWith("/note/ci-"))!;
      expect(note).toBeDefined();
      const seen: string[] = JSON.parse(decodeURIComponent(note.slice("/note/ci-".length)));
      expect(seen.filter((n) => n.startsWith("webaios-") || n.startsWith("userContextIdInternal"))).toEqual([]);
    } finally {
      await w.close();
    }
  });
});
