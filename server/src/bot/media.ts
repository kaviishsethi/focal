// Fetching a message's photo for the receipt reader: https only, no redirects, within a size cap and a
// timeout.
// Every failure is the same error with no URL in it, since a Telegram file URL carries the bot token.
import type { MediaLimits } from "./transport.ts";

export class MediaFetchError extends Error {
  constructor() {
    super("Media fetch failed");
    this.name = "MediaFetchError";
  }
}

export async function fetchCapped(url: string, { maxBytes, timeoutMs }: MediaLimits, request: typeof fetch = fetch): Promise<Uint8Array> {
  try {
    if (new URL(url).protocol !== "https:") throw new MediaFetchError();
    // A redirect could lead anywhere, including off https: it's a failure, never followed.
    const response = await request(url, { redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok || !response.body) throw new MediaFetchError();
    if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
      await response.body.cancel();
      throw new MediaFetchError();
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    // The timeout's signal also ends a body still arriving.
    for await (const part of response.body) {
      size += part.byteLength;
      if (size > maxBytes) throw new MediaFetchError();
      parts.push(part);
    }
    return Buffer.concat(parts);
  } catch {
    throw new MediaFetchError();
  }
}
