// Link previews: index.html served for a page carries that page's title and OpenGraph/Twitter tags, escaped, absolute
// against BLUFF_PUBLIC_URL; a real group's board unfurls with its card only when the link has its key.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DemoCatalog, demoReader } from "../../src/http/demo-sandbox.ts";
import { createPageMeta, escapeHtml, injectMeta } from "../../src/http/og.ts";
import { createTakeStudio } from "../../src/http/takes.ts";
import { serve, stack } from "./harness.ts";

const shell = `<!doctype html><html><head><meta charset="utf-8" /><title>bluff</title></head><body><div id="root"></div></body></html>`;
const webIndexHtml = readFileSync(new URL("../../../web/index.html", import.meta.url), "utf8");
/** The share image Vite copies from web/public; only its bytes matter here. */
const coverPng = Buffer.from("\x89PNG\r\n\x1a\nthe share image", "latin1");
const tag = (html: string, key: string) => new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)" />`).exec(html)?.[1];
const countMeta = (html: string, key: string) =>
  html.match(new RegExp(`<meta\\b[^>]*\\b(?:property|name)=["']${key}["'][^>]*>`, "gi"))?.length ?? 0;

describe("injectMeta", () => {
  it("replaces the title, adds the tags in <head> and escapes every value", () => {
    const html = injectMeta(shell, {
      title: `"><script>alert(1)</script>`, description: "it's <b>bold</b> & loud", image: "/x.png", path: "/t/a",
    }, "https://bluff.example");
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(html).toContain("<title>&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;</title>");
    expect(html).not.toContain("<script>");
    expect(tag(html, "og:description")).toBe("it&#39;s &lt;b&gt;bold&lt;/b&gt; &amp; loud");
    expect(tag(html, "twitter:card")).toBe("summary_large_image");
    expect(tag(html, "og:image")).toBe("https://bluff.example/x.png");
    expect(tag(html, "og:url")).toBe("https://bluff.example/t/a");
    expect(html.indexOf("og:title")).toBeLessThan(html.indexOf("</head>"));
    expect(escapeHtml("a\u0000b")).toBe("ab");
  });

  it("replaces matching static head tags without duplicating them and preserves unrelated tags", () => {
    const rich = `<!doctype html><html><head>
    <meta charset="UTF-8" />
    <meta name="theme-color" content="#0B0C0E" />
    <title>old title</title>
    <title>duplicate title</title>
    <meta content="old desc" name="description" />
    <meta property="og:title" content="old og title" />
    <meta property="og:title" content="dup og title" />
    <meta property="og:image" content="/old.png" />
    <meta name="twitter:card" content="summary" />
  </head><body><div id="root"></div></body></html>`;
    const html = injectMeta(rich, {
      title: "focal · your baskets", description: "every call, fade and receipt you've got, live.", image: "/og-cover.png", path: "/dashboard",
    }, "https://bluff.example");

    expect(html.match(/<title\b[^>]*>[\s\S]*?<\/title>/gi)).toHaveLength(1);
    expect(html).toContain("<title>focal · your baskets</title>");
    for (const key of ["description", "og:type", "og:site_name", "og:title", "og:description", "og:image", "og:image:width", "og:image:height", "og:url", "twitter:card", "twitter:title", "twitter:description", "twitter:image"]) {
      expect(countMeta(html, key)).toBe(1);
    }
    expect(tag(html, "description")).toBe("every call, fade and receipt you&#39;ve got, live.");
    expect(tag(html, "og:title")).toBe("focal · your baskets");
    expect(tag(html, "og:image")).toBe("https://bluff.example/og-cover.png");
    expect(tag(html, "twitter:card")).toBe("summary_large_image");
    expect(tag(html, "theme-color")).toBe("#0B0C0E");
    expect(html).toContain('<meta charset="UTF-8" />');
  });
});

describe("pages", () => {
  let root: string;
  let close: () => Promise<void>;
  let get: ReturnType<Awaited<ReturnType<typeof serve>>["visitor"]>;
  let takeId: string;
  const db = new DatabaseSync(":memory:");

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "bluff-og-"));
    writeFileSync(join(root, "index.html"), webIndexHtml);
    writeFileSync(join(root, "og-cover.png"), coverPng);
    const world = stack();
    const takes = createTakeStudio({
      db, catalog: () => new DemoCatalog(Date.now()), readBeliefs: (window) => demoReader.readBeliefs(window),
      readMarkets: (belief, candidates) => demoReader.readMarkets(belief, candidates), receipts: world.receipts,
    });
    takeId = (await takes.submit({ text: `nvda rips "to the moon" <3`, authorName: "jen" })).id;
    const server = await serve({ webRoot: root, publicUrl: "https://bluff.example", pageMeta: createPageMeta({ source: world.source, takes }) });
    close = server.close;
    get = server.visitor();
  });
  afterAll(async () => {
    await close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("unfurls a take as its card", async () => {
    const page = await get("GET", `/t/${takeId}`);
    expect(page.status).toBe(200);
    expect(Number(page.headers.get("content-length"))).toBe(page.bytes.byteLength);
    expect(page.text).toContain("<title>jen on focal: “nvda rips &quot;to the moon&quot; &lt;3”</title>");
    expect(tag(page.text, "og:image")).toBe(`https://bluff.example/api/takes/${takeId}/card.png`);
    expect(tag(page.text, "twitter:image")).toBe(`https://bluff.example/api/takes/${takeId}/card.png`);
  });

  it("gives a real board's card only with the link's key, and the cover otherwise", async () => {
    expect(tag((await get("GET", "/g/g1?k=abc")).text, "og:image")).toBe("https://bluff.example/api/groups/g1/card.png?k=abc");
    expect(tag((await get("GET", "/g/g1")).text, "og:image")).toBe("https://bluff.example/og-cover.png");
    expect(tag((await get("GET", "/g/demo-harbor-crew")).text, "og:image")).toBe("https://bluff.example/og-cover.png");
  });

  it("serves the app for a direct profile link with generic preview metadata", async () => {
    const profile = await get("GET", "/g/g1/member/opaque-id?k=abc");
    expect(profile.status).toBe(200);
    expect(profile.text).toContain('<div id="root"></div>');
    expect(tag(profile.text, "og:image")).toBe("https://bluff.example/og-cover.png");
    expect(profile.text).not.toContain("k=abc");
  });

  it("falls back to the home tags for an unknown take or receipt, and names /demo and /dashboard", async () => {
    for (const path of ["/", "/t/nope", "/r/nope"]) expect(tag((await get("GET", path)).text, "og:image")).toBe("https://bluff.example/og-cover.png");
    const home = (await get("GET", "/")).text;
    expect(home).toContain("<title>focal · where conviction comes into focus.</title>");
    expect(tag(home, "og:site_name")).toBe("focal");
    expect(tag(home, "og:description")).toBe("one contact for your group chat. ask what&#39;s moving, back a take in one reply, split a tab — settled on solana.");
    expect((await get("GET", "/demo")).text).toContain("<title>focal · live demo</title>");
    const dashboard = (await get("GET", "/dashboard")).text;
    expect(dashboard).toContain("<title>focal · your baskets</title>");

    for (const html of [home, dashboard]) {
      expect(html.match(/<title\b[^>]*>[\s\S]*?<\/title>/gi)).toHaveLength(1);
      for (const key of ["description", "og:title", "og:description", "og:image", "twitter:card", "twitter:image"]) {
        expect(countMeta(html, key)).toBe(1);
      }
    }
    expect(tag(dashboard, "og:title")).toBe("focal · your baskets");
    expect(tag(dashboard, "description")).toBe("every call, fade and receipt you&#39;ve got, live.");
  });

  it("serves the share image from the web root", async () => {
    const cover = await get("GET", "/og-cover.png");
    expect([cover.status, cover.headers.get("content-type")]).toEqual([200, "image/png"]);
    expect(Buffer.from(cover.bytes)).toEqual(coverPng);
  });
});
