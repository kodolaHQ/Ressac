import { expect, test } from "vitest";
import { dataShape } from "../../src/pages/shape.js";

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
  expect(JSON.stringify(JSON.parse(s).shape).replace("2-5", "")).not.toMatch(/\d/);
});
