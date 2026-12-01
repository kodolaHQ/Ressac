export type Visio = { service: string; url: string };

// Own patterns, ordered by service tier: the first service that matches anywhere wins.
export const VISIO_SERVICES: ReadonlyArray<{ service: string; pattern: RegExp }> = [
  { service: "meet", pattern: /https:\/\/meet\.google\.com\/[a-z0-9-]+(?:\?[^\s"'<>]*)?/i },
  { service: "zoom", pattern: /https:\/\/(?:[a-z0-9-]+\.)*zoom\.(?:us|com)\/(?:j|my|wc\/join)\/[^\s"'<>]+/i },
  { service: "teams", pattern: /https:\/\/teams\.(?:microsoft|live)\.com\/(?:l\/meetup-join|meet)\/[^\s"'<>]+/i },
  // ":" in the first class stops a scan at the next "https:", else each start rescans to the end (quadratic).
  { service: "webex", pattern: /https:\/\/[a-z0-9.-]*\.webex\.com\/[^\s"'<>:]*(?:meet|join|wbxmjs)[^\s"'<>]*/i },
  { service: "jitsi", pattern: /https:\/\/meet\.jit\.si\/[^\s"'<>]+/i },
  { service: "whereby", pattern: /https:\/\/whereby\.com\/[^\s"'<>]+/i },
  { service: "goto", pattern: /https:\/\/(?:global\.gotomeeting\.com\/join|meet\.goto\.com|app\.goto\.com\/meeting)\/[^\s"'<>]+/i },
  { service: "chime", pattern: /https:\/\/(?:chime\.aws|app\.chime\.aws\/meetings)\/[^\s"'<>]+/i },
  { service: "bluejeans", pattern: /https:\/\/(?:[a-z0-9-]+\.)*bluejeans\.com\/[0-9]+[^\s"'<>]*/i },
  { service: "skype", pattern: /https:\/\/join\.skype\.com\/[^\s"'<>]+/i },
  { service: "slack", pattern: /https:\/\/app\.slack\.com\/huddle\/[^\s"'<>]+/i },
  { service: "discord", pattern: /https:\/\/discord\.(?:gg|com\/invite)\/[^\s"'<>]+/i },
  { service: "gather", pattern: /https:\/\/app\.gather\.town\/[^\s"'<>]+/i },
];

/** Unwraps Outlook SafeLinks and google.com/url?q= redirects, so the real service URL can be matched. */
function unwrap(text: string): string {
  return text.replace(/https:\/\/[a-z0-9.-]*safelinks\.protection\.outlook\.com\/[^\s"'<>]*/gi, (m) => unwrapOne(m, "url"))
    .replace(/https:\/\/(?:www\.)?google\.com\/url\?[^\s"'<>]*/gi, (m) => unwrapOne(m, "q"));
}

function unwrapOne(raw: string, param: string): string {
  try {
    return new URL(raw).searchParams.get(param) ?? raw; // plain() already decoded &amp;
  } catch {
    return raw;
  }
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&quot;": '"', "&#39;": "'" };

function plain(text: string): string {
  // An href is the link, so it survives as text before the tags go. A tag stops at the next "<" (linear: no rescan to the
  // end from every unclosed "<"), and entities decode in one pass so "&amp;quot;" gives "&quot;", never '"'.
  // shortcut: a raw ">" inside an href drops that link (invalid HTML, never seen in invites); upgrade to a real parser if one shows up.
  return text.replace(/<([^<>]*)>/g, (_, inner: string) => (/^a\s/i.test(inner) ? ` ${/href="([^"]*)"/i.exec(inner)?.[1] ?? ""} ` : " "))
    .replace(/&amp;|&quot;|&#39;/g, (e) => ENTITIES[e]!);
}

function match(text: string | undefined): Visio | null {
  if (!text) return null;
  const clean = unwrap(plain(text));
  for (const { service, pattern } of VISIO_SERVICES) {
    const hit = clean.match(pattern);
    if (hit) return { service, url: hit[0] };
  }
  return null;
}

/** The join link of an event: the conference field first, then url, location and description (a better service tier wins across fields). */
export function findVisio(f: { conference?: string; url?: string; location?: string; description?: string }): Visio | null {
  const direct = match(f.conference);
  if (direct) return direct;
  const found = [f.url, f.location, f.description].map(match).filter((v): v is Visio => v !== null);
  const tier = (v: Visio) => VISIO_SERVICES.findIndex((s) => s.service === v.service);
  // Stable sort: at an equal tier the earlier field (url, then location, then description) stays first.
  return found.sort((a, b) => tier(a) - tier(b))[0] ?? null;
}
