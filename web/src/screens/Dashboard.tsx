// The member's Solana sheet: a masthead with who's signed in, a halftone skyline of net P&L under the equity figure,
// then two columns. Left, positions and baskets (open or settled, by source) that expand into legs and payoff and
// fold only after the dollar figure is read back. Right, the belief → portfolio builder, the cards waiting on the
// member (call or fade at an amount), rivalries, and a read-only browser wallet.
import { useContext, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import bluffMark from "../../../docs/brand/bluff-mark.svg";
import { BayerChart } from "../components/BayerChart.tsx";
import { ConvictionSplit } from "../components/ConvictionTicket.tsx";
import { PayoffScrubber } from "../components/PayoffScrubber.tsx";
import { HoldingTiles, LeftOut, usePortfolioBuild } from "../components/PortfolioBuild.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { WalletConnect } from "../components/WalletConnect.tsx";
import { ago, legDetail, legTicker } from "../lib/cards.ts";
import { signedUsd, usd } from "../lib/payoff.ts";
import { shortAddress, useSolanaWallet, type WalletState } from "../lib/solana-wallet.ts";
import {
  actOnDashboardCard,
  fetchDashboardSummary,
  fetchWalletBalance,
  foldDashboardPosition,
  PublicApiError,
  type DashboardOpenCard,
  type DashboardPosition,
  type DashboardSettledItem,
  type DashboardSummaryResponse,
  type SourceKind,
  type WalletBalanceResponse,
} from "../public-api.ts";
import { SessionContext, type Session } from "../session.ts";
import "../sheet.css";

type View = "open" | "settled";
type Rivalry = DashboardSummaryResponse["rivalries"][number];
type Source = "all" | SourceKind;
type Token = () => Promise<string>;
type Landed = (next: DashboardSummaryResponse, message: string, then?: View) => void;

const SOURCES: readonly Source[] = ["all", "imessage", "telegram", "web", "x"];
const PRESETS = [10, 20, 50] as const;
/** The server's ceiling for one call (CardActionInput). */
const MAX_CALL_USD = 10_000;

export function Dashboard() {
  const session = useContext(SessionContext);
  if (session?.ready && session.address) return <DashboardAccount key={session.address} session={session} />;
  return (
    <Sheet>
      <section className="is-signin" aria-labelledby="is-signin-title">
        <h1 id="is-signin-title" className="is-col-title">Your Solana sheet</h1>
        {session && !session.ready ? (
          <p className="is-line" role="status">loading account</p>
        ) : (
          <>
            <p className="is-line">sign in to see your portfolio, baskets and receipts.</p>
            <a className="is-btn is-btn-ink" href="/setup">sign in</a>
          </>
        )}
      </section>
    </Sheet>
  );
}

/** The masthead, the page and the footer every state shares. */
function Sheet({ member, children }: { member?: ReactNode; children: ReactNode }) {
  return (
    <div className="is brand">
      <header className="is-head">
        <a className="is-masthead" href="/" aria-label="bluff home">
          <span className="is-serif" aria-hidden="true">
            Bluff
            <br />
            Solana Sheet
          </span>
          <img src={bluffMark} alt="" width={22} height={22} />
        </a>
        <div className="is-colophon">{member ?? <span>personal portfolio &amp; group receipts</span>}</div>
      </header>
      <main className="is-page">{children}</main>
      <footer className="is-foot">
        <span>bluff · non-custodial solana investing</span>
        <span>© 2026</span>
      </footer>
    </div>
  );
}

function DashboardAccount({ session }: { session: Session }) {
  const token: Token = async () => {
    const bearer = await session.accessToken();
    if (!bearer) throw new PublicApiError(401, "sign in first.");
    return bearer;
  };
  const [data, setData] = useState<DashboardSummaryResponse | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [loads, setLoads] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [view, setView] = useState<View>("open");
  const [source, setSource] = useState<Source>("all");
  // A browser wallet, connected read-only: its mainnet balance, without a Privy sign-in.
  const wallet = useSolanaWallet();

  useEffect(() => {
    let live = true;
    setFailure(null);
    token().then(fetchDashboardSummary).then(
      (next) => {
        if (live) setData(next);
      },
      (e: unknown) => {
        if (live) setFailure(problem(e, "couldn't load your numbers. try again."));
      },
    );
    return () => {
      live = false;
    };
    // session changes identity only when sign-in does
  }, [session, loads]);

  // Refresh when the member returns after making a call elsewhere.
  useEffect(() => {
    const again = () => setLoads((n) => n + 1);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);

  const landed: Landed = (next, message, then) => {
    setData(next);
    setNotice(message);
    if (then) setView(then);
  };

  return (
    <Sheet member={data && <MemberLine data={data} />}>
      {failure && !data && (
        <section className="is-signin">
          <p className="is-line">{failure}</p>
          <button type="button" className="is-btn" onClick={() => setLoads((n) => n + 1)}>
            try again
          </button>
        </section>
      )}
      {!data && !failure && (
        <section className="is-chart is-chart-loading" aria-busy="true">
          <p className="is-line">loading your numbers</p>
        </section>
      )}
      {data && (
        <>
          <EquityChart data={data} />
          <div className="is-grid">
            <Positions data={data} view={view} setView={setView} source={source} setSource={setSource} notice={notice} token={token} landed={landed} />
            <div className="is-col">
              <Builder />
              <WaitingCards data={data} token={token} landed={landed} />
              <Rivalries rivalries={data.rivalries} member={data.member.displayName} />
              <BrowserWallet wallet={wallet} />
            </div>
          </div>
        </>
      )}
    </Sheet>
  );
}

// --- Masthead ----------------------------------------------------------------------------------------------------

function MemberLine({ data }: { data: DashboardSummaryResponse }) {
  const { member } = data;
  const on = member.signer === "active" && !member.paused;
  return (
    <>
      <span>
        <span>{member.displayName}</span>
        {data.mode === "paper" && " · paper account"}
        {member.walletAddress && (
          <>
            {" · "}
            <span className="addr">
              {shortAddress(member.walletAddress)}
              {member.balanceUsd !== null && ` · ${usd(member.balanceUsd, true)} usdc`}
            </span>
          </>
        )}
      </span>
      <span className="is-colophon-links">
        <a href="/setup">add money</a>
        <a href={member.signer === "none" ? "/setup" : "/access"} className="is-signer">
          <span className={`is-dot${on ? " is-dot-on" : ""}`} aria-hidden="true" />
          {member.paused ? "signer paused · turn on" : member.signer === "active" ? "signer active · pause" : "signer off · finish setup"}
        </a>
      </span>
    </>
  );
}

// --- Equity ------------------------------------------------------------------------------------------------------

/** Net P&L over time: zero, then the running total as each basket or take settled, then where it stands now. */
export function pnlPath(data: Pick<DashboardSummaryResponse, "settled" | "metrics">): number[] {
  const settled = data.settled.filter((s) => s.pnlUsd !== null).sort((a, b) => a.settledAt - b.settledAt);
  let total = 0;
  return [0, ...settled.map((s) => (total += s.pnlUsd!)), data.metrics.netPnlUsd];
}

function EquityChart({ data }: { data: DashboardSummaryResponse }) {
  const { metrics } = data;
  const [whole, cents] = equityParts(metrics.totalEquityUsd);
  const net = signedUsd(metrics.netPnlUsd);
  const open = signedUsd(metrics.unrealizedPnlUsd);
  const basis = metrics.totalDeployedUsd;
  const tone = metrics.pnlDirection === "up" ? "gain" : metrics.pnlDirection === "down" ? "loss" : "ink";
  return (
    <section className="is-chart" aria-label="your numbers">
      <BayerChart values={pnlPath(data)} label={`net p&l over time, ${data.settled.length} settled: now ${net.text}`} />
      <div className="is-chart-overlay">
        <p className="is-pair">portfolio → usd</p>
        <p className={`is-big num is-tone-${tone}`}>
          {whole}
          <span className="is-cents">{cents}</span>
        </p>
        <p className="is-delta num">
          {basis > 0 ? (
            <>
              <b className={`tone-${open.tone}`}>{arrowPct((metrics.unrealizedPnlUsd / basis) * 100)}</b> vs cost basis · {open.text}
            </>
          ) : (
            "nothing open against a cost basis"
          )}
        </p>
      </div>
      <dl className="is-chart-facts num">
        <div>
          <dt>net p&amp;l · {usd(metrics.realizedPnlUsd, true)} banked</dt>
          <dd className={`tone-${net.tone}`}>{net.text}</dd>
        </div>
        <div>
          <dt>in play · {metrics.openCount} open</dt>
          <dd>{usd(basis, true)}</dd>
        </div>
        <div>
          <dt>hit rate · {metrics.beliefsLogged} {metrics.beliefsLogged === 1 ? "take" : "takes"}</dt>
          <dd>{metrics.hitRatePct === null ? "none yet" : `${metrics.hitRatePct}%`}</dd>
        </div>
      </dl>
    </section>
  );
}

/** "1,240" and ".50": the cents are dimmed on the equity numeral only. */
function equityParts(value: number): [string, string] {
  const cents = Math.round(Math.abs(value) * 100);
  const whole = Math.floor(cents / 100).toLocaleString("en-US");
  return [`${value < 0 ? "−" : ""}${whole}`, `.${String(cents % 100).padStart(2, "0")}`];
}

/** "▲ +14.6%", "▼ −3.8%", "0%". */
function arrowPct(value: number): string {
  const pct = signedPct(value);
  return pct === "0%" ? pct : `${pct.startsWith("+") ? "▲" : "▼"} ${pct}`;
}

/** "+6.2%", "−3%", "0%". */
function signedPct(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  if (rounded === 0) return "0%";
  return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded)}%`;
}

// --- Positions & baskets -----------------------------------------------------------------------------------------

function Positions(props: {
  data: DashboardSummaryResponse;
  view: View;
  setView: (v: View) => void;
  source: Source;
  setSource: (s: Source) => void;
  notice: string | null;
  token: Token;
  landed: Landed;
}) {
  const { data, view, source } = props;
  const list: readonly { source: SourceKind }[] = view === "open" ? data.positions : data.settled;
  const count = (s: Source) => (s === "all" ? list.length : list.filter((i) => i.source === s).length);
  const keep = <T extends { source: SourceKind }>(items: readonly T[]) => (source === "all" ? items : items.filter((i) => i.source === source));
  // Only sources with something in this view (and the one picked); no control at all when one source has it all.
  const filled = SOURCES.filter((s) => s !== "all" && count(s) > 0);
  const tabs = SOURCES.filter((s) => s === "all" || s === source || count(s) > 0);

  return (
    <section className="is-col" aria-labelledby="is-positions-title">
      <header className="is-col-head">
        <h2 id="is-positions-title" className="is-col-title">Solana positions &amp; baskets</h2>
      </header>
      <p className="is-subhash">#control</p>
      <div className="is-controls">
        <Segmented
          label="view"
          options={[
            { value: "open", label: `open ${data.positions.length}` },
            { value: "settled", label: `settled ${data.settled.length}` },
          ]}
          value={view}
          onChange={props.setView}
        />
        {(filled.length > 1 || source !== "all") && (
          <Segmented label="source" options={tabs.map((s) => ({ value: s, label: `${s} ${count(s)}` }))} value={source} onChange={props.setSource} />
        )}
      </div>
      {props.notice && (
        <p className="is-notice" role="status">
          {props.notice}
        </p>
      )}
      <p className="is-subhash">
        <span>#{view === "open" ? "holdings" : "settled"}</span>
        <span>phoenix · jupiter</span>
      </p>
      {view === "open" ? (
        keep(data.positions).length ? (
          <ul className="is-tiles">
            {keep(data.positions).map((pos) => (
              <PositionTile key={pos.id} pos={pos} rivalry={rivalryCue(pos, data.rivalries, data.member.displayName)} token={props.token} landed={props.landed} />
            ))}
          </ul>
        ) : (
          <p className="is-line">nothing open. call a card, or say something in the chat.</p>
        )
      ) : (
        <History settled={keep(data.settled)} />
      )}
    </section>
  );
}

/**
 * Who a position is up against, when its card has money on the other side: "rivalry · you're ahead · against jo".
 * A rivalry is keyed by the card's offer, so a fade (its own offer) still finds its card's.
 */
function rivalryCue(pos: DashboardPosition, rivalries: readonly Rivalry[], member: string): string | null {
  const r = rivalries.find((x) => x.offerId === pos.cardOfferId && !x.settled);
  if (!r) return null;
  const mine = pos.side === "call" ? "callers" : "faders";
  const others = (pos.side === "call" ? r.faders : r.callers).map((p) => p.name).filter((n) => n !== member);
  if (others.length === 0) return null;
  const standing = r.leader === "tied" ? "dead even" : r.leader === mine ? "you're ahead" : "you're behind";
  return `rivalry · ${standing} · against ${others.join(", ")}`;
}

function PositionTile(props: { pos: DashboardPosition; rivalry: string | null; token: Token; landed: Landed }) {
  const { pos } = props;
  const panel = useId();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pnl = signedUsd(pos.pnlUsd);

  async function fold() {
    setBusy(true);
    setError(null);
    try {
      const done = await foldDashboardPosition(pos.id, await props.token());
      props.landed(done.summary, done.message);
    } catch (e) {
      setError(problem(e, "didn't go through. nothing moved."));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="is-tile is-pos">
      <div className="is-pos-line">
        <button type="button" className="is-pos-main" aria-expanded={open} aria-controls={panel} onClick={() => setOpen((o) => !o)}>
          <span className="is-pos-quote">
            <span className={`is-side is-side-${pos.side}`}>{pos.side}</span> “{pos.quote}”
          </span>
          <span className="is-sym">{pos.legs.map(legTicker).join(" · ")}</span>
          <span className="is-meta">
            {pos.source} · {pos.groupLabel}
          </span>
          {props.rivalry && <span className="is-rival-cue">{props.rivalry}</span>}
        </button>
        <span className="is-pos-money">
          <span className={`is-num num tone-${pnl.tone}`}>{plain(pos.currentValueUsd)}</span>
          <span className="is-sub num">
            <b className={`tone-${pnl.tone}`}>{arrowPct(pos.pnlPct)}</b> · <span className={`tone-${pnl.tone}`}>{pnl.text}</span>
          </span>
          <span className="is-sub num">{usd(pos.amountUsd, true)} in</span>
        </span>
      </div>
      <div className="is-fold">
        {confirming ? (
          <span className="is-confirm">
            <span className="num">fold for ~{usd(pos.currentValueUsd, true)}?</span>
            <button type="button" className="is-text-btn is-text-strong" disabled={busy} aria-busy={busy} onClick={() => void fold()}>
              confirm fold
            </button>
            <button type="button" className="is-text-btn" disabled={busy} onClick={() => setConfirming(false)}>
              cancel
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="is-text-btn"
            aria-label={`fold “${pos.quote}”`}
            onClick={() => {
              setError(null);
              setConfirming(true);
            }}
          >
            fold
          </button>
        )}
      </div>
      {error && (
        <p className="is-error" role="alert">
          {error}
        </p>
      )}
      {open && (
        <div className="is-panel" id={panel}>
          <ul className="is-legs">
            {pos.legs.map((leg) => {
              const legPnl = signedUsd(leg.pnlUsd);
              return (
                <li key={`${leg.kind}-${leg.symbol}-${leg.side}`} className="is-leg">
                  <span className="is-leg-what">
                    <span className="is-sym">
                      {legTicker(leg)} · {legDetail(leg)}
                    </span>
                    <span className="is-leg-label">{leg.label}</span>
                    <span className="is-leg-why">{leg.reason}</span>
                  </span>
                  <span className="is-leg-nums num">
                    <span>
                      {usd(leg.spendUsd, true)} · {mark(leg.entryLabel)} → {mark(leg.markLabel)}
                    </span>
                    <span className={`tone-${legPnl.tone}`}>{legPnl.text}</span>
                  </span>
                </li>
              );
            })}
          </ul>
          {pos.payoff && (
            <div className="is-payoff">
              <PayoffScrubber curve={pos.payoff.curve} maxLossUsd={pos.payoff.maxLossUsd} describe={describeMove(pos.payoff.curve.kind)} />
            </div>
          )}
          {(pos.receiptId || pos.explorerUrl) && (
            <p className="is-links">
              {pos.receiptId && <a href={`/r/${encodeURIComponent(pos.receiptId)}`}>the receipt</a>}
              {pos.explorerUrl && (
                <a href={pos.explorerUrl} target="_blank" rel="noreferrer">
                  solscan ↗
                </a>
              )}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

/** "1,180.00": a tile's figure, its dollar sign implied by the sheet's "→ usd". */
const plain = (value: number) => value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A position's curve is along its own axis: its way, or against it. */
function describeMove(kind: "moves" | "binary") {
  if (kind === "binary") return (m: number) => (m >= 0 ? "if you're right" : "if you're wrong");
  return (m: number) => (m === 0 ? "if nothing moves" : `if it moves ${Math.abs(m)}% ${m > 0 ? "your way" : "against you"}`);
}

/** The server marks an unreadable price with a dash; say it in words. */
const mark = (label: string) => (label === "—" || label === "-" ? "no mark yet" : label);

const OUTCOME: Record<DashboardSettledItem["outcome"], string> = { right: "right", wrong: "wrong", closed: "folded" };

function History(props: { settled: readonly DashboardSettledItem[] }) {
  if (props.settled.length === 0) return <p className="is-line">nothing settled yet.</p>;
  return (
    <ul className="is-rows">
      {props.settled.map((item) => {
        const pnl = item.pnlUsd === null ? null : signedUsd(item.pnlUsd);
        return (
          <li key={item.id} className="is-hist">
            <span className="is-hist-date num">{day(item.settledAt)}</span>
            <span className="is-hist-what">
              <span className="is-hist-quote">“{item.quote}”</span>
              <span className="is-meta">
                {item.side ? `${item.side} · ` : ""}
                {OUTCOME[item.outcome]} · {item.verdictLine}
              </span>
            </span>
            <span className={`is-hist-pnl num tone-${pnl?.tone ?? "flat"}`}>{pnl ? pnl.text : "no money on it"}</span>
            {item.receiptId ? <a href={`/r/${encodeURIComponent(item.receiptId)}`}>receipt</a> : <span />}
          </li>
        );
      })}
    </ul>
  );
}

/** "dec 2". */
const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" }).toLowerCase();

// --- Belief → portfolio builder ----------------------------------------------------------------------------------

function Builder() {
  const build = usePortfolioBuild();
  const [belief, setBelief] = useState("");
  const { result } = build;
  const take = result?.take;
  const weights = result?.holdings.map((h) => h.targetBps) ?? [];
  const legsLine = weights.length ? `${weights.length} ${weights.every((w) => Math.abs(w - weights[0]!) <= 1) ? "equal" : "weighted"}` : "—";
  const excluded = [
    result?.leftOut.length ? `excluded: ${result.leftOut.map((l) => l.ticker).join(", ")}` : null,
    result?.minCallUsd ? `min ${usd(result.minCallUsd)}` : null,
  ].filter(Boolean);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void build.build(belief);
  }

  return (
    <section className="is-block" aria-labelledby="is-builder-title">
      <header className="is-col-head">
        <h2 id="is-builder-title" className="is-col-title">Belief → portfolio builder</h2>
        {take && take.legs.length > 0 && (
          <a className="is-action" href={`/t/${encodeURIComponent(take.id)}`}>
            open the card
          </a>
        )}
      </header>
      <p className="is-subhash">#thesis</p>
      <form className="is-controls is-builder-form" onSubmit={onSubmit}>
        <label className="is-field is-field-grow">
          <span>/belief</span>
          <input className="is-input" value={belief} maxLength={280} placeholder="AI infra + Solana DeFi, no TSLA" onChange={(e) => setBelief(e.target.value)} />
        </label>
        <span className="is-field">
          <span>/legs</span>
          <span className="is-input num">{legsLine}</span>
        </span>
        <button type="submit" className="is-btn is-btn-ink" disabled={build.busy} aria-busy={build.busy}>
          {build.busy ? "building" : "build"}
        </button>
      </form>
      {build.error && (
        <p className="is-error" role="alert">
          {build.error}
        </p>
      )}
      {result && (
        <div aria-live="polite">
          <p className="is-subhash">
            <span>#proposed-legs</span>
            {excluded.length > 0 && <span>{excluded.join(" · ")}</span>}
          </p>
          <p className="is-line is-summary">{result.summary || result.name}</p>
          {result.holdings.length > 0 && <HoldingTiles className="is-leg-tiles" holdings={result.holdings} amountUsd={result.previewUsd} />}
          <LeftOut result={result} />
          <p className="is-meta">nothing moves until you confirm an amount in the chat.</p>
        </div>
      )}
    </section>
  );
}

// --- Waiting cards -----------------------------------------------------------------------------------------------

function WaitingCards({ data, token, landed }: { data: DashboardSummaryResponse; token: Token; landed: Landed }) {
  const now = Date.now();
  const member = data.member;
  const blocked = member.paused ? "you paused me. /access to turn me back on." : member.signer !== "active" ? "finish setup to call from here." : null;
  return (
    <section className="is-block" aria-labelledby="is-waiting-title">
      <header className="is-col-head">
        <h2 id="is-waiting-title" className="is-col-title">Waiting for you · {data.openCards.length}</h2>
      </header>
      {data.openCards.length ? (
        <ul className="is-tiles">
          {data.openCards.map((card) => (
            <CardTile key={card.offerId} card={card} now={now} token={token} blocked={blocked} landed={landed} />
          ))}
        </ul>
      ) : (
        <p className="is-line">nothing waiting. say something in the chat.</p>
      )}
    </section>
  );
}

function CardTile(props: { card: DashboardOpenCard; now: number; token: Token; blocked: string | null; landed: Landed }) {
  const { card } = props;
  const min = card.minCallUsd;
  const start = card.previewUsd;
  const [amount, setAmount] = useState<number>(start);
  const [custom, setCustom] = useState(PRESETS.includes(start as (typeof PRESETS)[number]) ? "" : String(start));
  const [drop, setDrop] = useState<"none" | "perp" | "event">("none");
  const [busy, setBusy] = useState<"call" | "fade" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pairable = card.legs.some((l) => l.kind === "perp") && card.legs.some((l) => l.kind === "event");
  const typed = custom === "" ? amount : Number(custom);

  function check(value: number): string | null {
    if (!Number.isFinite(value) || value <= 0) return "say an amount, like 20.";
    if (Math.round(value * 100) !== value * 100) return "whole cents only.";
    if (value < min) return `${usd(value)} is under the minimum for this one. call ${min} or more.`;
    if (value > MAX_CALL_USD) return `${usd(MAX_CALL_USD)} is the most one call takes.`;
    return null;
  }

  async function act(side: "call" | "fade") {
    const refused = check(typed);
    setError(refused);
    if (refused) return;
    setBusy(side);
    try {
      const done = await actOnDashboardCard(card.offerId, { side, amountUsd: typed, ...(side === "call" && drop !== "none" ? { dropLeg: drop } : {}) }, await props.token());
      props.landed(done.summary, done.message, "open");
    } catch (e) {
      setError(problem(e, "didn't go through. nothing moved."));
    } finally {
      setBusy(null);
    }
  }

  const label = Number.isFinite(typed) && typed > 0 ? usd(typed) : "";
  const left = card.expiresAt - props.now;
  return (
    <li className="is-tile is-card">
      <p className="is-meta">
        {card.authorName} · {card.source} · {card.groupLabel}
      </p>
      <p className="is-card-quote">“{card.quote}”</p>
      <ul className="is-card-legs">
        {card.legs.map((leg) => (
          <li key={`${leg.kind}-${leg.symbol}`} className={drop === leg.kind ? "is-dropped" : undefined}>
            <span className="is-sym">{legTicker(leg)}</span> {leg.label} · {drop === leg.kind ? "dropped" : legDetail(leg)}
          </li>
        ))}
      </ul>
      <div className="is-controls">
        <Segmented
          label="amount"
          options={PRESETS.map((a) => ({ value: a, label: `$${a}`, disabled: a < min }))}
          value={custom === "" ? amount : null}
          onChange={(a) => {
            setAmount(a);
            setCustom("");
            setError(null);
          }}
        />
        <label className="is-custom">
          <span aria-hidden="true">$</span>
          <input
            aria-label="other amount"
            inputMode="decimal"
            placeholder="other"
            value={custom}
            onChange={(e) => {
              setCustom(e.target.value.replace(/[^\d.]/g, ""));
              setError(null);
            }}
          />
        </label>
      </div>
      {pairable && (
        <Segmented
          label="legs"
          options={[
            { value: "none", label: "both legs" },
            { value: "perp", label: "drop perp" },
            { value: "event", label: "drop event" },
          ]}
          value={drop}
          onChange={setDrop}
        />
      )}
      <div className="is-card-actions">
        <button type="button" className="is-btn is-btn-ink" disabled={busy !== null || props.blocked !== null} aria-busy={busy === "call"} onClick={() => void act("call")}>
          call {label}
        </button>
        <button
          type="button"
          className="is-btn"
          disabled={busy !== null || props.blocked !== null || drop !== "none"}
          aria-busy={busy === "fade"}
          onClick={() => void act("fade")}
        >
          fade {label}
        </button>
      </div>
      {error ? (
        <p className="is-error" role="alert">
          {error}
        </p>
      ) : (
        <p className="is-meta num">
          {props.blocked ??
            (drop !== "none"
              ? "a fade takes the whole card."
              : `min ${usd(min)} · ${card.callersCount} called · ${card.fadersCount} faded${left > 0 ? ` · ${until(left)} left` : ""}`)}
        </p>
      )}
    </li>
  );
}

/** Time left on a card: "40m", "3h", "2d". */
function until(ms: number): string {
  return ms < 60_000 ? "1m" : ago(0, ms);
}

// --- Rivalries ---------------------------------------------------------------------------------------------------

/** "faders ahead", "callers won", "tied", "settled even". */
function leaderLine(leader: Rivalry["leader"], settled: boolean): string {
  if (leader === "tied") return settled ? "settled even" : "tied";
  return `${leader} ${settled ? "won" : "ahead"}`;
}

/** The server's "+$0.19" and "-$10" as signed figures: "▲ +$0.19", "▼ −$10". */
function signedLabel(label: string): { text: string; tone: "gain" | "loss" | "flat" } {
  const bare = label.replace(/^[+\-−]/, "");
  if (label.startsWith("+")) return { text: `▲ +${bare}`, tone: "gain" };
  if (label.startsWith("-") || label.startsWith("−")) return { text: `▼ −${bare}`, tone: "loss" };
  return { text: bare, tone: "flat" };
}

/** A side's stake, summed from its amount labels: "$19.63". */
const staked = (side: Rivalry["callers"]) => usd(side.reduce((sum, p) => sum + (Number(p.amountLabel.replace(/[^0-9.]/g, "")) || 0), 0), true);

/** Every card with money on both sides: the take, the split, each side's people and who's ahead. */
function Rivalries(props: { rivalries: readonly Rivalry[]; member: string }) {
  return (
    <section className="is-block" aria-labelledby="is-rivals-title">
      <header className="is-col-head">
        <h2 id="is-rivals-title" className="is-col-title">Rivalries · {props.rivalries.length}</h2>
      </header>
      {props.rivalries.length === 0 ? (
        <p className="is-line">no one's faded you yet. call a card someone else is fading.</p>
      ) : (
        <ul className="is-rows">
          {props.rivalries.map((r) => (
            <li key={r.offerId} className="is-rival">
              <span className="is-rival-quote">“{r.quote}”</span>
              <span className="is-rival-line num">
                {r.subject} · {r.settled ? "settled" : "live"} · <strong>{leaderLine(r.leader, r.settled)}</strong>
              </span>
              <ConvictionSplit
                callers={r.callers.length}
                faders={r.faders.length}
                callLabel={`${r.callers.length} called · ${staked(r.callers)}`}
                fadeLabel={`${r.faders.length} faded · ${staked(r.faders)}`}
              />
              <span className="is-rival-sides">
                {(["callers", "faders"] as const).map((key) => (
                  <span key={key} className={`is-rival-side${r.leader === key ? " is-rival-lead" : ""}`}>
                    <span className="is-rival-side-title">{key}</span>
                    {r[key].length === 0 ? (
                      <span className="is-meta">nobody</span>
                    ) : (
                      r[key].map((p) => {
                        const pnl = signedLabel(p.pnlLabel);
                        return (
                          <span key={p.name} className="is-rival-person num">
                            <span>{p.name === props.member ? `${p.name} (you)` : p.name}</span>
                            <span className="is-meta">{p.amountLabel} in</span>
                            <span className={`tone-${pnl.tone}`}>{pnl.text}</span>
                          </span>
                        );
                      })
                    )}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// --- Browser wallet ----------------------------------------------------------------------------------------------

function BrowserWallet({ wallet }: { wallet: WalletState }) {
  return (
    <section className="is-block" aria-labelledby="is-wallet-title">
      <header className="is-col-head">
        <h2 id="is-wallet-title" className="is-col-title">Browser wallet · read-only</h2>
      </header>
      {wallet.address ? <Mainnet address={wallet.address} onDisconnect={() => void wallet.disconnect()} /> : <WalletConnect wallet={wallet} />}
    </section>
  );
}

/** A connected browser wallet, read from Solana mainnet through the server: SOL, USDC and the RPC it came from. */
function Mainnet({ address, onDisconnect }: { address: string; onDisconnect: () => void }) {
  const [read, setRead] = useState<{ address: string; balance?: WalletBalanceResponse; error?: string } | null>(null);
  useEffect(() => {
    let live = true;
    fetchWalletBalance(address).then(
      (balance) => live && setRead({ address, balance }),
      (e: unknown) => live && setRead({ address, error: problem(e, "couldn't reach solana right now.") }),
    );
    return () => {
      live = false;
    };
  }, [address]);
  const now = read?.address === address ? read : null;
  return (
    <p className="is-mainnet" aria-live="polite">
      <span className="addr" title={address}>
        {shortAddress(address)}
      </span>
      {now?.balance ? (
        <>
          <span className="num">{now.balance.solBalance.toLocaleString("en-US", { maximumFractionDigits: 4 })} sol</span>
          <span className="num">{usd(now.balance.usdcBalance, true)} usdc</span>
          <span className="is-meta">
            {now.balance.rpcHost} · {now.balance.cluster}
          </span>
        </>
      ) : now?.error ? (
        <span className="tone-loss">{now.error}</span>
      ) : (
        <span>reading mainnet</span>
      )}
      <button type="button" className="is-text-btn" onClick={onDisconnect}>
        disconnect
      </button>
    </p>
  );
}

// --- Shared ------------------------------------------------------------------------------------------------------

/** The server's own line when it said one ("you're already in."), else `fallback`. */
function problem(e: unknown, fallback: string): string {
  if (e instanceof PublicApiError && e.reason) return e.reason;
  if (e instanceof PublicApiError && e.status === 401) return "sign in first.";
  return fallback;
}
