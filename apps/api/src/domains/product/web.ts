import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { publicAddress } from "@veltic/shared/public-address";

const MAX_BYTES = 4_000_000;
const FORBIDDEN_SOURCES = ["reddit.com", "g2.com", "capterra.com", "producthunt.com", "x.com", "twitter.com"];

export { publicAddress } from "@veltic/shared/public-address";

export function publicUrl(value: string): URL {
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    (url.port && !["80", "443"].includes(url.port)) ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    FORBIDDEN_SOURCES.some((name) => host === name || host.endsWith(`.${name}`)) ||
    (isIP(host) && !publicAddress(host))
  )
    throw new Error("Research sources must be allowed public web pages.");
  url.hash = "";
  return url;
}

export interface PublicPage {
  url: string;
  status: number;
  text: string;
  location?: string;
}

/* DNS is resolved once per hop and pinned on the socket. A redirect is checked again;
   browser cookies, provider credentials and workspace headers never enter this request. */
export async function publicFetch(value: string, redirects = 0, followRedirects = true): Promise<PublicPage> {
  const url = publicUrl(value);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => !publicAddress(a.address)))
    throw new Error("Research sources cannot resolve to private networks.");
  const chosen = addresses[0]!;
  const response = await new Promise<{ status: number; location?: string; text: string }>((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).request(
      url,
      {
        method: "GET",
        family: chosen.family,
        signal: AbortSignal.timeout(15_000),
        headers: { "user-agent": "veltic-research", accept: "text/html, text/plain;q=0.9" },
        lookup: (_hostname, _options, done) => done(null, chosen.address, chosen.family),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) request.destroy(new Error("Research page exceeded the size limit."));
          else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 500,
            location: res.headers.location,
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    request.setTimeout(15_000, () => request.destroy(new Error("Research page timed out.")));
    request.on("error", reject);
    request.end();
  });
  if (followRedirects && response.status >= 300 && response.status < 400 && response.location) {
    if (redirects >= 3) throw new Error("Research page redirected too often.");
    return publicFetch(new URL(response.location, url).href, redirects + 1);
  }
  return {
    url: url.href,
    status: response.status,
    text: response.text,
    ...(response.location ? { location: response.location } : {}),
  };
}

interface RobotGroup {
  agents: string[];
  rules: Array<{ allow: boolean; path: string }>;
}

export function robotsAllows(source: string, path: string): boolean {
  const groups: RobotGroup[] = [];
  let current: RobotGroup | undefined;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const match = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, rawKey = "", value = ""] = match;
    const key = rawKey.toLowerCase();
    if (key === "user-agent") {
      if (!current || current.rules.length) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if (current && ["allow", "disallow"].includes(key) && value)
      current.rules.push({ allow: key === "allow", path: value });
  }
  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && "veltic-research".startsWith(a)));
  const selected = specific.length ? specific : groups.filter((g) => g.agents.includes("*"));
  const rules = selected
    .flatMap((g) => g.rules)
    .filter((r) => {
      const end = r.path.endsWith("$");
      const pattern = r.path
        .replace(/\$$/, "")
        .split("*")
        .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*");
      return new RegExp(`^${pattern}${end ? "$" : ""}`).test(path);
    })
    .sort(
      (a, b) =>
        b.path.replace(/[*$]/g, "").length - a.path.replace(/[*$]/g, "").length || Number(b.allow) - Number(a.allow),
    );
  return rules[0]?.allow ?? true;
}

export function readableText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&#(x[\da-f]+|\d+);/gi, (_match, code: string) => {
      const number = code[0]?.toLowerCase() === "x" ? Number.parseInt(code.slice(1), 16) : Number(code);
      return number >= 0 && number <= 0x10ffff ? String.fromCodePoint(number) : " ";
    })
    .replace(
      /&(amp|lt|gt|quot|apos|nbsp);/gi,
      (_match, name: string) =>
        ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " })[name.toLowerCase()] ?? " ",
    )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60_000);
}

export async function fetchResearchPage(value: string, redirects = 0): Promise<PublicPage> {
  const url = publicUrl(value);
  const robots = await publicFetch(new URL("/robots.txt", url).href);
  if (
    robots.status !== 404 &&
    (robots.status < 200 || robots.status >= 300 || !robotsAllows(robots.text, url.pathname + url.search))
  )
    throw new Error("The research source does not allow this fetch in robots.txt.");
  const page = await publicFetch(url.href, 0, false);
  if (page.status >= 300 && page.status < 400 && page.location) {
    if (redirects >= 3) throw new Error("Research page redirected too often.");
    return fetchResearchPage(new URL(page.location, url).href, redirects + 1);
  }
  if (page.status < 200 || page.status >= 300) throw new Error(`The research source returned HTTP ${page.status}.`);
  return { ...page, text: readableText(page.text) };
}
