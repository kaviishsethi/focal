// Link previews: index.html served for a page gets that page's <title> and its OpenGraph and Twitter card tags, so a
// /t/, /r/ or /g/ link pasted in a chat unfurls as its card PNG. Every value is escaped for an HTML attribute, and a
// real group's board says nothing about the group: its image carries the link's own key (?k=), which the card route
// checks, so a link without the key unfurls as the cover.
import { clip } from "../social/voice.ts";
import { buildReceiptCard, demoGroupId } from "./public-api.ts";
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
  title: "bluff · your group chat's receipts",
  description: "every take in your group chat, stamped on solana and scored against the market. when you're sure, back it in one reply.",
  image: cover,
};

/** The tags for a page, absolute against `base` (BLUFF_PUBLIC_URL) when there is one. */
export function metaTags(meta: PageMeta, base?: string): string {
  const absolute = (path: string) => (/^https?:\/\//.test(path) || !base ? path : `${base}${path}`);
  const tags: [string, string, string][] = [
    ["name", "description", meta.description],
    ["property", "og:type", "website"],
    ["property", "og:site_name", "bluff"],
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
  return tags.map(([attribute, key, value]) => `<meta ${attribute}="${key}" content="${escapeHtml(value)}" />`).join("\n    ");
}

/** index.html with the page's title and tags: its <title> replaced, the tags added at the end of <head>. */
export function injectMeta(html: string, meta: PageMeta, base?: string): string {
  const title = `<title>${escapeHtml(meta.title)}</title>`;
  const titled = /<title>[\s\S]*?<\/title>/i.test(html) ? html.replace(/<title>[\s\S]*?<\/title>/i, () => title) : html.replace(/<\/head>/i, () => `${title}</head>`);
  return titled.replace(/<\/head>/i, () => `  ${metaTags(meta, base)}\n  </head>`);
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
      return { ...home, title: "bluff · live demo", description: "a group chat wired to bluff. say a take, call it, fade it, watch the board move.", path: route };
    }
    if (route === "/dashboard") {
      return { ...home, title: "bluff · your baskets", description: "every call, fade and receipt you've got, live.", path: route };
    }
    if (area === "t" && id !== undefined) {
      const take = takes?.get(id);
      if (take) {
        const basket = take.legs.length
          ? `${take.legs.map(({ label }) => label).join(" + ")}. min $${take.minCallUsd!.toFixed(2).replace(/\.00$/, "")}. call it or fade it.`
          : noOfferLine(take.noOfferReason ?? "");
        return {
          title: `${take.authorName} on bluff: “${clip(take.quote, 90)}”`, description: basket,
          image: `/api/takes/${encodeURIComponent(take.id)}/card.png`, path: route,
        };
      }
    }
    if (area === "r" && id !== undefined) {
      const card = buildReceiptCard(source, id);
      if (card) {
        return {
          title: `${card.memberName} said “${clip(card.quote, 90)}”`,
          description: card.onChainSignature ? "a receipt stamped on solana, from the group chat." : "a receipt from the group chat, kept by bluff.",
          image: `/api/receipts/${encodeURIComponent(id)}/card.png`, path: route,
        };
      }
    }
    if (area === "g" && id !== undefined) {
      if (id === demoGroupId) {
        return {
          title: "harbor crew's board · bluff", description: "who has skin in the game, and who's all talk.",
          image: `/api/groups/${demoGroupId}/card.png`, path: route,
        };
      }
      const key = query.get("k");
      return {
        title: "a group's board · bluff", description: "who has skin in the game, and who's all talk.",
        image: key ? `/api/groups/${encodeURIComponent(id)}/card.png?k=${encodeURIComponent(key)}` : cover,
        path: key ? `${route}?k=${encodeURIComponent(key)}` : route,
      };
    }
    return { ...home, path: route };
  };
}
