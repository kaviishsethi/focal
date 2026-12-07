// Link previews: index.html served for a page gets that page's <title> and its OpenGraph and Twitter card tags, so a
// /t/, /r/ or /g/ link pasted in a chat unfurls as its card PNG. Every value is escaped for an HTML attribute, and a
// real group's board says nothing about the group: its image carries the link's own key (?k=), which the card route
// checks, so a link without the key unfurls as the cover.
import { clip } from "../social/voice.ts";
import { buildReceiptCard } from "./public-api.ts";
import type { GroupSource } from "./public-api.ts";
import { noOfferLine } from "./takes.ts";
import type { TakeStudio } from "./takes.ts";

export interface PageMeta {
  title: string;
  description: string;
  /** A path ("/api/takes/x/card.png") or an absolute URL. */
  image: string;
  /** The page's own path. */
  path: string;
}

const INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

/** Escapes text for an HTML attribute or element. */
export function escapeHtml(value: string): string {
  return value.replace(INVALID, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const cover = "/og-cover.png";
const home: Omit<PageMeta, "path"> = {
  title: "focal · where conviction comes into focus.",
  description: "one contact for your group chat. ask what's moving, back a take in one reply, split a tab — settled on solana.",
  image: cover,
};

type MetaEntry = [attribute: "name" | "property", key: string, value: string];

function metaEntries(meta: PageMeta, base?: string): MetaEntry[] {
  const absolute = (path: string) => (/^https?:\/\//.test(path) || !base ? path : `${base}${path}`);
  return [
    ["name", "description", meta.description],
    ["property", "og:type", "website"],
    ["property", "og:site_name", "focal"],
    ["property", "og:title", meta.title],
    ["property", "og:description", meta.description],
    ["property", "og:image", absolute(meta.image)],
    ["property", "og:image:width", "1200"],
    ["property", "og:image:height", "630"],
    ["property", "og:url", absolute(meta.path)],
    ["name", "twitter:card", "summary_large_image"],
    ["name", "twitter:title", meta.title],
    ["name", "twitter:description", meta.description],
    ["name", "twitter:image", absolute(meta.image)],
  ];
}

const formatMeta = ([attribute, key, value]: MetaEntry) =>
  `<meta ${attribute}="${key}" content="${escapeHtml(value)}" />`;

/** Extracts the lowercased `name` or `property` key from a `<meta ...>` tag, if any. */
function metaKey(tag: string): string | undefined {
  const body = tag.slice(5).replace(/\/?\s*>$/, "");
  for (const match of body.matchAll(/([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const attr = match[1]!.toLowerCase();
    if (attr === "name" || attr === "property") {
      return (match[2] ?? match[3] ?? match[4] ?? "").toLowerCase();
    }
  }
  return undefined;
}

/** The tags for a page, absolute against `base` (BLUFF_PUBLIC_URL) when there is one. */
export function metaTags(meta: PageMeta, base?: string): string {
  return metaEntries(meta, base).map(formatMeta).join("\n    ");
}

/** index.html with the page's title and tags: matching static tags replaced in place, missing tags added before `</head>`. */
export function injectMeta(html: string, meta: PageMeta, base?: string): string {
  const headClose = /<\/head>/i.exec(html);
  let head = headClose ? html.slice(0, headClose.index) : html;
  const tail = headClose ? html.slice(headClose.index) : "";

  const titleTag = `<title>${escapeHtml(meta.title)}</title>`;
  let hasTitle = false;
  head = head.replace(/[ \t]*<title\b[^>]*>[\s\S]*?<\/title>(?:\r?\n)?/gi, (match, offset: number) => {
    const lead = /^[ \t]*/.exec(match)?.[0] ?? "";
    const trail = /\r?\n$/.exec(match)?.[0] ?? "";
    if (hasTitle) {
      return offset === 0 || head[offset - 1] === "\n" ? "" : trail;
    }
    hasTitle = true;
    return `${lead}${titleTag}${trail}`;
  });

  const entries = metaEntries(meta, base);
  const byKey = new Map(entries.map((entry) => [entry[1].toLowerCase(), formatMeta(entry)]));
  const replaced = new Set<string>();
  head = head.replace(/[ \t]*<meta\b(?:"[^"]*"|'[^']*'|[^>"'])*>(?:\r?\n)?/gi, (match, offset: number) => {
    const lead = /^[ \t]*/.exec(match)?.[0] ?? "";
    const trail = /\r?\n$/.exec(match)?.[0] ?? "";
    const tag = match.slice(lead.length, match.length - trail.length);
    const key = metaKey(tag);
    if (!key) return match;
    const replacement = byKey.get(key);
    if (!replacement) return match;
    if (replaced.has(key)) {
      return offset === 0 || head[offset - 1] === "\n" ? "" : trail;
    }
    replaced.add(key);
    return `${lead}${replacement}${trail}`;
  });

  const added: string[] = [];
  if (!hasTitle) added.push(titleTag);
  for (const entry of entries) {
    if (!replaced.has(entry[1].toLowerCase())) added.push(formatMeta(entry));
  }
  if (!headClose || added.length === 0) return `${head}${tail}`;
  return `${head}  ${added.join("\n    ")}\n  ${tail}`;
}

export type PageMetaResolver = (path: string, query: URLSearchParams) => Promise<PageMeta>;

/** Each page's tags: the home page's, unless the page names something this server can show. */
export function createPageMeta({ source, takes }: { source: GroupSource; takes?: TakeStudio }): PageMetaResolver {
  return async (path, query) => {
    const route = path.replace(/(?<=.)\/$/, "");
    const [, area, rawId] = /^\/([trg])\/([^/]+)$/.exec(route) ?? [];
    let id: string | undefined;
    try {
      id = rawId === undefined ? undefined : decodeURIComponent(rawId);
    } catch {
      id = undefined;
    }
    if (route === "/demo") {
      return { ...home, title: "focal · live demo", description: "a group chat wired to focal. say a take, call it, fade it, watch the board move.", path: route };
    }
    if (route === "/dashboard") {
      return { ...home, title: "focal · your baskets", description: "every call, fade and receipt you've got, live.", path: route };
    }
    if (area === "t" && id !== undefined) {
      const take = takes?.get(id);
      if (take) {
        const basket = take.legs.length
          ? `${take.legs.map(({ label }) => label).join(" + ")}. min $${take.minCallUsd!.toFixed(2).replace(/\.00$/, "")}. call it or fade it.`
          : noOfferLine(take.noOfferReason ?? "");
        return {
          title: `${take.authorName} on focal: “${clip(take.quote, 90)}”`, description: basket,
          image: `/api/takes/${encodeURIComponent(take.id)}/card.png`, path: route,
        };
      }
    }
    if (area === "r" && id !== undefined) {
      const card = buildReceiptCard(source, id);
      if (card) {
        return {
          title: `${card.memberName} said “${clip(card.quote, 90)}”`,
          description: card.onChainSignature ? "a receipt stamped on solana, from the group chat." : "a receipt from the group chat, kept by focal.",
          image: `/api/receipts/${encodeURIComponent(id)}/card.png`, path: route,
        };
      }
    }
    if (area === "g" && id !== undefined) {
      const key = query.get("k");
      return {
        title: "a group's board · focal", description: "every take in the group, funded or on paper.",
        image: key ? `/api/groups/${encodeURIComponent(id)}/card.png?k=${encodeURIComponent(key)}` : cover,
        path: key ? `${route}?k=${encodeURIComponent(key)}` : route,
      };
    }
    return { ...home, path: route };
  };
}
