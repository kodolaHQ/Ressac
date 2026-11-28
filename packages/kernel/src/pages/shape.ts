// The shape of collected data with none of its content, for a remote writer. Keys, types, coarse list sizes,
// text length buckets; no string, number, date or address value. Keys that look derived from content (an object
// used as a map) are replaced by « <clé> ». With `known` (the widget's example), only keys the example declares are
// shown as is. Pure.

type Dict = Record<string, unknown>;
const isObject = (v: unknown): v is Dict => v !== null && typeof v === "object" && !Array.isArray(v);

/** The widget's example at the current path, wrapped so « no example given » (undefined) differs from « no value here ». */
type Known = { v: unknown } | undefined;
const under = (k: Known, key: string): Known => k && { v: isObject(k.v) && Object.hasOwn(k.v, key) ? k.v[key] : undefined };
const declares = (k: Known, key: string) => !k || (isObject(k.v) && Object.hasOwn(k.v, key));
/** The example's value for a table's entries: its first own value (the example has one sample entry). */
const entry = (k: Known): Known => k && { v: isObject(k.v) ? Object.values(k.v)[0] : undefined };
const first = (k: Known): Known => k && { v: Array.isArray(k.v) ? k.v[0] : undefined };

const SAMPLE = 50;
// A product key: an identifier, short. A subject line, an email, a date or a URL as key fails this.
const PRODUCT_KEY = /^[\p{L}_][\p{L}\p{N}_]{0,39}$/u;
const MAP_KEYS = 12;
const TEXTS = ["texte court", "texte", "texte long"];

const size = (n: number) => (n === 0 ? "0" : n === 1 ? "1" : n <= 5 ? "2-5" : n <= 20 ? "6-20" : n <= 100 ? "21-100" : "100+");

function text(s: string): string {
  if (/^https?:\/\//i.test(s)) return "adresse";
  if (/^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(s)) return "date";
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(s)) return "heure";
  return s.length <= 20 ? "texte court" : s.length <= 120 ? "texte" : "texte long";
}

function leaf(v: unknown): string {
  if (v === null || v === undefined) return "vide";
  if (typeof v === "string") return text(v);
  if (typeof v === "number") return Number.isInteger(v) ? "nombre entier" : "nombre décimal";
  if (typeof v === "boolean") return "booléen";
  return "?";
}

/** An object whose keys come from the content: a non-identifier key, or many keys holding the same shape. */
function isMap(o: Dict, known?: Known): boolean {
  const keys = Object.keys(o);
  if (keys.some((k) => !PRODUCT_KEY.test(k))) return true;
  // With an example, a key it does not declare comes from the content.
  if (keys.some((k) => !declares(known, k))) return true;
  if (keys.length < MAP_KEYS) return false;
  // shortcut: a 12+ key product object whose values all share one shape reads as a map, refine if a widget hits it
  return new Set(keys.map((k) => describe(o[k], under(known, k)))).size === 1;
}

/** Merge the kinds seen for one field: « nombre entier | vide » reads « nombre entier, facultatif ». */
function merge(kinds: string[], seenIn: number, total: number): string {
  let k = [...new Set(kinds.filter((x) => x !== "vide"))];
  // Text buckets merge to the longest seen.
  const texts = TEXTS.filter((t) => k.includes(t));
  if (texts.length > 1) k = [...k.filter((x) => !TEXTS.includes(x)), texts.at(-1)!];
  const base = k.length === 0 ? "vide" : k.length === 1 ? k[0]! : k.includes("nombre entier") && k.includes("nombre décimal") && k.length === 2 ? "nombre décimal" : k.join(" | ");
  return seenIn < total || kinds.includes("vide") ? `${base}, facultatif` : base;
}

function fieldsOf(items: Dict[], known?: Known): string {
  const seen = new Map<string, { kinds: string[]; n: number }>();
  for (const e of items) for (const k of Object.keys(e)) {
    const s = seen.get(k) ?? { kinds: [], n: 0 };
    s.kinds.push(describe(e[k], under(known, k)));
    s.n++;
    seen.set(k, s);
  }
  return [...seen].map(([k, s]) => `${PRODUCT_KEY.test(k) && declares(known, k) ? k : "<clé>"}: ${merge(s.kinds, s.n, items.length)}`).join(", ");
}

/** The shape of a value in one line. */
export function describe(v: unknown, known?: Known): string {
  if (Array.isArray(v)) {
    const sample = v.slice(0, SAMPLE);
    if (v.length === 0) return "liste (0)";
    if (sample.every(isObject)) return `liste (${size(v.length)}) d'objets { ${fieldsOf(sample, first(known))} }`;
    return `liste (${size(v.length)}) de ${merge(sample.map((x) => describe(x, first(known))), sample.length, sample.length)}`;
  }
  if (isObject(v)) {
    if (isMap(v, known)) {
      const values = Object.values(v).slice(0, SAMPLE);
      return `table (${size(Object.keys(v).length)}) <clé> → ${values.every(isObject) ? `{ ${fieldsOf(values as Dict[], entry(known))} }` : merge(values.map((x) => describe(x, entry(known))), values.length, values.length)}`;
    }
    return `objet { ${fieldsOf([v], known)} }`;
  }
  return leaf(v);
}

/** Each top-level path (objects walked 3 levels down) with its shape: what a reference can address. */
export function dataShape(results: unknown, known?: unknown): string {
  const shape: Dict = Object.create(null);
  const walk = (v: unknown, k: Known, prefix: string, level: number) => {
    if (!isObject(v) || (prefix !== "" && isMap(v, k))) return;
    for (const key of Object.keys(v)) {
      const path = prefix + key;
      shape[path] = describe(v[key], under(k, key));
      if (level < 3) walk(v[key], under(k, key), path + ".", level + 1);
    }
  };
  const top: Known = known === undefined ? undefined : { v: known };
  if (isObject(results) && !isMap(results, top)) walk(results, top, "", 1);
  else shape["$"] = describe(results, top);
  return JSON.stringify({ shape, note: "Forme seulement : aucune valeur n'est montrée. Une taille « 2-5 » veut dire entre 2 et 5 éléments." });
}
