// The popup: which Bluff server the extension talks to, whether it's up, and a way into its dashboard and demo.

const DEFAULT_ORIGIN = "http://127.0.0.1:3000";
const $ = (id) => document.getElementById(id);

/** An http(s) origin with no path, or null. */
function normalizeOrigin(value) {
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** The host permission pattern that covers an origin on any port (the same as background.js). */
const patternOf = (origin) => {
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
};

function showError(text) {
  $("error").textContent = text ?? "";
  $("error").hidden = !text;
}

async function test() {
  $("dot").className = "dot";
  $("status").textContent = "checking…";
  $("hint").hidden = true;
  const health = await chrome.runtime.sendMessage({ type: "health" });
  if (health.ok) {
    $("dot").className = "dot on";
    $("status").textContent = `connected · ${health.ms}ms`;
    return;
  }
  $("dot").className = "dot off";
  if (health.kind === "permission") {
    $("status").textContent = "not allowed to reach it yet. save again to allow.";
  } else if (health.kind === "unreachable") {
    $("status").textContent = "can't reach it.";
    const url = new URL(health.origin);
    $("hint").hidden = !(url.hostname === "127.0.0.1" || url.hostname === "localhost");
  } else {
    $("status").textContent = "it answered, but not like bluff.";
  }
}

$("form").addEventListener("submit", (event) => {
  event.preventDefault();
  showError(null);
  const origin = normalizeOrigin($("origin").value);
  if (!origin) return showError("that's not a web address. try http://127.0.0.1:3000.");
  // Asked straight from the click: Chrome only shows the permission prompt during the user's gesture.
  chrome.permissions.request({ origins: [patternOf(origin)] }).then(async (granted) => {
    if (!granted) return showError(`bluff needs your ok to reach ${origin}.`);
    await chrome.storage.sync.set({ bluffOrigin: origin });
    $("origin").value = origin;
    await test();
  }, () => showError(`chrome won't let bluff reach ${origin}.`));
});

$("test").addEventListener("click", test);

document.querySelectorAll("[data-open]").forEach((button) => {
  button.addEventListener("click", async () => {
    await chrome.runtime.sendMessage({ type: "open", path: button.dataset.open });
    window.close();
  });
});

(async () => {
  const { origin } = await chrome.runtime.sendMessage({ type: "origin" });
  $("origin").value = origin ?? DEFAULT_ORIGIN;
  await test();
})();
