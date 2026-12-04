// Bluff's extension service worker: the one place that talks to the Bluff server. Requests go from here rather than
// from x.com's page, so X's content security policy never sees them, and they carry the browser's Bluff cookie, so a
// call lands on the same demo dashboard the user opens at /dashboard.

const DEFAULT_ORIGIN = "http://127.0.0.1:3000";

/** The configured Bluff server's origin, or the local default. */
async function bluffOrigin() {
  const { bluffOrigin: saved } = await chrome.storage.sync.get("bluffOrigin");
  return normalizeOrigin(saved) ?? DEFAULT_ORIGIN;
}

/** An http(s) origin with no path, or null. */
function normalizeOrigin(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** The host permission pattern that covers an origin on any port. */
const patternOf = (origin) => {
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
};

/**
 * One request to the Bluff server. Resolves to { ok: true, status, data } or { ok: false, status, error, kind }, where
 * kind is "unreachable" (nothing answered), "permission" (the extension isn't allowed to reach that host) or "refused"
 * (the server answered with an error, `error` being its own line when it gave one).
 */
async function call(method, path, body, timeoutMs) {
  const origin = await bluffOrigin();
  if (!(await chrome.permissions.contains({ origins: [patternOf(origin)] }))) {
    return { ok: false, status: 0, kind: "permission", origin, error: `allow bluff to reach ${origin} from the extension popup.` };
  }
  let response;
  try {
    response = await fetch(`${origin}${path}`, {
      method,
      credentials: "include",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { ok: false, status: 0, kind: "unreachable", origin, error: `can't reach bluff at ${origin}.` };
  }
  const data = await response.json().catch(() => null);
  if (response.ok) return { ok: true, status: response.status, origin, data };
  const said = data && typeof data.error === "string" ? data.error : null;
  return { ok: false, status: response.status, kind: "refused", origin, error: said ?? `bluff said no (${response.status}).` };
}

async function health() {
  const origin = await bluffOrigin();
  if (!(await chrome.permissions.contains({ origins: [patternOf(origin)] }))) return { ok: false, origin, kind: "permission" };
  const started = performance.now();
  try {
    const response = await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(4_000) });
    return { ok: response.ok, origin, ms: Math.round(performance.now() - started), kind: response.ok ? null : "refused" };
  } catch {
    return { ok: false, origin, kind: "unreachable" };
  }
}

const handlers = {
  origin: async () => ({ origin: await bluffOrigin() }),
  health,
  /** Reads and prices a take: Bluff reads the words with a model, so this can take several seconds. */
  submit: ({ take }) => call("POST", "/api/takes", take, 45_000),
  /** Calls or fades a take in this browser's demo session. */
  act: ({ id, side, amountUsd }) => call("POST", `/api/takes/${encodeURIComponent(id)}/act`, { side, amountUsd }, 30_000),
  /** Opens a Bluff page (a path on the configured server) in a new tab. */
  open: async ({ path }) => {
    if (typeof path !== "string" || !path.startsWith("/")) return { ok: false };
    await chrome.tabs.create({ url: `${await bluffOrigin()}${path}` });
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handler = message && Object.hasOwn(handlers, message.type) ? handlers[message.type] : null;
  if (!handler) return false;
  handler(message).then(sendResponse, () => sendResponse({ ok: false, status: 0, kind: "unreachable", error: "something broke in the extension." }));
  return true;
});
