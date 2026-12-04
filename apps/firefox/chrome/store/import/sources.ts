import type { ImportSourceId, ImportType } from "../../../shared/api";
import { platform, type Platform } from "../../../shared/platform";

/** How a source is read: the engine's Chromium migrators, its Safari migrator, or our Firefox-format reader. */
export type SourceKind = "chromium" | "safari" | "firefox";

export interface SourceDef {
  id: ImportSourceId;
  name: string;
  /** Its application bundle's name: the screen shows the installed app's own icon. */
  app: string;
  kind: SourceKind;
  /** The data folder, under the home folder, on this system (detectSources picks it). */
  dir: string[];
  types: ImportType[];
  passwordsByCsv: boolean;
  /** Chromium: the engine's migrator class to reuse (Arc has none: it extends ChromeProfileMigrator). */
  engineClass?: string;
  /** Chromium: the keychain item holding the key of its saved passwords. */
  keychain?: { service: string; account: string };
}

/** A source as the table gives it: its data folders per system, the first that exists wins (a package, a Flatpak, a Snap). */
type SourceRow = Omit<SourceDef, "dir"> & { dirs: Partial<Record<Platform, string[][]>> };

const SUPPORT = ["Library", "Application Support"];
const LOCAL = ["AppData", "Local"];
const ROAMING = ["AppData", "Roaming"];
const CHROMIUM: ImportType[] = ["bookmarks", "history", "passwords"];
// Safari's passwords cannot be read by another app; Firefox's and Zen's are encrypted by their own NSS key.
const NO_PASSWORDS: ImportType[] = ["bookmarks", "history"];
/** A Chromium browser's Linux folder under ~/.config, and its Flatpak's. */
const linuxChromium = (flatpak: string, ...dir: string[]) => [[".config", ...dir], [".var", "app", flatpak, "config", ...dir]];

// Linux and Windows folders: the engine's own (ChromeMigrationUtils.getDataPath). shortcut: the Windows ones are not tried yet.
const ROWS: SourceRow[] = [
  // Folder and keychain names follow Chromium's usual pattern, checked on a real Arc import.
  { id: "arc", app: "Arc", name: "Arc", kind: "chromium", dirs: { mac: [[...SUPPORT, "Arc", "User Data"]] }, types: [...CHROMIUM, "spaces", "tabs"], passwordsByCsv: false, engineClass: "ChromeProfileMigrator", keychain: { service: "Arc Safe Storage", account: "Arc" } },
  { id: "chrome", app: "Google Chrome", name: "Google Chrome", kind: "chromium", dirs: { mac: [[...SUPPORT, "Google", "Chrome"]], linux: linuxChromium("com.google.Chrome", "google-chrome"), windows: [[...LOCAL, "Google", "Chrome", "User Data"]] }, types: CHROMIUM, passwordsByCsv: false, engineClass: "ChromeProfileMigrator" },
  { id: "brave", app: "Brave Browser", name: "Brave", kind: "chromium", dirs: { mac: [[...SUPPORT, "BraveSoftware", "Brave-Browser"]], linux: linuxChromium("com.brave.Browser", "BraveSoftware", "Brave-Browser"), windows: [[...LOCAL, "BraveSoftware", "Brave-Browser", "User Data"]] }, types: CHROMIUM, passwordsByCsv: false, engineClass: "BraveProfileMigrator" },
  { id: "edge", app: "Microsoft Edge", name: "Microsoft Edge", kind: "chromium", dirs: { mac: [[...SUPPORT, "Microsoft Edge"]], linux: linuxChromium("com.microsoft.Edge", "microsoft-edge"), windows: [[...LOCAL, "Microsoft", "Edge", "User Data"]] }, types: CHROMIUM, passwordsByCsv: false, engineClass: "ChromiumEdgeMigrator" },
  { id: "vivaldi", app: "Vivaldi", name: "Vivaldi", kind: "chromium", dirs: { mac: [[...SUPPORT, "Vivaldi"]], linux: linuxChromium("com.vivaldi.Vivaldi", "vivaldi"), windows: [[...LOCAL, "Vivaldi", "User Data"]] }, types: CHROMIUM, passwordsByCsv: false, engineClass: "VivaldiProfileMigrator" },
  { id: "opera", app: "Opera", name: "Opera", kind: "chromium", dirs: { mac: [[...SUPPORT, "com.operasoftware.Opera"]], linux: linuxChromium("com.opera.Opera", "opera"), windows: [[...ROAMING, "Opera Software", "Opera Stable"]] }, types: CHROMIUM, passwordsByCsv: false, engineClass: "OperaProfileMigrator" },
  { id: "safari", app: "Safari", name: "Safari", kind: "safari", dirs: { mac: [["Library", "Safari"]] }, types: NO_PASSWORDS, passwordsByCsv: true },
  {
    id: "firefox",
    app: "Firefox",
    name: "Firefox",
    kind: "firefox",
    dirs: { mac: [[...SUPPORT, "Firefox"]], linux: [[".mozilla", "firefox"], [".config", "mozilla", "firefox"], [".var", "app", "org.mozilla.firefox", ".mozilla", "firefox"], ["snap", "firefox", "common", ".mozilla", "firefox"]], windows: [[...ROAMING, "Mozilla", "Firefox"]] },
    types: NO_PASSWORDS,
    passwordsByCsv: true,
  },
  { id: "zen", app: "Zen", name: "Zen", kind: "firefox", dirs: { mac: [[...SUPPORT, "zen"]], linux: [[".zen"], [".var", "app", "app.zen_browser.zen", ".zen"]], windows: [[...ROAMING, "zen"]] }, types: [...NO_PASSWORDS, "spaces", "tabs"], passwordsByCsv: true },
];

/**
 * The sources a system can have, each with its folders there. The engine reads Chromium's saved passwords on macOS and
 * Windows only (ChromeProfileMigrator's login crypto): on Linux they come by CSV, as Safari's.
 */
export function sourcesFor(p: Platform): (SourceDef & { dirs: string[][] })[] {
  return ROWS.flatMap(({ dirs, ...row }) => {
    const options = dirs[p];
    if (!options) return [];
    const csv = p === "linux" && row.kind === "chromium";
    return [{ ...row, dir: options[0]!, dirs: options, types: csv ? row.types.filter((t) => t !== "passwords") : row.types, passwordsByCsv: row.passwordsByCsv || csv }];
  });
}

/** Every source of every system (the screen's ids and names). */
export const SOURCES: readonly SourceRow[] = ROWS;

/**
 * A file path written with `/`, in the system's form: the engine refuses `/` in a Windows path (nsLocalFileWin). A plain
 * replace, not PathUtils, keeps this module loadable by the unit tests.
 */
export const filePath = (path: string, p: Platform = platform()) => (p === "windows" ? path.replaceAll("/", "\\") : path);

export const sourceRoot = (home: string, def: SourceDef) => filePath([home, ...def.dir].join("/"));

/** The sources whose data folder exists under `home` (a test home too: there the importer never runs Safari's migrator), each with the folder found. */
export async function detectSources(home: string, exists: (path: string) => Promise<boolean>, p: Platform = platform()): Promise<SourceDef[]> {
  const found = await Promise.all(
    sourcesFor(p).map(async ({ dirs, ...def }) => {
      for (const dir of dirs) if (await exists(filePath([home, ...dir].join("/"), p))) return { ...def, dir };
      return null;
    }),
  );
  return found.filter((d) => d !== null);
}

/** The installed app's bundle, or null when it is not in an Applications folder. */
export async function sourceApp(home: string, def: SourceDef, exists: (path: string) => Promise<boolean>): Promise<string | null> {
  if (platform() !== "mac") return null;
  for (const dir of ["/Applications", `${home}/Applications`]) {
    const path = `${dir}/${def.app}.app`;
    if (await exists(path)) return path;
  }
  return null;
}

/**
 * An app's icon as macOS draws it, as a PNG `data:` URL (64 px); null if it cannot be read. The UI's documents cannot
 * load `moz-icon:` themselves (measured: the image errors there, loads in the browser window), so the store reads it,
 * as an image load (any other type is refused: NS_ERROR_CONTENT_BLOCKED).
 */
export async function appIcon(path: string): Promise<string | null> {
  try {
    const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
    const tools = Cc["@mozilla.org/image/tools;1"].getService(Ci.imgITools);
    const raw: any = await new Promise((done, fail) =>
      NetUtil.asyncFetch({ uri: `moz-icon://file://${encodeURI(path)}?size=32`, loadUsingSystemPrincipal: true, contentPolicyType: Ci.nsIContentPolicy.TYPE_IMAGE }, (stream: any, status: number) => (Components.isSuccessCode(status) ? done(stream) : fail(new Error(`status ${status}`)))),
    );
    const bytes = NetUtil.readInputStream(raw, raw.available());
    const png = tools.encodeImage(tools.decodeImageFromArrayBuffer(bytes, "image/icon"), "image/png");
    return `data:image/png;base64,${btoa(NetUtil.readInputStreamToString(png, png.available()))}`;
  } catch (e) {
    console.warn("[import] no icon for", path, e);
    return null;
  }
}

/** A Chromium `Local State`'s profiles, the last used first; null when it has none. */
export function chromiumProfiles(localState: unknown): { id: string; name: string }[] | null {
  const profile = (localState as { profile?: { info_cache?: Record<string, { name?: string }>; last_used?: string } })?.profile;
  const cache = profile?.info_cache;
  if (!cache || typeof cache !== "object") return null;
  // The ids become paths: one that could leave the data folder is dropped.
  const list = Object.entries(cache)
    .filter(([id]) => id && !id.includes("/") && !id.includes(".."))
    .map(([id, p]) => ({ id, name: typeof p?.name === "string" && p.name ? p.name : id }));
  return list.sort((a, b) => Number(b.id === profile?.last_used) - Number(a.id === profile?.last_used));
}

/** An ini file's sections in order, each with its `[header]` line under the key "". */
export function iniSections(ini: string): Record<string, string>[] {
  const sections: Record<string, string>[] = [];
  for (const line of ini.split(/\r?\n/)) {
    if (/^\s*\[.*\]\s*$/.test(line)) sections.push({ "": line.trim() });
    else if (sections.length && line.includes("=")) sections.at(-1)![line.slice(0, line.indexOf("=")).trim()] = line.slice(line.indexOf("=") + 1).trim();
  }
  return sections;
}

/** A Firefox-format `profiles.ini`'s profiles (id: the absolute folder), the default first. */
export function firefoxProfiles(ini: string, root: string): { id: string; name: string }[] {
  const sections = iniSections(ini);
  // The install's default wins over the older `Default=1`.
  const preferred = sections.find((s) => s[""]!.startsWith("[Install") && s.Default)?.Default;
  const profiles = sections
    .filter((s) => /^\[Profile\d+\]$/.test(s[""]!) && s.Path)
    .map((s) => ({ id: s.IsRelative === "1" ? filePath(`${root}/${s.Path}`) : s.Path!, name: s.Name || s.Path!, first: preferred ? s.Path === preferred : s.Default === "1" }));
  return profiles.sort((a, b) => Number(b.first) - Number(a.first)).map(({ id, name }) => ({ id, name }));
}

const MIGRATION = "moz-src:///browser/components/migration";

/** A Chromium source's migrator: the engine's class, reading `root` (the real data folder, or its copy). */
export function chromiumMigrator(def: SourceDef, root: string): any {
  const Base = ChromeUtils.importESModule(`${MIGRATION}/ChromeProfileMigrator.sys.mjs`)[def.engineClass!];
  const m = new (class extends Base {
    // The engine resolves the folder from the real home: ours follows RESSAC_TEST_IMPORT_HOME and the copy.
    async _getChromeUserDataPathIfExists() {
      return (await IOUtils.exists(root)) ? root : null;
    }
  })();
  if (def.keychain) Object.assign(m, { _keychainServiceName: def.keychain.service, _keychainAccountName: def.keychain.account });
  return m;
}

export function safariMigrator(): any {
  return new (ChromeUtils.importESModule(`${MIGRATION}/SafariProfileMigrator.sys.mjs`).SafariProfileMigrator)();
}

/**
 * Firefox and Zen. The engine's FirefoxProfileMigrator only paves over a profile at startup (its resources copy files
 * into `MigrationUtils.profileStartup`, null in a running browser): its resources here read a copy of `places.sqlite`
 * and insert through the same MigrationUtils wrappers as the other migrators.
 */
export function firefoxMigrator(copyDir: string): any {
  const { FirefoxProfileMigrator } = ChromeUtils.importESModule(`${MIGRATION}/FirefoxProfileMigrator.sys.mjs`);
  const { MigrationUtils } = ChromeUtils.importESModule(`${MIGRATION}/MigrationUtils.sys.mjs`);
  const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  const { Sqlite } = ChromeUtils.importESModule("resource://gre/modules/Sqlite.sys.mjs");
  const types = MigrationUtils.resourceTypes;
  return new (class extends FirefoxProfileMigrator {
    async getResources(profile: { id: string }) {
      const source = filePath(`${profile.id}/places.sqlite`);
      if (!(await IOUtils.exists(source))) return [];
      // A running Firefox holds places.sqlite in exclusive mode: always read a copy, with its WAL.
      await IOUtils.makeDirectory(copyDir, { createAncestors: true, ignoreExisting: true });
      const copy = filePath(`${copyDir}/places.sqlite`);
      for (const suffix of ["", "-wal"]) if (await IOUtils.exists(source + suffix)) await IOUtils.copy(source + suffix, copy + suffix);
      const rows = async (sql: string) => {
        const db = await Sqlite.openConnection({ path: copy });
        try {
          return await db.execute(sql);
        } finally {
          await db.close();
        }
      };
      const resource = (type: number, run: () => Promise<void>) => ({ type, migrate: (done: (ok: boolean) => void) => run().then(() => done(true), (e) => (console.error("[import]", e), done(false))) });
      return [
        resource(types.BOOKMARKS, async () => {
          const all = await rows("SELECT b.id, b.parent, b.type, b.title, b.guid, h.url FROM moz_bookmarks b LEFT JOIN moz_places h ON h.id = b.fk ORDER BY b.parent, b.position");
          const children = new Map<number, any[]>();
          for (const r of all) {
            const parent = r.getResultByName("parent");
            if (!children.has(parent)) children.set(parent, []);
            children.get(parent)!.push(r);
          }
          const tree = (id: number): object[] =>
            (children.get(id) ?? []).flatMap((r): object[] => {
              const type = r.getResultByName("type");
              if (type === 1 && /^https?:/.test(r.getResultByName("url") ?? "")) return [{ url: r.getResultByName("url"), title: r.getResultByName("title") ?? "" }];
              if (type === 2) return [{ type: PlacesUtils.bookmarks.TYPE_FOLDER, title: r.getResultByName("title") ?? "", children: tree(r.getResultByName("id")) }];
              return [];
            });
          for (const guid of [PlacesUtils.bookmarks.toolbarGuid, PlacesUtils.bookmarks.menuGuid, PlacesUtils.bookmarks.unfiledGuid]) {
            const root = all.find((r: any) => r.getResultByName("guid") === guid);
            const items = root ? tree(root.getResultByName("id")) : [];
            if (items.length) await MigrationUtils.insertManyBookmarksWrapper(items, guid);
          }
        }),
        resource(types.HISTORY, async () => {
          const since = (Date.now() - MigrationUtils.HISTORY_MAX_AGE_IN_MILLISECONDS) * 1000;
          const all = await rows(`SELECT url, title, last_visit_date FROM moz_places WHERE hidden = 0 AND last_visit_date > ${since} AND url LIKE 'http%'`);
          const pages = all.flatMap((r: any) => {
            try {
              return [{ url: new URL(r.getResultByName("url")), title: r.getResultByName("title") ?? "", visits: [{ date: new Date(r.getResultByName("last_visit_date") / 1000) }] }];
            } catch {
              return [];
            }
          });
          if (pages.length) await MigrationUtils.insertVisitsWrapper(pages);
        }),
      ];
    }
  })();
}
