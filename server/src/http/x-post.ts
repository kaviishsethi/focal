// A post on X, read through X's public oEmbed endpoint: the post's words and its author's @handle, no key and no
// scraping. Only a public post can be read; a private or deleted one is a clear refusal, never a guess.

/** x.com or twitter.com /<user>/status/<id>, with any query or trailing path. */
const postPattern = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{1,25})(?:[/?#][^\s]*)?$/i;

const oembedUrl = "https://publish.twitter.com/oembed";
const timeoutMs = 3_500;

/** A post's link as x.com prints it, or undefined when `text` is not one post link. */
export function postUrl(text: string): string | undefined {
  const match = postPattern.exec(text.trim());
  return match ? `https://x.com/${match[1]}/status/${match[2]}` : undefined;
}

/** A post that couldn't be read: 422 private, deleted or not a post; 502 X didn't answer. */
export class PostReadError extends Error {
  readonly status: 422 | 502;

  constructor(status: 422 | 502, message: string) {
    super(message);
    this.name = "PostReadError";
    this.status = status;
  }
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", mdash: "—", hellip: "…" };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return entities[name.toLowerCase()] ?? whole;
  });
}

/** The post's own words from oEmbed's blockquote: the <p>, tags and media links stripped, entities decoded. */
export function postText(html: string): string {
  const paragraph = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(html)?.[1] ?? "";
  const plain = decode(paragraph.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, ""));
  return plain.replace(/\bpic\.twitter\.com\/\S+/gi, "").replace(/https?:\/\/t\.co\/\S+/gi, "").replace(/\s+/g, " ").trim();
}

/** The author's @handle from oEmbed's author_url. */
function handleOf(authorUrl: unknown, fallback: string): string {
  const handle = typeof authorUrl === "string" ? /\/([A-Za-z0-9_]{1,15})\/?$/.exec(authorUrl)?.[1] : undefined;
  return `@${handle ?? fallback}`;
}

/** Reads a public post: its words (up to `maxLength`) and its author's @handle. Throws PostReadError. */
export async function readPost(url: string, fetchImpl: typeof fetch = fetch, maxLength = 280): Promise<{ text: string; handle: string; url: string }> {
  const canonical = postUrl(url);
  if (!canonical) throw new PostReadError(422, "that's not a link to a post on x.");
  const [, user] = postPattern.exec(canonical)!;
  const query = new URLSearchParams({ url: canonical.replace("https://x.com/", "https://twitter.com/"), omit_script: "true", dnt: "true" });
  let response: Response;
  try {
    response = await fetchImpl(`${oembedUrl}?${query}`, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
  } catch {
    throw new PostReadError(502, "couldn't reach x right now. paste the post's words instead.");
  }
  if (response.status === 404 || response.status === 403 || response.status === 400) {
    throw new PostReadError(422, "couldn't read that post. it may be private or deleted.");
  }
  if (!response.ok) throw new PostReadError(502, "couldn't reach x right now. paste the post's words instead.");
  const body = await response.json().catch(() => undefined) as { html?: unknown; author_url?: unknown } | undefined;
  const text = typeof body?.html === "string" ? postText(body.html) : "";
  if (text.length < 3) throw new PostReadError(422, "that post has no words to read.");
  const clipped = text.length <= maxLength ? text : `${text.slice(0, maxLength - 1).replace(/\s+\S*$/, "")}…`;
  return { text: clipped, handle: handleOf(body?.author_url, user!), url: canonical };
}
