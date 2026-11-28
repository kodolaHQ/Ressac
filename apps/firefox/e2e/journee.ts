import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Marionette } from "./marionette";
import { inUi, waitUi } from "./ui";

// « Votre journée » helpers: seven source widgets with invented values (matches, fishing, tech news, a dev feed, browser
// versions, weather, a game release), each an example.json and a resume.json, and the built-in tile.

/** The home's fixed clock (RESSAC_TEST_HOME_NOW): Saturday 28 November 2026, 07:40 local. */
export const HOME_NOW = "2026-11-28T07:40:00";

const HOME = (dataDir: string) => path.join(dataDir, "workspace", "home");
export const WIDGET_FOLDER = (dataDir: string, id: string) => path.join(HOME(dataDir), "widgets", id);
/** The browser's own folder for a widget (data.json, state.json): outside the space. */
export const WIDGET_DATA = (dataDir: string, id: string) => path.join(dataDir, "widgets", id);

/** A display that shows the data and the day it receives, to see the detail open on the clicked day. */
const DISPLAY = `<!doctype html><meta charset="utf-8"><pre id="day"></pre><pre id="data"></pre>
<script>
  addEventListener("message", (e) => {
    if (!e.data || e.data.type !== "widget") return;
    document.getElementById("day").textContent = e.data.day ?? "";
    document.getElementById("data").textContent = JSON.stringify(e.data.data);
  });
</script>`;

type Fixture = { name: string; example: unknown; resume: unknown; harvest?: string };

const fishingDays = (today: "Oui" | "Non") => [
  today === "Oui"
    ? { date: "2026-11-28", reponse: "Oui", spot: "Andernos", debut: "2026-11-28T07:00:00", fin: "2026-11-28T09:00:00", creneau: "Coup du matin à Andernos", indice: 71 }
    : { date: "2026-11-28", reponse: "Non", spot: "Andernos", indice: 22 },
  { date: "2026-11-29", reponse: "Oui", spot: "Arcachon", debut: "2026-11-29T08:00:00", fin: "2026-11-29T10:00:00", creneau: "Coup du matin à Arcachon", indice: 76 },
  { date: "2026-11-30", reponse: "Non", spot: "Arcachon", indice: 32 },
  { date: "2026-12-01", reponse: "Non", spot: "Arcachon", indice: 28 },
  { date: "2026-12-02", reponse: "Oui", spot: "Andernos", debut: "2026-12-02T09:00:00", fin: "2026-12-02T11:00:00", creneau: "Marée du matin à Andernos", indice: 80 },
  { date: "2026-12-03", reponse: "Non", spot: "Arcachon", indice: 40 },
  { date: "2026-12-04", reponse: "Non", spot: "Arcachon", indice: 35 },
];

/** The fishing widget's harvest result: today turns to « Non ». */
export const FISHING_NO = { jours: fishingDays("Non") };

export const FIXTURES: Record<string, Fixture> = {
  matchs: {
    name: "Matchs",
    example: {
      matchs: [
        { debut: "2026-11-28T21:10:00", affiche: "France – Japon", chaine: "TF1" },
        { debut: "2026-11-29T16:10:00", affiche: "France – Afrique du Sud", chaine: "France 2" },
        { debut: "2026-12-05T21:00:00", affiche: "Toulouse – Leinster", chaine: "beIN Sports" },
        { debut: "2026-12-06T16:00:00", affiche: "Bordeaux – Exeter", chaine: "beIN Sports" },
      ],
    },
    resume: {
      verdict: { elements: "matchs", date: "debut", phrase: "{affiche} à {heure}.", trous: { affiche: "affiche", heure: "debut" }, ton: "neutre" },
      moments: { elements: "matchs", debut: "debut", titre: "affiche", sous_titre: "chaine" },
    },
  },
  peche: {
    name: "Pêche",
    example: { jours: fishingDays("Oui") },
    resume: {
      verdict: {
        elements: "jours",
        date: "date",
        phrase: "Ça mord à {spot}, entre {debut} et {fin}.",
        trous: { spot: "spot", debut: "debut", fin: "fin" },
        si: { champ: "reponse", egal: "Oui" },
        sinon: "Ça ne mord pas à {spot}, restez au chaud.",
        ton: { champ: "reponse", table: { Oui: "bon", Non: "mauvais" } },
      },
      chiffres: [{ elements: "jours", date: "date", valeur: "indice", unite: "/100", libelle: "pêche" }],
      moments: { elements: "jours", debut: "debut", fin: "fin", titre: "creneau", ton: { champ: "reponse", table: { Oui: "bon", Non: "mauvais" } } },
    },
    harvest: `export default async () => (${JSON.stringify(FISHING_NO)});`,
  },
  "actus-tech": {
    name: "Actus tech",
    example: {
      articles: [
        { title: "Un navigateur qui range ses onglets tout seul", source: "Le Journal du Code", url: "https://code.exemple.invalid/onglets" },
        { title: "Les modèles locaux tiennent sur un portable", source: "Octets", url: "https://octets.exemple.invalid/modeles-locaux" },
        { title: "Le web sans cookies tiers, un an après", source: "Le Journal du Code", url: "https://code.exemple.invalid/cookies" },
        { title: "Quatrième article, jamais montré", source: "Octets", url: "https://octets.exemple.invalid/quatre" },
      ],
    },
    resume: { a_lire: { elements: "articles", titre: "title", source: "source", lien: "url", max: 3 } },
  },
  "daily-dev": {
    name: "daily.dev",
    example: {
      posts: [
        { titre: "Svelte 6 : ce qui change pour les runes", lien: "https://www.devfeed.exemple.invalid/svelte-6" },
        { titre: "Écrire des tests e2e qui tiennent sous la charge", lien: "https://www.devfeed.exemple.invalid/e2e-charge" },
      ],
    },
    resume: { a_lire: { elements: "posts", titre: "titre", lien: "lien", max: 2 } },
  },
  firefox: {
    name: "Versions de Firefox",
    example: {
      stable: "161.0.1",
      versions: [
        { version: "161.0.2", date: "2026-12-01", notes: "https://www.navigateur.exemple.invalid/161.0.2/notes" },
        { version: "162", date: "2026-12-08", notes: "https://www.navigateur.exemple.invalid/162/notes" },
      ],
    },
    resume: {
      verdict: { elements: "versions", date: "date", phrase: "Firefox {version} sort aujourd'hui.", trous: { version: "version" }, ton: "neutre" },
      plus_tard: { elements: "versions", date: "date", texte: "Sortie de Firefox {version}", lien: "notes" },
    },
  },
  meteo: {
    name: "Météo",
    example: {
      actuel: { temperature: 6 },
      jours: [
        { date: "2026-11-28", min: 4, max: 11 },
        { date: "2026-11-29", min: 5, max: 12 },
        { date: "2026-11-30", min: 7, max: 13 },
        { date: "2026-12-01", min: 6, max: 10 },
        { date: "2026-12-02", min: 3, max: 9 },
      ],
      heures: [
        { heure: "2026-11-28T06:00:00", temperature: 4 },
        { heure: "2026-11-28T09:00:00", temperature: 6 },
        { heure: "2026-11-28T12:00:00", temperature: 10 },
        { heure: "2026-11-28T15:00:00", temperature: 11 },
        { heure: "2026-11-28T18:00:00", temperature: 8 },
        { heure: "2026-11-28T21:00:00", temperature: 6 },
        { heure: "2026-11-28T23:59:00", temperature: 5 },
        { heure: "2026-11-29T06:00:00", temperature: 5 },
        { heure: "2026-11-29T12:00:00", temperature: 11 },
        { heure: "2026-11-29T15:00:00", temperature: 12 },
        { heure: "2026-11-29T21:00:00", temperature: 8 },
      ],
    },
    resume: {
      chiffres: [
        { valeur: "actuel.temperature", unite: "°C", libelle: "maintenant" },
        { elements: "jours", date: "date", valeur: "max", unite: "°", libelle: "max" },
        { elements: "jours", date: "date", valeur: "min", unite: "°", libelle: "min" },
      ],
      courbe: { points: "heures", quand: "heure", valeur: "temperature", unite: "°" },
    },
  },
  jeux: {
    name: "Sorties de jeux",
    example: { sorties: [{ jeu: "GTA VI", date: "2026-12-17", plateformes: "PS5, Xbox Series" }] },
    resume: { plus_tard: { elements: "sorties", date: "date", texte: "Sortie de {jeu}" } },
  },
};

/** The seven fixtures in home order. */
export const SEVEN = ["peche", "matchs", "meteo", "firefox", "jeux", "actus-tech", "daily-dev"];

const SIZES = { min: { w: 2, h: 1 }, max: { w: 6, h: 4 }, default: { w: 3, h: 2 } };

/** Writes a fixture widget in the space: widget.json, display.html, example.json, resume.json (and harvest.mjs). */
export async function writeFixture(dataDir: string, id: string, o: Fixture = FIXTURES[id]!): Promise<void> {
  const folder = WIDGET_FOLDER(dataDir, id);
  await mkdir(folder, { recursive: true });
  const declaration = { name: o.name, description: "", sizes: SIZES, sources: { account: [], public: [], web: false }, ...(o.harvest ? { harvest: { minutes: 10080 } } : {}) };
  await writeFile(path.join(folder, "widget.json"), JSON.stringify(declaration));
  await writeFile(path.join(folder, "display.html"), DISPLAY);
  await writeFile(path.join(folder, "example.json"), JSON.stringify(o.example));
  await writeFile(path.join(folder, "resume.json"), typeof o.resume === "string" ? o.resume : JSON.stringify(o.resume));
  if (o.harvest) {
    await writeFile(path.join(folder, "harvest.mjs"), o.harvest);
    // Just harvested: the scheduler leaves it alone for a week; only « Mettre à jour maintenant » runs it.
    const now = new Date().toISOString();
    await mkdir(WIDGET_DATA(dataDir, id), { recursive: true });
    await writeFile(path.join(WIDGET_DATA(dataDir, id), "state.json"), JSON.stringify({ status: "ok", lastUpdate: now, lastAttempt: now }));
  }
}

/** The built-in tile, as « Ajouter Votre journée » writes it. */
export async function writeTile(dataDir: string): Promise<void> {
  const folder = WIDGET_FOLDER(dataDir, "journee");
  await mkdir(folder, { recursive: true });
  await writeFile(
    path.join(folder, "widget.json"),
    JSON.stringify({ name: "Votre journée", builtin: "journee", sizes: { min: { w: 4, h: 4 }, max: { w: 12, h: 10 }, default: { w: 8, h: 9 } }, sources: { account: [], public: [], web: false } }),
  );
}

/** The tile across the home (w in ‰ of its width), the sources in rows of four below it, in `ids` order. */
export async function writeLayout(dataDir: string, ids: string[], tile: { w: number; h: number } = { w: 1000, h: 630 }): Promise<void> {
  const widgets = [{ id: "journee", x: 0, y: 0, ...tile }, ...ids.map((id, i) => ({ id, x: (i % 4) * 250, y: tile.h + 20 + Math.floor(i / 4) * 200, w: 250, h: 180 }))];
  await writeFile(path.join(HOME(dataDir), "layout.json"), JSON.stringify({ version: 3, widgets }));
}

/**
 * Back to the seeded home: the fixtures' data on their example, the tile on today and unpinned, the layout written again
 * (its write is what makes the home read everything again: data.json and state.json are outside the watched space).
 */
export async function resetHome(dataDir: string, ids: string[]): Promise<void> {
  await rm(path.join(WIDGET_DATA(dataDir, "journee"), "state.json"), { force: true });
  await rm(path.join(WIDGET_DATA(dataDir, "peche"), "data.json"), { force: true });
  await writeLayout(dataDir, ids);
}

/** The tile's text once it shows what `ok` wants (its views fade: only the layer that stays is read). */
export function tileText(m: Marionette, ok: string, ms = 15_000): Promise<string> {
  return waitUi<string>(m, `const t = doc.querySelector('[data-testid="journee"]')?.textContent ?? ""; return t.includes(arguments[0]) ? t : "";`, [ok], ms);
}

/**
 * The widget's `onHome` in its state.json, as « Afficher sur l'accueil » / « Masquer de l'accueil » write it (`undefined`:
 * the default, hidden under the tile). Written before a layout write, which is what makes the home read it.
 */
export async function setOnHome(dataDir: string, id: string, on: boolean | undefined): Promise<void> {
  const file = path.join(WIDGET_DATA(dataDir, id), "state.json");
  const state = await readFile(file, "utf8").then((t) => JSON.parse(t), () => ({ status: "ok", lastUpdate: null, lastAttempt: null }));
  await mkdir(WIDGET_DATA(dataDir, id), { recursive: true });
  await writeFile(file, JSON.stringify({ ...state, onHome: on }));
}

/** The text of the elements matching `selector` inside the tile. */
export function texts(m: Marionette, selector: string): Promise<string[]> {
  return inUi<string[]>(m, `return [...doc.querySelectorAll('[data-testid="journee"] ' + arguments[0])].map((e) => e.textContent.trim());`, [selector]);
}
