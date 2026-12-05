// `/`: the judge's and the curious friend's page. Bluff is the group chat's receipts: every take is hashed, stamped on
// Solana and scored against the market, and money is the dare. So the page leads with the scoreboard: the demo crew's
// chat from a take to its verdict, beside their live board (who's up, and who's all talk). Then the verdicts Bluff
// posts when the market answers, the receipt that keeps everyone honest, a studio to back your own take (with the
// live markets under it), public takes to call or fade, and why the money is safe.
// Surfaces alternate: obsidian stage, bone verdicts, obsidian receipt, bone studio, felt arena, bone safety. The
// studio opens on a take the server already priced (the arena's), so the first card a visitor prices is live without
// the page writing a take on every view.
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import avatar from "../../../docs/brand/bluff-avatar.svg";
import nod from "../../../docs/brand/bluff-nod.svg";
import smirk from "../../../docs/brand/bluff-smirk.svg";
import { BrandFooter } from "../components/BrandFooter.tsx";
import { BrandHeader } from "../components/BrandHeader.tsx";
import { ConvictionSplit, ConvictionTicket } from "../components/ConvictionTicket.tsx";
import { PayoffScrubber } from "../components/PayoffScrubber.tsx";
import { RivalryClash } from "../components/RivalryClash.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { TakeRoulette, type RouletteTake } from "../components/TakeRoulette.tsx";
import { ago, describeFor, legDetail, NO_OFFER, readOf } from "../lib/cards.ts";
import { curveAt, legShares, usd } from "../lib/payoff.ts";
import { actOnTake, listTakes, sampleArena, sampleTake, submitTake, type Loaded, type Take } from "../lib/takes-client.ts";
import { demoGroupId, fetchBoard, fetchLiveMarkets, type LiveMarketsResponse, type PolicySummary, type PublicBoardResponse } from "../public-api.ts";
import "../landing.css";

type ArenaState = Loaded<Take[]> & { updatedAt: number };
type BoardState = { data: PublicBoardResponse; live: boolean };

/** A take to price in the studio, from the markets strip; `n` makes picking the same ticker twice price it again. */
interface Seed {
  text: string;
  n: number;
}

export function Landing() {
  const [arena, setArena] = useState<ArenaState>(() => {
    const now = Date.now();
    return { data: sampleArena(now), live: false, updatedAt: now };
  });
  const [markets, setMarkets] = useState<LiveMarketsResponse | null>(null);
  const [board, setBoard] = useState<BoardState>(() => ({ data: SAMPLE_BOARD, live: false }));
  const [seed, setSeed] = useState<Seed | null>(null);

  useEffect(() => {
    let alive = true;
    listTakes().then(
      (loaded) => alive && setArena(loaded),
      () => undefined,
    );
    fetchLiveMarkets().then(
      (live) => alive && Array.isArray(live.featuredPerps) && Array.isArray(live.featuredEvents) && live.policySummary && setMarkets(live),
      () => undefined,
    );
    fetchBoard(demoGroupId, null).then(
      (live) => alive && isBoard(live) && setBoard({ data: live, live: true }),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);

  function back(text: string) {
    setSeed((s) => ({ text, n: (s?.n ?? 0) + 1 }));
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    document.getElementById("lp-studio")?.scrollIntoView?.({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }

  return (
    <div className="lp brand">
      <BrandHeader dark />
      <main>
        <Stage board={board} onQuickTake={back} />
        <Group board={board} />
        <ReceiptBeat board={board} />
        <Studio arena={arena} seed={seed} skipQuote={(board.data.rivalries.find((r) => !r.settled) ?? board.data.rivalries[0])?.quote}>
          {markets && <Markets markets={markets} onBack={back} />}
        </Studio>
        <Arena arena={arena} />
        <Safety policy={markets?.policySummary ?? null} />
      </main>
      <BrandFooter />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Beat 1: the stage. The demo crew's chat, played once from dev's take to the verdict: sam and maya settle it with
// money, the market answers, and dev, right with nothing down, is all talk. Beside it, the crew's scoreboard. Anyone
// can step back to the take and replay it.

type Step = 0 | 1 | 2;

interface Line {
  from: "dev" | "sam" | "maya" | "bluff";
  text: string;
  step: Step;
}

/** The demo seed's own thread (server/src/http/demo-sandbox.ts openingScenario), Bluff's lines word for word. */
const THREAD: readonly Line[] = [
  { from: "dev", text: "fed cuts rates in december, lock it", step: 0 },
  { from: "bluff", text: "back it then", step: 0 },
  { from: "sam", text: "call 10", step: 1 },
  { from: "maya", text: "fade 10", step: 1 },
  { from: "bluff", text: "sam's in on 25 bps decrease, maya faded it for $10. settle it.", step: 1 },
  { from: "bluff", text: "25 bps decrease. sam +$5.58, maya -$10", step: 2 },
  { from: "bluff", text: 'dev. "the fed cuts rates in december" resolved yes. you were right, still $0 down. all talk.', step: 2 },
];

const STEPS = [
  { value: 0, label: "1. the take" },
  { value: 1, label: "2. the dare" },
  { value: 2, label: "3. the verdict" },
] as const;

/** Gap between messages arriving: the opening playthrough runs quicker than a step a visitor picks. */
const OPENING_GAP_MS = 260;
const STEP_GAP_MS = 480;

/**
 * It opens on the verdict inside the obsidian showcase frame, so the first viewport shows the whole loop (dev's take,
 * money on both sides, the market's answer, the all-talk line) beside the crew's scoreboard, plus a quick-take bar to
 * jump straight into the studio.
 */
function Stage({ board, onQuickTake }: { board: BoardState; onQuickTake: (text: string) => void }) {
  const [view, setView] = useState<{ step: Step; from: Step | -1 }>({ step: 2, from: 1 });
  const [quick, setQuick] = useState("");
  const { step } = view;
  const go = (next: Step) => setView((v) => ({ step: next, from: v.step }));
  const lines = THREAD.filter((l) => l.step <= step);
  const arriving = lines.filter((l) => l.step > view.from);

  function submitQuick(e: FormEvent) {
    e.preventDefault();
    const trimmed = quick.trim();
    if (!trimmed) return;
    onQuickTake(trimmed);
    setQuick("");
  }

  return (
    <section className="lp-stage brand-dark" aria-labelledby="lp-title">
      <div className="lp-wrap lp-stage-head">
        <h1 id="lp-title" className="lp-h1">bluff keeps the receipts.</h1>
        <p className="lp-lede">
          every take in your group chat gets stamped on solana and scored against the market. when you're sure, back it in one reply.
        </p>
        <div className="lp-hero-actions">
          <a className="btn btn-call lp-hero-cta" href="/demo">
            try the live demo
          </a>
          <a className="btn lp-hero-ghost" href="#lp-receipt">
            see the receipts
          </a>
        </div>
      </div>

      <div className="lp-wrap lp-stage-show">
        <div className="lp-stage-frame">
          <div className="lp-frame-bar">
            <div className="lp-frame-group">
              <img className="lp-frame-avatar" src={avatar} alt="" width={24} height={24} />
              <span className="lp-frame-name">harbor crew</span>
              <span className="lp-frame-meta">imessage · 4 members</span>
            </div>
            <Segmented label="walk through the chat" options={STEPS} value={step} onChange={(v) => go(v as Step)} className="lp-steps" />
            <a className="lp-frame-link" href="/demo">
              open playground ↗
            </a>
          </div>

          <div className="lp-stage-grid">
            <div className="lp-thread" aria-label="sample group chat" role="log">
              <div className="lp-thread-scroll" style={{ ["--gap" as string]: `${step === 2 && view.from === 1 ? OPENING_GAP_MS : STEP_GAP_MS}ms` }}>
                {lines.map((l, i) => {
                  const first = lines[i - 1]?.from !== l.from;
                  const last = lines[i + 1]?.from !== l.from;
                  const arriveIdx = arriving.indexOf(l);
                  return (
                  <div key={i} className={`lp-msg lp-msg-${l.from}${first ? "" : " lp-msg-cont"}${arriveIdx < 0 ? " lp-msg-settled" : ""}`} style={{ ["--i" as string]: Math.max(0, arriveIdx) }}>
                    {!last ? (
                      <span className="lp-msg-avatar lp-msg-spacer" aria-hidden="true" />
                    ) : l.from === "bluff" ? (
                      <img className="lp-msg-avatar" src={avatar} alt="" width={28} height={28} />
                    ) : (
                      <span className="lp-msg-avatar lp-msg-initial" aria-hidden="true">{l.from[0]}</span>
                    )}
                    <div className="lp-msg-body">
                      {first && <span className="lp-msg-name">{l.from}</span>}
                      <p className="lp-bubble">{l.text}</p>
                    </div>
                  </div>
                  );
                })}
              </div>
            </div>

            <div className="lp-stage-card">
              <Scoreboard board={board} />
            </div>
          </div>

          <form className="lp-frame-input" onSubmit={submitQuick}>
            <label htmlFor="lp-hero-take" className="lp-visually-hidden">
              put a take on the record
            </label>
            <input
              id="lp-hero-take"
              className="lp-frame-field"
              value={quick}
              onChange={(e) => setQuick(e.target.value)}
              placeholder="say a take the way you'd text it (e.g. sol breaks 250 this month)…"
              maxLength={280}
            />
            <button type="submit" className="lp-frame-submit" disabled={!quick.trim()}>
              try it ↗
            </button>
          </form>
        </div>
      </div>
    </section>
  );
}

/**
 * The crew's board as a ticket: hairline rows, each a rank, an initial, the name over how often they're right and
 * what they've put in, and their P&L as the row's figure. Money down above the tear; the top all-talk member below it.
 */
function Scoreboard({ board }: { board: BoardState }) {
  const { data, live } = board;
  const talk = data.allTalk[0];
  return (
    <article className="ticket brand" aria-labelledby="lp-score-title">
      <div className="ticket-body">
        <p className="lp-score-head">
          <span id="lp-score-title">scoreboard · {data.groupLabel}</span>
          <span className="lp-score-label">{live ? "demo" : "sample"}</span>
        </p>
        {data.leaderboard.length === 0 ? (
          <p className="ticket-line lp-score-none">no one's on the board yet.</p>
        ) : (
          <ol className="lp-score-rows" aria-labelledby="lp-score-title">
            {data.leaderboard.slice(0, 4).map((m, i) => {
              const pnl = signedLabel(m.pnlLabel);
              return (
                <li key={m.handleHash} className="lp-score-row">
                  <span className="lp-score-rank num">{i + 1}</span>
                  <span className="lp-score-avatar" aria-hidden="true">
                    {m.name[0]}
                  </span>
                  <span className="lp-score-who">
                    <span className="lp-score-line">
                      <span className="lp-score-name">{m.name}</span>
                      <span className={`lp-score-figure num tone-${pnl.tone}`}>{pnl.text}</span>
                    </span>
                    <span className="lp-score-sub num">
                      {m.hitRatePct === null ? "none scored" : `${m.hitRatePct}% right`} · {m.volumeLabel} in
                    </span>
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </div>
      <div className="ticket-stub">
        <p id="lp-talk-title" className="lp-score-head">
          all talk
        </p>
        {talk ? (
          <ul className="lp-score-rows" aria-labelledby="lp-talk-title">
            <li className="lp-score-row lp-score-talk">
              <span className="lp-score-avatar" aria-hidden="true">
                {talk.name[0]}
              </span>
              <span className="lp-score-who">
                <span className="lp-score-line">
                  <span className="lp-score-name">{talk.name}</span>
                  <span className="lp-score-figure num">$0 down</span>
                </span>
                <span className="lp-score-quote">“{talk.latestQuote}”</span>
                <span className="lp-score-sub num">
                  {talk.beliefsLogged} {talk.beliefsLogged === 1 ? "take" : "takes"} · {talk.hitRatePct === null ? "none scored" : `${talk.hitRatePct}% right`}
                </span>
              </span>
            </li>
          </ul>
        ) : (
          <p className="ticket-line lp-score-none">no all talk. everyone's put money down.</p>
        )}
      </div>
    </article>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Beat 2: the verdicts. The demo crew's board, live from the server: a take two friends put money on opposite sides
// of, and Bluff's verdicts once the market answers.

/** The demo crew's board as the server seeds it (demo-sandbox.ts openingScenario), for when it can't be reached. */
const SAMPLE_BOARD: PublicBoardResponse = {
  groupId: demoGroupId,
  groupLabel: "harbor crew",
  updatedAt: 0,
  cardPngUrl: "",
  leaderboard: [
    { handleHash: "s", name: "sam", pnlLabel: "+$16.45", pnlDirection: "up", volumeLabel: "$77.89", openCount: 3, closedCount: 2, hitRatePct: 75, beliefsLogged: 4 },
    { handleHash: "m", name: "maya", pnlLabel: "-$10", pnlDirection: "down", volumeLabel: "$10", openCount: 0, closedCount: 1, hitRatePct: 0, beliefsLogged: 1 },
    { handleHash: "j", name: "jo", pnlLabel: "-$10.64", pnlDirection: "down", volumeLabel: "$29.63", openCount: 1, closedCount: 1, hitRatePct: null, beliefsLogged: 0 },
  ],
  allTalk: [{ handleHash: "d", name: "dev", beliefsLogged: 2, hitRatePct: 100, latestQuote: "lowkey think eth rips this month", latestAt: 0 }],
  rivalries: [
    {
      offerId: "sample-btc", quote: "btc hits 100k this month, easy", subject: "btc", leader: "faders", settled: false, cardPngUrl: "",
      callers: [{ name: "jo", amountLabel: "$19.63", pnlLabel: "-$0.64" }], faders: [{ name: "sam", amountLabel: "$19.63", pnlLabel: "+$0.19" }],
    },
    {
      offerId: "sample-cpi", quote: "cpi prints hot, above 2.8 easy", subject: "above 2.8%", leader: "callers", settled: true, cardPngUrl: "",
      callers: [{ name: "sam", amountLabel: "$10", pnlLabel: "+$9.86" }], faders: [{ name: "jo", amountLabel: "$10", pnlLabel: "-$10" }],
    },
    {
      offerId: "sample-fed", quote: "fed cuts rates in december, lock it", subject: "25 bps decrease", leader: "callers", settled: true, cardPngUrl: "",
      callers: [{ name: "sam", amountLabel: "$10", pnlLabel: "+$5.58" }], faders: [{ name: "maya", amountLabel: "$10", pnlLabel: "-$10" }],
    },
  ],
  receipts: [],
};

/** What the board needs to draw; anything else (a static host's HTML, an error body) keeps the sample. */
function isBoard(value: unknown): value is PublicBoardResponse {
  const b = value as Partial<PublicBoardResponse> | null;
  return Boolean(b && Array.isArray(b.leaderboard) && Array.isArray(b.allTalk) && Array.isArray(b.rivalries) && (b.leaderboard.length > 0 || b.rivalries.length > 0));
}

/** The server's "+$0.19" and "-$10" as BRAND_KIT.md §7 prints them: "▲ +$0.19", "▼ −$10". */
function signedLabel(label: string): { text: string; tone: "gain" | "loss" | "flat" } {
  const bare = label.replace(/^[+\-−]/, "");
  if (label.startsWith("+")) return { text: `▲ +${bare}`, tone: "gain" };
  if (label.startsWith("-") || label.startsWith("−")) return { text: `▼ −${bare}`, tone: "loss" };
  return { text: bare, tone: "flat" };
}

type Rivalry = PublicBoardResponse["rivalries"][number];

const names = (side: Rivalry["callers"]) => side.map((p) => p.name).join(", ");

/** What a side put in, in dollars: "$19.63" and "$10" summed. */
const staked = (side: Rivalry["callers"]) => usd(side.reduce((sum, p) => sum + (Number(p.amountLabel.replace(/[^0-9.]/g, "")) || 0), 0));

/** The roast the demo's tracker posts on sam's tesla take (social/accountability.ts), word for word. */
const ROAST = {
  line: "sam. you said tsla dumps. it's up 12%. good thing you didn't put a dollar on it.",
  take: "tesla tanking this week",
};

function Group({ board }: { board: BoardState }) {
  const { data } = board;
  const rivalry = data.rivalries.find((r) => !r.settled) ?? data.rivalries[0];
  // A settled matchup the callers won, other than the take the stage plays: Bluff's nod goes to the winning caller.
  const wins = data.rivalries.filter((r) => r.settled && r.leader === "callers" && r.callers.length > 0);
  const won = wins.find((r) => r.quote !== THREAD[0]!.text) ?? wins[0];
  const winner = won?.callers[0];
  return (
    <section id="lp-group" className="lp-group" aria-labelledby="lp-group-title">
      <div className="lp-wrap">
        <div className="lp-group-head">
          <h2 id="lp-group-title" className="lp-h2">the market settles it.</h2>
        </div>
        <p className="lp-body lp-body-l">when the price moves or the event resolves, bluff says who was right. in the chat, by name.</p>

        {rivalry && (
          <div className="lp-clash-wrap">
            <RivalryClash
              quote={rivalry.quote}
              subject={rivalry.subject}
              caller={{
                name: names(rivalry.callers) || "jo",
                amountUsd: Number((staked(rivalry.callers) || "20").replace(/[^0-9.]/g, "")) || 20,
                sideLabel: `long ${rivalry.subject}`,
              }}
              fader={{
                name: names(rivalry.faders) || "sam",
                amountUsd: Number((staked(rivalry.faders) || "20").replace(/[^0-9.]/g, "")) || 20,
                sideLabel: `short ${rivalry.subject}`,
              }}
            />
          </div>
        )}

        <div className="lp-roasts">
          <Verdict face={smirk} line={ROAST.line} meta={<>“{ROAST.take}” · all talk</>} label="bluff calls out a bad take" />
          {won && winner && (
            <Verdict
              face={nod}
              line={`${winner.name}. fine. you called it.`}
              label="bluff credits a called shot"
              meta={
                <>
                  <span className={`num tone-${signedLabel(winner.pnlLabel).tone}`}>
                    {winner.name} {signedLabel(winner.pnlLabel).text}
                  </span>{" "}
                  on “{won.quote}”
                  {won.faders.map((f) => (
                    <span key={f.name} className={`num tone-${signedLabel(f.pnlLabel).tone}`}>
                      {" · "}
                      {f.name} {signedLabel(f.pnlLabel).text}
                    </span>
                  ))}
                </>
              }
            />
          )}
        </div>

        <div className="lp-group-actions">
          <a className="btn btn-ink" href="/demo">
            try the group chat
          </a>
          <a className="b-link" href={`/g/${demoGroupId}`}>
            see the full group board →
          </a>
        </div>
      </div>
    </section>
  );
}

/** One of Bluff's verdicts as it lands in the chat: its face for the outcome, the line, and what it was about. */
function Verdict(props: { face: string; line: string; meta: ReactNode; label: string }) {
  return (
    <figure className="lp-roast" aria-label={props.label}>
      <img className="lp-roast-face" src={props.face} alt="" width={56} height={56} />
      <div className="lp-roast-body">
        <span className="lp-msg-name">bluff</span>
        <blockquote className="lp-roast-line">
          <p>{props.line}</p>
        </blockquote>
        <figcaption className="lp-roast-meta">{props.meta}</figcaption>
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Beat 3: the receipt. Every take is hashed and stamped before the market moves; a demo receipt lets anyone check
// the hash themselves.

const MEMO_PROGRAM = "https://solscan.io/account/MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const SAMPLE_HASH = "ff208b5aafd3cc59cbd005d94723b1d74f22d01b62a1848fa19220173ef303c1";

function ReceiptBeat({ board }: { board: BoardState }) {
  // The demo's receipts are hashed, never stamped (its receipt service has no Solana key), so the link says demo.
  const demo = board.live ? board.data.receipts?.[0] : undefined;
  return (
    <section id="lp-receipt" className="lp-receipt brand-dark" aria-labelledby="lp-receipt-title">
      <div className="lp-wrap lp-receipt-grid">
        <div className="lp-receipt-copy">
          <h2 id="lp-receipt-title" className="lp-h2">every take leaves a receipt.</h2>
          <p className="lp-body lp-body-l">
            hashed the second it's said and stamped on solana, before the market moves. nobody gets to edit it after.
          </p>
          {demo && (
            <a className="b-link lp-receipt-link" href={demo.url}>
              open a demo receipt →
            </a>
          )}
        </div>

        <article className="ticket ticket-receipt brand" aria-label="sample receipt">
          <div className="ticket-body">
            <p className="lp-receipt-title">receipt · sample</p>
            <dl className="lp-receipt-rows">
              <div>
                <dt>the take</dt>
                <dd>“fed cuts rates in december, lock it” · dev</dd>
              </div>
              <div>
                <dt>said</dt>
                <dd className="num">13 nov 2026, 21:14:07 utc</dd>
              </div>
              <div>
                <dt>market then</dt>
                <dd className="num">yes 63¢ · 25 bps cut in december</dd>
              </div>
              <div>
                <dt>result</dt>
                <dd>resolved yes. right, $0 down. all talk.</dd>
              </div>
              <div>
                <dt>commitment</dt>
                <dd className="addr">sha-256 {SAMPLE_HASH}</dd>
              </div>
            </dl>
          </div>
          <div className="ticket-stub">
            <p className="lp-stamp">stamped on Solana via SPL Memo v2.</p>
            <p className="lp-stamp-links">
              <a className="b-link" href={MEMO_PROGRAM} target="_blank" rel="noreferrer">
                memo program on solscan ↗
              </a>
            </p>
          </div>
        </article>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// The markets strip, under the studio: what a call can go into right now, from the venues the studio prices with.
// A ticker prices a take on it in the studio above.

const TICKERS = 6;
const EVENTS = 3;

/** A mark at its tick: "$182.40", "$96,412", "$0.0042". */
function markLabel(markUsd: number, tickSize: number): string {
  const decimals = markUsd >= 1_000 ? 0 : Math.min(6, Math.max(2, Math.ceil(-Math.log10(tickSize > 0 ? tickSize : 0.01))));
  return `$${markUsd.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

function Markets({ markets, onBack }: { markets: LiveMarketsResponse; onBack: (text: string) => void }) {
  const perps = markets.featuredPerps.slice(0, TICKERS);
  const events = markets.featuredEvents.slice(0, EVENTS);
  return (
    <div className="lp-markets" role="region" aria-labelledby="lp-markets-title">
      <div className="lp-markets-head">
        <h3 id="lp-markets-title" className="lp-markets-title num">
          {markets.perpCount.toLocaleString("en-US")} phoenix perps · {markets.eventCount.toLocaleString("en-US")} jupiter markets
        </h3>
        <p className="lp-markets-meta">
          {markets.source === "live" ? "live solana prices" : "demo prices"}
        </p>
      </div>
      <div className="lp-venues-grid">
        {perps.length > 0 && (
          <div className="lp-venue-card">
            <div className="lp-venue-head">
              <span className="lp-venue-name">phoenix perps</span>
              <span className="lp-venue-tag">1x isolated · tap to price</span>
            </div>
            <ul className="lp-tickers" aria-label="back a market in the studio">
              {perps.map((p) => (
                <li key={p.symbol}>
                  <button type="button" className="lp-ticker" onClick={() => onBack(`${p.symbol} keeps climbing this month`)}>
                    <span className="lp-ticker-sym">{p.symbol}</span>
                    <span className="lp-ticker-mark num">{markLabel(p.markUsd, p.tickSize)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {events.length > 0 && (
          <div className="lp-venue-card">
            <div className="lp-venue-head">
              <span className="lp-venue-name">jupiter prediction</span>
              <span className="lp-venue-tag">yes / no event legs</span>
            </div>
            <ul className="lp-events">
              {events.map((e) => (
                <li key={e.marketId} className="lp-event">
                  <span className="lp-event-title">{e.title === e.eventTitle || !e.eventTitle ? e.title : `${e.eventTitle}: ${e.title}`}</span>
                  <span className="lp-event-yes num">yes {e.yesCents}¢</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Beat 4: the take studio. Type a take the way you'd text the group (or pick one), get a card and its payoff at any
// amount. The live markets strip sits under it.

const PRESETS = ["btc rips to 110k by new year", "sol is cooked", "tsla misses delivery numbers"] as const;
const ROULETTE_TAKES: readonly RouletteTake[] = [
  { text: "jensen's cooking again, i'm not selling nvda", tag: "nvda" },
  { text: "btc breaks 105k before friday", tag: "btc" },
  { text: "sol is cooked, fading the bounce", tag: "sol" },
  { text: "fed cuts 25 bps in december, lock it", tag: "fed" },
  { text: "tsla misses delivery numbers this quarter", tag: "tsla" },
  { text: "gold rips past 3700 this month", tag: "gold" },
];
const AMOUNTS = [10, 20, 50, 100] as const;

/** The default amount: $20 when the card takes it, else the least preset it does. */
function defaultAmount(take: Take): number {
  const min = take.minCallUsd ?? 0;
  return AMOUNTS.find((a) => a >= Math.max(20, min)) ?? AMOUNTS[3];
}

/** The arena take the studio opens on: a curated two-leg card not already shown in the rivalry above. */
function opener(takes: readonly Take[], skipQuote?: string): Take | undefined {
  const priced = takes.filter((t) => t.legs.length > 0 && t.payoff);
  const fresh = skipQuote ? priced.filter((t) => t.quote !== skipQuote) : priced;
  const pool = fresh.length > 0 ? fresh : priced;
  return pool.find((t) => t.demo && t.legs.length === 2) ?? pool.find((t) => t.legs.length === 2) ?? pool[0];
}

function Studio({ arena, seed, skipQuote, children }: { arena: ArenaState; seed: Seed | null; skipQuote?: string; children?: ReactNode }) {
  const initial = useMemo(() => sampleTake({ text: PRESETS[0], author: "you", source: "web", now: Date.now() }), []);
  const [text, setText] = useState("");
  // `fresh`: the visitor priced this one themselves (typed, picked, or a ticker).
  const [result, setResult] = useState<Loaded<Take> & { fresh: boolean }>({ data: initial, live: false, fresh: false });
  const [amount, setAmount] = useState(() => defaultAmount(initial));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [acting, setActing] = useState<"call" | "fade" | null>(null);
  const [actError, setActError] = useState<string | null>(null);
  const [acted, setActed] = useState<string | null>(null);

  async function price(take: string) {
    const trimmed = take.trim();
    if (trimmed.length < 3 || trimmed.length > 280) {
      setError("a take is 3 to 280 characters.");
      return;
    }
    setError(null);
    setActError(null);
    setActed(null);
    setBusy(true);
    try {
      const loaded = await submitTake(trimmed);
      setResult({ ...loaded, fresh: true });
      setAmount(defaultAmount(loaded.data));
    } catch (e) {
      setError(e instanceof Error ? e.message : "that didn't take. try again.");
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void price(text);
  }

  // Open on a take the server already priced, until the visitor prices one of their own.
  const touched = result.fresh || busy;
  const live = arena.live ? opener(arena.data, skipQuote) : undefined;
  useEffect(() => {
    if (touched || !live) return;
    setResult({ data: live, live: true, fresh: false });
    setAmount(defaultAmount(live));
  }, [live?.id]); // only when the arena's opener changes

  // A ticker from the markets strip: price it here.
  useEffect(() => {
    if (!seed) return;
    setText(seed.text);
    void price(seed.text);
  }, [seed]); // `price` reads only setters, so the seed is the one dependency

  async function act(side: "call" | "fade") {
    setActError(null);
    setActed(null);
    if (!result.live) {
      setActError("this one's a sample, so there's nothing to call. try it in the live demo.");
      return;
    }
    setActing(side);
    const done = await actOnTake(result.data.id, side, amount);
    setActing(null);
    if (done.ok) setActed(done.message);
    else setActError(done.reason);
  }

  const take = result.data;
  const shares = legShares(take, amount);
  const curve = curveAt(take, amount);
  const min = take.minCallUsd ?? 0;
  const status = result.live
    ? "live prices. demo, no real money."
    : result.fresh
      ? "sample prices. bluff's server isn't reachable from this page."
      : "sample prices. type a take and bluff prices it live.";
  // A take the visitor typed is theirs; a post on X or an arena take keeps its author.
  const author = result.fresh && take.source === "web" ? "you" : take.authorName;

  return (
    <section id="lp-studio" className="lp-studio" aria-labelledby="lp-studio-title">
      <div className="lp-wrap">
        <h2 id="lp-studio-title" className="lp-h2">when you're sure, back it.</h2>
        <p className="lp-body lp-body-l">type a take or paste an x.com link. bluff finds the market and shows what backing it pays.</p>

        <form className="lp-take-form" onSubmit={onSubmit}>
          <label htmlFor="lp-take" className="lp-visually-hidden">
            your take
          </label>
          <input
            id="lp-take"
            className="lp-take-input"
            value={text}
            maxLength={280}
            autoComplete="off"
            placeholder="say something you believe, or paste an x.com link"
            onChange={(e) => setText(e.target.value)}
          />
          <button type="submit" className="btn btn-ink lp-take-go" disabled={busy} aria-busy={busy}>
            {busy ? "reading" : "back it"}
          </button>
        </form>
        {error && (
          <p className="lp-error" role="alert">
            {error}
          </p>
        )}
        <div className="lp-roulette-wrap">
          <TakeRoulette
            takes={ROULETTE_TAKES}
            disabled={busy}
            onSelect={(picked) => {
              setText(picked.text);
              void price(picked.text);
            }}
          />
        </div>

        <div className={`lp-studio-result${take.legs.length === 0 ? " lp-studio-empty" : ""}`} aria-busy={busy}>
          <ConvictionTicket
            className="lp-studio-ticket"
            author={author}
            meta={`${take.source} · ${ago(take.createdAt, Date.now())}${take.demo ? " · demo" : ""}`}
            quote={take.quote}
            read={readOf(take)}
            face={take.legs.length === 0 ? "smirk" : "poker"}
            legs={take.legs.map((leg, i) => ({ label: leg.label, detail: legDetail(leg), share: shares ? usd(shares[i]!) : undefined }))}
            stub={
              take.legs.length === 0 ? (
                <p className="ticket-line">{NO_OFFER[take.noOfferReason ?? ""] ?? "no basket for this one right now."}</p>
              ) : (
                <>
                  <div className="ticket-actions">
                    <button type="button" className="btn btn-call" disabled={acting !== null} aria-busy={acting === "call"} onClick={() => void act("call")}>
                      call {usd(amount)}
                    </button>
                    <button type="button" className="btn btn-fade" disabled={acting !== null} aria-busy={acting === "fade"} onClick={() => void act("fade")}>
                      fade {usd(amount)}
                    </button>
                  </div>
                  {acted ? (
                    <p className="ticket-note" role="status">
                      {acted}{" "}
                      <a className="b-link" href="/dashboard">
                        view in dashboard
                      </a>
                    </p>
                  ) : actError ? (
                    <p className="ticket-note lp-act-error" role="alert">
                      {actError}{" "}
                      <a className="b-link" href="/demo">
                        open the demo
                      </a>
                    </p>
                  ) : (
                    <p className="ticket-note">
                      {min > 0 ? `min ${usd(min)} · ` : ""}
                      {status}
                      {result.live && take.receiptId && (
                        <>
                          {" "}
                          <a className="b-link" href={`/r/${encodeURIComponent(take.receiptId)}`}>
                            receipt
                          </a>
                        </>
                      )}
                    </p>
                  )}
                </>
              )
            }
          />

          {curve && (
            <div className="lp-payoff-panel">
              <div className="lp-amount">
                <span className="lp-amount-label">at</span>
                <Segmented
                  label="amount"
                  options={AMOUNTS.map((a) => ({ value: a, label: `$${a}`, disabled: a < min }))}
                  value={amount}
                  onChange={setAmount}
                />
              </div>
              <PayoffScrubber curve={curve} maxLossUsd={amount} describe={describeFor(take)} restMove={curve.kind === "moves" ? 20 : undefined} />
            </div>
          )}
        </div>
        {children}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Beat 5: the arena. Public takes from the web and X, never a private group's messages.

function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}

function Arena({ arena }: { arena: ArenaState }) {
  const now = useNow(30_000);
  return (
    <section className="lp-arena brand-dark" aria-labelledby="lp-arena-title">
      <div className="lp-wrap">
        <div className="lp-arena-head">
          <h2 id="lp-arena-title" className="lp-h2">call it or fade it.</h2>
        </div>
        <p className="lp-body lp-body-l">public takes only. private group chats stay private.</p>
        <ul className="lp-rail">
          {arena.data.slice(0, 6).map((take) => (
            <li key={take.id} className="lp-rail-item">
              <ConvictionTicket
                author={take.authorName}
                meta={`${take.source} · ${ago(take.createdAt, now)}${take.demo ? " · demo" : ""}`}
                quote={take.quote}
                clamp
                legs={take.legs.map((leg) => ({ label: leg.label, detail: legDetail(leg) }))}
                stub={
                  <>
                    <ConvictionSplit callers={take.callersCount} faders={take.fadersCount} />
                    <a className="b-link lp-rail-link" href={arena.live ? `/t/${encodeURIComponent(take.id)}` : "/demo"}>
                      {arena.live ? "open the card" : "call it in the demo"}
                    </a>
                  </>
                }
              />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Beat 6: safety. Three guarantees and a guard you can poke, each verdict quoting the code that makes it.

const GUARANTEES = [
  {
    title: "capped loss",
    body: "you can never lose more than you called.",
  },
  {
    title: "non-custodial",
    body: "positions stay in your wallet. revoke in one tap.",
  },
  {
    title: "ai reads, code trades",
    body: "the model reads your take. code picks the market and splits your amount, across iMessage, Telegram, web and X.",
  },
] as const;

type ScenarioId = "call" | "over" | "send" | "revoked";

interface Scenario {
  label: string;
  rows: { what: string; amount: string }[];
  total: string;
  allowed: boolean;
  why: string;
  cite: string;
}

const SCENARIOS: Record<ScenarioId, Scenario> = {
  call: {
    label: "call $20 nvda",
    rows: [
      { what: "phoenix · market order, long nvda", amount: "$15.00" },
      { what: "jupiter prediction · buy yes, nvda hits $176", amount: "$5.00" },
    ],
    total: "$20.00 out of $20.00 called",
    allowed: true,
    why: "both programs are allowed, and the USDC is within what sam called.",
    cite: "wallets/policy.ts PROGRAMS · wallets/sign.ts refusal() returns null",
  },
  over: {
    label: "spend $20.01",
    rows: [
      { what: "phoenix · market order, long nvda", amount: "$15.01" },
      { what: "jupiter prediction · buy yes, nvda hits $176", amount: "$5.00" },
    ],
    total: "$20.01 out of $20.00 called",
    allowed: false,
    why: "one cent past the call. refused before privy sees it.",
    cite: "wallets/sign.ts refusal() returns \"over_amount\"",
  },
  send: {
    label: "send $1 USDC to bluff",
    rows: [{ what: "spl token · transfer to bluff's wallet", amount: "$1.00" }],
    total: "not a trade",
    allowed: false,
    why: "no transfer rule exists. token transfers are refused.",
    cite: "wallets/policy.ts no Transfer rule · wallets/sign.ts returns \"token_instruction\"",
  },
  revoked: {
    label: "sign after revoke",
    rows: [{ what: "phoenix · market order, long nvda", amount: "$10.00" }],
    total: "signer removed on /access",
    allowed: false,
    why: "signer removed. nothing to sign with, and your positions stay in your wallet.",
    cite: "/access removes the signer · wallets/policy.ts",
  },
};

function Safety({ policy }: { policy: PolicySummary | null }) {
  const [scenario, setScenario] = useState<ScenarioId>("call");
  const s = SCENARIOS[scenario];
  return (
    <section id="how-it-works" className="lp-safety" aria-labelledby="lp-safety-title">
      <div className="lp-wrap">
        <h2 id="lp-safety-title" className="lp-h2">bluff never holds your money.</h2>
        {policy && (
          <div className="lp-policy">
            <p className="lp-policy-facts num">
              <span>
                <strong>{policy.transferRulesCount}</strong> transfer rules
              </span>
              <span>
                <strong>{policy.allowedPrograms.length}</strong> allowed programs
              </span>
              <span>
                <strong>{policy.maxLeverage}x</strong> max leverage
              </span>
            </p>
            <p className="lp-policy-programs">{policy.allowedPrograms.map((p) => p.name).join(", ")}. nothing else.</p>
          </div>
        )}
        <div className="lp-safety-grid">
          <ul className="lp-guarantees">
            {GUARANTEES.map((g) => (
              <li key={g.title}>
                <h3 className="lp-h3">{g.title}</h3>
                <p className="lp-body">{g.body}</p>
              </li>
            ))}
          </ul>

          <div className="lp-guard" role="group" aria-labelledby="lp-guard-title">
            <h3 id="lp-guard-title" className="lp-h3">try the guard</h3>
            <Segmented
              label="transaction to test"
              options={(Object.keys(SCENARIOS) as ScenarioId[]).map((id) => ({ value: id, label: SCENARIOS[id].label }))}
              value={scenario}
              onChange={setScenario}
              className="lp-guard-seg"
            />
            <div className="lp-guard-tx" aria-live="polite">
              <p className="lp-guard-caption">what bluff asks to sign</p>
              <ul className="lp-guard-rows">
                {s.rows.map((r) => (
                  <li key={r.what}>
                    <span>{r.what}</span>
                    <span className="num">{r.amount}</span>
                  </li>
                ))}
                <li className="lp-guard-total">
                  <span>{s.total}</span>
                </li>
              </ul>
              <p className={`lp-verdict ${s.allowed ? "lp-verdict-allow" : "lp-verdict-refuse"}`}>
                <span className="lp-verdict-mark" aria-hidden="true">{s.allowed ? "✓" : "✕"}</span>
                {s.allowed ? "allowed" : "refused"}
              </p>
              <p className="lp-body lp-guard-why">{s.why}</p>
              <p className="lp-guard-cite">{s.cite}</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
