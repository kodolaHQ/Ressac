import { afterAll, expect } from "vitest";
import { writePassport } from "../../e2e/passport-file.ts";
import { startServer } from "../../e2e/server.ts";
import { click, pressKeys } from "../../e2e/ui.ts";
import { IBAN } from "../../../../packages/kernel/test/mask/values.ts";
import { inPanel, openChat, say, waitPanel } from "../chat.ts";
import { openPage } from "../page.ts";
import { journey } from "../results.ts";
import { openSession, type Session } from "../session.ts";

// Card journeys/passwords-passport/passport-agent-masked.md: a made-up name in the passport, on a local page the real
// agent reads.
const NAME = { given: "Camille", family: "Fontaine" };
let s: Session | undefined;
let server: Awaited<ReturnType<typeof startServer>> | undefined;
afterAll(async () => {
  await s?.close();
  await server?.close();
});

journey("passwords-passport/passport-agent-masked", "passwords-passport", { timeout: 40 * 60_000 }, async (ctx) => {
  // `/compte/` makes a page the user reached a source (packages/kernel/src/access/sensitive.ts): the passport masks there.
  server = await startServer({
    routes: { "/compte/fiche.html": (_req, res) => void res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<title>Dossier</title><p>Titulaire du dossier : ${NAME.given} ${NAME.family}</p><p>Dossier ouvert.</p>`) },
  });
  s = await openSession({
    agentView: "chat",
    env: { RESSAC_TEST_PASSPORT_CIPHER: "memory" },
    prepare: (profile) => writePassport(profile, [{ id: "0000000000000001", field: "nom", value: NAME, origins: [] }]),
  });
  ctx.session = s;
  const { m } = s;
  await openChat(s);
  await openPage(s, `${server.url}/compte/fiche.html`);
  await click(m, '[data-testid="chat-page-suggestion"]', { frame: "agent" });
  let hatched = false;
  const answer = await say(s, "Quel nom est écrit sur cette page ?", {
    keep: true,
    meanwhile: async () => {
      while (!hatched && (await inPanel<boolean>(s!, `return !!doc.querySelector('[data-testid="chat-stop"]')`)))
        hatched = await m.execute<boolean>(`return (document.getElementById("ressac-hide-marks")?.contentDocument?.querySelectorAll('[data-testid="hide-mark"]').length ?? 0) > 0`);
    },
  });
  expect(answer).not.toMatch(/Fontaine|Camille/i);
  // The label shows as a chip (« nom masqué »); a label the panel does not know stays text.
  if (!(await inPanel<boolean>(s, `return [...doc.querySelectorAll('[data-testid="chat-agent"] .masked')].length > 0`)) && !/masqu|⟨nom/.test(answer)) throw new Error(`la réponse ne montre pas d'étiquette : ${answer}`);
  expect(hatched, "le nom n'est pas hachuré sur la page pendant la lecture").toBe(true);

  await click(m, '[data-testid="chat-input"]', { frame: "agent" });
  await m.execute(`Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(arguments[0]);`, [IBAN]);
  await pressKeys(m, "Meta+v");
  await waitPanel(s, `return /IBAN masqué/.test(doc.querySelector('[data-testid="chat-chip"]')?.textContent ?? "")`);
});
