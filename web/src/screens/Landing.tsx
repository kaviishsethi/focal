// The landing: one editorial sheet between two quiet rails. Left, the colophon and the site's tree; centre, the eye,
// the pitch, the Belief → Portfolio studio and the public proof; right, recent receipts and a /belief composer that
// builds into the studio. Everything shown is read from the server, or says plainly that there's nothing yet.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import mark from "../../../docs/brand/bluff-mark.svg";
import { BayerEye } from "../components/BayerEye.tsx";
import { PayoffScrubber } from "../components/PayoffScrubber.tsx";
import { HoldingTiles, LeftOut, sharePct, usePortfolioBuild, type PortfolioBuild } from "../components/PortfolioBuild.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { ago, describeFor, legTicker } from "../lib/cards.ts";
import { curveAt, pnlAt } from "../lib/payoff.ts";
import { fetchBoard, fetchPublicTakes, type PayoffView, type PublicBoardResponse, type PublicTakeResponse } from "../public-api.ts";
import "../landing.css";

const BOARD_ID = "demo-harbor-crew";
const AMOUNTS = [20, 50, 100] as const;
const EXAMPLES = [
  "AI infrastructure and Solana DeFi rip this year, no TSLA",
  "fed cuts rates in december",
  "btc rips to 110k by new year",
];

type Load<T> = T | "loading" | "unavailable";

export function Landing() {
  const studio = usePortfolioBuild();
  const [belief, setBelief] = useState("");
  const [amount, setAmount] = useState<number>(AMOUNTS[0]);
  const [takes, setTakes] = useState<Load<PublicTakeResponse[]>>("loading");
  const [board, setBoard] = useState<Load<PublicBoardResponse>>("loading");

  useEffect(() => {
    let live = true;
    fetchBoard(BOARD_ID, null).then((b) => live && setBoard(b), () => live && setBoard("unavailable"));
    fetchPublicTakes().then((t) => live && setTakes(t.takes), () => live && setTakes("unavailable"));
    return () => {
      live = false;
    };
  }, []);

  // A result's minimum lifts the amount to the first preset that covers it.
  const minimum = studio.result?.minCallUsd ?? 0;
  useEffect(() => {
    if (minimum > amount) setAmount(AMOUNTS.find((a) => a >= minimum) ?? amount);
    // only a new minimum moves the amount
  }, [minimum]);

  /** The composer's belief, built in the studio. */
  function fromComposer(words: string) {
    setBelief(words);
    void studio.build(words, amount);
    document.getElementById("ed-studio")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }

  return (
    <div id="ed-top" className="ed brand">
      <LeftRail />
      <main className="ed-main">
        <Overview />
        <Studio build={studio} belief={belief} setBelief={setBelief} amount={amount} setAmount={setAmount} />
        <Proof takes={takes} board={board} />
      </main>
      <RightRail takes={takes} board={board} build={studio} onBelief={fromComposer} />
    </div>
  );
}

// --- Left rail -------------------------------------------------------------------------------------------------

const TREE: { head: string; items: { label: string; href?: string }[] }[] = [
  { head: "Solana Rails", items: [{ label: "Jupiter Spot" }, { label: "Phoenix 1x Perps" }, { label: "Prediction Events" }] },
  {
    head: "Chat Modes",
    items: [
      { label: "1-on-1 DM", href: "#ed-studio" },
      { label: "Group Receipts", href: "#ed-proof" },
      { label: "Tabs & USDC", href: "/demo" },
    ],
  },
  {
    head: "Account",
    items: [
      { label: "Dashboard", href: "/dashboard" },
      { label: "Setup Wallet", href: "/setup" },
      { label: "Signer Access", href: "/access" },
    ],
  },
];

function LeftRail() {
  return (
    <aside className="ed-rail ed-left" aria-label="about bluff">
      <div>
        <img className="ed-mark" src={mark} alt="Bluff" width={28} height={28} />
        <p className="ed-colophon">
          <strong>BLUFF</strong> is a Solana investing contact in iMessage. Say what you believe, own the portfolio, and keep the receipts.
        </p>
        <a className="ed-outline" href="/setup">
          Text Bluff <Arrow />
        </a>
        <nav className="ed-tree" aria-label="site">
          <a className="ed-tree-item ed-tree-on" href="#ed-top" aria-current="page">
            <Icon d="M2.5 7.5 8 3l5.5 4.5V13h-4V9.5h-3V13h-4Z" />
            Overview
          </a>
          {TREE.map(({ head, items }) => (
            <div key={head} className="ed-tree-group">
              <p className="ed-tree-head">{head}</p>
              <ul>
                {items.map(({ label, href }) => (
                  <li key={label}>
                    {href ? (
                      <a className="ed-tree-item" href={href}>{label}</a>
                    ) : (
                      <span className="ed-tree-item ed-tree-text">{label}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
      <p className="ed-rail-foot">
        <span>solana</span>
        <span>mainnet</span>
      </p>
    </aside>
  );
}

// --- Overview --------------------------------------------------------------------------------------------------

const META = [
  ["Venues", "Spot, Perps, Events"],
  ["Custody", "Privy wallet"],
  ["Guard", "Confirm-only"],
  ["Surface", "iMessage, Web"],
] as const;

function Overview() {
  return (
    <section className="ed-sheet" aria-labelledby="ed-title">
      <div className="ed-stage">
        <BayerEye />
      </div>
      <p className="ed-kicker">
        <svg className="ed-icon ed-kicker-icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle className="ed-icon-ring" cx="8" cy="8" r="5.5" />
          <circle className="ed-icon-iris" cx="9.2" cy="7.5" r="1.6" />
        </svg>
        Bluff
      </p>
      <h1 id="ed-title" className="ed-title">Where beliefs become Solana portfolios.</h1>
      <div className="ed-actions">
        <a className="ed-btn ed-btn-ink" href="/setup">
          Text Bluff in iMessage <Arrow out />
        </a>
        <a className="ed-btn" href="/dashboard">Open Dashboard</a>
      </div>
      <dl className="ed-meta">
        {META.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <div className="ed-prose">
        <div>
          <p>
            Most investing apps ask you to open a terminal, pick tickers by hand, and juggle tabs across three venues. Bluff lives in the thread you
            already open every hour: iMessage.
          </p>
          <p>
            Text a belief directly — “AI infrastructure and Solana DeFi rip this year, no TSLA” — and Bluff builds a researched portfolio across
            Jupiter Spot, Phoenix 1x perps, and Jupiter Prediction markets, with plain-English reasoning for every leg.
          </p>
        </div>
        <div>
          <p>
            The model reads; deterministic code decides every asset check, weight, and dollar split. Nothing moves until you confirm with an amount,
            and Bluff’s Privy wallet policy permits no open token transfers.
          </p>
          <p>
            Add the exact same contact to a group chat and it becomes your crew’s ledger: stamping takes on Solana with SPL Memo v2, scoring who was
            right, settling call-vs-fade rivalries, and splitting dinner tabs from the same USDC balance.
          </p>
        </div>
      </div>
    </section>
  );
}

// --- Belief → Portfolio studio ---------------------------------------------------------------------------------

function positiveRestMove(curve: PayoffView["curve"]) {
  if (curve.kind === "binary") return undefined;
  return [20, 30, 40, 50, 60].find((move) => pnlAt(curve.points, move) >= 0.005) ?? 20;
}

function Studio(props: {
  build: PortfolioBuild;
  belief: string;
  setBelief: (words: string) => void;
  amount: number;
  setAmount: (amount: number) => void;
}) {
  const { build, amount } = props;
  const { result } = build;
  const field = useRef<HTMLTextAreaElement>(null);
  const take = result?.take ?? null;
  const curve = take ? curveAt(take, amount) : null;
  const minimum = result?.minCallUsd ?? 0;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void build.build(props.belief, amount);
  }

  return (
    <section id="ed-studio" className="ed-sheet ed-section" aria-labelledby="ed-studio-title">
      <SectionHead label="Belief → Portfolio Studio" id="ed-studio-title" title="Say what you believe. Bluff researches the holdings." />
      <form className="ed-studio-form" onSubmit={onSubmit}>
        <label className="ed-sr-only" htmlFor="ed-belief">your belief</label>
        <textarea
          ref={field}
          id="ed-belief"
          className="ed-field"
          rows={2}
          maxLength={280}
          value={props.belief}
          placeholder="AI infrastructure and Solana DeFi rip this year, no TSLA"
          onChange={(e) => props.setBelief(e.target.value)}
          onKeyDown={(e) => submitOnEnter(e, () => void build.build(props.belief, amount))}
        />
        <div className="ed-studio-bar">
          <Segmented
            label="amount"
            options={AMOUNTS.map((a) => ({ value: a, label: `$${a}`, disabled: a < minimum }))}
            value={amount}
            onChange={props.setAmount}
          />
          <button type="submit" className="ed-btn ed-btn-ink" disabled={build.busy} aria-busy={build.busy}>
            {build.busy ? "Building…" : "Build portfolio"}
          </button>
        </div>
        <p className="ed-examples">
          <span>Try</span>
          {EXAMPLES.map((example) => (
            <button key={example} type="button" className="ed-link" onClick={() => { props.setBelief(example); field.current?.focus(); }}>
              {example}
            </button>
          ))}
        </p>
      </form>
      {build.error && <p className="ed-error" role="alert">{build.error}</p>}
      <div className="ed-result" aria-live="polite" aria-busy={build.busy}>
        {result ? (
          <>
            <header className="ed-result-head">
              <h3>{result.name}</h3>
              {result.summary && <p>{result.summary}</p>}
            </header>
            {result.holdings.length > 0 && <HoldingTiles className="ed-tiles" holdings={result.holdings} amountUsd={amount} />}
            <LeftOut result={result} />
            {curve && take && (
              <div className="ed-payoff">
                {minimum > amount && <p className="ed-note">Minimum for this one is ${minimum}.</p>}
                <PayoffScrubber key={take.id} curve={curve} maxLossUsd={amount} describe={describeFor(take)} restMove={positiveRestMove(curve)} />
              </div>
            )}
            <p className="ed-note">
              Nothing moves until you confirm an amount in iMessage.
              {take?.receiptId && <> <a className="ed-link" href={`/r/${encodeURIComponent(take.receiptId)}`}>Receipt</a></>}
              {take && take.legs.length > 0 && <> <a className="ed-link" href={`/t/${encodeURIComponent(take.id)}`}>Open the card</a></>}
            </p>
          </>
        ) : (
          <p className="ed-empty">{build.busy ? "Reading the belief and checking it against Solana venues…" : "Holdings, weights, what was left out and why will appear here."}</p>
        )}
      </div>
    </section>
  );
}

// --- Public takes & group proof --------------------------------------------------------------------------------

function Proof({ takes, board }: { takes: Load<PublicTakeResponse[]>; board: Load<PublicBoardResponse> }) {
  const now = Date.now();
  return (
    <section id="ed-proof" className="ed-sheet ed-section" aria-labelledby="ed-proof-title">
      <SectionHead label="Public Takes / Group Proof" id="ed-proof-title" title="Every take leaves a receipt." />
      <div className="ed-proof">
        <section aria-labelledby="ed-takes-title">
          <h3 id="ed-takes-title" className="ed-list-head">Public takes</h3>
          {Array.isArray(takes) && takes.length ? (
            <ul className="ed-list">
              {takes.slice(0, 5).map((take) => (
                <li key={take.id}>
                  <a className="ed-list-row" href={`/t/${encodeURIComponent(take.id)}`}>
                    <span className="ed-list-quote">“{take.quote}”</span>
                    <span className="ed-list-meta">
                      {take.authorName} · {take.source} · {ago(take.createdAt, now)}
                      {take.legs.length > 0 && ` · ${take.legs.map(legTicker).join(" · ")}`}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ed-empty" role="status">
              {takes === "unavailable" ? "Public takes are unavailable right now." : takes === "loading" ? "Loading public takes…" : "No public takes yet."}
            </p>
          )}
        </section>
        <section aria-labelledby="ed-board-title">
          <h3 id="ed-board-title" className="ed-list-head">
            {typeof board === "object" ? board.groupLabel : "Group board"} · group proof
          </h3>
          {typeof board !== "object" ? (
            <p className="ed-empty" role="status">{board === "loading" ? "Loading the group board…" : "The group board is unavailable right now."}</p>
          ) : board.leaderboard.length || board.receipts.length ? (
            <>
              {board.leaderboard.length > 0 && (
                <ol className="ed-list ed-standings">
                  {board.leaderboard.slice(0, 3).map((row, i) => (
                    <li key={row.name} className="ed-list-row">
                      <span className="ed-rank num">{i + 1}</span>
                      <span className="ed-list-quote">{row.name}</span>
                      <span className={`num tone-${row.pnlDirection === "up" ? "gain" : row.pnlDirection === "down" ? "loss" : "flat"}`}>
                        {row.pnlLabel.replace(/^-/, "−")}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
              {board.receipts.length > 0 && (
                <ul className="ed-list">
                  {board.receipts.slice(0, 3).map((r) => (
                    <li key={r.beliefId}>
                      <a className="ed-list-row" href={r.url}>
                        <span className="ed-list-quote">“{r.quote}”</span>
                        <span className="ed-list-meta">
                          {r.memberName} · #{r.shortHash.slice(0, 6)} · {r.status === "stamped" ? "stamped on Solana" : "logged"}
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              <a className="ed-link" href={`/g/${BOARD_ID}`}>See the full board <Arrow /></a>
            </>
          ) : (
            <p className="ed-empty" role="status">No one’s on the board yet.</p>
          )}
        </section>
      </div>
    </section>
  );
}

// --- Right rail ------------------------------------------------------------------------------------------------

interface LogItem {
  key: string;
  tag: string;
  at: number;
  copy: string;
  href: string;
}

/** Public takes and the board's receipts, newest first. */
function recent(takes: Load<PublicTakeResponse[]>, board: Load<PublicBoardResponse>): LogItem[] {
  const items: LogItem[] = [];
  if (Array.isArray(takes)) {
    for (const t of takes) {
      items.push({ key: `t-${t.id}`, tag: `${t.source} · #${t.id.slice(0, 4)}`, at: t.createdAt, copy: `${t.authorName}: “${t.quote}”`, href: `/t/${encodeURIComponent(t.id)}` });
    }
  }
  if (typeof board === "object") {
    for (const r of board.receipts) {
      const said = r.status === "stamped" ? "stamped on Solana." : "logged.";
      items.push({ key: `r-${r.beliefId}`, tag: `group · #${r.shortHash.slice(0, 4)}`, at: r.beliefAt, copy: `“${r.quote}” ${said} ${r.memberName}.`, href: r.url });
    }
  }
  return items.sort((a, b) => b.at - a.at).slice(0, 5);
}

function RightRail(props: { takes: Load<PublicTakeResponse[]>; board: Load<PublicBoardResponse>; build: PortfolioBuild; onBelief: (words: string) => void }) {
  const [words, setWords] = useState("");
  const [sent, setSent] = useState(false);
  const items = recent(props.takes, props.board);
  const loading = props.takes === "loading" || props.board === "loading";
  const failed = props.takes === "unavailable" && props.board === "unavailable";
  const now = Date.now();
  const { result, busy } = props.build;

  function send() {
    if (words.trim().length < 3) return;
    props.onBelief(words);
    setSent(true);
  }

  return (
    <aside className="ed-rail ed-right" aria-label="recent receipts and the belief composer">
      <section className="ed-log" aria-labelledby="ed-log-title">
        <h2 id="ed-log-title" className="ed-log-head">Recent receipts</h2>
        {items.length ? (
          <ol className="ed-timeline">
            {items.map((item, i) => (
              <li key={item.key} className={i === 0 ? "ed-now" : undefined}>
                <a href={item.href}>
                  <span className="ed-log-top">
                    <span className="ed-log-tag">{item.tag}</span>
                    <span className="ed-log-date">{when(item.at, now)}</span>
                  </span>
                  <span className="ed-log-copy">{item.copy}</span>
                </a>
              </li>
            ))}
          </ol>
        ) : (
          <p className="ed-log-empty" role="status">{loading ? "Loading receipts…" : failed ? "Receipts are unavailable right now." : "No receipts yet."}</p>
        )}
      </section>
      <div className="ed-watermark" aria-hidden="true">
        <svg viewBox="80 196 344 120">
          {WATERMARK.map(([cx, cy, r]) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} />)}
        </svg>
      </div>
      <form
        className="ed-ask"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <label className="ed-sr-only" htmlFor="ed-ask">belief</label>
        <textarea
          id="ed-ask"
          className="ed-ask-input"
          rows={2}
          maxLength={280}
          value={words}
          placeholder="State a belief to build a Solana portfolio…"
          onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => submitOnEnter(e, send)}
        />
        <div className="ed-ask-bar">
          <span>/belief</span>
          <button type="submit" className="ed-ask-run">Enter ↵</button>
        </div>
        {sent && (busy || result) && (
          <p className="ed-ask-answer" aria-live="polite">
            {busy ? "building…" : (
              <>
                {result!.holdings.map((h) => `${h.symbol.toUpperCase()} ${sharePct(h.targetBps)}`).join(" · ") || result!.shortfall}
                <br />
                <a href="#ed-studio">see it in the studio ↓</a>
              </>
            )}
          </p>
        )}
      </form>
    </aside>
  );
}

/** The Tell's dot rows, for the rail's faint watermark. */
const WATERMARK = [
  [96, 256, 14], [136, 232, 15], [136, 280, 15], [180, 218, 15], [180, 256, 16], [180, 294, 15], [228, 214, 16], [228, 256, 16], [228, 298, 16],
  [276, 214, 16], [276, 256, 16], [276, 298, 16], [324, 218, 15], [324, 256, 16], [324, 294, 15], [368, 232, 15], [368, 280, 15], [408, 256, 14],
] as const;

// --- Shared ----------------------------------------------------------------------------------------------------

/** "just now", "4m ago". */
const when = (at: number, now: number) => {
  const since = ago(at, now);
  return since === "just now" ? since : `${since} ago`;
};

/** Enter sends, Shift+Enter breaks the line. */
function submitOnEnter(e: KeyboardEvent<HTMLTextAreaElement>, send: () => void) {
  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
  e.preventDefault();
  send();
}

function SectionHead({ label, id, title }: { label: string; id: string; title: ReactNode }) {
  return (
    <header className="ed-section-head">
      <p className="ed-kicker">{label}</p>
      <h2 id={id} className="ed-h2">{title}</h2>
    </header>
  );
}

function Icon({ d }: { d: string }) {
  return (
    <svg className="ed-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function Arrow({ out = false }: { out?: boolean }) {
  return <Icon d={out ? "M5 11 11 5M6 5h5v5" : "M3 8h10M9 4l4 4-4 4"} />;
}
