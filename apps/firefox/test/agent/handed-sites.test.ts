import { describe, expect, it } from "vitest";
import { handedHosts, handedSites } from "../../chrome/agent/handed-sites";
import type { BrowserState, Tab } from "../../shared/model";

const band = (state: "working" | "yours" | "idle") => ({ state, text: "", pages: 0, startedAt: 0 });
const stateOf = (tabs: Record<string, Partial<Tab>>) => ({ tabs, spaces: [{ id: "s", profile: "default" }] }) as unknown as BrowserState;

describe("handed sites (P-17a)", () => {
  it("only the agent profile's tabs the user has the hand on, http(s) only", () => {
    const s = stateOf({
      a: { url: "https://accounts.example.com/login", profile: "agent", agentSearch: band("yours") },
      b: { url: "https://working.example.org/", profile: "agent", agentSearch: band("working") },
      c: { url: "https://mine.example.net/", spaceId: "s", agentSearch: band("yours") },
      d: { url: "ressac://settings", profile: "agent", agentSearch: band("yours") },
    });
    expect(handedHosts(s)).toEqual(["accounts.example.com"]);
  });

  it("notes base domains once, kept sorted; « Se déconnecter » wipes a listed site only, then drops it", async () => {
    let pref = "";
    const cleared: string[] = [];
    const sites = handedSites({
      read: () => pref,
      write: (t) => (pref = t),
      site: (h) => h.split(".").slice(-2).join("."),
      clear: async (site) => void cleared.push(site),
    });
    sites.note(stateOf({ a: { url: "https://www.zeta.com/", profile: "agent", agentSearch: band("yours") } }));
    sites.note(stateOf({ a: { url: "https://accounts.zeta.com/", profile: "agent", agentSearch: band("yours") }, b: { url: "http://alpha.com/x", profile: "agent", agentSearch: band("yours") } }));
    expect(sites.list()).toEqual(["alpha.com", "zeta.com"]);

    expect(await sites.signOut("other.com")).toEqual(["alpha.com", "zeta.com"]);
    expect(cleared).toEqual([]);
    expect(await sites.signOut("zeta.com")).toEqual(["alpha.com"]);
    expect(cleared).toEqual(["zeta.com"]);
  });

  it("a failed wipe keeps the site listed", async () => {
    const sites = handedSites({ read: () => '["zeta.com"]', write: () => {}, site: (h) => h, clear: async () => { throw new Error("cookies not cleared"); } });
    await expect(sites.signOut("zeta.com")).rejects.toThrow();
    expect(sites.list()).toEqual(["zeta.com"]);
  });

  it("a damaged pref reads as no site", () => {
    const sites = handedSites({ read: () => "{oops", write: () => {}, site: (h) => h, clear: async () => {} });
    expect(sites.list()).toEqual([]);
  });
});
