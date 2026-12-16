import { expect, test } from "vitest";
import { renderMarkdown, plainTitle, renderPlain } from "../../ui/components/chat/markdown";
import { shiftRanges } from "../../ui/components/chat/draft";

test("HTML is escaped, never rendered", () => {
  const html = renderMarkdown('<script>alert("x")</script> & <img src=x onerror=1>');
  expect(html).not.toContain("<script");
  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("&amp;");
});

test("bold, emphasis and inline code", () => {
  expect(renderMarkdown("**a**")).toBe("<p><strong>a</strong></p>");
  expect(renderMarkdown("un *mot* ici")).toBe("<p>un <em>mot</em> ici</p>");
  // Bold around code or a link, and code holding `**`.
  expect(renderMarkdown("- **`index.html`** : l'heure")).toContain("<strong><code>index.html</code></strong> : l&#39;heure");
  expect(renderMarkdown("**voir [x](https://a.fr)**")).toMatch(/^<p><strong>voir <a [^>]+>x<\/a> <span[^>]*>\(a\.fr\)<\/span><\/strong><\/p>$/);
  expect(renderMarkdown("`a ** b` et `c ** d`")).toBe("<p><code>a ** b</code> et <code>c ** d</code></p>");
  expect(renderMarkdown("[**x**](https://a.fr)")).toContain("<strong>x</strong></a>");
  expect(renderMarkdown("[src/**](https://a.fr/1) et [test/**](https://a.fr/2)").match(/<a /g)).toHaveLength(2);
  expect(renderMarkdown("2 ** `n` vaut 8 et 3 ** `n`")).not.toContain("<strong>");
  expect(renderMarkdown("**<b>` <i>`**")).not.toMatch(/<[bi]>/);
  expect(renderMarkdown("`**x** <b>`")).toBe("<p><code>**x** &lt;b&gt;</code></p>");
});

// Each link used to double the time of the bold's regular expression: 26 froze the chat for 13 s, 40 for days.
test("many links after an unclosed bold render at once", { timeout: 5_000 }, () => {
  const links = Array.from({ length: 24 }, (_, i) => `[a${i}](https://a.fr/${i})`).join(", ");
  const start = process.cpuUsage().user;
  expect(renderMarkdown(`**Sources : ${links}`).match(/<a /g)).toHaveLength(24);
  // CPU time, far under the old cost (over 2 s, doubling with each link).
  expect((process.cpuUsage().user - start) / 1000).toBeLessThan(500);
  expect(renderMarkdown(`**Sources : ${links}**`)).toMatch(/^<p><strong>Sources : <a .*<\/strong><\/p>$/);
});

test("fenced code is kept verbatim and escaped", () => {
  const html = renderMarkdown("avant\n\n```js\nconst a = **b** < 2;\n\n  [x](https://a.fr)\n```\napres");
  expect(html).toContain("<code>const a = **b** &lt; 2;\n\n  [x](https://a.fr)</code>");
  expect(html).not.toContain("<strong>");
  expect(html).not.toContain("<a ");
  expect(html).toContain("<p>avant</p>");
  expect(html).toContain("<p>apres</p>");
});

test("only http(s) links become links", () => {
  expect(renderMarkdown("[m](mailto:a@b.fr)")).not.toContain("<a");
  expect(renderMarkdown("[l](http://localhost:3000)")).toBe('<p><a href="http://localhost:3000" title="http://localhost:3000" rel="noopener">l</a> <span class="link-host">(localhost:3000)</span></p>');
  expect(renderMarkdown("[x](javascript:alert(1))")).not.toContain("<a");
  expect(renderMarkdown("[x](javascript:alert(1))")).toContain("[x](javascript:alert(1))");
  expect(renderMarkdown("[x](https://a.fr)")).toBe('<p><a href="https://a.fr" title="https://a.fr" rel="noopener">x</a> <span class="link-host">(a.fr)</span></p>');
  expect(renderMarkdown('[x](https://a.fr/"onmouseover=1)')).not.toMatch(/href="[^"]*"onmouseover/);
});

test("a link whose text is not its address shows the real host next to it; the address as text shows nothing more", () => {
  const html = renderMarkdown("Connectez-vous ici : [https://www.boursorama.com](https://boursorama-secure.example/login)");
  expect(html).toContain('title="https://boursorama-secure.example/login"');
  expect(html).toContain('</a> <span class="link-host">(boursorama-secure.example)</span>');
  expect(renderMarkdown("[https://a.fr/x](https://a.fr/x)")).toBe('<p><a href="https://a.fr/x" title="https://a.fr/x" rel="noopener">https://a.fr/x</a></p>');
});

test("the host shows also when the address carries a login or its text spells another host (punycode look-alike)", () => {
  expect(renderMarkdown("[https://www.banque.fr@evil.example/](https://www.banque.fr@evil.example/)")).toContain('<span class="link-host">(evil.example)</span>');
  // Written with a Cyrillic « а »: the URL parser turns the host into punycode, the text keeps the look-alike.
  expect(renderMarkdown("[https://bаnque.fr/](https://bаnque.fr/)")).toContain('<span class="link-host">(xn--bnque-4ve.fr)</span>');
  expect(renderMarkdown("[https://a.fr/x](https://a.fr/x)")).not.toContain("link-host");
});

test("lists and paragraphs", () => {
  expect(renderMarkdown("- un\n- deux\n\n1. a\n2. b")).toBe("<ul><li>un</li><li>deux</li></ul><ol><li>a</li><li>b</li></ol>");
  expect(renderMarkdown("ligne 1\nligne 2\n\nautre")).toBe("<p>ligne 1<br>ligne 2</p><p>autre</p>");
});

test("labels become chips, outside code only", () => {
  const chip = (label: string, type: string) => `<chip ${type}>`;
  expect(renderMarkdown("nom ⟨nom-abcdefgh⟩ ici", chip)).toContain("nom <chip nom> ici");
  expect(renderMarkdown("`⟨nom-abcdefgh⟩`", chip)).not.toContain("<chip");
  expect(renderPlain("<b>⟨iban-abcdefgh⟩</b>", chip)).toBe("&lt;b&gt;<chip iban>&lt;/b&gt;");
});

test("pasted ranges follow the edits around them", () => {
  // Typed before the paste: it moves right.
  expect(shiftRanges([[2, 5]], "abXYZ", "1abXYZ")).toEqual([[3, 6]]);
  // Typed after it: unchanged.
  expect(shiftRanges([[2, 5]], "abXYZ", "abXYZ!")).toEqual([[2, 5]]);
  // An edit inside it keeps the whole run pasted (the safe side).
  expect(shiftRanges([[2, 5]], "abXYZ", "abX1YZ")).toEqual([[2, 6]]);
  // Deleted entirely: gone.
  expect(shiftRanges([[2, 5]], "abXYZ", "ab")).toEqual([]);
});

test("a title shows its labels as their kind's words, never a token, and drops one the title cut", () => {
  const name = (type: string) => `${type} masqué`;
  expect(plainTitle("Mon adresse est ⟨email-wr4urdzq⟩@exemple", name)).toBe("Mon adresse est email masqué@exemple");
  expect(plainTitle("Répète exactement ce numéro : ⟨tel-ni212", name)).toBe("Répète exactement ce numéro :");
  expect(plainTitle("Appelle ⟨", name)).toBe("Appelle");
  expect(plainTitle("Bonjour", name)).toBe("Bonjour");
});
