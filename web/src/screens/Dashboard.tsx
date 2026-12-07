// The member's dashboard, under the shared nav: who and the signer, then net equity in large mono figures over a
// full-bleed horizon of net P&L (hover for each point), then five underline tabs — positions (each with its venue mix
// as dots; expand into legs and payoff; fold only after the dollar figure is read back), the Build studio (first when
// nothing is open), cards waiting on the member, rivalries, and settled history. The wallets close the page.
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { BrandFooter } from "../components/BrandFooter.tsx";
import { describeMix, DotMix, DotRow, type MixPart } from "../components/Dots.tsx";
import { FocalIris } from "../components/FocalIris.tsx";
import { HorizonChart } from "../components/HorizonChart.tsx";
import { ConvictionSplit } from "../components/ConvictionTicket.tsx";
import { PayoffScrubber } from "../components/PayoffScrubber.tsx";
import { PortfolioStudio } from "../components/PortfolioBuild.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { SiteNav } from "../components/SiteNav.tsx";
import { WalletConnect } from "../components/WalletConnect.tsx";
import { ago, legName, SOURCE_NAME } from "../lib/cards.ts";
import { horizonColumn } from "../lib/dots.ts";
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

type Tab = "positions" | "build" | "waiting" | "rivalries" | "settled";
type Rivalry = DashboardSummaryResponse["rivalries"][number];
type Source = "all" | SourceKind;
type Token = () => Promise<string>;
type Landed = (next: DashboardSummaryResponse, message: string, then?: Tab) => void;

const SOURCES: readonly SourceKind[] = ["imessage", "telegram", "web", "x"];
const PRESETS = [10, 20, 50] as const;
/** The server's ceiling for one call (CardActionInput). */
const MAX_CALL_USD = 10_000;

export function Dashboard() {
  const session = useContext(SessionContext);
  if (session?.ready && session.address) return <DashboardAccount key={session.address} session={session} />;
  return (
    <Shell>
      <section className="db-signin db-wrap" aria-labelledby="db-signin-title">
        <div className="db-signin-copy">
          <h1 id="db-signin-title" className="db-signin-title">Your focal portfolio</h1>
          {session && !session.ready ? (
            <p className="db-quiet" role="status">Loading your account…</p>
          ) : (
            <>
              <p className="db-lead">Sign in to see positions and receipts.</p>
              <a className="btn-primary" href="/setup">Sign in</a>
            </>
          )}
        </div>
        <FocalIris className="db-signin-iris" />
      </section>
    </Shell>
  );
}

/** The nav, the page every state shares, and the footer. */
function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="db brand brand-calm">
      <SiteNav current="/dashboard" />
      <main id="main" className="db-main">
        {children}
      </main>
      <BrandFooter />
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
  // Nothing open yet: the account opens on Build, something it can act on.
  const [tab, setTab] = useState<Tab | null>(null);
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
        if (live) setFailure(problem(e, "Couldn’t load your numbers. Try again."));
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
    if (then) setTab(then);
  };

  return (
    <Shell>
      {failure && !data && (
        <section className="db-state db-wrap">
          <p className="db-quiet">{failure}</p>
          <button type="button" className="calm-btn" onClick={() => setLoads((n) => n + 1)}>
            Try again
          </button>
        </section>
      )}
      {!data && !failure && (
        <section className="db-state db-wrap" aria-busy="true">
          <p className="db-quiet">Loading your numbers…</p>
        </section>
      )}
      {data && (
        <>
          <Equity data={data} />
          <div className="db-wrap db-body">
            <Tabs data={data} tab={tab ?? (data.positions.length ? "positions" : "build")} setTab={setTab} notice={notice} token={token} landed={landed} />
            <Wallets data={data} wallet={wallet} />
          </div>
        </>
      )}
    </Shell>
  );
}

// --- Member strip ------------------------------------------------------------------------------------------------

function MemberBar({ data }: { data: DashboardSummaryResponse }) {
  const { member } = data;
  const signer = member.paused
    ? { label: "Paused", name: "Signer paused", href: "/access", on: false }
    : member.signer === "active"
      ? { label: "Active", name: "Signer active", href: "/access", on: true }
      : { label: "Finish setup", name: "Finish setup", href: "/setup", on: false };
  return (
    <div className="db-member">
      <span className="db-member-name">
        {member.displayName}
        {data.mode === "paper" && <span className="db-paper">Paper</span>}
      </span>
      <span className="db-member-side">
        <a className="db-signer" href={signer.href} aria-label={signer.name} title={signer.name}>
          <span className={`db-dot${signer.on ? " db-dot-on" : ""}`} aria-hidden="true" />
          {signer.label}
        </a>
        {member.balanceUsd !== null && <span className="db-member-balance num">{usd(member.balanceUsd, true)} USDC</span>}
        <a className="btn-ghost btn-sm" href="/setup">Add money</a>
      </span>
    </div>
  );
}

// --- Equity ------------------------------------------------------------------------------------------------------

/** Net P&L over time: zero, then the running total as each basket or take settled, then where it stands now. */
export function pnlPath(data: Pick<DashboardSummaryResponse, "settled" | "metrics">): number[] {
  const settled = data.settled.filter((s) => s.pnlUsd !== null).sort((a, b) => a.settledAt - b.settledAt);
  let total = 0;
  return [0, ...settled.map((s) => (total += s.pnlUsd!)), data.metrics.netPnlUsd];
}

/** The words for each point on the net P&L path: where it started, each settlement by date, and now. */
function pathLabels(data: Pick<DashboardSummaryResponse, "settled">): string[] {
  const settled = data.settled.filter((s) => s.pnlUsd !== null).sort((a, b) => a.settledAt - b.settledAt);
  return ["Start", ...settled.map((s) => day(s.settledAt)), "Now"];
}

function Equity({ data }: { data: DashboardSummaryResponse }) {
  const { metrics } = data;
  const [whole, cents] = equityParts(metrics.totalEquityUsd);
  const net = signedUsd(metrics.netPnlUsd);
  const open = signedUsd(metrics.unrealizedPnlUsd);
  const basis = metrics.totalDeployedUsd;
  const path = pnlPath(data);
  const labels = pathLabels(data);
  const [at, setAt] = useState<number | null>(null);
  const point = at ?? path.length - 1;
  const read = signedUsd(path[point]!);
  const last = Math.max(1, path.length - 1);

  // The readout pill rides above the column it reads, clamped inside the chart; the guide marks that column.
  const plot = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLParagraphElement>(null);
  const [place, setPlace] = useState<{ guide: number; pill: number } | null>(null);
  useLayoutEffect(() => {
    const box = plot.current;
    if (!box) return;
    const measure = () => {
      const width = box.getBoundingClientRect().width;
      if (width <= 0) return;
      const guide = horizonColumn(width, point / last).x;
      const half = (pill.current?.offsetWidth ?? 0) / 2;
      const wrapWidth = Math.min(width, 1280);
      const inset = Math.max(8, (width - wrapWidth) / 2 + 24);
      setPlace({ guide, pill: Math.min(Math.max(guide, inset + half), width - inset - half) });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [point, last, read.text]);

  function onMove(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    const nx = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    setAt(Math.round(nx * last));
  }

  return (
    <section className="db-equity" aria-label="net equity">
      <div className="db-wrap">
        <MemberBar data={data} />
        <div className="db-figure">
          <p className="db-label">Net equity</p>
          <p className="db-big num">
            {whole}
            <span className="db-cents">{cents}</span>
          </p>
          <p className="db-delta num">
            {basis > 0 ? (
              <>
                <span className={`tone-${open.tone}`}>{arrowPct((metrics.unrealizedPnlUsd / basis) * 100)}</span>
                <span className="db-quiet">{usd(basis, true)} in play</span>
              </>
            ) : (
              <span className="db-quiet">Nothing in play</span>
            )}
          </p>
        </div>
      </div>
      <div className="db-wrap">
        <p className="db-label db-chart-label">Net P&amp;L</p>
      </div>
      <div ref={plot} className="db-plot" onPointerMove={onMove} onPointerLeave={() => setAt(null)}>
        {at !== null && place && <span className="db-guide" style={{ left: place.guide }} aria-hidden="true" />}
        <p ref={pill} className="db-readout num" style={place ? { left: place.pill } : undefined} aria-hidden="true">
          <span>{labels[point]}</span> <span className={`tone-${read.tone}`}>{read.text}</span>
        </p>
        <HorizonChart
          className={`db-chart tone-${net.tone}`}
          values={path}
          focus={at === null ? null : at / last}
          label={`net p&l over time, ${data.settled.length} settled: now ${net.text}`}
        />
      </div>
    </section>
  );
}

/** "$1,240" and ".50": the cents are dimmed on the equity numeral only. */
function equityParts(value: number): [string, string] {
  const cents = Math.round(Math.abs(value) * 100);
  const whole = Math.floor(cents / 100).toLocaleString("en-US");
  return [`${value < 0 ? "−" : ""}$${whole}`, `.${String(cents % 100).padStart(2, "0")}`];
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

// --- Tabs --------------------------------------------------------------------------------------------------------

function Tabs(props: { data: DashboardSummaryResponse; tab: Tab; setTab: (t: Tab) => void; notice: string | null; token: Token; landed: Landed }) {
  const { data, tab } = props;
  const base = useId();
  const refs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: "positions", label: "Positions", count: data.positions.length },
    { key: "build", label: "Build" },
    { key: "waiting", label: "Waiting", count: data.openCards.length },
    { key: "rivalries", label: "Friends", count: data.rivalries.length },
    { key: "settled", label: "Settled", count: data.settled.length },
  ];
  // With nothing open, Build leads.
  if (data.positions.length === 0) tabs.unshift(...tabs.splice(1, 1));

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const at = tabs.findIndex((t) => t.key === tab);
    const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : step ? (at + step + tabs.length) % tabs.length : -1;
    if (next < 0) return;
    e.preventDefault();
    const key = tabs[next]!.key;
    props.setTab(key);
    refs.current[key]?.focus();
  }

  const panel = (key: Tab, body: ReactNode) => (
    <div key={key} role="tabpanel" id={`${base}-${key}-panel`} aria-labelledby={`${base}-${key}-tab`} hidden={tab !== key} className="db-panel">
      {body}
    </div>
  );

  return (
    <>
      <div role="tablist" aria-label="dashboard" className="db-tabs" onKeyDown={onKey}>
        {tabs.map((t) => (
          <button
            key={t.key}
            ref={(el) => {
              refs.current[t.key] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-${t.key}-tab`}
            aria-controls={`${base}-${t.key}-panel`}
            aria-selected={tab === t.key}
            tabIndex={tab === t.key ? 0 : -1}
            className="db-tab"
            onClick={() => props.setTab(t.key)}
          >
            {t.label}
            {t.count !== undefined && (
              <>
                {" "}
                <span className="db-count num">{t.count}</span>
              </>
            )}
          </button>
        ))}
      </div>
      {props.notice && (
        <p className="db-notice" role="status">
          {props.notice}
        </p>
      )}
      {panel("positions", <Positions data={data} token={props.token} landed={props.landed} onBuild={() => props.setTab("build")} />)}
      {panel("build", <PortfolioStudio />)}
      {panel("waiting", <WaitingCards data={data} token={props.token} landed={props.landed} />)}
      {panel("rivalries", <Rivalries rivalries={data.rivalries} member={data.member.displayName} />)}
      {panel("settled", <History data={data} />)}
    </>
  );
}

// --- Positions ---------------------------------------------------------------------------------------------------

function Positions(props: { data: DashboardSummaryResponse; token: Token; landed: Landed; onBuild: () => void }) {
  const { data } = props;
  const [source, setSource] = useState<Source>("all");
  // Only sources with something open (and the one picked); no filter at all when one source has it all.
  const filled = SOURCES.filter((s) => s === source || data.positions.some((p) => p.source === s));
  const shown = source === "all" ? data.positions : data.positions.filter((p) => p.source === source);

  return (
    <>
      {(filled.length > 1 || source !== "all") && (
        <Segmented
          className="db-filter"
          label="source"
          options={[{ value: "all" as Source, label: "All" }, ...filled.map((s) => ({ value: s as Source, label: SOURCE_NAME[s] }))]}
          value={source}
          onChange={setSource}
        />
      )}
      {shown.length ? (
        <ul className="db-rows">
          {shown.map((pos) => (
            <PositionRow key={pos.id} pos={pos} rivalry={rivalryCue(pos, data.rivalries, data.member.displayName)} token={props.token} landed={props.landed} />
          ))}
        </ul>
      ) : (
        <ul className="db-next" aria-label="next steps">
          <li>
            <a href="/setup">
              <span>Text focal a belief</span>
              <span aria-hidden="true">→</span>
            </a>
          </li>
          <li>
            <button type="button" onClick={props.onBuild}>
              <span>Build one here</span>
              <span aria-hidden="true">→</span>
            </button>
          </li>
        </ul>
      )}
    </>
  );
}

/**
 * Who a position is up against, when its card has money on the other side: "vs maya · you're ahead".
 * A rivalry is keyed by the card's offer, so a fade (its own offer) still finds its card's.
 */
function rivalryCue(pos: DashboardPosition, rivalries: readonly Rivalry[], member: string): string | null {
  const r = rivalries.find((x) => x.offerId === pos.cardOfferId && !x.settled);
  if (!r) return null;
  const mine = pos.side === "call" ? "callers" : "faders";
  const others = (pos.side === "call" ? r.faders : r.callers).map((p) => p.name).filter((n) => n !== member);
  if (others.length === 0) return null;
  const standing = r.leader === "tied" ? "dead even" : r.leader === mine ? "you're ahead" : "you're behind";
  return `vs ${others.join(", ")} · ${standing}`;
}

const SIDE = { call: "Call", fade: "Fade" } as const;

/** A leg as one holding for a run of them: "NVDA 1x Long", so " · " is free to separate the holdings. */
const holding = (leg: Parameters<typeof legName>[0]) => legName(leg).replace(" · ", " ");

function PositionRow(props: { pos: DashboardPosition; rivalry: string | null; token: Token; landed: Landed }) {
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
      setError(problem(e, "Didn’t go through. Nothing moved."));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="db-pos">
      <div className="db-pos-line">
        <button type="button" className="db-pos-main" aria-expanded={open} aria-controls={panel} onClick={() => setOpen((o) => !o)}>
          <span className="db-quote">
            <span className={`db-side db-side-${pos.side}`}>{SIDE[pos.side]}</span> “{pos.quote}”
          </span>
          <span className="db-legline">
            <DotMix className="db-mix" parts={legMix(pos)} count={Math.max(1, pos.legs.length)} label={describeMix(legMix(pos))} />
            <span className="db-legnames">{pos.legs.map(holding).join(" · ")}</span>
          </span>
          <span className="db-meta">
            {SOURCE_NAME[pos.source]} · {pos.groupLabel}
            {props.rivalry && <span className="db-rival-cue"> · {props.rivalry}</span>}
          </span>
        </button>
        <div className="db-pos-money">
          <span className="db-value num">{usd(pos.currentValueUsd, true)}</span>
          <span className={`db-change num tone-${pnl.tone}`}>
            {pnl.text} · {signedPct(pos.pnlPct)}
          </span>
          <div className="db-fold">
            {confirming ? (
              <span className="db-confirm">
                <span className="num">Fold for ~{usd(pos.currentValueUsd, true)}?</span>
                <button type="button" className="calm-link db-danger" disabled={busy} aria-busy={busy} onClick={() => void fold()}>
                  Confirm fold
                </button>
                <button type="button" className="calm-link" disabled={busy} onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="calm-link"
                aria-label={`Fold “${pos.quote}”`}
                onClick={() => {
                  setError(null);
                  setConfirming(true);
                }}
              >
                Fold
              </button>
            )}
          </div>
        </div>
      </div>
      {error && (
        <p className="db-error" role="alert">
          {error}
        </p>
      )}
      {open && (
        <div className="db-detail" id={panel}>
          <ul className="db-legs">
            {pos.legs.map((leg) => {
              const legPnl = signedUsd(leg.pnlUsd);
              return (
                <li key={`${leg.kind}-${leg.symbol}-${leg.side}`} className="db-leg">
                  <span className="db-leg-what">
                    <span className="db-leg-name">{legName(leg)}</span>
                    <span className="db-meta">
                      {leg.label} · {leg.reason}
                    </span>
                  </span>
                  <span className="db-leg-nums num">
                    <span>
                      {usd(leg.spendUsd, true)} · {mark(leg.entryLabel)} → {mark(leg.markLabel)}
                    </span>
                    <span className={`tone-${legPnl.tone}`}>{legPnl.text}</span>
                  </span>
                </li>
              );
            })}
          </ul>
          {pos.payoff && <PayoffScrubber curve={pos.payoff.curve} maxLossUsd={pos.payoff.maxLossUsd} describe={describeMove(pos.payoff.curve.kind)} />}
          {(pos.receiptId || pos.explorerUrl) && (
            <p className="db-links">
              {pos.receiptId && (
                <a className="calm-link db-stamped" href={`/r/${encodeURIComponent(pos.receiptId)}`}>
                  <DotRow count={pos.legs.length} />
                  Receipt
                </a>
              )}
              {pos.explorerUrl && (
                <a className="calm-link" href={pos.explorerUrl} target="_blank" rel="noreferrer">
                  Solscan ↗
                </a>
              )}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

/** A position's legs as shares of what went in, by venue. */
const legMix = (pos: DashboardPosition): MixPart[] => pos.legs.map((leg) => ({ venue: leg.kind, weight: leg.spendUsd }));

/** A position's curve is along its own axis: its way, or against it. */
function describeMove(kind: "moves" | "binary") {
  if (kind === "binary") return (m: number) => (m >= 0 ? "if you're right" : "if you're wrong");
  return (m: number) => (m === 0 ? "if nothing moves" : `if it moves ${Math.abs(m)}% ${m > 0 ? "your way" : "against you"}`);
}

/** The server marks an unreadable price with a dash; say it in words. */
const mark = (label: string) => (label === "—" || label === "-" ? "no mark yet" : label);

// --- Waiting cards -----------------------------------------------------------------------------------------------

function WaitingCards({ data, token, landed }: { data: DashboardSummaryResponse; token: Token; landed: Landed }) {
  const now = Date.now();
  const member = data.member;
  const blocked = member.paused ? "focal is paused. Turn it back on in Access." : member.signer !== "active" ? "Finish setup to call from here." : null;
  if (data.openCards.length === 0) return <p className="db-empty">Nothing waiting on you.</p>;
  return (
    <ul className="db-rows">
      {data.openCards.map((card) => (
        <CardRow key={card.offerId} card={card} now={now} token={token} blocked={blocked} landed={landed} />
      ))}
    </ul>
  );
}

function CardRow(props: { card: DashboardOpenCard; now: number; token: Token; blocked: string | null; landed: Landed }) {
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
    if (!Number.isFinite(value) || value <= 0) return "Say an amount, like 20.";
    if (Math.round(value * 100) !== value * 100) return "Whole cents only.";
    if (value < min) return `${usd(value)} is under the ${usd(min)} minimum.`;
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
      props.landed(done.summary, done.message, "positions");
    } catch (e) {
      setError(problem(e, "Didn’t go through. Nothing moved."));
    } finally {
      setBusy(null);
    }
  }

  const label = Number.isFinite(typed) && typed > 0 ? usd(typed) : "";
  const left = card.expiresAt - props.now;
  return (
    <li className="db-card">
      <p className="db-quote">“{card.quote}”</p>
      <p className="db-meta">
        {card.authorName} · {SOURCE_NAME[card.source]} · {card.groupLabel}
      </p>
      <ul className="db-card-legs">
        {card.legs.map((leg) => (
          <li key={`${leg.kind}-${leg.symbol}`} className={drop === leg.kind ? "db-dropped" : undefined}>
            <span className="db-tag">{legName(leg)}</span> {leg.label}
          </li>
        ))}
      </ul>
      <div className="db-card-controls">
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
        <label className="db-custom">
          <span aria-hidden="true">$</span>
          <input
            aria-label="other amount"
            inputMode="decimal"
            placeholder="Other"
            value={custom}
            onChange={(e) => {
              setCustom(e.target.value.replace(/[^\d.]/g, ""));
              setError(null);
            }}
          />
        </label>
        {pairable && (
          <Segmented
            label="legs"
            options={[
              { value: "none", label: "Both legs" },
              { value: "perp", label: "Drop perp" },
              { value: "event", label: "Drop event" },
            ]}
            value={drop}
            onChange={setDrop}
          />
        )}
      </div>
      <div className="db-card-actions">
        <button type="button" className="calm-btn calm-btn-ink" disabled={busy !== null || props.blocked !== null} aria-busy={busy === "call"} onClick={() => void act("call")}>
          Call {label}
        </button>
        <button
          type="button"
          className="calm-btn"
          disabled={busy !== null || props.blocked !== null || drop !== "none"}
          aria-busy={busy === "fade"}
          onClick={() => void act("fade")}
        >
          Fade {label}
        </button>
      </div>
      {error ? (
        <p className="db-error" role="alert">
          {error}
        </p>
      ) : (
        <p className="db-meta num">
          {props.blocked ??
            (drop !== "none"
              ? "A fade takes the whole card."
              : `Min ${usd(min)} · ${card.callersCount} called · ${card.fadersCount} faded${left > 0 ? ` · ${until(left)} left` : ""}`)}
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

/** "Faders ahead", "Callers won", "Tied", "Settled even". */
function leaderLine(leader: Rivalry["leader"], settled: boolean): string {
  if (leader === "tied") return settled ? "Settled even" : "Tied";
  return `${leader === "callers" ? "Callers" : "Faders"} ${settled ? "won" : "ahead"}`;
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
  if (props.rivalries.length === 0) return <p className="db-empty">No group calls with friends yet. Back or fade a card in a group chat.</p>;
  return (
    <ul className="db-rows">
      {props.rivalries.map((r) => (
        <li key={r.offerId} className="db-rival">
          <span className="db-quote">“{r.quote}”</span>
          <span className="db-rival-line db-meta">
            {r.subject} · {r.settled ? "Settled" : "Live"} · <strong>{leaderLine(r.leader, r.settled)}</strong>
          </span>
          <ConvictionSplit
            callers={r.callers.length}
            faders={r.faders.length}
            callLabel={`${r.callers.length} called · ${staked(r.callers)}`}
            fadeLabel={`${r.faders.length} faded · ${staked(r.faders)}`}
          />
          <span className="db-rival-sides">
            {(["callers", "faders"] as const).map((key) => (
              <span key={key} className={`db-rival-side${r.leader === key ? " db-rival-lead" : ""}`}>
                <span className="db-rival-title">{key === "callers" ? "Callers" : "Faders"}</span>
                {r[key].length === 0 ? (
                  <span className="db-meta">Nobody</span>
                ) : (
                  r[key].map((p) => {
                    const pnl = signedLabel(p.pnlLabel);
                    return (
                      <span key={p.name} className="db-rival-person num">
                        <span>{p.name === props.member ? `${p.name} (you)` : p.name}</span>
                        <span className="db-meta">{p.amountLabel} in</span>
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
  );
}

// --- Settled -----------------------------------------------------------------------------------------------------

const OUTCOME: Record<DashboardSettledItem["outcome"], string> = { right: "Right", wrong: "Wrong", closed: "Folded" };

function History({ data }: { data: DashboardSummaryResponse }) {
  const { metrics, settled } = data;
  if (settled.length === 0) return <p className="db-empty">Nothing settled yet.</p>;
  const realized = signedUsd(metrics.realizedPnlUsd);
  return (
    <>
      <p className="db-summary num">
        <span className={`tone-${realized.tone}`}>{realized.text}</span> realized
        {metrics.hitRatePct !== null && <> · {metrics.hitRatePct}% hit rate</>}
      </p>
      <ul className="db-rows">
        {settled.map((item) => {
          const pnl = item.pnlUsd === null ? null : signedUsd(item.pnlUsd);
          return (
            <li key={item.id} className="db-hist">
              <span className="db-hist-date db-meta num">{day(item.settledAt)}</span>
              <span className="db-hist-what">
                <span className="db-quote">“{item.quote}”</span>
                <span className="db-meta">
                  {item.side ? `${SIDE[item.side]} · ` : ""}
                  {OUTCOME[item.outcome]} · {item.verdictLine}
                </span>
              </span>
              <span className={`db-hist-pnl num tone-${pnl?.tone ?? "flat"}`}>{pnl ? pnl.text : "No money on it"}</span>
              {item.receiptId ? (
                <a className="calm-link db-stamped" href={`/r/${encodeURIComponent(item.receiptId)}`}>
                  <DotRow count={1} />
                  Receipt
                </a>
              ) : (
                <span />
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** "Dec 2". */
const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });

// --- Wallets -----------------------------------------------------------------------------------------------------

function Wallets({ data, wallet }: { data: DashboardSummaryResponse; wallet: WalletState }) {
  const address = data.member.walletAddress;
  return (
    <section className="db-wallets" aria-label="wallets">
      {address && (
        <p className="db-wallet">
          <span className="db-label">focal wallet</span>
          <span className="addr" title={address}>
            {shortAddress(address)}
          </span>
        </p>
      )}
      <div className="db-wallet">
        <span className="db-label">Browser wallet · read-only</span>
        {wallet.address ? <Mainnet address={wallet.address} onDisconnect={() => void wallet.disconnect()} /> : <WalletConnect wallet={wallet} label="Connect wallet" />}
      </div>
    </section>
  );
}

/** A connected browser wallet, read from Solana mainnet through the server: SOL and USDC. */
function Mainnet({ address, onDisconnect }: { address: string; onDisconnect: () => void }) {
  const [read, setRead] = useState<{ address: string; balance?: WalletBalanceResponse; error?: string } | null>(null);
  useEffect(() => {
    let live = true;
    fetchWalletBalance(address).then(
      (balance) => live && setRead({ address, balance }),
      (e: unknown) => live && setRead({ address, error: problem(e, "Couldn’t reach Solana right now.") }),
    );
    return () => {
      live = false;
    };
  }, [address]);
  const now = read?.address === address ? read : null;
  return (
    <span className="db-mainnet" aria-live="polite">
      <span className="addr" title={address}>
        {shortAddress(address)}
      </span>
      {now?.balance ? (
        <>
          <span className="num">{now.balance.solBalance.toLocaleString("en-US", { maximumFractionDigits: 4 })} SOL</span>
          <span className="num">{usd(now.balance.usdcBalance, true)} USDC</span>
        </>
      ) : now?.error ? (
        <span className="tone-loss">{now.error}</span>
      ) : (
        <span className="db-quiet">Reading mainnet…</span>
      )}
      <button type="button" className="calm-link" onClick={onDisconnect}>
        Disconnect
      </button>
    </span>
  );
}

// --- Shared ------------------------------------------------------------------------------------------------------

/** The server's own line when it said one ("you're already in."), else `fallback`. */
function problem(e: unknown, fallback: string): string {
  if (e instanceof PublicApiError && e.reason) return e.reason;
  if (e instanceof PublicApiError && e.status === 401) return "sign in first.";
  return fallback;
}
