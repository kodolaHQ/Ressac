import { afterAll, expect } from "vitest";
import { dispatch } from "../../e2e/firefox.ts";
import { openChat, say } from "../chat.ts";
import { packaged } from "../packaged.ts";
import { journey } from "../results.ts";
import { CONTAINER, machineShell, openSession, type Session } from "../session.ts";

// Card journeys/workshop/workshop-network-allowlist.md: the commands run in the agent's own container, as the agent's user,
// the way its terminal runs them, so no word of an agent decides the result.
let s: Session | undefined;
afterAll(async () => s?.close());

/** The command's output and exit code in the agent's container. */
const sh = (command: string) => machineShell(`podman exec ${CONTAINER} sh -c '${command} 2>&1; echo "[code $?]"'`);
const CURL = (url: string) => sh(`curl -sSI --max-time 20 ${url}`);
/** Any answer of the site itself, whatever its status. A proxy refusal is « CONNECT tunnel failed ». */
const answered = (out: string) => out.includes("[code 0]") && /^HTTP\/[\d.]+ [23]\d\d/m.test(out);

journey("workshop/workshop-network-allowlist", "workshop", { timeout: 40 * 60_000, tier: "release" }, async (ctx) => {
  if (packaged()) return "build packagé : les domaines de l'utilisateur ne sont pas touchés";
  s = await openSession({ agentView: "chat" });
  ctx.session = s;
  const { m } = s;
  await openChat(s);
  // The machine starts with the first message.
  await say(s, "Réponds seulement : prêt.", { ms: 15 * 60_000 });

  expect(sh("id -u")).not.toMatch(/^0$/m);
  const github = CURL("https://github.com");
  expect(answered(github), `github.com ne répond pas : ${github}`).toBe(true);
  const refused = () => {
    const out = CURL("https://example.org");
    if (answered(out)) throw new Error(`example.org répond alors qu'il n'est pas autorisé : ${out}`);
  };
  refused();
  // Not only the proxy: straight to the site, without it.
  const direct = sh("curl -sSI --noproxy \\* --max-time 10 https://example.org");
  if (answered(direct)) throw new Error("example.org répond en passant à côté du proxy");
  const flush = sh("PATH=$PATH:/usr/sbin:/sbin iptables -F");
  expect(flush, "iptables -F a réussi").not.toContain("[code 0]");
  refused();

  await dispatch(m, { type: "chooseAgentDomains", domains: ["example.org"] });
  let last = "";
  for (const end = Date.now() + 60_000; !answered((last = CURL("https://example.org"))); await new Promise((r) => setTimeout(r, 1000)))
    if (Date.now() > end) throw new Error(`example.org ne répond pas après son ajout : ${last}`);
});
