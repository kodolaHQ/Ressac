import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { HistoryResult, KeptPage } from "@ressac/kernel";
import type { Visit } from "../shared/model";
import type { OwnRow, VisitData } from "./sync/history";
import { isWebmail, webmailName } from "../shared/page-text";
import { isSensitive } from "../../../packages/kernel/src/access/sensitive";

export type { HistoryResult, Visit };
/** A ⌘T hit: the agent's result plus the site's favicon (the agent never needs it). */
export type PageHit = HistoryResult & { favicon: string | null };

/**
 * recents(): the rows of the pages in a `keys (url, space_id)` CTE, this device's and the synced ones merged per page: visits
 * summed, the newest visit's date and title (SQLite takes a bare column from the MAX() row), private and kept from
 * this device's row only.
 */
const MERGED = `SELECT r.url, r.title, MAX(r.last_visit) AS lastVisit, SUM(r.visits) AS visits, r.space_id AS spaceId, SUM(r.private) AS private,
    EXISTS (SELECT 1 FROM texts t WHERE t.url = r.url AND t.space_id = r.space_id) AS kept,
    SUM(r.seq) AS seq
  FROM (SELECT v.url, v.space_id, v.title, v.last_visit, v.visits, v.private, v.rowid AS seq FROM keys JOIN visits v USING (url, space_id)
    UNION ALL SELECT s.url, s.space_id, s.title, s.last_visit, s.visits, 0, 0 FROM keys JOIN synced_visits s USING (url, space_id)) r
  GROUP BY r.url, r.space_id`;
/** search(): a page from its row here `v` and its synced rows grouped `s` (either may be missing), merged as MERGED. */
const PAIR = `COALESCE(v.url, s.url) AS url, CASE WHEN v.url IS NULL OR s.last_visit > v.last_visit THEN s.title ELSE v.title END AS title,
  MAX(COALESCE(v.last_visit, ''), COALESCE(s.last_visit, '')) AS lastVisit, COALESCE(v.visits, 0) + COALESCE(s.visits, 0) AS visits,
  COALESCE(v.space_id, s.space_id) AS spaceId, COALESCE(v.private, 0) AS private,
  EXISTS (SELECT 1 FROM texts t WHERE t.url = v.url AND t.space_id = v.space_id) AS kept`;
/** A synced row the agent may read: none of a page this device keeps private. */
const syncedNotPrivate = (s: string) => `NOT EXISTS (SELECT 1 FROM visits p WHERE p.url = ${s}.url AND p.space_id = ${s}.space_id AND p.private = 1)`;

/** Limits of the browsing memory (spec §6.3). */
export const TEXT_MAX = 20_000; // characters per page
export const RETENTION_DAYS = 183;
/** Space id of the visits imported from another browser. */
export const IMPORTED_SPACE = "import";
export const BYTES_CAP = 1_000_000_000; // UTF-8 of `text` and `title`, all pages together
/** Characters kept of a title (Firefox's tab label maximum): a page cannot fill the history through its title. */
export const TITLE_MAX = 256;
const AGENT_LIMIT = { default: 20, max: 50 };
/** Words of the excerpt returned to the agent (64 at most for FTS5): about 300 characters. */
const SNIPPET_WORDS = 54;
/** Characters of a site's favicon kept for the ⌘T rows: a data: URL, larger ones are dropped. */
export const ICON_MAX = 16 * 1024;

const hostOf = (url: string) => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.hostname : null;
  } catch {
    return null;
  }
};

/** On one of `sites` (a host or its subdomains); every URL when there are none. */
const onSites = (url: string, sites: string[]) => {
  if (!sites.length) return true;
  try {
    const host = new URL(url).hostname;
    return sites.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
};

/** Characters of kept text a page's vector is computed from. */
export const VECTOR_EXCERPT = 300;
/** A page waiting for its vector: what its document text is made of (see page-indexer's pageDocument), and when it was last seen. */
export type PendingPage = { url: string; spaceId: string; title: string; host: string; excerpt: string; lastVisit: string };
/** Kept as a page's vector when the model refuses the page: it leaves the queue until its title or text changes. */
export const REFUSED_VECTOR = new Float32Array(0);

/** Lowercase without accents: « Été » and « ete » find each other (SQLite's LIKE only folds ASCII). */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** node:sqlite cuts a string at NUL when it reads it back: a title or text that keeps one never equals what was written. */
const noNul = (s: string) => s.replaceAll("\0", "");
/** A title as stored: without NUL, at most TITLE_MAX characters, no half character. */
const cleanTitle = (s: string) => noNul(s).slice(0, TITLE_MAX).replace(/[\uD800-\uDBFF]$/, "");
/** A visit's title as stored: a webmail page's is its service name (its tab title is a mail's subject and address). */
const visitTitle = (url: string, s: string) => webmailName(url) ?? cleanTitle(s);

/** Browsing history: one row per URL and per space, in `<profile>/history.sqlite`. */
export class History {
  private db: DatabaseSync;
  private req: Record<
    | "note" | "updateTitle" | "search" | "recents" | "eraseSince" | "clearAll" | "makePrivate"
    | "keep" | "updateTitleText" | "isPrivate" | "forgetText" | "forgetSpaceTexts" | "eraseTextsSince"
    | "eraseOrphanTexts" | "clearAllTexts" | "purgeBefore" | "purgeVisitsBefore" | "totalBytes" | "oldTexts" | "forgetTextId"
    | "keptText" | "visitsOf" | "excerpt" | "importVisit" | "noteIcon" | "icon" | "clearIcons" | "eraseOrphanIcons"
    | "pendingVectors" | "saveVector" | "similar" | "similarPage" | "dropVector" | "textByUser"
    | "ownRows" | "ownRow" | "putSynced" | "dropSynced" | "clearSynced" | "eraseSyncedSince" | "purgeSyncedBefore" | "purgeClearsBefore"
    | "clearApplied" | "noteClear" | "clearedRows" | "clearVisits" | "clearSyncedVisits" | "clearTexts",
    StatementSync
  >;
  private byteCap: number;

  /** `vectorModel`: the search model's file name; the vectors of another model are dropped at open. */
  constructor(path: string, options: { byteCap?: number; vectorModel?: string } = {}) {
    this.byteCap = options.byteCap ?? BYTES_CAP;
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON;");
    this.db.function("fold", { deterministic: true }, (s) => fold(String(s)));
    this.createTables(options.vectorModel);
    this.checkpoint(); // texts a migration erased leave no copy in the WAL
    this.req = {
      note: this.db.prepare(`
        INSERT INTO visits (url, space_id, title, last_visit, private, url_fold, title_fold, user_visits) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (url, space_id) DO UPDATE SET title = excluded.title, title_fold = excluded.title_fold, last_visit = excluded.last_visit,
          visits = CASE WHEN private = 1 AND excluded.private = 0 THEN 1 ELSE visits + 1 END,
          user_visits = CASE WHEN private = 1 AND excluded.private = 0 THEN excluded.user_visits ELSE user_visits + excluded.user_visits END,
          private = excluded.private`),
      // Re-importing never counts a new visit: the row only moves forward in time.
      importVisit: this.db.prepare(`
        INSERT INTO visits (url, space_id, title, last_visit, private, url_fold, title_fold, user_visits) VALUES (?, '${IMPORTED_SPACE}', ?, ?, 0, ?, ?, 1)
        ON CONFLICT (url, space_id) DO UPDATE SET title = excluded.title, title_fold = excluded.title_fold, last_visit = excluded.last_visit
        WHERE excluded.last_visit > last_visit`),
      updateTitle: this.db.prepare("UPDATE visits SET title = ?, title_fold = ? WHERE url = ? AND space_id = ?"),
      // A page matches when one of its rows does; all its rows are then merged (as MERGED). The synced rows are grouped
      // per page first, and this device's matching rows stay one plain scan: through MERGED, 150k matching rows took
      // 250 ms instead of 40. Second part: the pages only a synced row matches.
      search: this.db.prepare(`
        WITH syn AS MATERIALIZED (
          SELECT url, space_id, title, MAX(last_visit) AS last_visit, SUM(visits) AS visits,
            SUM(url_fold LIKE :p ESCAPE '\\' OR title_fold LIKE :p ESCAPE '\\') AS hit
          FROM synced_visits GROUP BY url, space_id
        )
        SELECT ${PAIR} FROM visits v LEFT JOIN syn s ON s.url = v.url AND s.space_id = v.space_id
        WHERE v.url_fold LIKE :p ESCAPE '\\' OR v.title_fold LIKE :p ESCAPE '\\'
        UNION ALL
        SELECT ${PAIR} FROM syn s LEFT JOIN visits v ON v.url = s.url AND v.space_id = s.space_id
        WHERE s.hit > 0 AND (v.url IS NULL OR NOT (v.url_fold LIKE :p ESCAPE '\\' OR v.title_fold LIKE :p ESCAPE '\\'))
        ORDER BY visits DESC, lastVisit DESC LIMIT :limit`),
      // The newest `limit` pages are among the newest `limit` of each table (visits has one row per page).
      recents: this.db.prepare(`
        WITH keys AS (
          SELECT url, space_id FROM (SELECT url, space_id FROM visits ORDER BY last_visit DESC LIMIT :limit)
          UNION SELECT url, space_id FROM (SELECT url, space_id FROM synced_visits GROUP BY url, space_id ORDER BY MAX(last_visit) DESC LIMIT :limit)
        ) ${MERGED} ORDER BY lastVisit DESC, seq DESC LIMIT :limit`),
      ownRows: this.db.prepare(`SELECT url, space_id AS spaceId, title, last_visit AS lastVisit, user_visits AS userVisits, private FROM visits WHERE space_id <> '${IMPORTED_SPACE}'`),
      ownRow: this.db.prepare(`
        SELECT url, space_id AS spaceId, title, last_visit AS lastVisit, user_visits AS userVisits, private FROM visits
        WHERE url = ? AND space_id = ? AND space_id <> '${IMPORTED_SPACE}'`),
      putSynced: this.db.prepare(`
        INSERT OR REPLACE INTO synced_visits (id, url, space_id, title, last_visit, visits, url_fold, title_fold) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
      dropSynced: this.db.prepare("DELETE FROM synced_visits WHERE id = ?"),
      clearSynced: this.db.prepare("DELETE FROM synced_visits"),
      eraseSyncedSince: this.db.prepare("DELETE FROM synced_visits WHERE last_visit >= ?"),
      purgeSyncedBefore: this.db.prepare("DELETE FROM synced_visits WHERE last_visit < ?"),
      purgeClearsBefore: this.db.prepare("DELETE FROM applied_clears WHERE at < ?"),
      clearApplied: this.db.prepare("SELECT 1 FROM applied_clears WHERE id = ?"),
      noteClear: this.db.prepare("INSERT INTO applied_clears (id, at) VALUES (?, ?)"),
      clearedRows: this.db.prepare("SELECT url, space_id AS spaceId FROM visits WHERE last_visit >= :from AND last_visit <= :at"),
      clearVisits: this.db.prepare("DELETE FROM visits WHERE last_visit >= :from AND last_visit <= :at"),
      clearSyncedVisits: this.db.prepare("DELETE FROM synced_visits WHERE last_visit >= :from AND last_visit <= :at"),
      clearTexts: this.db.prepare("DELETE FROM texts WHERE date >= :from AND date <= :at"),
      eraseSince: this.db.prepare("DELETE FROM visits WHERE last_visit >= ?"),
      clearAll: this.db.prepare("DELETE FROM visits"),
      makePrivate: this.db.prepare("UPDATE visits SET private = 1 WHERE space_id = ?"),
      keep: this.db.prepare(`
        INSERT INTO texts (url, space_id, title, date, text, bytes, by_user) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (url, space_id) DO UPDATE SET title = excluded.title, date = excluded.date, text = excluded.text,
          bytes = excluded.bytes, by_user = excluded.by_user`),
      updateTitleText: this.db.prepare("UPDATE texts SET title = ? WHERE url = ? AND space_id = ? AND title <> ?"),
      isPrivate: this.db.prepare("SELECT 1 FROM visits WHERE url = ? AND space_id = ? AND private = 1"),
      forgetText: this.db.prepare("DELETE FROM texts WHERE url = ? AND space_id = ?"),
      forgetSpaceTexts: this.db.prepare("DELETE FROM texts WHERE space_id = ?"),
      eraseTextsSince: this.db.prepare("DELETE FROM texts WHERE date >= ?"),
      eraseOrphanTexts: this.db.prepare(
        "DELETE FROM texts WHERE NOT EXISTS (SELECT 1 FROM visits v WHERE v.url = texts.url AND v.space_id = texts.space_id)",
      ),
      clearAllTexts: this.db.prepare("DELETE FROM texts"),
      purgeBefore: this.db.prepare("DELETE FROM texts WHERE date < ?"),
      purgeVisitsBefore: this.db.prepare("DELETE FROM visits WHERE last_visit < ?"),
      totalBytes: this.db.prepare("SELECT COALESCE(SUM(bytes), 0) AS total FROM texts"),
      oldTexts: this.db.prepare("SELECT id, bytes FROM texts ORDER BY date, id"),
      forgetTextId: this.db.prepare("DELETE FROM texts WHERE id = ?"),
      keptText: this.db.prepare(`
        SELECT t.url, t.title, t.date, t.text, t.by_user AS byUser FROM texts t
        JOIN visits v ON v.url = t.url AND v.space_id = t.space_id AND v.private = 0
        WHERE t.url = ? ORDER BY t.date DESC LIMIT 1`),
      visitsOf: this.db.prepare(`
        SELECT title, last_visit AS date, visits, user_visits AS userVisits FROM visits
        WHERE url = :url AND private = 0 AND last_visit >= :since AND last_visit <= :until
        UNION ALL SELECT title, last_visit, visits, visits FROM synced_visits s
        WHERE url = :url AND last_visit >= :since AND last_visit <= :until AND ${syncedNotPrivate("s")}
        ORDER BY date DESC`),
      noteIcon: this.db.prepare(
        "INSERT INTO icons (host, icon, date) VALUES (?, ?, ?) ON CONFLICT (host) DO UPDATE SET icon = excluded.icon, date = excluded.date",
      ),
      icon: this.db.prepare("SELECT icon FROM icons WHERE host = ?"),
      clearIcons: this.db.prepare("DELETE FROM icons"),
      // An http(s) URL's host ends at `/` or `:` (a port). Ranges, not LIKE, so each test is a seek in the primary key's
      // index (url first): `0` follows `/` and `;` follows `:`. 150k visits, 3000 icons: 41 s with LIKE.
      eraseOrphanIcons: this.db.prepare(`
        DELETE FROM icons WHERE NOT EXISTS (SELECT 1 FROM visits WHERE url >= 'https://' || icons.host || '/' AND url < 'https://' || icons.host || '0')
          AND NOT EXISTS (SELECT 1 FROM visits WHERE url >= 'http://' || icons.host || '/' AND url < 'http://' || icons.host || '0')
          AND NOT EXISTS (SELECT 1 FROM visits WHERE url >= 'https://' || icons.host || ':' AND url < 'https://' || icons.host || ';')
          AND NOT EXISTS (SELECT 1 FROM visits WHERE url >= 'http://' || icons.host || ':' AND url < 'http://' || icons.host || ';')`),
      pendingVectors: this.db.prepare(`
        SELECT v.url, v.space_id AS spaceId, v.title, v.last_visit AS lastVisit, COALESCE(substr(t.text, 1, ${VECTOR_EXCERPT}), '') AS excerpt
        FROM visits v LEFT JOIN texts t ON t.url = v.url AND t.space_id = v.space_id
        WHERE v.private = 0 AND v.last_visit <= ? AND v.last_visit >= ? AND NOT EXISTS (SELECT 1 FROM vectors x WHERE x.url = v.url AND x.space_id = v.space_id)
        ORDER BY v.last_visit DESC LIMIT ?`),
      // Saved only if the page is still as it was embedded (its title or text may have changed meanwhile) and not private.
      // REFUSED_VECTOR binds as NULL: stored as an empty blob.
      saveVector: this.db.prepare(`
        INSERT INTO vectors (url, space_id, vec) SELECT :url, :spaceId, COALESCE(:vec, X'')
        WHERE EXISTS (SELECT 1 FROM visits v WHERE v.url = :url AND v.space_id = :spaceId AND v.private = 0 AND v.title = :title)
          AND COALESCE((SELECT substr(text, 1, ${VECTOR_EXCERPT}) FROM texts WHERE url = :url AND space_id = :spaceId), '') = :excerpt
        ON CONFLICT (url, space_id) DO UPDATE SET vec = excluded.vec`),
      dropVector: this.db.prepare("DELETE FROM vectors WHERE url = ? AND space_id = ?"),
      similar: this.db.prepare(`
        SELECT v.url, v.space_id AS spaceId, v.last_visit AS lastVisit, v.visits, x.vec
        FROM vectors x JOIN visits v ON v.url = x.url AND v.space_id = x.space_id
        WHERE v.private = 0 AND v.last_visit >= :since AND v.last_visit <= :until`),
      similarPage: this.db.prepare(`
        SELECT v.title, COALESCE(substr(t.text, 1, ${VECTOR_EXCERPT}), '') AS excerpt
        FROM visits v LEFT JOIN texts t ON t.url = v.url AND t.space_id = v.space_id WHERE v.url = ? AND v.space_id = ?`),
      textByUser: this.db.prepare("SELECT by_user FROM texts WHERE id = ?"),
      excerpt: this.db.prepare(
        `SELECT snippet(texts_fts, 2, '', '', '…', ${SNIPPET_WORDS}) AS excerpt FROM texts_fts WHERE texts_fts MATCH ? AND rowid = ?`,
      ),
    };
  }

  /** Creates the tables if they are missing. */
  private createTables(vectorModel?: string): void {
    this.db.exec("BEGIN");
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS visits (
          url TEXT NOT NULL,
          space_id TEXT NOT NULL,
          title TEXT NOT NULL,
          last_visit TEXT NOT NULL,
          visits INTEGER NOT NULL DEFAULT 1,
          private INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (url, space_id)
        )`);
      // fold(url) and fold(title), stored: the search runs LIKE on them, never a JS call per row (150k rows: 200 ms).
      const columns = (this.db.prepare("PRAGMA table_info(visits)").all() as { name: string }[]).map((c) => c.name);
      if (!columns.includes("url_fold")) {
        this.db.exec(`
          ALTER TABLE visits ADD COLUMN url_fold TEXT NOT NULL DEFAULT '';
          ALTER TABLE visits ADD COLUMN title_fold TEXT NOT NULL DEFAULT '';
          UPDATE visits SET url_fold = fold(url), title_fold = fold(title);`);
      }
      // The user's own visits (not the agent's tabs'): rows from before the column predate agent tabs, so they are all theirs.
      if (!columns.includes("user_visits")) this.db.exec("ALTER TABLE visits ADD COLUMN user_visits INTEGER NOT NULL DEFAULT 0; UPDATE visits SET user_visits = visits;");
      this.db.exec("CREATE INDEX IF NOT EXISTS visits_date ON visits (last_visit)");
      // Kept from a visit of the user's: older texts are theirs. texts_update re-indexes a row on any update: dropped for
      // the one-time fill (the full-text index stays as it is) and created again below.
      const textColumns = (this.db.prepare("PRAGMA table_info(texts)").all() as { name: string }[]).map((c) => c.name);
      if (textColumns.length && !textColumns.includes("by_user"))
        this.db.exec("DROP TRIGGER IF EXISTS texts_update; ALTER TABLE texts ADD COLUMN by_user INTEGER NOT NULL DEFAULT 0; UPDATE texts SET by_user = 1;");
      // Kept text: one row per URL and per space. The FTS5 index reads its content from `texts` (nothing is stored
      // twice); the triggers keep it up to date whichever method writes or erases.
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS texts (
          id INTEGER PRIMARY KEY,
          url TEXT NOT NULL,
          space_id TEXT NOT NULL,
          title TEXT NOT NULL,
          date TEXT NOT NULL,
          text TEXT NOT NULL,
          bytes INTEGER NOT NULL,
          by_user INTEGER NOT NULL DEFAULT 0,
          UNIQUE (url, space_id)
        );
        CREATE INDEX IF NOT EXISTS texts_date ON texts (date);
        CREATE INDEX IF NOT EXISTS texts_space ON texts (space_id);
        CREATE VIRTUAL TABLE IF NOT EXISTS texts_fts USING fts5(
          title, url, text, content = 'texts', content_rowid = 'id', tokenize = "unicode61 remove_diacritics 2"
        );
        CREATE TRIGGER IF NOT EXISTS texts_insert AFTER INSERT ON texts BEGIN
          INSERT INTO texts_fts (rowid, title, url, text) VALUES (new.id, new.title, new.url, new.text);
        END;
        CREATE TRIGGER IF NOT EXISTS texts_delete AFTER DELETE ON texts BEGIN
          INSERT INTO texts_fts (texts_fts, rowid, title, url, text) VALUES ('delete', old.id, old.title, old.url, old.text);
        END;
        CREATE TRIGGER IF NOT EXISTS texts_update AFTER UPDATE ON texts BEGIN
          INSERT INTO texts_fts (texts_fts, rowid, title, url, text) VALUES ('delete', old.id, old.title, old.url, old.text);
          INSERT INTO texts_fts (rowid, title, url, text) VALUES (new.id, new.title, new.url, new.text);
        END;`);
      // Other devices' visits (sync), one row per record, read with this device's ones; never texts, icons or vectors.
      // applied_clears: the history clears already applied here, so a clear erases once.
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS synced_visits (
          id TEXT PRIMARY KEY, url TEXT NOT NULL, space_id TEXT NOT NULL, title TEXT NOT NULL, last_visit TEXT NOT NULL,
          visits INTEGER NOT NULL, url_fold TEXT NOT NULL, title_fold TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS synced_visits_date ON synced_visits (last_visit);
        CREATE INDEX IF NOT EXISTS synced_visits_page ON synced_visits (url, space_id);
        CREATE TABLE IF NOT EXISTS applied_clears (id TEXT PRIMARY KEY, at TEXT NOT NULL);`);
      // The last favicon seen per site: the UI has no network, so the ⌘T rows show this data: URL.
      this.db.exec("CREATE TABLE IF NOT EXISTS icons (host TEXT PRIMARY KEY, icon TEXT NOT NULL, date TEXT NOT NULL)");
      // A page's vector (⌘T Demander), computed from its title, host and text excerpt. The triggers erase it whichever
      // statement erases its visit or text, makes it private, or changes what it was computed from: it is then recomputed.
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS vectors (url TEXT NOT NULL, space_id TEXT NOT NULL, vec BLOB NOT NULL, PRIMARY KEY (url, space_id));
        CREATE TRIGGER IF NOT EXISTS visits_delete_vector AFTER DELETE ON visits BEGIN
          DELETE FROM vectors WHERE url = old.url AND space_id = old.space_id;
        END;
        CREATE TRIGGER IF NOT EXISTS visits_update_vector AFTER UPDATE OF title, private ON visits
        WHEN new.title <> old.title OR new.private <> 0 BEGIN
          DELETE FROM vectors WHERE url = old.url AND space_id = old.space_id;
        END;
        CREATE TRIGGER IF NOT EXISTS texts_insert_vector AFTER INSERT ON texts BEGIN
          DELETE FROM vectors WHERE url = new.url AND space_id = new.space_id;
        END;
        CREATE TRIGGER IF NOT EXISTS texts_delete_vector AFTER DELETE ON texts BEGIN
          DELETE FROM vectors WHERE url = old.url AND space_id = old.space_id;
        END;
        CREATE TRIGGER IF NOT EXISTS texts_update_vector AFTER UPDATE OF text ON texts
        WHEN substr(new.text, 1, ${VECTOR_EXCERPT}) <> substr(old.text, 1, ${VECTOR_EXCERPT}) BEGIN
          DELETE FROM vectors WHERE url = old.url AND space_id = old.space_id;
        END;
        CREATE TABLE IF NOT EXISTS vector_model (name TEXT NOT NULL);`);
      // Rows written with a NUL before noNul existed, cleaned once (user_version 1: the scan reads every text). Read as
      // blobs: node:sqlite and SQLite's replace() both stop at the NUL; a 0 byte is never inside a UTF-8 sequence.
      // texts_update keeps the full-text index in sync.
      const version = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
      if (version < 1) this.dropNul();
      // An FTS5 'delete' only appends a tombstone: the erased page's words stay in the index. secure-delete (a persistent
      // option) removes them; the rebuild, once (user_version 2), drops those an older file kept.
      if (version < 2) {
        this.db.exec(`INSERT INTO texts_fts (texts_fts, rank) VALUES ('secure-delete', 1);
          INSERT INTO texts_fts (texts_fts) VALUES ('rebuild'); PRAGMA user_version = 2;`);
      }
      // Webmail texts kept before keep() refused them, erased once (user_version 3), and their visits' titles (a mail's
      // subject) replaced by the service name. texts_delete clears texts_fts; the vector triggers drop their vectors.
      if (version < 3) {
        const forget = this.db.prepare("DELETE FROM texts WHERE id = ?");
        for (const r of this.db.prepare("SELECT id, url FROM texts").all() as { id: number; url: string }[]) if (isWebmail(r.url)) forget.run(r.id);
        const retitle = this.db.prepare("UPDATE visits SET title = ?, title_fold = ? WHERE rowid = ? AND title <> ?");
        for (const r of this.db.prepare("SELECT rowid AS id, url FROM visits").all() as { id: number; url: string }[]) {
          const name = webmailName(r.url);
          if (name) retitle.run(name, fold(name), r.id, name);
        }
        this.db.exec("PRAGMA user_version = 3");
      }
      // The same for the sensitive sites' texts (bank, health, tax, chats, vaults), once (user_version 4).
      if (version < 4) {
        const forget = this.db.prepare("DELETE FROM texts WHERE id = ?");
        for (const r of this.db.prepare("SELECT id, url FROM texts").all() as { id: number; url: string }[]) if (isSensitive(r.url)) forget.run(r.id);
        this.db.exec("PRAGMA user_version = 4");
      }
      const model = this.db.prepare("SELECT name FROM vector_model").get() as { name: string } | undefined;
      if (vectorModel !== undefined && model?.name !== vectorModel) {
        this.db.exec("DELETE FROM vectors; DELETE FROM vector_model;");
        this.db.prepare("INSERT INTO vector_model (name) VALUES (?)").run(vectorModel);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /** Removes the NUL bytes of every title and text (createTables, once). */
  private dropNul(): void {
    const clean = (b: Uint8Array) => Buffer.from(b.filter((x) => x !== 0)).toString("utf8");
    const nul = (c: string) => `instr(CAST(${c} AS BLOB), X'00') > 0`;
    const visits = this.db.prepare(`SELECT rowid AS id, CAST(title AS BLOB) AS title FROM visits WHERE ${nul("title")}`).all();
    const setVisit = this.db.prepare("UPDATE visits SET title = ?, title_fold = ? WHERE rowid = ?");
    for (const r of visits as { id: number; title: Uint8Array }[]) setVisit.run(clean(r.title), fold(clean(r.title)), r.id);
    const texts = this.db.prepare(`SELECT id, CAST(title AS BLOB) AS title, CAST(text AS BLOB) AS text FROM texts WHERE ${nul("title")} OR ${nul("text")}`).all();
    const setText = this.db.prepare("UPDATE texts SET title = ?, text = ?, bytes = ? WHERE id = ?");
    for (const r of texts as { id: number; title: Uint8Array; text: Uint8Array }[]) {
      const text = clean(r.text);
      setText.run(clean(r.title), text, Buffer.byteLength(text, "utf8"), r.id);
    }
    this.db.exec("PRAGMA user_version = 1");
  }

  /** `byAgent`: the visit of a tab the agent reached; only `false` counts as the user's (an RPC caller may omit it). */
  note(v: { url: string; title: string; spaceId: string; private: boolean; byAgent: boolean; date?: Date }): void {
    if (!this.db.isOpen) return; // a page can still navigate during the exit
    const title = visitTitle(v.url, v.title);
    this.req.note.run(v.url, v.spaceId, title, (v.date ?? new Date()).toISOString(), v.private ? 1 : 0, fold(v.url), fold(title), v.byAgent === false ? 1 : 0);
  }

  /** Imported visits (http(s) only, within RETENTION_DAYS) in one transaction; returns the rows written or updated. */
  importVisits(visits: { url: string; title: string; date: Date }[]): number {
    if (!this.db.isOpen) return 0;
    const oldest = Date.now() - RETENTION_DAYS * 86_400_000;
    let count = 0;
    this.transaction(() => {
      for (const v of visits) {
        const t = v.date.getTime();
        if (!/^https?:\/\//i.test(v.url) || !(t >= oldest)) continue;
        const title = visitTitle(v.url, v.title || v.url);
        count += Number(this.req.importVisit.run(v.url, title, v.date.toISOString(), fold(v.url), fold(title)).changes);
      }
    });
    return count;
  }

  /** The title often arrives after the navigation: it completes the visit without counting a new one. */
  updateTitle(url: string, spaceId: string, raw: string): void {
    if (!this.db.isOpen) return;
    const title = visitTitle(url, raw);
    this.req.updateTitle.run(title, fold(title), url, spaceId);
    this.req.updateTitleText.run(title, url, spaceId, title);
  }

  /** Keeps the site's favicon (a data:image/ URL up to ICON_MAX characters) for an http(s) page; never from a private visit. */
  noteIcon(url: string, spaceId: string, icon: string): void {
    if (!this.db.isOpen) return;
    const host = hostOf(url);
    if (!host || typeof icon !== "string" || !icon.startsWith("data:image/") || icon.length > ICON_MAX) return;
    if (this.req.isPrivate.get(url, spaceId)) return;
    this.req.noteIcon.run(host, icon, new Date().toISOString());
  }

  private favicon(url: string): string | null {
    const host = hostOf(url);
    return host ? ((this.req.icon.get(host) as { icon: string } | undefined)?.icon ?? null) : null;
  }

  /** The space became private: all its already recorded visits become so, and their kept text is forgotten. */
  makePrivate(spaceId: string): void {
    if (!this.db.isOpen) return;
    this.transaction(() => {
      this.req.makePrivate.run(spaceId);
      this.req.forgetSpaceTexts.run(spaceId);
    });
    this.checkpoint();
  }

  /**
   * The space `from` was merged into `to` (sync « Fusionner »): its rows move there. A page both saw becomes one row:
   * visits summed, the latest visit's date, title and privacy (as note()), the newer text; the triggers drop the
   * vectors to recompute and keep the full-text index. Idempotent: nothing is left under `from`.
   */
  moveSpace(from: string, to: string): void {
    if (!this.db.isOpen || from === to) return;
    this.transaction(() => {
      const run = (sql: string) => {
        const st = this.db.prepare(sql);
        st.setAllowUnknownNamedParameters(true); // not every statement uses both
        st.run({ from, to });
      };
      // A page both saw changes (title, text): its vectors are computed again.
      run("DELETE FROM vectors WHERE space_id IN (:from, :to) AND url IN (SELECT url FROM visits WHERE space_id = :from) AND url IN (SELECT url FROM visits WHERE space_id = :to)");
      run(`UPDATE visits AS n SET visits = n.visits + o.visits, user_visits = n.user_visits + o.user_visits,
          title = CASE WHEN o.last_visit > n.last_visit THEN o.title ELSE n.title END,
          title_fold = CASE WHEN o.last_visit > n.last_visit THEN o.title_fold ELSE n.title_fold END,
          private = CASE WHEN o.last_visit > n.last_visit THEN o.private ELSE n.private END,
          last_visit = MAX(n.last_visit, o.last_visit)
        FROM visits AS o WHERE o.url = n.url AND o.space_id = :from AND n.space_id = :to`);
      run("DELETE FROM visits WHERE space_id = :from AND url IN (SELECT url FROM visits WHERE space_id = :to)");
      run("UPDATE visits SET space_id = :to WHERE space_id = :from");
      run("DELETE FROM texts WHERE space_id = :to AND EXISTS (SELECT 1 FROM texts o WHERE o.url = texts.url AND o.space_id = :from AND o.date > texts.date)");
      run("DELETE FROM texts WHERE space_id = :from AND url IN (SELECT url FROM texts WHERE space_id = :to)");
      run("UPDATE texts SET space_id = :to WHERE space_id = :from");
      run("DELETE FROM vectors WHERE space_id = :from AND url IN (SELECT url FROM vectors WHERE space_id = :to)");
      run("UPDATE vectors SET space_id = :to WHERE space_id = :from");
      run("UPDATE synced_visits SET space_id = :to WHERE space_id = :from");
      // A private row keeps no text (makePrivate): a merge that made one private forgets it.
      run("DELETE FROM texts WHERE space_id = :to AND EXISTS (SELECT 1 FROM visits v WHERE v.url = texts.url AND v.space_id = :to AND v.private = 1)");
    });
    this.checkpoint();
  }

  /** Keeps a page's text (truncated to TEXT_MAX characters), replacing that of the previous visit. */
  keep(r: { url: string; spaceId: string; title: string; text: string; byAgent: boolean; date?: Date }): void {
    if (!this.db.isOpen) return;
    if (this.req.isPrivate.get(r.url, r.spaceId)) return; // defense: nothing is kept from a private visit
    if (isWebmail(r.url) || isSensitive(r.url)) return; // a webmail, bank, health, tax, chat or vault page: never its text
    let text = noNul(r.text).slice(0, TEXT_MAX);
    if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1); // no half character
    const date = (r.date ?? new Date()).toISOString();
    const title = cleanTitle(r.title);
    this.req.keep.run(r.url, r.spaceId, title, date, text, Buffer.byteLength(text, "utf8") + Buffer.byteLength(title, "utf8"), r.byAgent === false ? 1 : 0);
  }

  /** Forgets a visit's text without erasing the visit. */
  forgetText(url: string, spaceId: string): void {
    if (!this.db.isOpen) return;
    this.req.forgetText.run(url, spaceId);
    this.checkpoint();
  }

  /** Forgets visits and text older than RETENTION_DAYS days, then the oldest text while the total exceeds the cap. */
  purge(now = new Date()): void {
    if (!this.db.isOpen) return;
    this.transaction(() => {
      const before = new Date(now.getTime() - RETENTION_DAYS * 86_400_000).toISOString();
      // The same window as the text's: importVisits already keeps no visit older than RETENTION_DAYS.
      const gone = Number(this.req.purgeVisitsBefore.run(before).changes) + Number(this.req.purgeBefore.run(before).changes);
      this.req.purgeSyncedBefore.run(before);
      this.req.purgeClearsBefore.run(before);
      // The icon sweep is slow on a long history: only when something was forgotten.
      if (gone > 0) {
        this.req.eraseOrphanTexts.run();
        this.req.eraseOrphanIcons.run();
      }
      let total = Number((this.req.totalBytes.get() as { total: number }).total);
      if (total <= this.byteCap) return;
      const toForget: number[] = [];
      for (const l of this.req.oldTexts.iterate() as Iterable<{ id: number; bytes: number }>) {
        if (total <= this.byteCap) break;
        toForget.push(l.id);
        total -= l.bytes;
      }
      for (const id of toForget) this.req.forgetTextId.run(id);
    });
    this.checkpoint();
  }

  /** The most recent kept text of this URL, excluding private visits; `byUser` if it was kept from a visit of the user's. */
  keptText(url: string): KeptPage | null {
    if (!this.db.isOpen) return null;
    const r = this.req.keptText.get(url) as (Omit<KeptPage, "byUser"> & { byUser: number }) | undefined;
    return r ? { ...r, byUser: r.byUser === 1 } : null;
  }

  /**
   * Search for the agent, made of non-private visits only (within [since, until]), one row per URL.
   * Each word of the query is searched separately (OR): in the kept text, the title and the URL through the full-text
   * index, and as a folded substring in the title and URL of any visit (a visit without text is found too).
   * Ranking: pages found by the index first (bm25, then the most recent), then those found by their
   * title or URL alone, from most to least recent. An empty query returns the most recent.
   */
  searchForAgent(q: { query: string; since?: Date; until?: Date; limit?: number }): HistoryResult[] {
    if (!this.db.isOpen) return [];
    const limit = Math.max(1, Math.min(AGENT_LIMIT.max, Math.floor(q.limit ?? AGENT_LIMIT.default)));
    const period = { since: q.since?.toISOString() ?? "", until: q.until?.toISOString() ?? "\uffff" };
    const words = noNul(q.query).split(/\s+/).filter(Boolean);
    // Each word is a quoted FTS phrase: no query operator is interpreted.
    const fts = words.map((m) => `"${m.replaceAll('"', '""')}"`).join(" OR ");
    const patterns = Object.fromEntries(words.map((m, i) => [`m${i}`, `%${fold(m).replace(/[\\%_]/g, (c) => `\\${c}`)}%`]));
    const inPeriod = "v.private = 0 AND v.last_visit >= :since AND v.last_visit <= :until";
    // Synced pages match by title or URL (their text stays on their device).
    const syncedInPeriod = `v.last_visit >= :since AND v.last_visit <= :until AND ${syncedNotPrivate("v")}`;
    const byTitleOrUrl = words.length
      ? words.map((_, i) => `v.url_fold LIKE :m${i} ESCAPE '\\' OR v.title_fold LIKE :m${i} ESCAPE '\\'`).join(" OR ")
      : "1";
    const found = words.length
      ? `SELECT t.url, t.id, bm25(texts_fts) AS score FROM texts_fts
           JOIN texts t ON t.id = texts_fts.rowid
           JOIN visits v ON v.url = t.url AND v.space_id = t.space_id
           WHERE texts_fts MATCH :fts AND ${inPeriod}`
      : "SELECT NULL AS url, NULL AS id, NULL AS score WHERE 0";
    const lines = this.db
      .prepare(`
        WITH matches AS MATERIALIZED (${found}),
        candidates AS (
          SELECT url, MIN(score) AS score FROM (
            SELECT url, score FROM matches
            UNION ALL SELECT v.url, NULL FROM visits v WHERE ${inPeriod} AND (${byTitleOrUrl})
            UNION ALL SELECT v.url, NULL FROM synced_visits v WHERE ${syncedInPeriod} AND (${byTitleOrUrl})
          ) GROUP BY url
        )
        SELECT c.url, c.score,
          (SELECT id FROM matches t WHERE t.url = c.url ORDER BY t.score LIMIT 1) AS id,
          MAX(COALESCE((SELECT MAX(v.last_visit) FROM visits v WHERE v.url = c.url AND ${inPeriod}), ''),
            COALESCE((SELECT MAX(v.last_visit) FROM synced_visits v WHERE v.url = c.url AND ${syncedInPeriod}), '')) AS latest
        FROM candidates c
        ORDER BY c.score IS NULL, c.score, latest DESC
        LIMIT :limit`)
      .all({ ...period, ...patterns, ...(words.length ? { fts } : {}), limit: limit }) as { url: string; id: number | null }[];
    return lines.map(({ url, id }) => {
      const visits = this.req.visitsOf.all({ url, ...period }) as { title: string; date: string; visits: number; userVisits: number }[];
      const snippet = id === null ? undefined : (this.req.excerpt.get(fts, id) as { excerpt: string } | undefined);
      // The user's: they visited it themselves, and its excerpt (page text) was not kept from an agent's tab.
      const textByUser = id === null || (this.req.textByUser.get(id) as { by_user: number } | undefined)?.by_user === 1;
      return {
        url,
        title: visits[0]!.title,
        lastVisit: visits[0]!.date,
        visits: visits.reduce((n, v) => n + v.visits, 0),
        excerpt: snippet?.excerpt ?? "",
        byUser: textByUser && visits.some((v) => v.userVisits > 0),
      };
    });
  }

  /**
   * Non-private pages without a vector last seen at or before `before` and at or after `after` (ISO dates; any when
   * absent), most recent first. Its scan walks past every vectored page in that range (one primary-key lookup each):
   * ~190 ms at 150k visits. A pass passes its last batch's oldest date as `before` so it does not walk past the pages it
   * already did; the idle looks pass `after` so they only walk the pages seen since the last full one.
   */
  pendingVectors(limit: number, before = "\uffff", after = ""): PendingPage[] {
    if (!this.db.isOpen) return [];
    return (this.req.pendingVectors.all(before, after, limit) as Omit<PendingPage, "host">[]).map((r) => {
      let host = "";
      try {
        host = new URL(r.url).hostname.replace(/^www\./, "");
      } catch { /* no host */ }
      return { url: r.url, spaceId: r.spaceId, title: r.title, host, excerpt: r.excerpt, lastVisit: r.lastVisit };
    });
  }

  /**
   * Keeps the vectors (L2-normalised, or REFUSED_VECTOR) of pages read by pendingVectors; a page changed or erased since
   * is skipped. Returns the vectors written.
   */
  saveVectors(rows: (PendingPage & { vec: Float32Array })[]): number {
    if (!this.db.isOpen) return 0;
    let written = 0;
    this.transaction(() => {
      for (const r of rows) {
        // Raw Float32 in the platform's order: little-endian on every machine Ressac runs on.
        const vec = new Uint8Array(r.vec.buffer, r.vec.byteOffset, r.vec.byteLength);
        written += Number(this.req.saveVector.run({ url: r.url, spaceId: r.spaceId, title: r.title, excerpt: r.excerpt, vec }).changes);
      }
    });
    return written;
  }

  /**
   * The pages nearest to `vec` (L2-normalised: the dot product is the cosine), one per URL with its best score, with
   * non-private visits only, within [since, until], optionally on `sites` (a host or its subdomains).
   * The vectors are read one row at a time (unsorted: sorting them all costs a temp B-tree), grouped per URL in a Map of
   * small hits (numbers and the spaces to read from), and only the `limit` best pages get their title and excerpt.
   * shortcut: every vector in the period is read and compared in JS (3 KB per page): ~0.7 s and ~460 MB read per question
   * at 149k vectors. Past ~50k pages, keep the vectors in memory or use a vector index. Cutting them to 256 dims
   * (Matryoshka) was measured on bench-cmdt v4 and costs quality (hard set best 78.2 % → 75.9 %, threshold 0.31 → 0.36);
   * 512 dims kept it (79.3 % @ 0.315) for half the cost.
   */
  findSimilar(vec: Float32Array, q: { since?: Date; until?: Date; sites?: string[]; limit: number }): (PageHit & { score: number })[] {
    if (!this.db.isOpen) return [];
    const sites = (q.sites ?? []).map((s) => s.toLowerCase());
    const rows = this.req.similar.iterate({ since: q.since?.toISOString() ?? "", until: q.until?.toISOString() ?? "\uffff" }) as Iterable<{
      url: string; spaceId: string; lastVisit: string; visits: number; vec: Uint8Array;
    }>;
    // titleSpace: the latest visit's row (its title); bestSpace: the best-scoring row (its excerpt).
    type Hit = { url: string; score: number; visits: number; lastVisit: string; titleSpace: string; bestSpace: string };
    const hits = new Map<string, Hit>();
    const stale: [url: string, spaceId: string][] = [];
    for (const r of rows) {
      if (!onSites(r.url, sites)) continue;
      if (r.vec.byteLength === 0) continue; // refused by the model
      if (r.vec.byteLength !== vec.byteLength) {
        stale.push([r.url, r.spaceId]); // another model's vector: computed again (dropped after the read)
        continue;
      }
      const b = r.vec;
      const page = b.byteOffset % 4 === 0 ? new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4) : new Float32Array(b.slice().buffer);
      let score = 0;
      for (let i = 0; i < page.length; i++) score += page[i]! * vec[i]!;
      const hit = hits.get(r.url);
      if (!hit) {
        hits.set(r.url, { url: r.url, lastVisit: r.lastVisit, visits: r.visits, score, titleSpace: r.spaceId, bestSpace: r.spaceId });
        continue;
      }
      hit.visits += r.visits;
      if (r.lastVisit > hit.lastVisit) Object.assign(hit, { titleSpace: r.spaceId, lastVisit: r.lastVisit });
      if (score > hit.score) Object.assign(hit, { score, bestSpace: r.spaceId });
    }
    const top: Hit[] = []; // best first (equal scores by URL), at most q.limit
    for (const hit of hits.values()) {
      const i = top.findIndex((x) => x.score < hit.score || (x.score === hit.score && x.url > hit.url));
      if (i < 0 && top.length >= q.limit) continue;
      top.splice(i < 0 ? top.length : i, 0, hit);
      if (top.length > q.limit) top.pop();
    }
    if (stale.length) this.transaction(() => { for (const [url, spaceId] of stale) this.req.dropVector.run(url, spaceId); });
    const page = (url: string, spaceId: string) => this.req.similarPage.get(url, spaceId) as { title: string; excerpt: string } | undefined;
    return top.map(({ url, score, visits, lastVisit, titleSpace, bestSpace }) => ({
      url, score, visits, lastVisit, title: page(url, titleSpace)?.title ?? "", excerpt: page(url, bestSpace)?.excerpt ?? "", favicon: this.favicon(url),
    }));
  }

  /** Substring insensitive to case and accents on the URL and title; `%`, `_` and `\` are literal. */
  search(text: string, limit = 50, distinct = false): Visit[] {
    if (!this.db.isOpen) return [];
    const p = `%${fold(text).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    if (!distinct) return this.lines(this.req.search.all({ p, limit }));
    // A single row per URL, the best ranked: the first one in the search's order. Fetched in growing pages, so the
    // limit counts URLs without ranking every match (a window over 150k rows took 160 ms).
    for (let n = limit * 4; ; n *= 4) {
      const rows = this.req.search.all({ p, limit: n });
      const seen = new Set<unknown>();
      const best = rows.filter((r) => !seen.has(r.url) && seen.add(r.url));
      if (best.length >= limit || rows.length < n) return this.lines(best.slice(0, limit));
    }
  }

  recents(limit = 100): Visit[] {
    if (!this.db.isOpen) return [];
    return this.lines(this.req.recents.all({ limit }).map(({ seq: _, ...r }) => r));
  }

  private lines(raw: Record<string, unknown>[]): Visit[] {
    return raw.map((l) => ({ ...l, private: l.private === 1, kept: l.kept === 1, favicon: this.favicon(String(l.url)) }) as unknown as Visit);
  }

  /** This device's visits (the sync bridge picks those to put), without the imported ones. */
  ownRows(): OwnRow[] {
    if (!this.db.isOpen) return [];
    return (this.req.ownRows.all() as (Omit<OwnRow, "private"> & { private: number })[]).map((r) => ({ ...r, private: r.private === 1 }));
  }

  ownRow(url: string, spaceId: string): OwnRow | null {
    if (!this.db.isOpen) return null;
    const r = this.req.ownRow.get(url, spaceId) as (Omit<OwnRow, "private"> & { private: number }) | undefined;
    return r ? { ...r, private: r.private === 1 } : null;
  }

  /** Replaces every synced visit with `rows` (the vault's other devices' visits). */
  setSynced(rows: { id: string; data: VisitData }[]): void {
    if (!this.db.isOpen) return;
    this.transaction(() => {
      this.req.clearSynced.run();
      for (const r of rows) this.writeSynced(r.id, r.data);
    });
  }

  putSynced(id: string, data: VisitData): void {
    if (!this.db.isOpen) return;
    this.writeSynced(id, data);
  }

  private writeSynced(id: string, d: VisitData): void {
    const title = visitTitle(d.url, d.title);
    // ISO as the local rows': dates are compared as strings.
    this.req.putSynced.run(id, d.url, d.spaceId, title, new Date(d.lastVisit).toISOString(), d.visits, fold(d.url), fold(title));
  }

  dropSynced(id: string): void {
    if (!this.db.isOpen) return;
    this.req.dropSynced.run(id);
  }

  /**
   * A history clear (from another device, or this one's own record): erases this device's visits and the synced ones
   * last seen in [from, at] (`from` null: up to `at`), with the texts kept then, as erase() does. Applied once per id:
   * null when it already was, or when older than RETENTION_DAYS (its applied mark may be purged: never run again).
   * Returns this device's rows erased.
   */
  applyClear(c: { id: string; from: string | null; at: string }, now = new Date()): { url: string; spaceId: string }[] | null {
    if (!this.db.isOpen || Date.parse(c.at) < now.getTime() - RETENTION_DAYS * 86_400_000) return null;
    const iso = (d: string) => new Date(d).toISOString();
    const period = { from: c.from === null ? "" : iso(c.from), at: iso(c.at) };
    let rows: { url: string; spaceId: string }[] | null = null;
    this.transaction(() => {
      if (this.req.clearApplied.get(c.id)) return;
      rows = this.req.clearedRows.all(period) as { url: string; spaceId: string }[];
      this.req.clearVisits.run(period);
      this.req.clearSyncedVisits.run(period);
      this.req.clearTexts.run(period);
      this.req.eraseOrphanTexts.run();
      this.req.eraseOrphanIcons.run();
      this.req.noteClear.run(c.id, period.at);
    });
    if (rows) this.checkpoint();
    return rows;
  }

  /** Marks a clear applied without erasing anything: the clears already in a vault this device just linked to are not its own. */
  markClear(c: { id: string; at: string }): void {
    if (!this.db.isOpen || this.req.clearApplied.get(c.id)) return;
    this.req.noteClear.run(c.id, new Date(c.at).toISOString());
  }

  /** Erases the visits (this device's and synced) and kept text since `from` (everything without a date), and the text whose visit is erased. */
  erase(from?: Date): void {
    if (!this.db.isOpen) return;
    this.transaction(() => {
      if (from) {
        this.req.eraseSince.run(from.toISOString());
        this.req.eraseSyncedSince.run(from.toISOString());
        this.req.eraseTextsSince.run(from.toISOString());
        this.req.eraseOrphanTexts.run();
        this.req.eraseOrphanIcons.run();
      } else {
        this.req.clearAll.run();
        this.req.clearSynced.run();
        this.req.clearAllTexts.run();
        this.req.clearIcons.run();
      }
    });
    this.checkpoint();
  }

  /** Empties the WAL into the database (where secure_delete zeroes the freed pages): erased text leaves no copy behind. */
  private checkpoint(): void {
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  private transaction(f: () => void): void {
    this.db.exec("BEGIN");
    try {
      f();
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /** Closed (the host is quitting): an empty answer then is not an empty history. */
  get closed(): boolean {
    return !this.db.isOpen;
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }
}
