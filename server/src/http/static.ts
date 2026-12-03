// Serves the built web app (web/dist) on the same origin as the API, so Funnel exposes one host.
// /setup, /access, /demo, /r/:id (a receipt) and /g/:groupId (a board) are single-page routes: all get index.html.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";

const pages = new Set(["/", "/setup", "/access", "/demo"]);
/** /r/<id> and /g/<id>: one segment that isn't a file name. */
const pageRoute = /^\/[rg]\/[^/]+$/;
const fileName = /\.(?:html|js|css|svg|png|ico|json|woff2|webmanifest|map|txt)$/i;

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};

/** Answers a GET or HEAD for a web file. Returns false when there's no such file. */
export async function serveStatic(root: string, path: string, response: ServerResponse, head: boolean): Promise<boolean> {
  const route = path.replace(/(?<=.)\/$/, "");
  const page = pages.has(route) || (pageRoute.test(route) && !fileName.test(route));
  let relative: string;
  try {
    relative = page ? "index.html" : decodeURIComponent(path).replace(/^\/+/, "");
  } catch {
    return false;
  }
  if (relative.includes("\0")) return false;
  const base = resolve(root);
  const file = resolve(base, relative);
  if (!file.startsWith(base + sep)) return false;
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) return false;

  response.writeHead(200, {
    "content-type": types[extname(file)] ?? "application/octet-stream",
    "content-length": info.size,
    // Vite fingerprints everything under assets/; pages must always be fresh.
    "cache-control": relative.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    "x-content-type-options": "nosniff",
    // The setup page grants Bluff's signer: never let another site frame it.
    "content-security-policy": "frame-ancestors 'none'",
    "referrer-policy": "no-referrer",
  });
  if (head) {
    response.end();
    return true;
  }
  await new Promise<void>((done, fail) => {
    createReadStream(file).on("error", fail).pipe(response).on("finish", done).on("error", fail);
  });
  return true;
}
