import { expect, test, vi } from "vitest";

vi.stubGlobal("JSWindowActorParent", class {});
vi.stubGlobal("JSWindowActorChild", class {});
// The sandbox runs the stringified snapshot with `window` = the fake page window.
let page: unknown;
vi.stubGlobal("Cu", { Sandbox: () => ({}), nukeSandbox: () => {}, evalInSandbox: (code: string) => new Function("window", `return ${code}`)(page) });
const { RessacPageChild } = await import("../chrome/agent/page-actor");

/** Outlook web's in-page store with one inbox row whose conversation relation is not there yet. */
function outlookPage() {
  const relations = new Map<string, unknown>();
  const stores = new Map<string, unknown>([
    ["folderStore", { folderTable: new Map([["i", { distinguishedFolderType: "inbox", UnreadCount: 3 }]]) }],
    ["owaSessionStore", { userConfiguration: { SessionSettings: { UserEmailAddress: "ana@outlook.fr" }, UserOptions: {} } }],
    ["listview", { listViewStateByModule: new Map([["Mail", { selectedTableViewId: "v" }]]), tableViews: new Map([["v", { rowKeys: ["r1"], tableQuery: {} }]]), tableViewConversationRelations: relations, conversationItems: new Map([["c1", { subject: "Point" }]]) }],
  ]);
  page = { __satchelGlobalContext: { rootStore: stores }, setTimeout };
  const map = () => relations.set("vr1", { id: "c1", lastSender: { Mailbox: { Name: "Bob" } }, lastDeliveryTimeStamp: "2026-11-28T07:00:00Z", previewText: "p", unreadCount: 1 });
  return { map };
}
const read = (waitMs: number) => {
  const child = Object.assign(new RessacPageChild(), { document: { scrollingElement: null, documentElement: null, nodePrincipal: {} }, contentWindow: page });
  return child.receiveMessage({ name: "outlook", data: { waitMs } }) as Promise<{ rowCount?: number; conversations?: unknown[] }>;
};

test("the Outlook read waits until a shown row maps to its conversation, and reports the row count", async () => {
  const { map } = outlookPage();
  setTimeout(map, 250);
  const s = await read(5_000);
  expect(s.rowCount).toBe(1);
  expect(s.conversations).toHaveLength(1);
});

test("rows that never map end at the deadline with rowCount and no conversation", async () => {
  outlookPage();
  const s = await read(300);
  expect([s.rowCount, s.conversations]).toEqual([1, []]);
});
