import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Action } from "../shared/api";
import { dispatch, state, waitReady } from "./firefox";
import { WIDGET_FOLDER, setOnHome, tileText, writeLayout, writeTile } from "./journee";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { click, inFrame, inUi, missingApi, waitUi } from "./ui";

// Agenda and Mails in « Votre journée »: calendars added in Réglages › Connexions, Gmail found in the space's session,
// « Rejoindre », a home per space, a private space, a signed-out Gmail, and the iCal address kept out of every file.
// Every https request goes through a local proxy to one TLS server (certificate checks off for the run), so
// calendar.google.com, mail.google.com, meet.google.com, outlook.live.com and outlook.office.com are local fakes and nothing
// reaches the real web.
// The home runs on the real clock: « Rejoindre » follows the UI's own `new Date()`, so events are placed from now.

const SHIPPED = path.resolve(import.meta.dirname, "../../../packages/kernel/templates/fr/widgets");
const MEET = "https://meet.google.com/abc-defg-hij";
const YOUTUBE = "https://www.youtube.com/watch?v=e2eRessac01";
// The secret part of an iCal address: what must never land in a file.
const TOKEN = "e2esecret7f3a9c2e7b1d4f60aa5e";
const TOKEN_BAD = "e2esecretbad7c20b9a4e61d8f35";
const TOKEN_WORK = "e2esecretwork51c0d8e6f2a49b17";
const TOKEN_LATER = "e2esecretlater9d41b7c03e6a28f5";
const calendarUrl = (token: string) => `https://calendar.google.com/calendar/ical/${token}/basic.ics`;
const MAIL_U1 = "18c2f0a1b2c3d4f6";

/** UTC stamp of an iCal date-time. */
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
/**
 * A start 5 min from now, kept on today (latest 23:50 local): « Rejoindre » shows from 10 min before until the end.
 * shortcut: a test running across local midnight sees its events go to yesterday, upgrade if the suite runs at midnight.
 */
function soon(): Date {
  const now = new Date();
  const late = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 50);
  return new Date(Math.min(now.getTime() + 5 * 60_000, late.getTime()));
}
type Ev = { uid: string; title: string; start: Date; minutes: number; extra?: string[] };
const ics = (events: Ev[]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Ressac e2e//FR",
    ...events.flatMap((e) => [
      "BEGIN:VEVENT",
      `UID:${e.uid}`,
      `DTSTAMP:${stamp(new Date())}`,
      `DTSTART:${stamp(e.start)}`,
      `DTEND:${stamp(new Date(e.start.getTime() + e.minutes * 60_000))}`,
      `SUMMARY:${e.title}`,
      ...(e.extra ?? []),
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
    "",
  ].join("\r\n");
/** Built on each read, from the time of the read. */
const CALENDARS: Record<string, () => string> = {
  // Three events in the agenda's window: a Meet meeting, a weekly one (started 3 weeks ago, its last time today), a live
  // stream with a YouTube link only, at the same time as the meeting so « Rejoindre » would show if it were one.
  [TOKEN]: () => {
    const s = soon();
    return ics([
      { uid: "meet@e2e", title: "Point d'équipe", start: s, minutes: 60, extra: [`LOCATION:${MEET}`, `X-GOOGLE-CONFERENCE:${MEET}`] },
      { uid: "weekly@e2e", title: "Hebdo produit", start: new Date(s.getTime() - 21 * 86_400_000), minutes: 30, extra: [`RRULE:FREQ=WEEKLY;UNTIL=${stamp(new Date(s.getTime() + 3_600_000))}`] },
      { uid: "live@e2e", title: "Conférence en direct", start: s, minutes: 60, extra: [`DESCRIPTION:Le direct : ${YOUTUBE}`, `URL:${YOUTUBE}`] },
    ]);
  },
  [TOKEN_BAD]: () => "<html>pas un agenda</html>",
  [TOKEN_WORK]: () => ics([{ uid: "work@e2e", title: "Comité Pro", start: soon(), minutes: 45 }]),
  // Nothing today: one event three days on.
  [TOKEN_LATER]: () => {
    const now = new Date();
    return ics([{ uid: "later@e2e", title: "Dentiste", start: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3, 10), minutes: 30 }]);
  },
};

/** A Gmail unread feed (the Atom 0.3 shape Google serves). */
function feed(index: number, address: string, unread: number, mails: { id: string; subject: string; from: string; minutesAgo: number }[]): string {
  const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString().replace(/\.\d{3}/, "");
  const entries = mails.map(
    (x, i) =>
      `<entry><title>${x.subject}</title><summary>Extrait de ${x.subject}</summary><link rel="alternate" href="https://mail.google.com/mail/u/${index}?account_id=${address}&amp;message_id=${x.id}&amp;view=conv&amp;extsrc=atom" type="text/html"/><modified>${at(x.minutesAgo)}</modified><issued>${at(x.minutesAgo)}</issued><id>tag:gmail.google.com,2004:${index}${i}</id><author><name>${x.from}</name><email>expediteur@example.com</email></author></entry>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?><feed version="0.3" xmlns="http://purl.org/atom/ns#"><title>Gmail - Inbox for ${address}</title><tagline>New messages in your Gmail Inbox</tagline><fullcount>${unread}</fullcount><link rel="alternate" href="https://mail.google.com/mail/u/${index}" type="text/html"/><modified>${at(0)}</modified>${entries.join("")}</feed>`;
}
/** Two accounts in the session: /u/0 and /u/1; /u/2 is sent elsewhere, as Google does for a missing account. 5 unread. */
const FEEDS = [
  () => feed(0, "perso.ressac@gmail.com", 3, [{ id: "18c2f0a1b2c3d4e5", subject: "Dîner samedi", from: "Camille", minutesAgo: 20 }]),
  () => feed(1, "pro.ressac@gmail.com", 2, [{ id: MAIL_U1, subject: "Revue du budget", from: "Jeanne", minutesAgo: 10 }]),
];
/** The session lost: every feed is sent to Google's sign-in. */
let signedOut = false;
/** Gmail unreachable: every feed connection is cut. */
let gmailDown = false;
/** Feed requests received (« Mettre à jour maintenant » reads again). */
let feedReads = 0;

/** Outlook web's conversation ids carry + / =: links must encode them. */
const OUTLOOK_IDS = ["AQQkADAwATM0MDAAMS1+facture/EDF==", "AQQkADAwATM0MDAAMS1+parents/Ecole=", "AQQkADAwATM0MDAAMS1+lu/Newsletter="];
const outlookMailLink = (id: string) => `https://outlook.live.com/mail/0/inbox/id/${encodeURIComponent(id)}`;
/** The personal session lost: /mail/0/ is sent to Microsoft's sign-in. */
let outlookSignedOut = false;
/** Outlook's page changed: its inbox count is no longer a number. */
let outlookUnknown = false;
/** A work account in the session: outlook.office.com/mail/ serves its data (else it is sent to the work sign-in). */
let outlookWork = false;

/**
 * Outlook web with the in-page store the page actor reads (chrome/agent/page-actor.ts outlookSnapshot): Maps as Outlook
 * keeps them, an inbox with `unread`, a focused view of 3 conversations (2 unread), the « Autres » banner figure.
 */
function outlookPage(o: { account: string; unread: number | string; prefix: string }): string {
  const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const conversations = [
    { id: o.prefix + OUTLOOK_IDS[0], subject: "Facture EDF", name: "EDF", address: "facture@edf.fr", date: at(5), unread: 1 },
    { id: o.prefix + OUTLOOK_IDS[1], subject: "Réunion parents", name: "École", address: "ecole@example.fr", date: at(30), unread: 2 },
    { id: o.prefix + OUTLOOK_IDS[2], subject: "Newsletter lue", name: "Lettre", address: "news@example.fr", date: at(60), unread: 0 },
  ];
  const data = JSON.stringify({ ...o, conversations });
  return `<!doctype html><meta charset="utf-8"><title>Outlook</title><script>
  const d = ${data.replace(/</g, "\\u003c")};
  const view = "mail-inbox-focused";
  const relations = new Map(), items = new Map();
  for (const c of d.conversations) {
    relations.set(view + "row-" + c.id, { instanceKey: c.id, id: c.id, lastSender: { Mailbox: { Name: c.name, EmailAddress: c.address } }, lastDeliveryTimeStamp: c.date, previewText: "Extrait de " + c.subject, unreadCount: c.unread });
    items.set(c.id, { subject: c.subject });
  }
  window.__satchelGlobalContext = { rootStore: new Map([
    ["folderStore", { folderTable: new Map([["f-sent", { distinguishedFolderType: "sentitems", UnreadCount: 0 }], ["f-inbox", { distinguishedFolderType: "inbox", UnreadCount: d.unread }]]) }],
    ["owaSessionStore", { userConfiguration: { SessionSettings: { UserEmailAddress: d.account }, UserOptions: { IsFocusedInboxEnabled: true } } }],
    ["listview", {
      listViewStateByModule: new Map([["Mail", { selectedTableViewId: view }]]),
      tableViews: new Map([[view, { rowKeys: d.conversations.map((c) => "row-" + c.id), tableQuery: { focusedViewFilter: 0 } }]]),
      tableViewConversationRelations: relations,
      conversationItems: items,
    }],
    [d.account + "_focusedInboxRollupStore", { unseenCountToDisplay: 7, uniqueSenders: ["Ne jamais lire"] }],
  ]) };
</script>Outlook`;
}

function answer(req: IncomingMessage, res: ServerResponse): void {
  const host = (req.headers.host ?? "").replace(/:\d+$/, "");
  const { pathname } = new URL(req.url ?? "/", "https://x");
  const redirect = (to: string) => void res.writeHead(302, { Location: to }).end();
  if (host === "calendar.google.com") {
    const make = CALENDARS[/^\/calendar\/ical\/([^/]+)\/basic\.ics$/.exec(pathname)?.[1] ?? ""];
    if (!make) return void res.writeHead(404).end();
    return void res.writeHead(200, { "Content-Type": "text/calendar; charset=utf-8" }).end(make());
  }
  const index = host === "mail.google.com" ? /^\/mail\/u\/(\d)\/feed\/atom$/.exec(pathname)?.[1] : undefined;
  if (index !== undefined) {
    feedReads++;
    if (gmailDown) return void req.socket.destroy();
    if (signedOut) return redirect("https://accounts.google.com/ServiceLogin?service=mail");
    const make = FEEDS[Number(index)];
    if (!make) return redirect("https://mail.google.com/mail/u/0/");
    // shortcut: the content type Gmail's feed is believed to have, check it against the real feed if a read fails there.
    return void res.writeHead(200, { "Content-Type": "text/xml; charset=UTF-8" }).end(make());
  }
  const html = (body: string) => void res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(body);
  // Only the read addresses: a mail or a sign-in opened in a tab gets the plain page below.
  if (host === "outlook.live.com" && pathname === "/mail/0/") {
    if (outlookSignedOut) return redirect("https://login.live.com/login.srf?wa=wsignin1.0");
    return html(outlookPage({ account: "perso.ressac@outlook.fr", unread: outlookUnknown ? "14" : 14, prefix: "" }));
  }
  if (host === "outlook.office.com" && pathname === "/mail/") {
    if (!outlookWork) return redirect("https://login.microsoftonline.com/common/oauth2/authorize");
    return html(outlookPage({ account: "pro.ressac@contoso.com", unread: 3, prefix: "pro-" }));
  }
  // A meeting, a mail opened from the home, Firefox's own background requests.
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<!doctype html><meta charset="utf-8"><title>${host}</title>${host}`);
}

const listen = (s: Server) => new Promise<number>((ok) => s.listen(0, "127.0.0.1", () => ok((s.address() as AddressInfo).port)));
let certs: string;
let pages: Server;
let proxy: Server;
let proxyPort: number;
beforeAll(async () => {
  certs = await mkdtemp(path.join(os.tmpdir(), "ressac-cert-"));
  const [key, cert] = [path.join(certs, "key.pem"), path.join(certs, "cert.pem")];
  // Any name: Firefox's certificate checks are off for the run.
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=connexions.test"], { stdio: "ignore" });
  pages = createHttpsServer({ key: readFileSync(key), cert: readFileSync(cert) }, answer);
  const pagesPort = await listen(pages);
  // Every https tunnel ends at the page server whatever its host; plain http is refused.
  proxy = createHttpServer((_req, res) => res.writeHead(404).end());
  proxy.on("connect", (_req, client, head) => {
    const up = connect(pagesPort, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) up.write(head);
      client.pipe(up).pipe(client);
    });
    // Either end closing closes the other: a feed connection cut by the page server (gmailDown) leaves no half-open
    // tunnel for afterAll's close to wait on.
    up.on("close", () => client.destroy());
    client.on("close", () => up.destroy());
    up.on("error", () => client.destroy());
    client.on("error", () => up.destroy());
  });
  proxyPort = await listen(proxy);
});
afterAll(async () => {
  pages?.closeAllConnections();
  proxy?.closeAllConnections();
  await Promise.all([new Promise((r) => pages?.close(r)), new Promise((r) => proxy?.close(r))]);
  await rm(certs, { recursive: true, force: true });
});

let w: LaunchedRessac | undefined;
let m: Marionette;
let dataDir: string | undefined;
afterEach(async () => {
  signedOut = false;
  gmailDown = false;
  outlookSignedOut = false;
  outlookUnknown = false;
  outlookWork = false;
  try {
    if (w) expect(await missingApi(m)).toEqual([]);
  } finally {
    await w?.close();
    w = undefined;
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

/**
 * The home: « Votre journée » narrow (its vertical list, whatever the hour) and, with `builtins`, Agenda and Mails as
 * « Afficher sur l'accueil » writes them (the shipped files, byte for byte, and `onHome`; with `hidden`, without it: under
 * the tile only). The browser's output goes to the data folder.
 */
async function launch(o: { builtins?: boolean; hidden?: boolean; ai?: boolean } = {}): Promise<void> {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "ressac-connexions-"));
  await writeTile(dataDir);
  const ids = o.builtins ? ["agenda", "mails"] : [];
  for (const id of ids) {
    await cp(path.join(SHIPPED, id), WIDGET_FOLDER(dataDir, id), { recursive: true });
    if (!o.hidden) await setOnHome(dataDir, id, true);
  }
  await writeLayout(dataDir, ids, { w: 450, h: 630 });
  w = await launchRessac({
    dataDir,
    ...(o.ai === false ? { ai: false } : {}),
    width: 1440,
    height: 1000,
    output: path.join(dataDir, "browser.log"),
    prefs: {
      "network.proxy.type": 1,
      "network.proxy.ssl": "127.0.0.1",
      "network.proxy.ssl_port": proxyPort,
      "network.proxy.http": "127.0.0.1",
      "network.proxy.http_port": proxyPort,
      // Google's hosts are pinned and HSTS-preloaded: the fake certificate is let through for the run.
      "security.cert_pinning.enforcement_level": 0,
      // The read guard resolves hosts itself: never through DNS over HTTPS.
      "network.trr.mode": 5,
      // An HSTS-preloaded host's certificate error is never overridable (measured: SELF_SIGNED_CERT despite the
      // override above): the preload list is off for the run.
      "network.stricttransportsecurity.preloadlist": false,
    },
  });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await m.execute('Cc["@mozilla.org/security/certoverride;1"].getService(Ci.nsICertOverrideService).setDisableAllSecurityChecksAndLetAttackersInterceptMyData(true);');
  // The session read's guard resolves the host before the request goes (a public answer, offline too); the proxy then
  // connects by name.
  await m.execute(
    `const o = Cc["@mozilla.org/network/native-dns-override;1"].getService(Ci.nsINativeDNSResolverOverride);
     for (const h of arguments[0]) o.addIPOverride(h, "142.250.74.37");`,
    [["mail.google.com", "calendar.google.com", "meet.google.com", "accounts.google.com", "outlook.live.com", "outlook.office.com", "login.live.com", "login.microsoftonline.com"]],
  );
  await waitUi(m, `return !!doc.querySelector('[data-testid="journee"]');`, [], 20_000);
}

const tid = (id: string) => `[data-testid="${id}"]`;
const group = (profile: string) => `${tid("connections-profile")}[data-profile="${profile}"]`;
const has = (sel: string, ms = 10_000) => waitUi(m, "return !!doc.querySelector(arguments[0])", [sel], ms);
const gone = (sel: string, ms = 10_000) => waitUi(m, "return !doc.querySelector(arguments[0])", [sel], ms);
const shows = (sel: string, wanted: string, ms = 10_000) =>
  waitUi<string>(m, "const t = doc.querySelector(arguments[0])?.textContent.replace(/\\s+/g, ' ') ?? ''; return t.includes(arguments[1]) ? t : '';", [sel, wanted], ms);
/** Sets a field as typing would (an input event). */
const fill = (sel: string, value: string) =>
  inUi(m, "const el = doc.querySelector(arguments[0]); el.focus(); el.value = arguments[1]; el.dispatchEvent(new ui.Event('input', { bubbles: true }));", [sel, value]);
const windowId = async () => (await state(m)).windows[0]!.id;
/** Tabs opened by a link (an essential keeps its own). */
const openedUrls = async () => Object.values((await state(m)).tabs).filter((t) => !t.link).map((t) => t.url);
const readJson = (file: string) => readFile(file, "utf8").then((t) => JSON.parse(t), () => null);
const connectionData = (kind: "agenda" | "mails") => readJson(path.join(dataDir!, "connections", `${kind}.json`));

async function openConnections(): Promise<void> {
  await click(m, tid("settings-button"));
  await has(tid("settings-page"));
  await click(m, tid("settings-nav-connections"));
  await has(tid("settings-connections"));
}
/** Back to the home: the settings tab closed. */
async function closeSettings(): Promise<void> {
  const id = Object.entries((await state(m)).tabs).find(([, t]) => t.url === "ressac://settings")?.[0];
  if (id) await dispatch(m, { type: "closeTab", id });
  await has(tid("journee"), 15_000);
}
/** Tabs at `url`, by space (an essential keeps its own). */
/** The user's tab (agentReached false) for every tab at `url`: a link of the user's own data. */
const reachedAt = async (url: string) => Object.values((await state(m)).tabs).filter((t) => !t.link && t.url === url).map((t) => t.agentReached);
const tabsAt = async (url: string) => Object.values((await state(m)).tabs).filter((t) => !t.link && t.url === url).map((t) => t.spaceId);
const closeTabsAt = async (url: string) => {
  for (const [id, t] of Object.entries((await state(m)).tabs)) if (!t.link && t.url === url) await dispatch(m, { type: "closeTab", id });
};
/**
 * A real press on `sel` inside widget `id`'s display (a script click is not a gesture, home.e2e.ts). Pressed once the
 * frame's process knows where it is, as home.e2e.ts does.
 */
async function pressInWidget(id: string, sel: string): Promise<void> {
  const frame = `${tid(`widget-${id}`)} browser`;
  await inUi(m, `doc.querySelector(arguments[0]).scrollIntoView({ block: "center" }); await new Promise((r) => requestAnimationFrame(r));`, [frame]);
  const where = () =>
    Promise.all([inUi<number>(m, `return ui.mozInnerScreenY + doc.querySelector(arguments[0]).getBoundingClientRect().top;`, [frame]), inFrame<number>(m, frame, "window.mozInnerScreenY")]);
  await expect.poll(async () => { const [outer, inner] = await where(); return Math.abs(outer - inner) < 1; }, { timeout: 15_000 }).toBe(true);
  // The display scrolls inside its frame: a target below the frame's height is brought in first, else the press lands outside.
  const q = await inFrame<{ left: number; top: number; width: number; height: number }>(
    m,
    frame,
    `(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: "center" }); return e.getBoundingClientRect().toJSON(); })()`,
  );
  await inUi(
    m,
    `const r = doc.querySelector(arguments[0]).getBoundingClientRect(), q = arguments[1];
     const x = r.left + q.left + q.width / 2, y = r.top + q.top + q.height / 2;
     ui.synthesizeMouseEvent("mousedown", x, y, { button: 0, clickCount: 1 });
     ui.synthesizeMouseEvent("mouseup", x, y, { button: 0, clickCount: 1 });`,
    [frame, q],
  );
}
/** « Ajouter un agenda » in `profile`'s group; returns the line that answers it. */
async function addCalendar(profile: string, token: string, name: string): Promise<string> {
  await click(m, `${group(profile)} ${tid("connections-calendar-add")}`);
  await has(`${group(profile)} ${tid("connections-calendar-url")}`);
  await fill(`${group(profile)} ${tid("connections-calendar-url")}`, calendarUrl(token));
  await fill(`${group(profile)} ${tid("connections-calendar-name")}`, name);
  await click(m, `${group(profile)} ${tid("connections-calendar-save")}`);
  // The count line, or the refusal (the form stays): either ends the add.
  return waitUi<string>(
    m,
    `return doc.querySelector(arguments[0])?.querySelector('[data-testid="connections-notice"], [data-testid="connections-calendar-error"]')?.textContent.trim() ?? "";`,
    [group(profile)],
    30_000,
  );
}
/** The vertical list's row of a moment: whether it has « Rejoindre ». Null while it is not there. */
const momentRow = (title: string) =>
  inUi<{ join: boolean } | null>(
    m,
    // The tile is full width: the line of hours (.slot) on a wide window, the list (li) on a narrow one.
    `const li = [...doc.querySelectorAll('[data-testid="journee-list"] li, [data-testid="journee-timeline"] .slot')].find((l) => l.querySelector('[data-testid="journee-moment"]')?.textContent.includes(arguments[0]));
     return li ? { join: !!li.querySelector('[data-testid="journee-join"]') } : null;`,
    [title],
  );
const waitMoment = (title: string, ms = 30_000) => tileText(m, title, ms);

describe("Agenda and Mails in Votre journée", () => {
  it("add a calendar in Réglages shows « 3 événements trouvés » and the address is not in the page after", { timeout: 120_000 }, async () => {
    await launch();
    await openConnections();
    expect(await addCalendar("default", TOKEN, "Perso")).toContain("3 événements trouvés");
    await shows(`${group("default")} ${tid("connections-calendar")}`, "Perso");
    expect(await inUi(m, `return doc.querySelector(arguments[0]).textContent;`, [`${group("default")} ${tid("connections-calendar")}`])).toContain("calendar.google.com");
    // Neither in the markup nor in a field's value, once the form's fade-out has removed it.
    await gone(tid("connections-calendar-form"));
    expect(await inUi(m, "return doc.documentElement.outerHTML.includes(arguments[0]) || [...doc.querySelectorAll('input')].some((i) => i.value.includes(arguments[0]));", [TOKEN])).toBe(false);
    // Agenda is not on the home yet: « Afficher sur l'accueil » writes the built-in widget.
    await click(m, tid("connections-show-agenda"));
    await gone(tid("connections-missing-agenda"), 15_000);
    await expect.poll(() => readJson(path.join(WIDGET_FOLDER(dataDir!, "agenda"), "widget.json")).then((d) => d?.builtin ?? null)).toBe("agenda");
    await closeSettings();
    await waitMoment("Point d'équipe");
  });

  it("an address that is not a calendar is refused in words, nothing added", { timeout: 120_000 }, async () => {
    await launch();
    await openConnections();
    expect(await addCalendar("default", TOKEN_BAD, "Cassé")).toContain("Cette adresse ne donne pas un agenda iCal.");
    expect(await inUi(m, "return !!doc.querySelector(arguments[0])", [`${group("default")} ${tid("connections-calendar")}`])).toBe(false);
  });

  it("Votre journée shows the meeting with an accented Rejoindre, click opens the Meet URL in a tab", { timeout: 120_000 }, async () => {
    await launch({ builtins: true });
    await openConnections();
    expect(await addCalendar("default", TOKEN, "Perso")).toContain("3 événements trouvés");
    await closeSettings();
    await waitMoment("Point d'équipe");
    await expect.poll(() => momentRow("Point d'équipe"), { timeout: 15_000 }).toEqual({ join: true });
    const [background, accent] = await inUi<[string, string]>(
      m,
      `const b = doc.querySelector('[data-testid="journee-join"]');
       const probe = doc.createElement("span");
       probe.style.background = "var(--home-accent)";
       b.parentElement.append(probe);
       const accent = ui.getComputedStyle(probe).backgroundColor;
       probe.remove();
       return [ui.getComputedStyle(b).backgroundColor, accent];`,
    );
    expect(accent).not.toBe("rgba(0, 0, 0, 0)");
    expect(background).toBe(accent);
    expect(await inUi(m, `return doc.querySelector('[data-testid="journee-join"]').textContent.trim();`)).toBe("Rejoindre");
    await click(m, tid("journee-join"));
    await expect.poll(openedUrls, { timeout: 15_000 }).toContain(MEET);
    // A link of the user's own calendar: the user's tab.
    expect(await reachedAt(MEET)).toEqual([false]);
  });

  it("the YouTube-only event has no Rejoindre", { timeout: 120_000 }, async () => {
    await launch({ builtins: true });
    await openConnections();
    expect(await addCalendar("default", TOKEN, "Perso")).toContain("3 événements trouvés");
    await closeSettings();
    // Both are in the same render once the meeting has its button: then the live stream is read.
    await expect.poll(() => momentRow("Point d'équipe"), { timeout: 30_000 }).toEqual({ join: true });
    expect(await momentRow("Conférence en direct")).toEqual({ join: false });
    expect(await inUi(m, `return doc.querySelectorAll('[data-testid="journee-join"]').length;`)).toBe(1);
  });

  it("Gmail detection lists two accounts, the tile shows Gmail's unread and a click opens /mail/u/1/#inbox/<id>", { timeout: 120_000 }, async () => {
    await launch({ builtins: true });
    await openConnections();
    await click(m, `${group("default")} ${tid("connections-gmail-add")}`);
    const row = await shows(`${group("default")} ${tid("connections-gmail")}`, "pro.ressac@gmail.com", 60_000);
    expect(row).toContain("perso.ressac@gmail.com");
    await closeSettings();
    await tileText(m, "5 Gmail", 30_000);
    const link = `https://mail.google.com/mail/u/1/#inbox/${MAIL_U1}`;
    // Mails have their own « Mails » section, not the news one.
    await expect
      .poll(() => inUi(m, `return [...doc.querySelectorAll('[data-testid="journee-mails"] [data-testid="journee-mail"]')].map((b) => b.textContent).join("|");`), { timeout: 15_000 })
      .toContain("Revue du budget");
    expect(await inUi(m, `return [...doc.querySelectorAll('[data-testid="journee-read"]')].map((b) => b.textContent).join("|");`)).not.toContain("Revue du budget");
    await click(m, tid("journee-mail"), { text: "Revue du budget" });
    await expect.poll(openedUrls, { timeout: 15_000 }).toContain(link);
    expect(await reachedAt(link)).toEqual([false]);
  });

  it("switching to the Work space shows Work's calendar, switching back shows Personal's", { timeout: 150_000 }, async () => {
    await launch({ builtins: true });
    const perso = (await state(m)).spaces[0]!;
    // A space with its own login profile, opened in the window.
    await dispatch(m, { type: "createSpace", name: "Pro", icon: "💼", private: false, profile: "new", windowId: await windowId() } as Action);
    const work = (await state(m)).spaces.find((s) => s.name === "Pro")!;
    expect(work.profile).not.toBe(perso.profile);
    await openConnections();
    expect(await addCalendar(perso.profile, TOKEN, "Perso")).toContain("3 événements trouvés");
    expect(await addCalendar(work.profile, TOKEN_WORK, "Pro")).toContain("1 événement trouvé");
    await closeSettings();
    // The settings tab was Pro's: Pro is the open space.
    const work1 = await waitMoment("Comité Pro");
    expect(work1).not.toContain("Point d'équipe");
    await dispatch(m, { type: "activateSpace", windowId: await windowId(), id: perso.id });
    const perso1 = await waitMoment("Point d'équipe");
    expect(perso1).not.toContain("Comité Pro");
    await dispatch(m, { type: "activateSpace", windowId: await windowId(), id: work.id });
    expect(await waitMoment("Comité Pro")).not.toContain("Point d'équipe");
  });

  it("a private space shows the empty state", { timeout: 120_000 }, async () => {
    await launch({ builtins: true });
    await openConnections();
    expect(await addCalendar("default", TOKEN, "Perso")).toContain("3 événements trouvés");
    await closeSettings();
    await waitMoment("Point d'équipe");
    await dispatch(m, { type: "createSpace", name: "Secret", icon: "🔒", private: true, profile: "new", windowId: await windowId() } as Action);
    for (const id of ["agenda", "mails"]) await shows(`${tid(`widget-${id}`)} ${tid("connections-empty")}`, "Un espace privé ne lit ni agenda ni mails.", 15_000);
    // The same render: the tile has nothing of Perso's agenda.
    expect(await inUi(m, `return doc.querySelector('[data-testid="journee"]').textContent;`)).not.toContain("Point d'équipe");
  });

  it("signed-out Gmail shows the reconnect line and keeps the last mails", { timeout: 150_000 }, async () => {
    await launch({ builtins: true });
    await openConnections();
    await click(m, `${group("default")} ${tid("connections-gmail-add")}`);
    await shows(`${group("default")} ${tid("connections-gmail")}`, "pro.ressac@gmail.com", 60_000);
    await expect.poll(() => connectionData("mails").then((d) => d?.profiles?.default?.mails?.length ?? 0), { timeout: 20_000 }).toBe(2);
    // Gmail not answering is no sign-out: a neutral line, the accounts and the mails stay.
    gmailDown = true;
    await click(m, `${group("default")} ${tid("connections-gmail-add")}`);
    await shows(`${group("default")} ${tid("connections-notice")}`, "Gmail ne répond pas pour l'instant", 60_000);
    expect(await inUi(m, "return doc.querySelector(arguments[0])?.textContent ?? '';", [`${group("default")} ${tid("connections-gmail")}`])).toContain("pro.ressac@gmail.com");
    expect((await connectionData("mails")).profiles.default.mails).toHaveLength(2);
    gmailDown = false;
    // The session is lost; « Ajouter mes comptes Gmail » again reads it now.
    signedOut = true;
    await click(m, `${group("default")} ${tid("connections-gmail-add")}`);
    await shows(`${group("default")} ${tid("connections-notice")}`, "Connectez-vous à Gmail dans l'espace Perso, puis réessayez", 60_000);
    // « Se connecter »: Gmail's sign-in in a tab of the profile's space.
    const perso = (await state(m)).spaces.find((x) => x.profile === "default")!;
    await click(m, `${group("default")} ${tid("connections-gmail-sign-in")}`);
    await expect.poll(() => tabsAt("https://mail.google.com/"), { timeout: 15_000 }).toEqual([perso.id]);
    await closeTabsAt("https://mail.google.com/");
    await expect.poll(() => connectionData("mails").then((d) => d?.profiles?.default?.signedOut ?? null), { timeout: 20_000 }).toBe(true);
    const kept = (await connectionData("mails")).profiles.default;
    expect(kept.stale).toBe(true);
    expect(kept.mails.map((x: { subject: string }) => x.subject).sort()).toEqual(["Dîner samedi", "Revue du budget"]);
    await closeSettings();
    // The Mails widget's display: the reconnect line above the last mails.
    const body = () => inFrame<string>(m, `${tid("widget-mails")} browser`, "document.body.textContent").catch(() => "");
    await expect.poll(body, { timeout: 20_000 }).toContain("Reconnectez-vous à Gmail dans cet espace");
    expect(await body()).toContain("Revue du budget");
    await tileText(m, "Revue du budget");
    // Its menu: « Mettre à jour maintenant » reads Gmail again; no « Montrer les données à l'agent » (never the agent's).
    const options = `${tid("widget-mails")} button[aria-label="Options du widget"]`;
    await click(m, options);
    await has(`${tid("widget-mails")} [role="menuitem"]`);
    expect(await inUi(m, "return !!doc.querySelector(arguments[0]);", [`${tid("widget-mails")} ${tid("widget-show-data")}`])).toBe(false);
    const before = feedReads;
    await click(m, `${tid("widget-mails")} [role="menuitem"]`, { text: "Mettre à jour maintenant" });
    await expect.poll(() => feedReads, { timeout: 30_000 }).toBeGreaterThan(before);
    // The display's « Se connecter »: the one address it may open besides its mails, in this space.
    await expect.poll(() => inFrame<boolean>(m, `${tid("widget-mails")} browser`, `!!document.querySelector('[data-testid="mails-sign-in"]')`).catch(() => false), { timeout: 20_000 }).toBe(true);
    await pressInWidget("mails", '[data-testid="mails-sign-in"]');
    await expect.poll(() => tabsAt("https://mail.google.com/"), { timeout: 15_000 }).toEqual([perso.id]);
  });

  it("Agenda and Mails are added from the home's menu, each offered once", { timeout: 120_000 }, async () => {
    await launch();
    const menu = tid("home-options");
    await click(m, menu);
    await has(tid("home-add-mails"));
    await click(m, tid("home-add-agenda"));
    // The shipped builtin, as Réglages places it: Ressac's empty state, nothing connected yet.
    await shows(`${tid("widget-agenda")} ${tid("connections-empty")}`, "Branchez un agenda pour l'espace Perso", 20_000);
    for (const f of await readdir(path.join(SHIPPED, "agenda")))
      expect(await readFile(path.join(WIDGET_FOLDER(dataDir!, "agenda"), f), "utf8"), f).toBe(await readFile(path.join(SHIPPED, "agenda", f), "utf8"));
    await click(m, menu);
    await has(tid("home-add-mails"));
    expect(await inUi(m, "return !!doc.querySelector(arguments[0]);", [tid("home-add-agenda")])).toBe(false);
    await click(m, tid("home-add-mails"));
    await has(tid("widget-mails"), 20_000);
    // Both added: neither is offered again (the menu stays, for Météo and the feeds).
    await click(m, menu);
    await has(`[role="menuitem"]${tid("home-add-flux")}`);
    expect(await inUi(m, "return !!doc.querySelector(arguments[0]) || !!doc.querySelector(arguments[1]);", [tid("home-add-agenda"), tid("home-add-mails")])).toBe(false);
  });

  it("Navigateur mode, nothing connected: the agenda invitation's « Brancher » opens Réglages on Connexions", { timeout: 120_000 }, async () => {
    await launch({ builtins: true, hidden: true, ai: false });
    await click(m, tid("journee-invite-agenda-go"));
    await has(tid("settings-connections"), 15_000);
    await waitUi(m, "return doc.querySelector(arguments[0])?.getAttribute('aria-current') === 'page';", [tid("settings-nav-connections")], 15_000);
  });

  it("a connected agenda with nothing today says so, never beside its « Brancher »; Mails unconnected keeps its invitation", { timeout: 120_000 }, async () => {
    await launch({ builtins: true, hidden: true });
    await has(tid("journee-invite-agenda"), 20_000);
    await openConnections();
    expect(await addCalendar("default", TOKEN_LATER, "Perso")).toContain("trouvé");
    await closeSettings();
    await shows(tid("journee-none-agenda"), "Aucun rendez-vous aujourd'hui.", 30_000);
    expect(await inUi(m, "return [!!doc.querySelector(arguments[0]), !!doc.querySelector(arguments[1]), !!doc.querySelector(arguments[2])];", [tid("journee-invite-agenda"), tid("journee-none-mails"), tid("journee-invite-mails")])).toEqual([false, false, true]);
    // Demain: the line follows the period.
    await click(m, tid("journee-tab-tomorrow"));
    await shows(tid("journee-none-agenda"), "Aucun rendez-vous demain.");
  });

  it("an Agenda hidden under the tile is offered again, in Réglages and in the home's menu", { timeout: 120_000 }, async () => {
    await launch({ builtins: true, hidden: true });
    await openConnections();
    expect(await addCalendar("default", TOKEN, "Perso")).toContain("3 événements trouvés");
    // Its folder is there, but it feeds the tile only: « Afficher sur l'accueil » stays offered.
    await has(tid("connections-show-agenda"), 15_000);
    await closeSettings();
    await waitMoment("Point d'équipe");
    expect(await inUi(m, "return !!doc.querySelector(arguments[0]);", [tid("widget-agenda")])).toBe(false);
    await click(m, tid("home-options"));
    await click(m, tid("home-add-agenda"));
    await has(tid("widget-agenda"), 20_000);
  });

  it("the iCal address appears nowhere under the space folder nor in the run traces", { timeout: 120_000 }, async () => {
    await launch({ builtins: true });
    await openConnections();
    expect(await addCalendar("default", TOKEN, "Perso")).toContain("3 événements trouvés");
    await closeSettings();
    // A harvest done: its data written and shown.
    await expect.poll(() => connectionData("agenda").then((d) => d?.profiles?.default?.events?.length ?? 0), { timeout: 30_000 }).toBe(3);
    await waitMoment("Point d'équipe");
    // The whole data folder: the space (/workspace, the agent's traces), widgets, connections, logs, the browser's output.
    const found: string[] = [];
    for (const e of await readdir(dataDir!, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue;
      const file = path.join(e.parentPath, e.name);
      // A file that went meanwhile (a journal) is not a leak.
      const bytes = await readFile(file).catch(() => null);
      if (bytes?.includes(TOKEN)) found.push(path.relative(dataDir!, file));
    }
    expect(found).toEqual([]);
  });
});

const outlookRow = (kind: "perso" | "pro") => `${group("default")} ${tid("connections-outlook")}[data-kind="${kind}"]`;
const mailsBody = () => inFrame<string>(m, `${tid("widget-mails")} browser`, "document.body.textContent").catch(() => "");
/** An account's figure in the Mails display: its big count and its label (« Outlook · address »). */
const accountFigure = (account: string) =>
  inFrame<{ count: string; label: string } | null>(
    m,
    `${tid("widget-mails")} browser`,
    `(() => { const f = document.querySelector('.r-fig[data-account=' + ${JSON.stringify(JSON.stringify(account))} + ']'); return f && { count: f.querySelector("b").textContent, label: f.querySelector("span").firstChild.textContent }; })()`,
  ).catch(() => null);
/** « Ajouter mes comptes Gmail », until its two accounts are listed. */
async function addGmail(): Promise<void> {
  await click(m, `${group("default")} ${tid("connections-gmail-add")}`);
  await shows(`${group("default")} ${tid("connections-gmail")}`, "pro.ressac@gmail.com", 60_000);
}
/** « Ajouter mes comptes Outlook », until the personal account is listed (both kinds are read before the list shows). */
async function addOutlook(): Promise<string> {
  await click(m, `${group("default")} ${tid("connections-outlook-add")}`);
  return shows(outlookRow("perso"), "perso.ressac@outlook.fr", 60_000);
}

describe("Outlook in Mails", () => {
  it("Détecter Outlook finds the personal account, not the work one", { timeout: 120_000 }, async () => {
    await launch({ builtins: true });
    await openConnections();
    await addOutlook();
    // The same render as the personal row: the work address was sent to its sign-in, so it is not connected.
    expect(await inUi(m, "return !!doc.querySelector(arguments[0]);", [outlookRow("pro")])).toBe(false);
    expect((await readJson(path.join(dataDir!, "connections", "state.json")))?.outlook).toEqual({ default: ["perso"] });
    // A personal-only user is never flagged signed out at work.
    const accounts = (await connectionData("mails")).profiles.default.accounts;
    expect(accounts.map((a: { kind?: string }) => a.kind)).toEqual(["perso"]);
  });

  it("the widget lists Outlook and Gmail mails merged, with « + N nouveaux dans Autres »", { timeout: 150_000 }, async () => {
    await launch({ builtins: true });
    await openConnections();
    await addGmail();
    await addOutlook();
    await closeSettings();
    await tileText(m, "5 Gmail · 14 Outlook", 30_000);
    await expect.poll(mailsBody, { timeout: 20_000 }).toContain("+ 7 nouveaux dans Autres");
    const body = await mailsBody();
    expect(await accountFigure("perso.ressac@outlook.fr")).toEqual({ count: "14", label: "Outlook · perso.ressac@outlook.fr" });
    for (const s of ["Facture EDF", "Réunion parents", "Revue du budget", "Dîner samedi"]) expect(body).toContain(s);
    // Only unread conversations are mails.
    expect(body).not.toContain("Newsletter lue");
    // Outlook's banner senders are never read.
    expect(await readFile(path.join(dataDir!, "connections", "mails.json"), "utf8")).not.toContain("Ne jamais lire");
  });

  it("clicking an Outlook mail opens /mail/0/inbox/id/<id> in the profile's space as the user's tab", { timeout: 120_000 }, async () => {
    await launch({ builtins: true });
    await openConnections();
    await addOutlook();
    await closeSettings();
    const perso = (await state(m)).spaces.find((x) => x.profile === "default")!;
    const link = outlookMailLink(OUTLOOK_IDS[0]!);
    expect(link).toContain("%2B");
    await expect
      .poll(() => inUi(m, `return [...doc.querySelectorAll('[data-testid="journee-mails"] [data-testid="journee-mail"]')].map((b) => b.textContent).join("|");`), { timeout: 30_000 })
      .toContain("Facture EDF");
    await click(m, tid("journee-mail"), { text: "Facture EDF" });
    await expect.poll(() => tabsAt(link), { timeout: 15_000 }).toEqual([perso.id]);
    expect(await reachedAt(link)).toEqual([false]);
  });

  it("signed out shows « Se connecter » for Outlook only and keeps the last mails", { timeout: 150_000 }, async () => {
    await launch({ builtins: true });
    await openConnections();
    await addGmail();
    await addOutlook();
    await expect.poll(() => connectionData("mails").then((d) => d?.profiles?.default?.mails?.length ?? 0), { timeout: 20_000 }).toBe(4);
    outlookSignedOut = true;
    await click(m, `${group("default")} ${tid("connections-outlook-add")}`);
    // Nothing found now: the notice offers the personal sign-in under its own id, and the row its own « Se connecter ».
    await shows(`${group("default")} ${tid("connections-notice")}`, "Aucun compte Outlook trouvé", 60_000);
    await has(`${group("default")} ${tid("connections-outlook-none-sign-in")}`);
    await has(`${outlookRow("perso")} ${tid("connections-outlook-sign-in")}`);
    expect(await inUi(m, "return !!doc.querySelector(arguments[0]);", [`${group("default")} ${tid("connections-gmail-sign-in")}`])).toBe(false);
    const perso = (await state(m)).spaces.find((x) => x.profile === "default")!;
    await click(m, `${outlookRow("perso")} ${tid("connections-outlook-sign-in")}`);
    await expect.poll(() => tabsAt("https://outlook.live.com/mail/"), { timeout: 15_000 }).toEqual([perso.id]);
    await closeTabsAt("https://outlook.live.com/mail/");
    const kept = (await connectionData("mails")).profiles.default;
    expect(kept.accounts.find((a: { kind?: string }) => a.kind === "perso")).toMatchObject({ signedOut: true, stale: true });
    expect(kept.mails.map((x: { subject: string }) => x.subject).sort()).toEqual(["Dîner samedi", "Facture EDF", "Revue du budget", "Réunion parents"]);
    await closeSettings();
    await expect.poll(mailsBody, { timeout: 20_000 }).toContain("Reconnectez-vous à Outlook dans cet espace");
    expect(await mailsBody()).toContain("Facture EDF");
    const inWidget = (sel: string) => inFrame<boolean>(m, `${tid("widget-mails")} browser`, `!!document.querySelector(${JSON.stringify(sel)})`).catch(() => false);
    await expect.poll(() => inWidget('[data-testid="mails-sign-in-perso"]'), { timeout: 20_000 }).toBe(true);
    // The same render: Gmail is still signed in, so no Gmail sign-in.
    expect(await inWidget('[data-testid="mails-sign-in"]')).toBe(false);
    await pressInWidget("mails", '[data-testid="mails-sign-in-perso"]');
    await expect.poll(() => tabsAt("https://outlook.live.com/mail/"), { timeout: 15_000 }).toEqual([perso.id]);
  });

  it("an unknown shape shows « Outlook a changé »", { timeout: 150_000 }, async () => {
    await launch({ builtins: true });
    await openConnections();
    await addOutlook();
    outlookUnknown = true;
    await click(m, `${group("default")} ${tid("connections-outlook-add")}`);
    await has(`${group("default")} ${tid("connections-outlook-changed")}`, 60_000);
    // The last read's figures stay: never « 0 non lus ».
    const kept = (await connectionData("mails")).profiles.default;
    expect(kept.accounts[0]).toMatchObject({ kind: "perso", changed: true, unread: 14 });
    await closeSettings();
    await expect.poll(mailsBody, { timeout: 20_000 }).toContain("Outlook a changé : ces mails datent de la dernière lecture.");
    const body = await mailsBody();
    expect(body).toContain("Facture EDF");
    expect(await accountFigure("perso.ressac@outlook.fr")).toEqual({ count: "14", label: "Outlook · perso.ressac@outlook.fr" });
  });

  it("a work account shows « Compte pro : pas encore essayé »", { timeout: 120_000 }, async () => {
    outlookWork = true;
    await launch({ builtins: true });
    await openConnections();
    await addOutlook();
    const row = await shows(outlookRow("pro"), "Compte pro : pas encore essayé", 15_000);
    expect(row).toContain("pro.ressac@contoso.com");
    expect(await inUi(m, "return doc.querySelector(arguments[0]).textContent;", [outlookRow("perso")])).not.toContain("pas encore essayé");
  });
});
