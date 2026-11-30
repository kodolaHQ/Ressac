import { AGENT_PROFILE, tabProfile, type BrowserState } from "../../shared/model";

/** The sites listed in Réglages › Agent, kept across launches. */
const PREF = "ressac.agent.handedSites";

/** The http(s) hosts of the agent's tabs the user has the hand on (band « à vous »): where a hand-over sign-in can happen. */
export function handedHosts(state: BrowserState): string[] {
  return Object.values(state.tabs).flatMap((t) => {
    if (t.agentSearch?.state !== "yours" || tabProfile(state, t) !== AGENT_PROFILE || !URL.canParse(t.url)) return [];
    const u = new URL(t.url);
    return u.protocol === "https:" || u.protocol === "http:" ? [u.hostname] : [];
  });
}

export interface HandedSites {
  /** Notes the sites of the hands open in `state` (called on each tab change). */
  note(state: BrowserState): void;
  list(): string[];
  /** « Se déconnecter »: the site's cookies and storage in the agent's profile are wiped, then it leaves the list. */
  signOut(site: string): Promise<string[]>;
}

/**
 * Réglages › Agent's « Sites où l'agent est connecté »: every site the user browsed while they had the hand on an agent
 * tab (a hand_over, a check page, a sign-in), by its base domain, as Firefox clears a site.
 * shortcut: a sign-in popup's own sites (popup.ts) are not noted, only the tab's; note them too if testers sign in through popups.
 */
export function handedSites(o: { read(): string; write(text: string): void; site(host: string): string; clear(site: string): Promise<void> }): HandedSites {
  const list = (): string[] => {
    try {
      const v: unknown = JSON.parse(o.read() || "[]");
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  };
  return {
    note(state) {
      const hosts = handedHosts(state);
      if (!hosts.length) return; // the usual tab change: no pref read
      const known = list();
      const added = [...new Set(hosts.map(o.site))].filter((s) => !known.includes(s));
      if (added.length) o.write(JSON.stringify([...known, ...added].sort()));
    },
    list,
    async signOut(site) {
      // Only a listed site: the page names no other one to wipe.
      if (!list().includes(site)) return list();
      await o.clear(site);
      o.write(JSON.stringify(list().filter((s) => s !== site)));
      return list();
    },
  };
}

/** The chrome's instance: a pref, Firefox's base domain, and clearData on the agent profile's container. */
export function chromeHandedSites(container: () => number | null): HandedSites {
  return handedSites({
    read: () => Services.prefs.getStringPref(PREF, "[]"),
    write: (text) => Services.prefs.setStringPref(PREF, text),
    site: (host) => {
      try {
        return Services.eTLD.getBaseDomainFromHost(host);
      } catch {
        return host; // an IP address or a single-label host is its own site
      }
    },
    clear: (site) => {
      const userContextId = container();
      if (userContextId === null) return Promise.resolve();
      // A failed cookie wipe rejects, so the site stays listed: the row must not claim a sign-out that did not happen.
      return new Promise<void>((ok, bad) =>
        Services.clearData.deleteDataFromSite(site, { userContextId }, true, Ci.nsIClearDataService.CLEAR_COOKIES_AND_SITE_DATA, {
          onDataDeleted: (failed: number) => (failed & Ci.nsIClearDataService.CLEAR_COOKIES ? bad(new Error("cookies not cleared")) : ok()),
        }),
      );
    },
  });
}
