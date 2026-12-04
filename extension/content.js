// Bluff on X: puts The Tell in every post's action bar, and opens a conviction ticket for the post in a drawer.
// Everything Bluff draws lives in shadow roots, so no style goes into X's page and none of X's comes in. Requests go
// through background.js, never from this page.
(() => {
  if (window.__bluffTell) return;
  window.__bluffTell = true;

  const TAG = "data-bluff-tell";
  const PRESETS = [10, 20, 50];

  // --- The Tell, drawn once: the plaque with the slit cut out, and the pupil (docs/brand/bluff-mark.svg) ------------
  const PLAQUE = "M136 16H376A120 120 0 0 1 496 136V224A32 32 0 0 0 496 288V376A120 120 0 0 1 376 496H136A120 120 0 0 1 16 376V288A32 32 0 0 0 16 224V136A120 120 0 0 1 136 16Z";
  const SLIT = "M76 208H436A200.64 200.64 0 0 1 76 208Z";
  const PUPIL = "M270.42 208L373.58 208A54 54 0 1 1 270.42 208Z";
  const LETTERS = "M502 126h48v260h-48ZM592 206A90 90 0 1 1 592 386A90 90 0 1 1 592 206ZM592 254A42 42 0 1 0 592 338A42 42 0 1 0 592 254ZM716 126h48v260h-48ZM798 296H846A42 42 0 0 0 930 296H978A90 90 0 0 1 798 296ZM798 206h48v90h-48ZM930 206h48v180h-48ZM1034 202h48v184h-48ZM1034 202A76 76 0 0 1 1110 126H1138V174H1110A28 28 0 0 0 1082 202ZM1154 202h48v184h-48ZM1154 202A76 76 0 0 1 1230 126H1258V174H1230A28 28 0 0 0 1202 202ZM1006 206h244v40h-244Z";

  const glyph = `<svg viewBox="0 0 512 512" aria-hidden="true" focusable="false"><path fill-rule="evenodd" d="${PLAQUE}${SLIT}"/><path d="${PUPIL}"/></svg>`;
  const lockup = (dark) => `<svg class="lockup" viewBox="0 0 1340 512" role="img" aria-label="bluff">
    <g transform="translate(70.67 74.67) scale(0.708333)">
      <path fill="${dark ? "#D7263D" : "#111214"}" d="${PLAQUE}"/><path fill="#F7F4EE" d="${SLIT}"/>
      <path fill="${dark ? "#111214" : "#D7263D"}" d="${PUPIL}"/>
    </g><path fill="${dark ? "#F7F4EE" : "#111214"}" d="${LETTERS}"/></svg>`;

  // --- The button in each post's action bar ------------------------------------------------------------------------

  const buttonCss = `
    :host { all: initial; display: flex; align-items: center; }
    button {
      all: unset; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;
      width: 34.75px; height: 34.75px; margin: -8px 0; border-radius: 999px; cursor: pointer;
      color: var(--idle, rgb(113, 118, 123)); transition: color 120ms ease, background-color 120ms ease;
    }
    button:hover { color: #D7263D; background: rgba(215, 38, 61, 0.1); }
    button:focus-visible { outline: 2px solid #D7263D; outline-offset: 2px; }
    svg { width: 18.75px; height: 18.75px; fill: currentColor; display: block; }`;

  function addButton(article) {
    const bar = article.querySelector('[role="group"]:has([data-testid="reply"])');
    if (!bar || bar.querySelector(`[${TAG}]`)) return;
    const reply = bar.querySelector('[data-testid="reply"]');
    const sibling = [...bar.children].find((child) => child.contains(reply));
    const slot = document.createElement("div");
    slot.setAttribute(TAG, "");
    if (sibling) slot.className = sibling.className;
    const host = document.createElement("span");
    const idle = reply?.querySelector("svg") && getComputedStyle(reply.querySelector("svg")).color;
    if (idle) host.style.setProperty("--idle", idle);
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>${buttonCss}</style><button type="button" aria-label="call or fade this on bluff" title="bluff">${glyph}</button>`;
    const button = root.querySelector("button");
    // The post reads its link from a click anywhere in it, so the click stops here.
    host.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const post = readPost(host.closest("article"));
      if (post) drawer.open(post, button);
    });
    slot.append(host);
    // Before share, the last action, so share stays at the end like every other X action bar.
    const last = bar.lastElementChild;
    if (last && last !== sibling) bar.insertBefore(slot, last);
    else bar.append(slot);
  }

  const scan = (root) => {
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    if (root.matches?.('article[data-testid="tweet"]')) addButton(root);
    root.querySelectorAll?.('article[data-testid="tweet"]').forEach(addButton);
  };

  let queued = false;
  new MutationObserver(() => {
    // X re-renders in bursts: one scan per frame is plenty, and catches bars React replaced.
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      scan(document.body);
    });
  }).observe(document.body, { childList: true, subtree: true });
  scan(document.body);

  // --- Reading a post ----------------------------------------------------------------------------------------------

  /** The post's words, with emoji (drawn as images on X) read from their alt text. */
  function wordsOf(node) {
    let out = "";
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) out += child.nodeValue;
      else if (child.nodeName === "IMG") out += child.getAttribute("alt") ?? "";
      else if (child.nodeName === "BR") out += " ";
      else if (child.nodeType === Node.ELEMENT_NODE) out += wordsOf(child);
    }
    return out;
  }

  /** The post's words (at most 280 characters, Bluff's limit), its author's @handle and its permalink. */
  function readPost(article) {
    if (!article) return null;
    const textNode = article.querySelector('[data-testid="tweetText"]');
    let text = textNode ? wordsOf(textNode).replace(/\s+/g, " ").trim() : "";
    if (text.length > 280) text = `${text.slice(0, 279).replace(/\s+\S*$/, "")}…`;
    const status = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/;
    const link = [...article.querySelectorAll('a[href*="/status/"]')].find((a) => a.querySelector("time"))
      ?? [...article.querySelectorAll('a[href*="/status/"]')][0];
    const match = link ? status.exec(new URL(link.href).pathname) : status.exec(location.pathname);
    if (!match) return null;
    return { text, handle: `@${match[1]}`, url: `https://x.com/${match[1]}/status/${match[2]}` };
  }

  // --- Formatting --------------------------------------------------------------------------------------------------

  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const dollars = (n) => `$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const whole = (n) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  function signed(n) {
    if (n > 0.004) return `<span class="num gain">▲ +${dollars(n)}</span>`;
    if (n < -0.004) return `<span class="num loss">▼ −${dollars(n)}</span>`;
    return `<span class="num flat">$0.00</span>`;
  }

  /** "bullish nvidia · a few weeks · medium" */
  function beliefLine(belief) {
    if (!belief) return "";
    const lead = belief.kind === "price"
      ? `${belief.direction === "down" ? "bearish" : "bullish"} ${belief.subject}`
      : `${belief.stance === "no" ? "no" : "yes"} · ${belief.subject}`;
    return [lead, belief.horizon, belief.confidence].filter(Boolean).join(" · ");
  }

  /**
   * Each leg's share of an amount, as the server sizes it (basket/size.ts): a perp and an event split as the event
   * kicker taking a quarter or $5, whichever is more, and the perp the rest; anything else splits equally.
   */
  function shares(legs, amount) {
    const cents = Math.round(amount * 100);
    const paired = legs.length === 2 && legs.some((l) => l.kind === "perp") && legs.some((l) => l.kind === "event");
    if (paired) {
      const kicker = Math.max(Math.floor(cents / 4), 500);
      return legs.map((leg) => (leg.kind === "event" ? kicker : cents - kicker) / 100);
    }
    const each = Math.floor(cents / Math.max(legs.length, 1));
    return legs.map(() => each / 100);
  }

  const venueOf = (leg) => (leg.kind === "perp" ? "phoenix perp" : "jupiter prediction");

  // --- The drawer --------------------------------------------------------------------------------------------------

  const drawerCss = `
    :host { all: initial; }
    .root {
      --bone: #F7F4EE; --card: #FFFFFF; --sunk: #EEEAE2; --obsidian: #0B0C0E;
      --ink: #111214; --ink-2: #55534E; --ink-3: #6E6A63;
      --crimson: #D7263D; --crimson-press: #BF1E36; --on-crimson: #FFFFFF;
      --loss: #BF1E36; --gain: #0C6E4D;
      --line: rgba(17, 18, 20, 0.10); --line-strong: rgba(17, 18, 20, 0.18); --focus: #111214;
      --font-display: "Archivo", "Helvetica Neue", Arial, sans-serif;
      --font-ui: "Inter", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
      font-family: var(--font-ui); font-size: 16px; line-height: 24px; color: var(--ink);
      -webkit-font-smoothing: antialiased; color-scheme: light;
    }
    .root.dark {
      --bone: #0B0C0E; --card: #151619; --sunk: #1E2024;
      --ink: #F3F0EA; --ink-2: #A7A49D; --ink-3: #8C8981;
      --loss: #FF5A6E; --gain: #34C98E;
      --line: rgba(243, 240, 234, 0.10); --line-strong: rgba(243, 240, 234, 0.18); --focus: #F3F0EA;
      color-scheme: dark;
    }
    *, *::before, *::after { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .backdrop {
      position: fixed; inset: 0; z-index: 2147483646; background: rgba(11, 12, 14, 0.32);
      animation: fade 160ms ease-out;
    }
    .sheet {
      position: fixed; z-index: 2147483647; top: 16px; right: 16px; bottom: 16px;
      width: 400px; max-width: calc(100vw - 32px); overflow-y: auto; overscroll-behavior: contain;
      background: var(--bone); border-radius: 20px; box-shadow: 0 12px 32px -12px rgba(17, 18, 20, 0.24);
      padding: 16px 24px 24px; animation: enter 200ms cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    @media (max-width: 600px) {
      .sheet { top: auto; left: 0; right: 0; bottom: 0; width: auto; max-width: none; max-height: 90vh;
        border-radius: 20px 20px 0 0; padding: 12px 16px 24px; animation-name: rise; }
    }
    @keyframes fade { from { opacity: 0; } }
    @keyframes enter { from { opacity: 0; transform: translateX(24px); } }
    @keyframes rise { from { transform: translateY(32px); opacity: 0; } }
    @media (prefers-reduced-motion: reduce) { .backdrop, .sheet { animation: none; } }

.sheet:focus { outline: none; }
    .top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
    .lockup { height: 24px; width: auto; display: block; }
    button { font: inherit; color: inherit; }
    .icon-button {
      all: unset; display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px;
      margin-right: -12px; border-radius: 14px; cursor: pointer; color: var(--ink-2);
    }
    .icon-button:hover { color: var(--ink); background: var(--sunk); }
    .icon-button svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; }
    :focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }

    .ticket {
      --notch: 8px; --tear: -100px; position: relative;
      background: var(--card); border-radius: 20px; padding: 24px;
      -webkit-mask: radial-gradient(circle var(--notch) at 0 var(--tear), #0000 98%, #000) left / 51% 100% no-repeat,
                    radial-gradient(circle var(--notch) at 100% var(--tear), #0000 98%, #000) right / 51% 100% no-repeat;
              mask: radial-gradient(circle var(--notch) at 0 var(--tear), #0000 98%, #000) left / 51% 100% no-repeat,
                    radial-gradient(circle var(--notch) at 100% var(--tear), #0000 98%, #000) right / 51% 100% no-repeat;
    }
    .meta { font-size: 14px; line-height: 20px; color: var(--ink-2); }
    .meta a { color: inherit; text-decoration: none; }
    .meta a:hover { text-decoration: underline; }
    .quote {
      font-family: var(--font-display); font-stretch: 100%; font-size: 22px; line-height: 28px; font-weight: 600;
      letter-spacing: -0.01em; margin: 12px 0; overflow-wrap: anywhere;
    }
    .rule { height: 1px; background: var(--line); margin: 16px -24px; border: 0; }
    .legs { display: grid; gap: 12px; }
    .leg { display: grid; grid-template-columns: 1fr auto; column-gap: 16px; }
    .leg-label { font-size: 14px; line-height: 20px; font-weight: 500; }
    .leg-detail { grid-column: 1 / -1; font-size: 13px; line-height: 18px; color: var(--ink-3); }
    .num { font-family: var(--font-ui); font-variant-numeric: tabular-nums; }
    .gain { color: var(--gain); } .loss { color: var(--loss); } .flat { color: var(--ink-2); }
    .skeleton { height: 14px; border-radius: 8px; background: var(--sunk); margin-top: 12px; }
    .skeleton.short { width: 60%; }

    .presets { display: grid; grid-template-columns: repeat(var(--count, 3), 1fr); gap: 8px; }
    .preset {
      all: unset; text-align: center; height: 44px; border-radius: 14px; background: var(--sunk); cursor: pointer;
      font-weight: 600; font-variant-numeric: tabular-nums;
    }
    .preset[aria-pressed="true"] { background: var(--ink); color: var(--bone); }
    .preset:disabled { color: var(--ink-3); opacity: 0.5; cursor: not-allowed; }
    .outcomes { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 16px 0; }
    .outcomes .label { font-size: 13px; line-height: 18px; color: var(--ink-2); }
    .outcomes .num { font-size: 16px; font-weight: 600; }
    .outcomes-title { font-size: 13px; line-height: 18px; color: var(--ink-3); margin-top: 16px; }
    .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .primary, .secondary {
      all: unset; text-align: center; height: 48px; border-radius: 14px; font-weight: 600; cursor: pointer;
      font-variant-numeric: tabular-nums;
    }
    .primary { background: var(--crimson); color: var(--on-crimson); }
    .primary:hover { background: var(--crimson-press); }
    .secondary { background: var(--sunk); color: var(--ink); }
    .primary:disabled, .secondary:disabled { opacity: 0.55; cursor: progress; }
    .minimum { font-size: 13px; line-height: 18px; color: var(--ink-3); margin-top: 8px; text-align: right; }
    .said { font-size: 16px; line-height: 24px; white-space: pre-line; margin: 0 0 8px; }
    .inline-error { font-size: 14px; line-height: 20px; color: var(--loss); margin-top: 8px; }
    .reason { font-size: 14px; line-height: 20px; color: var(--ink-2); margin-top: 4px; }

    .problem { margin-top: 16px; font-size: 14px; line-height: 20px; color: var(--ink-2); }
    .problem .inline-error { margin: 0 0 8px; }
    .problem .text-button.strong { display: inline-block; margin-top: 8px; }
    code {
      display: block; margin: 8px 0; padding: 12px; border-radius: 8px; background: var(--sunk); color: var(--ink);
      font: 13px/18px ui-monospace, "SF Mono", Menlo, monospace; user-select: all;
    }
    .links { display: flex; justify-content: space-between; gap: 16px; margin-top: 12px; }
    .text-button {
      all: unset; cursor: pointer; font-size: 14px; line-height: 20px; font-weight: 500; color: var(--ink-2);
      padding: 12px 0; border-radius: 8px;
    }
    .text-button:hover:not(:disabled) { color: var(--ink); }
    .text-button:disabled { opacity: 0.5; cursor: default; }
    .text-button.strong { color: var(--ink); text-decoration: underline; text-underline-offset: 3px; padding: 0; }
  `;

  const closeIcon = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;

  const drawer = (() => {
    const host = document.createElement("div");
    host.setAttribute(TAG, "drawer");
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>${drawerCss}</style><div class="root" hidden>
      <div class="backdrop" data-action="close"></div>
      <section class="sheet" role="dialog" aria-modal="true" aria-label="bluff ticket" tabindex="-1"></section></div>`;
    const shell = root.querySelector(".root");
    const sheet = root.querySelector(".sheet");
    let mounted = false;

    /** Takes already read, by permalink: a second open of the same post doesn't read it again. */
    const read = new Map();
    let state = null;
    let opener = null;
    let generation = 0;
    let origin = "http://127.0.0.1:3000";

    const send = (message) => new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (reply) => {
          resolve(chrome.runtime.lastError || !reply
            ? { ok: false, kind: "reload", error: "bluff was updated. reload this page." }
            : reply);
        });
      } catch {
        resolve({ ok: false, kind: "reload", error: "bluff was updated. reload this page." });
      }
    });

    /** X's own theme, from its page background: dark (dim or lights out) or light. */
    function xIsDark() {
      const [r, g, b] = (getComputedStyle(document.body).backgroundColor.match(/\d+/g) ?? [255, 255, 255]).map(Number);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
    }

    async function open(post, from) {
      if (!mounted) {
        document.documentElement.append(host);
        mounted = true;
      }
      opener = from;
      shell.classList.toggle("dark", xIsDark());
      shell.hidden = false;
      const mine = ++generation;
      state = { post, phase: "loading", take: null, amount: 20, acting: null, said: null, actError: null, copied: false };
      render();
      sheet.focus();
      origin = (await send({ type: "origin" })).origin ?? origin;
      if (!post.text || post.text.length < 3) {
        state = { ...state, phase: "error", error: { kind: "empty", error: "this post has no words for bluff to read." } };
        return render();
      }
      const known = read.get(post.url);
      const reply = known ? { ok: true, data: known } : await send({
        type: "submit", take: { text: post.text, source: "x", authorName: post.handle, url: post.url },
      });
      if (mine !== generation) return;
      if (!reply.ok) {
        state = { ...state, phase: "error", error: reply };
        return render();
      }
      read.set(post.url, reply.data);
      const take = reply.data;
      const enabled = presetsFor(take).filter((n) => n >= (take.minCallUsd ?? 0));
      const preferred = take.previewUsd && enabled.includes(take.previewUsd) ? take.previewUsd : enabled[0] ?? 20;
      state = { ...state, phase: "ready", take, amount: preferred };
      render();
    }

    function close() {
      if (shell.hidden) return;
      generation++;
      shell.hidden = true;
      opener?.focus();
    }

    /** $10 / $20 / $50, plus the minimum itself when it's over $50. */
    function presetsFor(take) {
      const minimum = take?.minCallUsd ?? 0;
      return minimum > PRESETS.at(-1) ? [...PRESETS, Math.ceil(minimum)] : PRESETS;
    }

    function authorRow(post) {
      return `<div class="meta">${esc(post.handle)} · <a href="${esc(post.url)}" target="_blank" rel="noopener">x</a></div>`;
    }

    function ticket() {
      const { post, phase, take } = state;
      const quote = take?.quote ?? post.text;
      let body = "";
      if (phase === "loading") {
        body = `<div class="meta">bluff is reading it…</div><div class="skeleton"></div><div class="skeleton short"></div>`;
      } else if (phase === "ready" && (!take.legs.length || take.noOfferReason)) {
        body = `<div class="meta">${esc(beliefLine(take.beliefs[0]))}</div>
          <p class="reason">${esc(take.noOfferReason ?? "no market for this one yet.")}</p>`;
      } else if (phase === "ready") {
        body = `<div class="meta">${esc(beliefLine(take.beliefs[0]))}</div><hr class="rule">${legs(take)}
          <hr class="rule" data-tear>${stub(take)}`;
      }
      return `<article class="ticket">${authorRow(post)}<p class="quote">“${esc(quote)}”</p>${body}</article>`;
    }

    function legs(take) {
      const split = shares(take.legs, state.amount);
      return `<div class="legs">${take.legs.map((leg, i) => `<div class="leg">
          <span class="leg-label">${esc(leg.label)}</span><span class="num leg-label">${dollars(split[i])}</span>
          <span class="leg-detail">${esc(venueOf(leg))}${leg.reason ? ` · ${esc(leg.reason)}` : ""}</span>
        </div>`).join("")}</div>`;
    }

    function outcomes(take) {
      const payoff = take.payoff;
      if (!payoff || !take.previewUsd) return "";
      const scale = state.amount / take.previewUsd;
      const at = (kind) => (payoff.scenarios.find((s) => s.kind === kind)?.pnlUsd ?? 0) * scale;
      const rough = state.amount === take.previewUsd ? "" : " · roughly";
      return `<div class="outcomes-title">if you call ${whole(state.amount)}${rough}</div>
        <div class="outcomes">
          <div><div class="label">right</div>${signed(at("thesis_hits"))}</div>
          <div><div class="label">flat</div>${signed(at("flat"))}</div>
          <div><div class="label">max loss</div>${signed(-payoff.maxLossUsd * scale)}</div>
        </div>`;
    }

    function stub(take) {
      const presets = presetsFor(take);
      const minimum = take.minCallUsd ?? 0;
      const keys = presets.map((n) => `<button type="button" class="preset" data-action="amount" data-amount="${n}"
        aria-pressed="${n === state.amount}" ${n < minimum ? "disabled" : ""}>${whole(n)}</button>`).join("");
      const amount = whole(state.amount);
      const action = state.said
        ? `<p class="said">${esc(state.said)}</p>
           <button type="button" class="text-button strong" data-action="dashboard">see it on your dashboard</button>`
        : `<div class="pair">
             <button type="button" class="primary" data-action="act" data-side="call" ${state.acting ? "disabled" : ""}>
               ${state.acting === "call" ? "calling…" : `call ${amount}`}</button>
             <button type="button" class="secondary" data-action="act" data-side="fade" ${state.acting ? "disabled" : ""}>
               ${state.acting === "fade" ? "fading…" : `fade ${amount}`}</button>
           </div>
           ${state.actError ? `<p class="inline-error" role="alert">${esc(state.actError)}</p>` : ""}
           ${minimum ? `<div class="minimum">min ${whole(minimum)}</div>` : ""}`;
      return `<div class="presets" style="--count:${presets.length}" role="group" aria-label="amount">${keys}</div>
        ${outcomes(take)}${action}`;
    }

    function problem() {
      const { error } = state;
      if (error.kind === "unreachable") {
        return `<div class="problem" role="alert"><p class="inline-error">${esc(error.error)}</p>
          start it from the bluff folder:<code>npm run start -w server</code>
          or point the extension at your server from its popup.
          <div><button type="button" class="text-button strong" data-action="retry">try again</button></div></div>`;
      }
      const retry = error.kind === "refused" || error.kind === "permission"
        ? `<div><button type="button" class="text-button strong" data-action="retry">try again</button></div>` : "";
      return `<div class="problem" role="alert"><p class="inline-error">${esc(error.error)}</p>${retry}</div>`;
    }

    function render() {
      const focused = root.activeElement?.dataset?.action;
      const focusedAmount = root.activeElement?.dataset?.amount;
      const ready = state.phase === "ready";
      sheet.innerHTML = `<div class="top">${lockup(shell.classList.contains("dark"))}
          <button type="button" class="icon-button" data-action="close" aria-label="close">${closeIcon}</button></div>
        ${ticket()}
        ${state.phase === "error" ? problem() : ""}
        <div class="links">
          <button type="button" class="text-button" data-action="card" ${ready ? "" : "disabled"}>open card ↗</button>
          <button type="button" class="text-button" data-action="copy" ${ready ? "" : "disabled"} aria-live="polite">
            ${state.copied ? "copied" : "copy for imessage / telegram"}</button>
        </div>`;
      placeTear();
      if (focused) {
        const selector = focusedAmount ? `[data-amount="${focusedAmount}"]` : `[data-action="${focused}"]`;
        sheet.querySelector(selector)?.focus();
      }
    }

    /** Puts the ticket's notches on its tear line, the hairline above the stub. */
    function placeTear() {
      const ticketNode = sheet.querySelector(".ticket");
      const tear = sheet.querySelector("[data-tear]");
      if (ticketNode && tear) ticketNode.style.setProperty("--tear", `${tear.offsetTop}px`);
    }

    async function act(side) {
      const take = state.take;
      if (!take || state.acting) return;
      const mine = generation;
      state = { ...state, acting: side, actError: null };
      render();
      const reply = await send({ type: "act", id: take.id, side, amountUsd: state.amount });
      if (mine !== generation) return;
      state = reply.ok
        ? { ...state, acting: null, said: reply.data.message }
        : { ...state, acting: null, actError: reply.kind === "unreachable" ? `${reply.error} is the server still running?` : reply.error };
      render();
    }

    async function copy() {
      const take = state.take;
      if (!take) return;
      const text = `“${take.quote}” — ${state.post.handle}\n${origin}/t/${take.id}`;
      let done = false;
      try {
        await navigator.clipboard.writeText(text);
        done = true;
      } catch {
        const area = document.createElement("textarea");
        area.value = text;
        root.append(area);
        area.select();
        done = document.execCommand("copy");
        area.remove();
      }
      if (!done) return;
      const mine = generation;
      state = { ...state, copied: true };
      render();
      setTimeout(() => {
        if (mine !== generation || !state.copied) return;
        state = { ...state, copied: false };
        render();
      }, 1_600);
    }

    root.addEventListener("click", (event) => {
      const target = event.target.closest?.("[data-action]");
      if (!target || target.disabled) return;
      const action = target.dataset.action;
      if (action === "close") close();
      else if (action === "retry") open(state.post, opener);
      else if (action === "amount") {
        state = { ...state, amount: Number(target.dataset.amount), actError: null };
        render();
      } else if (action === "act") act(target.dataset.side);
      else if (action === "card") send({ type: "open", path: `/t/${encodeURIComponent(state.take.id)}` });
      else if (action === "dashboard") send({ type: "open", path: "/dashboard" });
      else if (action === "copy") copy();
    });
    // X has single-key shortcuts (l likes, r replies): keys pressed in the drawer stay in the drawer.
    host.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key !== "Tab") return;
      // Focus stays in the drawer while it's open.
      const stops = [...sheet.querySelectorAll("button:not(:disabled), a[href]")];
      const at = stops.indexOf(root.activeElement);
      const next = event.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : (at === stops.length - 1 ? 0 : at + 1);
      event.preventDefault();
      stops[next]?.focus();
    });
    window.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || shell.hidden) return;
      event.stopPropagation();
      close();
    }, true);
    root.querySelector(".backdrop").addEventListener("wheel", (event) => event.preventDefault(), { passive: false });
    new ResizeObserver(placeTear).observe(sheet);

    return { open };
  })();
})();
