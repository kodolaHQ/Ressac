import { expect, test } from "vitest";
import type { Space, WindowState, BrowserState, SpaceId, ProfileId } from "../shared/model";
import { format } from "../shared/i18n";
import { profileLabel, profilesForGrant, openableUrl, userLinks } from "../ui/home-profiles";
import type { ShownWidget } from "../shared/api";

const say = (id: string, args?: Record<string, string>) => format("fr", id, args);

const space = (id: string, name: string, profile: ProfileId, isPrivate = false): Space => ({
  id,
  name: name,
  icon: "",
  pinned: [],
  folders: [],
  private: isPrivate,
  profile: profile,
  aura: "aube",
});

const win = (id: string, activeSpace: SpaceId): WindowState => ({
  id,
  activeSpace: activeSpace,
  order: {},
  active: {},
  compact: false,
  agentPanelOpen: false,
  recentlyClosed: [],
  frame: null,
});

const state = (spaces: Space[], profiles: ProfileId[], windows: WindowState[]) =>
  ({ spaces: spaces, profiles: profiles.map((id) => ({ id })), windows: windows }) as Pick<BrowserState, "profiles" | "spaces" | "windows">;

test("a profile used by a private space is excluded, even shared with a non-private space", () => {
  const s = state(
    [space("e1", "Perso", "perso"), space("e2", "Privé", "prive", true), space("e3", "Boulot", "perso", true)],
    ["default", "perso", "prive"],
    [win("f1", "e1")],
  );
  expect(profilesForGrant(s, "f1", say).map((p) => p.id)).toEqual(["default"]);
});

test("the window's active space's profile is ticked by default, if it is readable", () => {
  const s = state(
    [space("e1", "Perso", "perso"), space("e2", "Boulot", "default"), space("e3", "Privé", "prive", true)],
    ["default", "perso", "prive"],
    [win("f1", "e1"), win("f2", "e3")],
  );
  expect(profilesForGrant(s, "f1", say)).toEqual([
    { id: "default", label: "Profil de « Boulot »", isDefault: false },
    { id: "perso", label: "Profil de « Perso »", isDefault: true },
  ]);
  // The active space is private: its profile is excluded, so nothing is ticked.
  expect(profilesForGrant(s, "f2", say).every((p) => !p.isDefault)).toBe(true);
});

test("a profile without a space keeps a neutral label", () => {
  const s = state([space("e1", "Perso", "perso")], ["perso", "autre"], [win("f1", "e1")]);
  expect(profilesForGrant(s, "f1", say)).toContainEqual({ id: "autre", label: "Profil « autre »", isDefault: false });
});

test("a widget link: http(s) only, never the machine nor the local network", () => {
  expect(openableUrl("https://exemple.test/article")).toBe(true);
  expect(openableUrl("http://exemple.test/")).toBe(true);
  expect(openableUrl("javascript:alert(1)")).toBe(false);
  expect(openableUrl("file:///etc/hosts")).toBe(false);
  expect(openableUrl("https://localhost/")).toBe(false);
  expect(openableUrl("http://127.0.0.1:5300/")).toBe(false);
  expect(openableUrl("http://[::1]/")).toBe(false);
  expect(openableUrl("http://10.1.2.3/")).toBe(false);
  expect(openableUrl("http://192.168.1.4/")).toBe(false);
  expect(openableUrl("http://machine.local/")).toBe(false);
  expect(openableUrl("pas une url")).toBe(false);
});

test("profileLabel: a profile shared by two spaces lists both; one without a space is neutral", () => {
  const s = state([space("e1", "Perso", "perso"), space("e2", "Travail", "perso")], ["perso", "autre"], []);
  expect(profileLabel(s, "perso", say)).toBe("Profil de « Perso, Travail »");
  expect(profileLabel(s, "autre", say)).toBe("Profil « autre »");
});

test("userLinks: only the links of the host-filled Agenda and Mails, never another widget's", () => {
  const widgets = [
    { id: "mails", data: { mails: [{ link: "https://mail.google.com/mail/u/0/#inbox/a" }] }, connections: { profile: "p", empty: false } },
    { id: "agenda", data: { events: [{ link: "https://calendar.google.com/e", visio: { url: "https://meet.google.com/x" } }] }, connections: { profile: "p", empty: false } },
    // An agent widget's data, even with a mail-like shape, and the tile's own links: not the user's.
    { id: "actus-tech", data: { mails: [{ link: "https://code.exemple.invalid/onglets" }] } },
    { id: "journee", data: null, journee: { links: ["https://code.exemple.invalid/onglets"] } },
    { id: "x", error: "unreadable" },
  ] as unknown as ShownWidget[];
  expect([...userLinks(widgets)].sort()).toEqual(["https://calendar.google.com/e", "https://mail.google.com/mail/u/0/#inbox/a", "https://meet.google.com/x"]);
});
