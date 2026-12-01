// Summaries and masking for the agent's dev tools: pure functions.

export const LENGTH_MAX = 2000;

const MASK = "«masqué»";
const SECRET_HEADER = /cookie|auth|token|key|secret|session|csrf|xsrf|signature/i;
// The short names as words only (zipcode, statement, passenger are not secrets); the long ones anywhere in the name.
// Matched on the name with camelCase split by `_` (smsCode → sms_Code), so zipCode is masked too: a small price.
const SECRET_PARAM = /token|key|secret|password|auth|session|sig|(^|[^a-z])(code|passcode|ticket|pwd|pass|otp|jwt|csrf|xsrf|nonce|state)([^a-z]|$)/i;

/** Cuts a string that is too long and reports the cut. */
export function truncate(s: string, max = LENGTH_MAX): string {
  return s.length <= max ? s : `${s.slice(0, max)}… [tronqué]`;
}

/** Masks the headers that carry login data or keys, by name pattern (x-api-key, x-csrf-token, x-amz-security-token…). */
export function maskHeaders(h: Record<string, string>): Record<string, string> {
  const r: Record<string, string> = {};
  for (const [name, value] of Object.entries(h)) {
    r[name] = SECRET_HEADER.test(name) ? MASK : value;
  }
  return r;
}

/** Masks, in a `name=value&…` sequence, the values whose name is sensitive. */
function hidePairs(text: string): string {
  return text.replace(/(^|[?&])([^=&?]*)=([^&]*)/g, (all, sep: string, name: string) => {
    let parsed = name;
    try {
      parsed = decodeURIComponent(name);
    } catch {
      // badly encoded name: compared as it is
    }
    return SECRET_PARAM.test(parsed.replace(/([a-z])([A-Z])/g, "$1_$2")) ? `${sep}${name}=${MASK}` : all;
  });
}

/** Masks the value of the sensitive params (query and fragment), without reformatting the rest of the URL. */
export function maskUrl(url: string): string {
  try {
    new URL(url);
  } catch {
    return url;
  }
  const iFragment = url.indexOf("#");
  const before = iFragment < 0 ? url : url.slice(0, iFragment);
  const fragment = iFragment < 0 ? "" : url.slice(iFragment + 1);
  const iRequest = before.indexOf("?");
  const base = iRequest < 0 ? before : before.slice(0, iRequest);
  const request = iRequest < 0 ? "" : hidePairs(before.slice(iRequest));
  return base + request + (iFragment < 0 ? "" : `#${hidePairs(fragment)}`);
}

/** The http(s) URLs of a free text (console message, stack), masked as by `masquerUrl`. */
export function hideUrlsInText(text: string): string {
  return text.replace(/https?:\/\/[^\s"'`<>()[\]{}]+/gi, (url) => maskUrl(url));
}

export interface CpuProfile {
  nodes: {
    id: number;
    callFrame: { functionName: string; url: string; lineNumber: number };
    children?: number[];
  }[];
  samples: number[];
  timeDeltas: number[];
  startTime: number;
  endTime: number;
}

const rounded = (x: number): string => String(Math.round(x * 10) / 10);

/** The n functions that occupy the processor the most, then the page's metrics. */
export function summarizeProfile(p: CpuProfile, metrics: Record<string, number>, n = 15): string {
  const byNode = new Map<number, number>();
  // timeDeltas[i] is the gap before sample i: sample i occupies the interval that follows it.
  let timestamp = p.startTime;
  p.samples.forEach((id, i) => {
    timestamp += p.timeDeltas[i] ?? 0;
    const next = i + 1 < p.samples.length ? timestamp + (p.timeDeltas[i + 1] ?? 0) : p.endTime;
    byNode.set(id, (byNode.get(id) ?? 0) + Math.max(0, next - timestamp));
  });
  const total = [...byNode.values()].reduce((a, b) => a + b, 0);
  const lines = p.nodes
    .map((node) => ({ node: node, us: byNode.get(node.id) ?? 0 }))
    .filter((e) => e.us > 0)
    .sort((a, b) => b.us - a.us)
    .slice(0, n)
    .map(({ node, us }) => {
      const { functionName, url, lineNumber } = node.callFrame;
      const where = url ? ` (${url}:${lineNumber + 1})` : "";
      const pct = total > 0 ? (us / total) * 100 : 0;
      return `${functionName || "(anonyme)"}${where} — ${rounded(us / 1000)} ms, ${rounded(pct)} %`;
    });
  const m = metrics;
  const extra: string[] = [];
  if (m.Nodes !== undefined) extra.push(`Nodes : ${m.Nodes}`);
  if (m.JSHeapUsedSize !== undefined) extra.push(`JSHeapUsedSize : ${rounded(m.JSHeapUsedSize / 1024 / 1024)} Mo`);
  if (m.LayoutCount !== undefined) extra.push(`LayoutCount : ${m.LayoutCount}`);
  if (m.ScriptDuration !== undefined) extra.push(`ScriptDuration : ${rounded(m.ScriptDuration * 1000)} ms`);
  if (m.TaskDuration !== undefined) extra.push(`TaskDuration : ${rounded(m.TaskDuration * 1000)} ms`);
  return [...lines, ...extra].join("\n");
}

export interface MemorySummary {
  total: number;
  byConstructor: { name: string; count: number; size: number }[];
}

const KEPT_TYPES = new Set(["object", "closure", "array", "string", "regexp", "native"]);

/** Firefox census, already converted by the caller; entries are object classes, not JS constructors. */
export interface FirefoxSnapshot extends MemorySummary {
  format: "ressac-firefox-census";
}

/** Reads a V8 `.heapsnapshot` (or a Firefox census) and groups the nodes by name. */
export function summarizeSnapshot(json: string): MemorySummary {
  const parse = JSON.parse(json) as { format?: string };
  if (parse.format === "ressac-firefox-census") {
    const { total, byConstructor: byBuilder } = parse as FirefoxSnapshot;
    return { total, byConstructor: [...byBuilder].sort((a, b) => b.size - a.size) };
  }
  const raw = parse as unknown as {
    snapshot: { meta: { node_fields: string[]; node_types: unknown[] } };
    nodes: number[];
    strings: string[];
  };
  const { node_fields: fieldList, node_types: nodeTypes } = raw.snapshot.meta;
  const iType = fieldList.indexOf("type");
  const iName = fieldList.indexOf("name");
  const iSize = fieldList.indexOf("self_size");
  const typeNames = (nodeTypes[iType] as string[]) ?? [];
  const step = fieldList.length;
  const groups = new Map<string, { name: string; count: number; size: number }>();
  let total = 0;
  for (let i = 0; i + step <= raw.nodes.length; i += step) {
    const size = raw.nodes[i + iSize] ?? 0;
    total += size;
    if (!KEPT_TYPES.has(typeNames[raw.nodes[i + iType] ?? -1] ?? "")) continue;
    // a string's name is its content: it is not passed on
    const name =
      typeNames[raw.nodes[i + iType] ?? -1] === "string"
        ? "(chaîne)"
        : (raw.strings[raw.nodes[i + iName] ?? -1] ?? "");
    const g = groups.get(name) ?? { name: name, count: 0, size: 0 };
    g.count += 1;
    g.size += size;
    groups.set(name, g);
  }
  return { total, byConstructor: [...groups.values()].sort((a, b) => b.size - a.size) };
}

const ko = (bytes: number): string => `${rounded(bytes / 1024)} Ko`;

export function memoryText(r: MemorySummary, n = 20): string {
  const lines = r.byConstructor
    .slice(0, n)
    .map((c) => `${c.name || "(sans nom)"} : ${c.count} objets, ${ko(c.size)}`);
  return [`Total : ${ko(r.total)}`, ...lines].join("\n");
}

/** The constructors that grew the most from `a` to `b` (positive gaps only). */
export function compareMemory(a: MemorySummary, b: MemorySummary, n = 20): string {
  const before = new Map(a.byConstructor.map((c) => [c.name, c]));
  const lines = b.byConstructor
    .map((c) => ({
      name: c.name,
      dCount: c.count - (before.get(c.name)?.count ?? 0),
      dSize: c.size - (before.get(c.name)?.size ?? 0),
    }))
    .filter((e) => e.dCount > 0 || e.dSize > 0)
    .sort((x, y) => y.dSize - x.dSize)
    .slice(0, n)
    .map((e) => `${e.name || "(sans nom)"} +${e.dCount} (+${ko(e.dSize)})`);
  const gap = b.total - a.total;
  return [`Total : ${gap >= 0 ? "+" : ""}${ko(gap)}`, ...lines].join("\n");
}
