import { useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from "react";
import avatar from "../../../docs/brand/bluff-avatar.svg";
import nod from "../../../docs/brand/bluff-nod.svg";
import smirk from "../../../docs/brand/bluff-smirk.svg";
import { BrandHeader } from "../components/BrandHeader.tsx";
import { ConvictionSplit, ConvictionTicket } from "../components/ConvictionTicket.tsx";
import { HalftoneEye, type IrisView } from "../components/HalftoneEye.tsx";
import { HalftoneWordmark } from "../components/HalftoneWordmark.tsx";
import { PayoffScrubber } from "../components/PayoffScrubber.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { ago, describeFor, legDetail, NO_OFFER, readOf } from "../lib/cards.ts";
import { curveAt, legShares, pnlAt, usd } from "../lib/payoff.ts";
import {
  fetchBoard, fetchPublicTakes, fetchReceipt, PublicApiError, submitPublicTake,
  type PayoffView, type PublicBoardResponse, type PublicReceiptResponse, type PublicTakeResponse,
} from "../public-api.ts";
import "../landing.css";

const SECTIONS = [
  { label: "how it works", href: "#lp-thread" },
  { label: "studio", href: "#lp-studio" },
  { label: "proof", href: "#lp-proof" },
];
const SETUP = { label: "get bluff", href: "/setup" };
const DASHBOARD = { label: "dashboard", href: "/dashboard" };
const BOARD_ID = "demo-harbor-crew";
const BOARD_HREF = `/g/${BOARD_ID}`;
const FOOTER_LINKS = [
  { label: "demo", href: "/demo" },
  DASHBOARD,
  { label: "board", href: BOARD_HREF },
  { label: "setup", href: "/setup" },
  { label: "access", href: "/access" },
];

export function Landing() {
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        target.setAttribute("data-lp-entered", "");
        observer.unobserve(target);
      }
    }, { threshold: 0.14 });
    page.current?.querySelectorAll("[data-lp-reveal]").forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={page} id="lp-top" className="lp brand brand-dark">
      <BrandHeader night landingSections={SECTIONS} links={[DASHBOARD]} action={SETUP} />
      <main>
        <Intro />
        <Studio />
        <Proof />
        <OpenTakes />
        <section data-lp-reveal className="lp-wrap lp-chapter lp-close" aria-labelledby="lp-close-title">
          <h2 id="lp-close-title" className="lp-display">add bluff to the group.</h2>
          <p className="lp-lede">takes, trades, receipts, and group tabs — one contact, no app.</p>
          <div className="lp-actions lp-arrive">
            <a className="lp-pill" href={SETUP.href}>{SETUP.label}</a>
            <a className="lp-pill lp-pill-outline" href="/demo">try the demo</a>
          </div>
        </section>
      </main>
      <footer data-lp-reveal className="lp-wrap lp-footer">
        <div className="lp-footer-row">
          <nav aria-label="site">
            {FOOTER_LINKS.map(({ href, label }) => <a key={href} href={href}>{label}</a>)}
          </nav>
        </div>
        <HalftoneWordmark className="lp-wordmark lp-arrive" />
        <div className="lp-footer-end">
          <small>© 2026 bluff</small>
          <span aria-hidden="true">·</span>
          <a href="#lp-top">back to top <Arrow up /></a>
        </div>
      </footer>
    </div>
  );
}

function Intro() {
  const opening = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const eyeSpace = useRef<HTMLDivElement>(null);
  const heroQuote = useRef<HTMLParagraphElement>(null);
  const chatQuote = useRef<HTMLParagraphElement>(null);
  const [enhanced, setEnhanced] = useState(false);
  const [view, setView] = useState<IrisView>("hero");
  const scene = useMemo(() => ({
    opening, stage, eyeSpace, heroQuote, chatQuote, onView: setView,
  }), []);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined" || !window.matchMedia || /jsdom/i.test(navigator.userAgent)) return;
    if (!document.createElement("canvas").getContext("2d")) return;
    const motion = window.matchMedia("(prefers-reduced-motion: no-preference) and (min-height: 660px)");
    const sync = () => {
      setView("hero");
      setEnhanced(motion.matches);
    };
    sync();
    motion.addEventListener("change", sync);
    return () => motion.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (enhanced && window.location.hash === "#lp-thread") {
      document.getElementById("lp-thread")?.scrollIntoView();
    }
  }, [enhanced]);

  return (
    <div className="lp-opening" ref={opening} data-iris={enhanced ? view : undefined}>
      {enhanced && <span id="lp-thread" className="lp-thread-anchor" tabIndex={-1} />}
      <div className="lp-scene" ref={stage}>
        <HalftoneEye className="lp-eye" scene={enhanced ? scene : undefined} />
        <section className="lp-hero" aria-labelledby="lp-title" inert={enhanced && view !== "hero"}>
          <div className="lp-eye-space" ref={eyeSpace} aria-hidden="true" />
          <div className="lp-wrap lp-hero-content">
            <h1 id="lp-title" className="lp-display"><span>say it.</span><span>bluff settles it.</span></h1>
            <p className="lp-hero-quote" ref={heroQuote}>“{FED_TAKE}”</p>
            <div className="lp-hero-details">
              <p className="lp-lede">one contact for your imessage or telegram group. ask what's moving, back a take in one reply, split a tab — no app.</p>
              <div className="lp-actions">
                <a className="lp-pill" href="/demo">try the demo</a>
                <a className="lp-pill lp-pill-outline" href="#lp-proof">see a receipt</a>
              </div>
              <a className="lp-skip-chat" href="#lp-thread">skip to the demo chat</a>
              <Partners />
            </div>
          </div>
        </section>
        <Thread animated={enhanced} view={view} quoteRef={chatQuote} />
      </div>
    </div>
  );
}

function Arrow({ up = false }: { up?: boolean }) {
  return (
    <svg className="lp-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d={up ? "M8 13V3m-4 4 4-4 4 4" : "M3 8h10M9 4l4 4-4 4"} />
    </svg>
  );
}

const FED_TAKE = "fed cuts rates in december, lock it";
const DEV_TAKE = { from: "dev", text: FED_TAKE } as const;
const FED_REPLY = { from: "bluff", text: "back it then — yes 63¢ on jupiter, max loss is what you call." } as const;
const STEPS = [
  { label: "1. ask bluff", detail: "bluff prices the take", messages: [DEV_TAKE, FED_REPLY] },
  { label: "2. back it", detail: "friends put money behind it", messages: [
    DEV_TAKE, FED_REPLY,
    { from: "sam", text: "call 10" },
    { from: "maya", text: "fade 10" },
  ] },
  { label: "3. settled", detail: "bluff names who was right", messages: [
    DEV_TAKE,
    { from: "bluff", text: "25 bps cut. sam ▲ +$5.58, maya ▼ −$10. dev, two for two and still $0 down. all talk." },
  ] },
];
const STEP_MS = 6500;

function Thread({ animated, view, quoteRef }: { animated: boolean; view: IrisView; quoteRef: RefObject<HTMLParagraphElement | null> }) {
  const card = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(() => !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  const ready = !animated || view === "chat";
  const advancing = playing && visible && ready;
  const current = STEPS[ready ? step : 0]!;

  useEffect(() => {
    if (!card.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setVisible(Boolean(entry?.isIntersecting)), { threshold: 0.2 });
    observer.observe(card.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const pause = () => { if (motion?.matches) setPlaying(false); };
    motion?.addEventListener("change", pause);
    return () => motion?.removeEventListener("change", pause);
  }, []);

  useEffect(() => {
    if (!advancing) return;
    const timer = window.setTimeout(() => setStep((index) => (index + 1) % STEPS.length), STEP_MS);
    return () => window.clearTimeout(timer);
  }, [advancing, step]);

  return (
    <section id={animated ? undefined : "lp-thread"} className="lp-portal" aria-labelledby="lp-thread-title" inert={!ready}>
      <div className="lp-wrap lp-chapter lp-thread-chapter">
        <div className="lp-thread-intro">
          <h2 id="lp-thread-title" className="lp-display">add one contact.</h2>
          <p className="lp-lede">ask what's moving, dare a friend, or split a tab — right inside imessage.</p>
        </div>
        <div className="lp-thread">
          <div className="lp-steps" role="radiogroup" aria-label="walk through the chat">
            {STEPS.map(({ label, detail }, index) => (
              <label key={label} className="lp-step">
                <input
                  type="radio"
                  name="lp-chat-step"
                  checked={step === index}
                  aria-labelledby={`lp-step-label-${index}`}
                  aria-describedby={`lp-step-detail-${index}`}
                  onClick={() => setPlaying(false)}
                  onChange={() => { setPlaying(false); setStep(index); }}
                />
                <span id={`lp-step-label-${index}`}>{label}</span>
                <small id={`lp-step-detail-${index}`}>{detail}</small>
              </label>
            ))}
          </div>
          <div className="lp-phone" ref={card}>
            <div className="lp-phone-head">
              <span>imessage · harbor crew · demo</span>
              <button className="lp-phone-toggle" type="button" aria-label={playing ? "pause chat autoplay" : "play chat automatically"} onClick={() => setPlaying((on) => !on)}>
                <svg className="lp-icon" viewBox="0 0 16 16" aria-hidden="true">
                  <path d={playing ? "M6 4v8m4-8v8" : "m6 4 6 4-6 4Z"} />
                </svg>
              </button>
            </div>
            <div className="lp-thread-body">
              <div className="lp-thread-system">
                <span className="lp-avatar lp-join-avatar" aria-hidden="true">
                  <img src={avatar} alt="" width={40} height={40} />
                </span>
                <span>sam added bluff to the group.</span>
              </div>
              <div className="lp-thread-messages" role="log" aria-label="demo group chat" aria-live={playing ? "off" : "polite"}>
                {current.messages.map(({ from, text }, index) => (
                  <div className={`lp-msg${from === "dev" ? " lp-msg-take" : from === "bluff" ? " lp-msg-bluff" : ""}`}
                    data-lp-message={index} key={text}>
                    {from === "bluff" ? (
                      <img className="lp-avatar" src={avatar} alt="" width={32} height={32} />
                    ) : (
                      <span className="lp-avatar" aria-hidden="true">{from[0]}</span>
                    )}
                    <div className="lp-msg-body">
                      <span className="lp-msg-name">{from}</span>
                      <p ref={from === "dev" ? quoteRef : undefined} className="lp-bubble">{text}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

const PRESETS = [
  { label: "nvda beats earnings", text: "nvda beats earnings" },
  { label: "btc rips to 110k", text: "btc rips to 110k" },
  { label: "fed cuts in dec", text: FED_TAKE },
];
const AMOUNTS = [10, 20, 50, 100] as const;

// A labeled, hypothetical 1x perp. Submitting the form always uses the public pricing API.
const STUDIO_EXAMPLE = {
  quote: "eth rallies this month",
  beliefs: [{ kind: "price", subject: "eth", direction: "up", stance: null, horizon: "this month", confidence: "medium", tell: null }],
  legs: [{ kind: "perp", label: "long eth", symbol: "ETH", side: "long", reason: "gains as eth rises." }],
  previewUsd: 20,
  payoff: {
    totalCostUsd: 20, maxLossUsd: 20, scenarios: [],
    curve: { kind: "moves", points: [{ movePct: -40, pnlUsd: -8 }, { movePct: 0, pnlUsd: 0 }, { movePct: 60, pnlUsd: 12 }] },
  },
} satisfies Pick<PublicTakeResponse, "quote" | "beliefs" | "legs" | "previewUsd" | "payoff">;

function positiveRestMove(curve: PayoffView["curve"]) {
  if (curve.kind === "binary") return undefined;
  return [20, 30, 40, 50, 60].find((move) => pnlAt(curve.points, move) >= 0.005)
    ?? curve.points.find(({ movePct, pnlUsd }) => movePct >= -40 && movePct <= 60 && pnlUsd >= 0.005)?.movePct
    ?? 20;
}

function Studio() {
  const [text, setText] = useState("");
  const [take, setTake] = useState<PublicTakeResponse | null>(null);
  const [amount, setAmount] = useState<number>(20);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pricing = useRef(false);
  const field = useRef<HTMLInputElement>(null);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (pricing.current) return;
    const trimmed = text.trim();
    if (trimmed.length < 3 || trimmed.length > 280) {
      setError("a take is 3 to 280 characters.");
      return;
    }
    pricing.current = true;
    setError(null);
    setBusy(true);
    try {
      const priced = await submitPublicTake({ text: trimmed, source: "web" });
      setTake(priced);
      const minimum = Math.max(20, priced.minCallUsd ?? 0);
      setAmount(AMOUNTS.find((preset) => preset >= minimum) ?? minimum);
    } catch (e) {
      setError(e instanceof PublicApiError && e.reason ? e.reason : "couldn't price that take. try again.");
    } finally {
      pricing.current = false;
      setBusy(false);
    }
  }

  const result = take ?? STUDIO_EXAMPLE;
  const minimum = take?.minCallUsd ?? 0;
  const shares = legShares(result, amount);
  const curve = curveAt(result, amount);

  return (
    <section data-lp-reveal id="lp-studio" className="lp-wrap lp-chapter" aria-labelledby="lp-studio-title">
      <h2 id="lp-studio-title" className="lp-display">type a take.</h2>
      <p className="lp-lede">priced on solana — phoenix 1x perps and jupiter prediction odds.</p>
      <div className="lp-studio">
        <form className="lp-take-form" onSubmit={onSubmit}>
          <label htmlFor="lp-take" className="lp-sr-only">your take</label>
          <input ref={field} id="lp-take" value={text} maxLength={280} autoComplete="off" placeholder="say what you believe"
            onChange={(event) => setText(event.target.value)} />
          <button type="submit" className="lp-pill" disabled={busy}>{busy ? "pricing…" : "price it"}</button>
        </form>
        <div className="lp-presets" aria-label="example takes" role="group">
          {PRESETS.map(({ label, text: preset }) => (
            <button key={label} type="button" className="lp-pill lp-pill-outline" onClick={() => { setText(preset); field.current?.focus(); }}>{label}</button>
          ))}
        </div>
        {error && <p className="lp-error" role="alert">{error}</p>}
        <div className="lp-studio-result" aria-busy={busy}>
          <ConvictionTicket
            className="lp-studio-ticket lp-arrive"
            author={take && take.source !== "web" ? take.authorName : "you"}
            authorAvatar="initial"
            meta={take ? `${take.source} · ${ago(take.createdAt, Date.now())}` : "example"}
            quote={result.quote}
            read={readOf(result)}
            legs={result.legs.map((leg, i) => ({ label: leg.label, detail: legDetail(leg), share: shares ? usd(shares[i]!) : undefined }))}
            stub={
              <p className="ticket-note">
                {!take ? "modeled payoff · demo, no real money" : result.legs.length
                  ? "call or fade in your group chat."
                  : NO_OFFER[take.noOfferReason ?? ""] ?? "no basket for this one right now."}
                {take?.receiptId && <>{" "}<span className="lp-inline-receipt">·&nbsp;<a className="b-link" href={`/r/${encodeURIComponent(take.receiptId)}`}>receipt</a></span></>}
              </p>
            }
          />
          {curve && (
            <div className="lp-payoff-panel lp-arrive lp-arrive-later">
              {minimum > AMOUNTS[3] ? (
                <p className="lp-minimum">minimum call {usd(minimum)}</p>
              ) : (
                <Segmented label="amount" options={AMOUNTS.map((a) => ({ value: a, label: `$${a}`, disabled: a < minimum }))} value={amount} onChange={setAmount} />
              )}
              <PayoffScrubber key={take?.id ?? "example"} curve={curve} maxLossUsd={amount} describe={describeFor(result)} restMove={positiveRestMove(curve)} />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

const SAMPLE_AT = Date.UTC(2026, 10, 13, 21, 14, 7);
const SAMPLE_PAYLOAD = JSON.stringify({
  at: SAMPLE_AT,
  beliefId: "example",
  claim: "25 bps cut in december",
  confidence: "medium",
  direction: null,
  groupHash: "0000000000000000",
  horizon: "december",
  kind: "event",
  memberHash: "0000000000000000",
  quote: FED_TAKE,
  stance: "yes",
  subject: null,
  version: 2,
});
const SAMPLE_HASH = "c2801fd2da03feec58e9b3734a551aefe84f840fbdbec71cb9f6683165db7a3c";
const SAMPLE_SCORES = [
  { name: "sam", pnlLabel: "+$5.58", pnlDirection: "up" },
  { name: "maya", pnlLabel: "−$10", pnlDirection: "down" },
] as const;
const UTC = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" });

function Proof() {
  const [board, setBoard] = useState<PublicBoardResponse | null>(null);
  const [proof, setProof] = useState<{ receipt: PublicReceiptResponse; href: string } | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const data = await fetchBoard(BOARD_ID, null);
        if (!active) return;
        setBoard(data);
        const latestTalk = data.allTalk[0]?.latestQuote.trim().toLowerCase();
        const candidate = data.receipts.find(({ quote }) => quote.trim().toLowerCase() !== latestTalk);
        if (!candidate) return;
        const receipt = await fetchReceipt(candidate.shortHash);
        if (active) setProof({ receipt, href: candidate.url });
      } catch {
        // The static demo remains readable if the showcase is unavailable.
      }
    }
    void load();
    return () => { active = false; };
  }, []);

  const scores = board?.leaderboard.slice(0, 3) ?? SAMPLE_SCORES;
  return (
    <section data-lp-reveal id="lp-proof" className="lp-wrap lp-chapter" aria-labelledby="lp-proof-title">
      <h2 id="lp-proof-title" className="lp-display">every take leaves a receipt.</h2>
      <p className="lp-lede">hashed the second it's said, scored against the market — money down or not.</p>
      <div className="lp-proof-grid">
        <div className="lp-proof-side lp-arrive">
          {proof || board?.allTalk[0]?.latestQuote.trim().toLowerCase() !== FED_TAKE ? (
            <ReceiptTicket key={proof?.receipt.commitmentHash ?? "sample"} receipt={proof?.receipt} />
          ) : <p className="lp-score-empty">no other receipt to show yet.</p>}
          {proof && <a className="lp-text-link" href={proof.href}>open this receipt <Arrow /></a>}
        </div>
        <div className="lp-proof-side lp-arrive lp-arrive-later">
          <section className="lp-score" aria-labelledby="lp-score-title">
            <header className="lp-score-head">
              <h3 id="lp-score-title">{board?.groupLabel ?? "harbor crew"}</h3>
              <span>demo</span>
            </header>
            {scores.length ? (
              <ol className="lp-score-rows">
                {scores.map(({ name, pnlDirection, pnlLabel }, index) => (
                  <li key={name}>
                    <span className="lp-score-rank num">{index + 1}</span>
                    <span className="lp-avatar" aria-hidden="true">{name[0]}</span>
                    <strong>{name}</strong>
                    <span className={`lp-score-pnl num tone-${pnlDirection === "up" ? "gain" : pnlDirection === "down" ? "loss" : "flat"}`}>
                      {pnlLabel.replace(/^-/, "−")}
                    </span>
                  </li>
                ))}
              </ol>
            ) : <p className="lp-score-empty">no one's on the board yet.</p>}
            <div className="lp-score-replies">
              <div><img className="lp-avatar" src={smirk} alt="" width={32} height={32} /><p>dev. two for two and not a dollar on either. all talk.</p></div>
              <div><img className="lp-avatar" src={nod} alt="" width={32} height={32} /><p>fine. you called it.</p></div>
            </div>
          </section>
          <a className="lp-text-link" href={BOARD_HREF}>see the full group board <Arrow /></a>
        </div>
      </div>
    </section>
  );
}

function ReceiptTicket({ receipt }: { receipt?: PublicReceiptResponse }) {
  const [check, setCheck] = useState<"idle" | "checking" | "verified" | "mismatch" | "unavailable">("idle");
  const hash = receipt?.commitmentHash ?? SAMPLE_HASH;
  const payload = receipt ? receipt.canonicalPayloadJson : SAMPLE_PAYLOAD;
  const at = new Date(receipt?.beliefAt ?? SAMPLE_AT);
  const stamped = receipt?.status === "stamped" && receipt.onChainVerified === true && receipt.hashValid;

  async function verify() {
    if (!payload || !globalThis.crypto?.subtle) {
      setCheck("unavailable");
      return;
    }
    setCheck("checking");
    try {
      const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
      const actual = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const matches = actual === hash && (!receipt || receipt.memoText === `bluff:v1:${actual}`);
      setCheck(matches ? "verified" : "mismatch");
    } catch {
      setCheck("unavailable");
    }
  }

  const status = check === "checking" ? "checking hash…"
    : check === "mismatch" ? "sha-256 mismatch"
    : check === "unavailable" ? "browser sha-256 unavailable"
    : stamped ? "verified on solana"
    : check === "verified" ? "hash verified · demo receipt"
    : receipt?.status === "stamped" ? "solana stamp · verification unavailable"
    : receipt?.status === "failed" ? "demo · solana stamp failed"
    : "demo · not stamped on solana";

  return (
    <article className="lp-receipt ticket" aria-label="demo receipt">
      <div className="ticket-body">
        <header className="lp-receipt-head">
          <img className="lp-avatar" src={avatar} alt="" width={32} height={32} />
          <strong>{receipt?.memberName ?? "dev"}</strong>
        </header>
        <dl className="lp-receipt-rows">
          <div><dt>the take</dt><dd>“{receipt?.quote ?? FED_TAKE}”</dd></div>
          <div><dt>said</dt><dd><time dateTime={at.toISOString()}>{UTC.format(at).toLowerCase()} utc</time></dd></div>
          <div><dt>market</dt><dd>{receipt ? receipt.claim ?? receipt.subject ?? receipt.kind : "25 bps cut in december · yes 63¢"}</dd></div>
          <div><dt>sha-256</dt><dd><code>{hash}</code></dd></div>
        </dl>
      </div>
      <div className="ticket-stub lp-receipt-stub">
        {payload && <button className="lp-pill lp-pill-outline" type="button" disabled={check === "checking"} onClick={() => void verify()}>verify sha-256</button>}
        <span role="status">
          {(check === "verified" || (check === "idle" && stamped)) && (
            <svg className="lp-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8 3 3 6-6" /></svg>
          )}
          {status}
        </span>
      </div>
    </article>
  );
}

function OpenTakes() {
  const [takes, setTakes] = useState<PublicTakeResponse[] | "unavailable" | null>(null);

  useEffect(() => {
    let active = true;
    fetchPublicTakes().then(
      (result) => { if (active) setTakes(result.takes); },
      () => { if (active) setTakes("unavailable"); },
    );
    return () => { active = false; };
  }, []);

  return (
    <section data-lp-reveal id="public-takes" className="lp-wrap lp-chapter" aria-labelledby="lp-takes-title">
      <h2 id="lp-takes-title" className="lp-display">open takes.</h2>
      {Array.isArray(takes) && takes.length ? (
        <ul className="lp-rail lp-arrive">
          {takes.slice(0, 3).map((take) => (
            <li key={take.id}>
              <a className="lp-take-link" href={`/t/${encodeURIComponent(take.id)}`}>
                <ConvictionTicket
                  author={take.authorName}
                  authorAvatar="initial"
                  meta={`${take.source} · ${ago(take.createdAt, Date.now())}`}
                  quote={take.quote}
                  clamp
                  legs={take.legs.map((leg) => ({ label: leg.label, detail: legDetail(leg) }))}
                  stub={take.callersCount + take.fadersCount > 0 ? <ConvictionSplit callers={take.callersCount} faders={take.fadersCount} /> : undefined}
                />
                <Arrow />
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="lp-lede lp-arrive" role="status">
          {takes === "unavailable" ? "public takes are unavailable right now." : takes ? "no public takes yet." : "loading public takes…"}
        </p>
      )}
    </section>
  );
}

function Partners() {
  return (
    <ul className="lp-partners" aria-label="platforms and partners">
      <li>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4.5 4h19L19.5 8H.5zM.5 10h19l4 4h-19zM4.5 16h19l-4 4H.5z" />
        </svg>
        solana
      </li>
      <li>
        <svg viewBox="0 0 120 131" aria-hidden="true">
          <path d="M119.55 125.54l-4.94 5.02c-11-8.21-21.87-17.34-34.41-23.18-16.41-7.64-29.07-6.24-44.75 2.1C24.58 115.25 14.86 123.18 5.07 130.55L0 125.59l59.76-55.39zM5 0c9.8 7.38 19.36 15.28 30.22 21.09 17.31 9.26 30.66 9.58 48.14.46C94.54 15.72 104.55 7.6 114.54 0l5.06 5.06L59.85 60.35.06 5.02z" />
        </svg>
        phoenix
      </li>
      <li>
        <svg viewBox="3 3 18 18" aria-hidden="true">
          <path d="M4.72 16.92a9.4 9.4 0 0 0 6.48 3.62c-1.39-2.02-3.95-3.45-6.48-3.62zM9.99 15.36c-2.31-1.29-4.81-1.62-6.6-1.03.17.55.4 1.08.68 1.58 3.12-.07 6.88 2.03 8.36 4.68.6-.02 1.19-.09 1.77-.22-.36-1.78-1.9-3.71-4.21-5.01zM21 10.12a9.22 9.22 0 0 0-11.4-6.37c3.97.47 9.01 3.29 11.4 6.37z" />
          <path d="M18.12 14.34c-2.03-3.26-7.29-6.19-11.23-6.28-1.72-.04-3.01.44-3.54 1.32l-.14.51c4.22-1.6 11.81 1.8 14.23 6.07.46.81.74 1.61.85 2.37l.4-.37c.53-.88.32-2.2-.57-3.62zM11.62 12.67C8.35 10.84 4.74 10.55 3 11.83c0 .4.04.8.09 1.19 4.65-1.35 11.26 2.16 12.43 6.95.39-.14.77-.31 1.13-.51.29-2.08-1.76-4.96-5.03-6.79zM19.8 11.63c-2.06-3.25-7.33-6.21-11.3-6.32-1.5-.04-2.66.31-3.26.97 5.03-.82 13.56 3.97 15.31 8.56.3-.83.03-1.97-.75-3.21z" />
        </svg>
        jupiter
      </li>
      <li>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c5.5 0 10 3.8 10 8.5S17.5 20 12 20c-1.1 0-2.2-.2-3.2-.4L4 22l1.2-4.2C3.2 16.2 2 14 2 11.5 2 6.8 6.5 3 12 3Z" /></svg>
        imessage
      </li>
      <li>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m2 11 19-7-4 16-5.2-4.2L9 19l.6-5.2L18 7.5l-10 5.2L2 11Z" /></svg>
        telegram
      </li>
    </ul>
  );
}
