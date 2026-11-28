import { expect, test } from "vitest";
import { dataShape } from "../../src/pages/shape.js";

/** No string or number value of the data appears in the output (sizes like « (2-5) » and the fixed note are skipped). */
function expectNoData(out: string, data: unknown) {
  const shape = JSON.stringify(JSON.parse(out).shape).replace(/\([^)]*\)/g, "()");
  (function walk(v: unknown) {
    if (v && typeof v === "object") Object.values(v).forEach(walk);
    else expect(shape).not.toContain(String(v));
  })(data);
}

test("the shape carries keys and kinds, no value, and maps lose their keys", () => {
  const data = {
    meteo: { ville: "Bordeaux", actuel: { temperature: 17 }, heures: [{ heure: "14:00", temperature: 17.5 }] },
    mails: { "Re: facture de mars": { de: "a@b.fr", lu: true }, "Rendez-vous": { de: "c@d.fr", lu: false } },
    actus: { articles: [{ title: "Un long titre secret ici", url: "https://x.y/z", score: 0.9 }, { title: "x", url: "https://a.b", score: 1, summary: "s" }] },
  };
  const s = dataShape(data);
  for (const leak of ["Bordeaux", "17", "14:00", "facture", "Rendez", "a@b.fr", "secret", "x.y", "0.9"]) expect(s).not.toContain(leak);
  const shape = JSON.parse(s).shape;
  expect(shape["meteo.actuel.temperature"]).toBe("nombre entier");
  expect(shape["meteo.heures"]).toBe("liste (1) d'objets { heure: heure, temperature: nombre décimal }");
  expect(shape["mails"]).toBe("table (2-5) <clé> → { de: texte court, lu: booléen }");
  expect(shape["mails.de"]).toBeUndefined();
  expect(shape["actus.articles"]).toContain("summary: texte court, facultatif");
  expect(shape["actus.articles"]).toContain("url: adresse");
});

test("dataShape keeps only keys known from the example", () => {
  const s = dataShape({ spots: { arcachon: { note: 95 }, pilat: { note: 36 } } }, { spots: { exemple: { note: 1 } } });
  expect(s).not.toContain("arcachon");
  expect(s).not.toContain("pilat");
  expect(JSON.parse(s).shape.spots).toBe("table (2-5) <clé> → { note: nombre entier }");
  expectNoData(s, { spots: { arcachon: { note: 95 }, pilat: { note: 36 } } });
});

test("with an example: an undeclared key under a table never shows", () => {
  const data = { spots: { arcachon: { Jean: 1 } } };
  const s = dataShape(data, { spots: { exemple: { note: 1 } } });
  expect(s).not.toContain("Jean");
  expect(JSON.parse(s).shape.spots).toBe("table (1) <clé> → { <clé>: nombre entier }");
});

test("with an example: an undeclared list-item key is hidden, a declared one kept", () => {
  const s = dataShape({ l: { items: [{ titre: "a", Secret: "b" }] } }, { l: { items: [{ titre: "x" }] } });
  expect(JSON.parse(s).shape["l.items"]).toBe("liste (1) d'objets { titre: texte court, <clé>: texte court }");
});

test("with an example: a top-level key it lacks makes the whole result a table", () => {
  const s = dataShape({ Marie: { a: 1 } }, { meteo: { a: 1 } });
  expect(JSON.parse(s).shape).toEqual({ $: "table (1) <clé> → { a: nombre entier }" });
});

test("with an example: 12+ same-shape declared keys read as a map", () => {
  const ex: Record<string, unknown> = {};
  for (let i = 0; i < 12; i++) ex[`k${i}`] = { a: 1 };
  const s = dataShape({ t: { ...ex } }, { t: ex });
  expect(JSON.parse(s).shape.t).toBe("table (6-20) <clé> → { a: nombre entier }");
});
