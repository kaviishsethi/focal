// /dashboard: a member's baskets and fades. It opens straight into the numbers: net equity, P&L, what's in play, then
// the open positions (each with who it's against), the call-vs-fade rivalries, the cards waiting for a call, and
// what's settled. Signed in, it reads the member's own account
// (their Privy access token); signed out, the demo account, which is the same sandbox /demo plays in (one cookie), so a
// "call 20" typed there is a row here. BRAND_KIT.md §7 and §8.
import { useContext, useEffect, useId, useState } from "react";
import { BrandFooter } from "../components/BrandFooter.tsx";
import { BrandHeader } from "../components/BrandHeader.tsx";
import { ConvictionSplit, ConvictionTicket } from "../components/ConvictionTicket.tsx";
import { WalletConnect } from "../components/WalletConnect.tsx";
import { PayoffScrubber } from "../components/PayoffScrubber.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { ago, legDetail } from "../lib/cards.ts";
import { signedUsd, usd } from "../lib/payoff.ts";
import { shortAddress, useSolanaWallet, type WalletState } from "../lib/solana-wallet.ts";
import {
  actOnDashboardCard,
  demoGroupId,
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
import { SessionContext } from "../session.ts";
import "../dashboard.css";

type Account = "mine" | "demo";
type Section = "active" | "rivalries" | "cards" | "history";
type Rivalry = DashboardSummaryResponse["rivalries"][number];
type Source = "all" | SourceKind;

const SOURCES: readonly Source[] = ["all", "imessage", "telegram", "web", "x"];
const PRESETS = [10, 20, 50] as const;
/** The server's ceiling for one call (CardActionInput). */
const MAX_CALL_USD = 10_000;

/** A fetcher for the account on show: the member's own with their token, else the demo account's. */
type Token = () => Promise<string | null>;

export function Dashboard() {
  // No session provider (a static page, a test) reads the same as signed out.
  const session = useContext(SessionContext);
  const signedIn = Boolean(session?.address);
  const [picked, setPicked] = useState<Account | null>(null);
  const account: Account = signedIn ? (picked ?? "mine") : "demo";
  const token: Token = async () => (account === "mine" && session ? session.accessToken() : null);

  const [loaded, setLoaded] = useState<{ account: Account; data: DashboardSummaryResponse } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [loads, setLoads] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [section, setSection] = useState<Section>("active");
  const [source, setSource] = useState<Source>("all");
  // A browser wallet, connected read-only: its mainnet balance, without a Privy sign-in.
  const wallet = useSolanaWallet();

  useEffect(() => {
    let live = true;
    setFailure(null);
    (async () => {
      const bearer = account === "mine" && session ? await session.accessToken() : null;
      if (account === "mine" && !bearer) throw new PublicApiError(401, "sign in first.");
      return fetchDashboardSummary(bearer);
    })().then(
      (data) => {
        if (live) setLoaded({ account, data });
      },
      (e: unknown) => {
        if (live) setFailure(problem(e, "couldn't load your numbers. try again."));
      },
    );
    return () => {
      live = false;
    };
    // session changes identity only when sign-in does
  }, [account, session, loads]);

  // Back from the /demo tab (or anywhere): read the numbers again, so a call made there is here.
  useEffect(() => {
    const again = () => setLoads((n) => n + 1);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);

  const data = loaded?.account === account ? loaded.data : null;

  function switchAccount(next: Account) {
    setPicked(next);
    setNotice(null);
  }

  function landed(next: DashboardSummaryResponse, message: string, then?: Section) {
    setLoaded({ account, data: next });
    setNotice(message);
    if (then) setSection(then);
  }

  return (
    <div className="db brand">
      <BrandHeader dark links={[]} action={{ label: "demo", href: "/demo" }} />
      <main className="db-page">
        <div className="db-overview brand-dark">
          <div className="db-wrap">
            {account === "demo" && (
              <p className="db-demo-pill">
                demo account. no real money.
                {!signedIn && (
                  <>
                    {" "}
                    <a href="/setup">sign in</a> to see yours.
                  </>
                )}
              </p>
            )}
            <div className="db-overview-head">
              <div>
                <h1 className="db-title">baskets &amp; fades</h1>
                <p className="db-member-sub">{data ? data.member.displayName : "loading account"}</p>
              </div>
              {signedIn && (
                <Segmented
                  className="db-account"
                  label="account"
                  options={[
                    { value: "mine", label: "my account" },
                    { value: "demo", label: "demo account" },
                  ]}
                  value={account}
                  onChange={switchAccount}
                />
              )}
            </div>

            {failure && !data && (
              <div className="db-empty">
                <p className="db-line">{failure}</p>
                <button type="button" className="btn btn-fade" onClick={() => setLoads((n) => n + 1)}>
                  try again
                </button>
              </div>
            )}
            {!data && !failure && <Skeleton />}
            {data && <EquityStrip data={data} account={account} wallet={wallet} />}
          </div>
        </div>

        {data && (
          <div className="db-sheet">
            <div className="db-wrap">
              <Workspace
                data={data}
                account={account}
                token={token}
                section={section}
                setSection={setSection}
                source={source}
                setSource={setSource}
                notice={notice}
                landed={landed}
              />
            </div>
          </div>
        )}
      </main>
      <BrandFooter />
    </div>
  );
}

// --- The equity strip ------------------------------------------------------------------------------------------

function EquityStrip({ data, account, wallet }: { data: DashboardSummaryResponse; account: Account; wallet: WalletState }) {
  const { metrics, member } = data;
  const [dollars, cents] = equityParts(metrics.totalEquityUsd);
  const net = signedUsd(metrics.netPnlUsd);
  return (
    <section className="db-strip" aria-label="your numbers">
      <div className="db-signer-bar">
        <p className="db-signer">
          <span className={`db-dot db-dot-${signerTone(member, account)}`} aria-hidden="true" />
          <span>{signerLine(member, account)}</span>
          {account === "mine" && member.walletAddress && (
            <span className="db-wallet addr">
              {shortAddress(member.walletAddress)}
              {member.balanceUsd !== null && ` · ${usd(member.balanceUsd, true)} usdc`}
            </span>
          )}
        </p>
        <div className="db-quick">
          <WalletConnect wallet={wallet} />
          <a className="db-pill-link" href="/setup">add funds</a>
          <a className="db-pill-link" href="/access">access</a>
          <a className="db-pill-link" href="/demo">chat playground</a>
          <a className="db-pill-link" href={`/g/${demoGroupId}`}>group board</a>
        </div>
      </div>
      {wallet.address && <Mainnet address={wallet.address} onDisconnect={() => void wallet.disconnect()} />}
      <div className="db-figures">
        <div className="db-stat db-equity">
          <p className="db-label">net equity</p>
          <p className="db-equity-figure num">
            {dollars}
            <span className="db-cents">{cents}</span>
          </p>
        </div>
        <div className="db-stat db-fact">
          <p className="db-label">net p&amp;l · {usd(metrics.realizedPnlUsd, true)} banked</p>
          <p className={`db-fact-figure num tone-${net.tone}`}>{net.text}</p>
        </div>
        <div className="db-stat db-fact">
          <p className="db-label">in play · {metrics.openCount} open</p>
          <p className="db-fact-figure num">{usd(metrics.totalDeployedUsd, true)}</p>
        </div>
        <div className="db-stat db-fact">
          <p className="db-label">
            hit rate · {metrics.beliefsLogged} {metrics.beliefsLogged === 1 ? "take" : "takes"} logged
          </p>
          <p className="db-fact-figure num">{metrics.hitRatePct === null ? "none yet" : `${metrics.hitRatePct}%`}</p>
        </div>
      </div>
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
    <p className="db-mainnet" aria-live="polite">
      <span className="addr db-mainnet-addr" title={address}>
        {shortAddress(address)}
      </span>
      {now?.balance ? (
        <>
          <span className="num">{now.balance.solBalance.toLocaleString("en-US", { maximumFractionDigits: 4 })} sol</span>
          <span className="num">{usd(now.balance.usdcBalance, true)} usdc</span>
          <span className="db-mainnet-rpc">
            {now.balance.rpcHost} · {now.balance.cluster}
          </span>
        </>
      ) : now?.error ? (
        <span className="tone-loss">{now.error}</span>
      ) : (
        <span>reading mainnet</span>
      )}
      <button type="button" className="b-link wc-btn" onClick={onDisconnect}>
        disconnect
      </button>
    </p>
  );
}

function signerTone(member: DashboardSummaryResponse["member"], account: Account): "on" | "off" {
  if (account === "demo") return "on";
  return member.signer === "active" && !member.paused ? "on" : "off";
}

function signerLine(member: DashboardSummaryResponse["member"], account: Account): string {
  if (account === "demo") return "demo signer. bluff plays your calls on the sandbox.";
  if (member.paused) return "paused. bluff won't act on your calls.";
  if (member.signer === "active") return "bluff can act on your calls.";
  return "bluff can't act on your calls yet.";
}

/** "$1,240" and ".50": the cents are dimmed on the equity numeral only. */
function equityParts(value: number): [string, string] {
  const cents = Math.round(Math.abs(value) * 100);
  const whole = Math.floor(cents / 100).toLocaleString("en-US");
  return [`${value < 0 ? "−" : ""}$${whole}`, `.${String(cents % 100).padStart(2, "0")}`];
}

// --- The workspace ---------------------------------------------------------------------------------------------

function Workspace(props: {
  data: DashboardSummaryResponse;
  account: Account;
  token: Token;
  section: Section;
  setSection: (s: Section) => void;
  source: Source;
  setSource: (s: Source) => void;
  notice: string | null;
  landed: (next: DashboardSummaryResponse, message: string, then?: Section) => void;
}) {
  const { data, section, source } = props;
  // A rivalry is a card's two sides across members, not one source's: that tab has no source filter.
  const items: Record<Section, readonly object[]> = {
    active: data.positions,
    rivalries: data.rivalries,
    cards: data.openCards,
    history: data.settled,
  };
  const keep = <T extends { source: SourceKind }>(list: readonly T[]) => (source === "all" ? list : list.filter((i) => i.source === source));
  const count = (s: Source) => (s === "all" ? items[section].length : items[section].filter((i) => "source" in i && i.source === s).length);
  // Only sources with something in this section (and the one picked); no control at all when one source has it all.
  const filled = section === "rivalries" ? [] : SOURCES.filter((s) => s !== "all" && count(s) > 0);
  const tabs = SOURCES.filter((s) => s === "all" || s === source || count(s) > 0);
  const member = data.member;
  const blocked =
    props.account === "demo"
      ? null
      : member.paused
        ? "you paused me. /access to turn me back on."
        : member.signer !== "active"
          ? "finish setup to call from here."
          : null;

  return (
    <section className="db-work" aria-label="baskets and fades">
      <div className="db-controls">
        <Segmented
          label="section"
          className="db-sections"
          options={[
            { value: "active", label: `active ${data.positions.length}` },
            { value: "rivalries", label: `rivalries ${data.rivalries.length}` },
            { value: "cards", label: `open cards ${data.openCards.length}` },
            { value: "history", label: `history ${data.settled.length}` },
          ]}
          value={section}
          onChange={props.setSection}
        />
        {section !== "rivalries" && (filled.length > 1 || source !== "all") && (
          <Segmented
            label="source"
            className="db-sources"
            options={tabs.map((s) => ({ value: s, label: `${s} ${count(s)}` }))}
            value={source}
            onChange={props.setSource}
          />
        )}
      </div>

      {props.notice && (
        <p className="db-notice" role="status">
          {props.notice}
        </p>
      )}

      {section === "active" && (
        <Positions positions={keep(data.positions)} rivalries={data.rivalries} member={data.member.displayName} token={props.token} landed={props.landed} />
      )}
      {section === "rivalries" && <Rivalries rivalries={data.rivalries} member={data.member.displayName} />}
      {section === "cards" && (
        <OpenCards cards={keep(data.openCards)} token={props.token} blocked={blocked} landed={props.landed} />
      )}
      {section === "history" && <History settled={keep(data.settled)} />}
    </section>
  );
}

// --- Active positions ------------------------------------------------------------------------------------------

function Positions(props: {
  positions: readonly DashboardPosition[];
  rivalries: readonly Rivalry[];
  member: string;
  token: Token;
  landed: (next: DashboardSummaryResponse, message: string) => void;
}) {
  if (props.positions.length === 0) return <p className="db-line db-empty">nothing open. call a card, or say something in the chat.</p>;
  return (
    <ul className="db-rows">
      {props.positions.map((pos) => (
        <PositionRow key={pos.id} pos={pos} rivalry={rivalryCue(pos, props.rivalries, props.member)} token={props.token} landed={props.landed} />
      ))}
    </ul>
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

function PositionRow(props: { pos: DashboardPosition; rivalry: string | null; token: Token; landed: (next: DashboardSummaryResponse, message: string) => void }) {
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
    <li className="db-row">
      <div className="db-row-line">
        <button type="button" className="db-row-main" aria-expanded={open} aria-controls={panel} onClick={() => setOpen((o) => !o)}>
          <span className="db-row-what">
            <span className="db-row-quote">
              <span className={`db-side db-side-${pos.side}`}>{pos.side}</span>{" "}
              <span className="db-row-quote-text">“{pos.quote}”</span>
            </span>
            <span className="db-row-meta">
              {pos.source} · {pos.groupLabel} · {pos.legs.map((l) => l.label).join(" · ")}
            </span>
            {props.rivalry && <span className="db-row-rival">{props.rivalry}</span>}
          </span>
          <span className="db-row-money">
            <span className={`db-row-pnl num tone-${pnl.tone}`}>{pnl.text}</span>
            <span className="db-row-sub num">
              {usd(pos.amountUsd, true)} in · {signedPct(pos.pnlPct)} since the {pos.side}
            </span>
          </span>
        </button>
        <div className="db-fold">
          {confirming ? (
            <span className="db-confirm">
              <span className="db-confirm-ask num">fold for ~{usd(pos.currentValueUsd, true)}?</span>
              <button type="button" className="db-text-btn db-text-strong" disabled={busy} aria-busy={busy} onClick={() => void fold()}>
                confirm fold
              </button>
              <button type="button" className="db-text-btn" disabled={busy} onClick={() => setConfirming(false)}>
                cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="db-fold-btn"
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
      </div>
      {error && (
        <p className="db-error" role="alert">
          {error}
        </p>
      )}
      {open && (
        <div className="db-panel" id={panel}>
          <ul className="db-legs">
            {pos.legs.map((leg) => {
              const legPnl = signedUsd(leg.pnlUsd);
              return (
                <li key={`${leg.kind}-${leg.symbol}-${leg.side}`} className="db-leg">
                  <span className="db-leg-what">
                    <span className="db-leg-label">{leg.label}</span>
                    <span className="db-leg-reason">{leg.reason}</span>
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
          {pos.payoff && (
            <div className="db-payoff">
              <PayoffScrubber curve={pos.payoff.curve} maxLossUsd={pos.payoff.maxLossUsd} describe={describeMove(pos.payoff.curve.kind)} />
            </div>
          )}
          {(pos.receiptId || pos.explorerUrl) && (
            <p className="db-links">
              {pos.receiptId && (
                <a className="b-link" href={`/r/${encodeURIComponent(pos.receiptId)}`}>
                  the receipt
                </a>
              )}
              {pos.explorerUrl && (
                <a className="b-link" href={pos.explorerUrl} target="_blank" rel="noreferrer">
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

/** A position's curve is along its own axis: its way, or against it. */
function describeMove(kind: "moves" | "binary") {
  if (kind === "binary") return (m: number) => (m >= 0 ? "if you're right" : "if you're wrong");
  return (m: number) => (m === 0 ? "if nothing moves" : `if it moves ${Math.abs(m)}% ${m > 0 ? "your way" : "against you"}`);
}

/** The server marks an unreadable price with a dash; say it in words. */
const mark = (label: string) => (label === "—" || label === "-" ? "no mark yet" : label);

/** "+6.2%", "−3%", "0%". */
function signedPct(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  if (rounded === 0) return "0%";
  return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded)}%`;
}

// --- Open cards ------------------------------------------------------------------------------------------------

function OpenCards(props: {
  cards: readonly DashboardOpenCard[];
  token: Token;
  blocked: string | null;
  landed: (next: DashboardSummaryResponse, message: string, then?: Section) => void;
}) {
  const now = Date.now();
  if (props.cards.length === 0) return <p className="db-line db-empty">nothing waiting. say something in the chat.</p>;
  return (
    <ul className="db-rail">
      {props.cards.map((card) => (
        <li key={card.offerId}>
          <CardTicket card={card} now={now} token={props.token} blocked={props.blocked} landed={props.landed} />
        </li>
      ))}
    </ul>
  );
}

function CardTicket(props: {
  card: DashboardOpenCard;
  now: number;
  token: Token;
  blocked: string | null;
  landed: (next: DashboardSummaryResponse, message: string, then?: Section) => void;
}) {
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
      const done = await actOnDashboardCard(
        card.offerId,
        { side, amountUsd: typed, ...(side === "call" && drop !== "none" ? { dropLeg: drop } : {}) },
        await props.token(),
      );
      props.landed(done.summary, done.message, "active");
    } catch (e) {
      setError(problem(e, "didn't go through. nothing moved."));
    } finally {
      setBusy(null);
    }
  }

  const label = Number.isFinite(typed) && typed > 0 ? usd(typed) : "";
  const left = card.expiresAt - props.now;
  return (
    <ConvictionTicket
      author={card.authorName}
      meta={`${card.source} · ${card.groupLabel}`}
      quote={card.quote}
      clamp
      legs={card.legs.map((leg) => ({
        label: leg.label,
        detail: drop === leg.kind ? "dropped" : legDetail(leg),
      }))}
      stub={
        <div className="db-stub">
          <div className="db-amount">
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
          <div className="ticket-actions">
            <button
              type="button"
              className="btn btn-call"
              disabled={busy !== null || props.blocked !== null}
              aria-busy={busy === "call"}
              onClick={() => void act("call")}
            >
              call {label}
            </button>
            <button
              type="button"
              className="btn btn-fade"
              disabled={busy !== null || props.blocked !== null || drop !== "none"}
              aria-busy={busy === "fade"}
              onClick={() => void act("fade")}
            >
              fade {label}
            </button>
          </div>
          {error ? (
            <p className="ticket-note db-error" role="alert">
              {error}
            </p>
          ) : (
            <p className="ticket-note num">
              {props.blocked ??
                (drop !== "none"
                  ? "a fade takes the whole card."
                  : `min ${usd(min)} · ${card.callersCount} called · ${card.fadersCount} faded${left > 0 ? ` · ${until(left)} left` : ""}`)}
            </p>
          )}
        </div>
      }
    />
  );
}

/** Time left on a card: "40m", "3h", "2d". */
function until(ms: number): string {
  return ms < 60_000 ? "1m" : ago(0, ms);
}

// --- History ---------------------------------------------------------------------------------------------------

const OUTCOME: Record<DashboardSettledItem["outcome"], string> = { right: "right", wrong: "wrong", closed: "folded" };

function History(props: { settled: readonly DashboardSettledItem[] }) {
  if (props.settled.length === 0) return <p className="db-line db-empty">nothing settled yet.</p>;
  return (
    <ul className="db-history">
      {props.settled.map((item) => {
        const pnl = item.pnlUsd === null ? null : signedUsd(item.pnlUsd);
        return (
          <li key={item.id} className="db-hist-row">
            <span className="db-hist-date num">{day(item.settledAt)}</span>
            <span className="db-hist-what">
              <span className="db-hist-quote">“{item.quote}”</span>
              <span className="db-hist-verdict">
                {item.side ? `${item.side} · ` : ""}
                {OUTCOME[item.outcome]} · {item.verdictLine}
              </span>
            </span>
            <span className={`db-hist-pnl num tone-${pnl?.tone ?? "flat"}`}>{pnl ? pnl.text : "no money on it"}</span>
            {item.receiptId ? (
              <a className="b-link db-hist-link" href={`/r/${encodeURIComponent(item.receiptId)}`}>
                receipt
              </a>
            ) : (
              <span className="db-hist-link" />
            )}
          </li>
        );
      })}
    </ul>
  );
}

// --- Rivalries -------------------------------------------------------------------------------------------------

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
  if (props.rivalries.length === 0) return <p className="db-line db-empty">no one's faded you yet. call a card someone else is fading.</p>;
  return (
    <ul className="db-rivals">
      {props.rivalries.map((r) => (
        <li key={r.offerId} className="db-rival">
          <span className="db-rival-quote">“{r.quote}”</span>
          <span className="db-rival-line num">
            {r.subject} · {r.settled ? "settled" : "live"} · <strong>{leaderLine(r.leader, r.settled)}</strong>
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
                <span className="db-rival-side-title">{key}</span>
                {r[key].length === 0 ? (
                  <span className="db-rival-person db-rival-none">nobody</span>
                ) : (
                  r[key].map((p) => {
                    const pnl = signedLabel(p.pnlLabel);
                    return (
                      <span key={p.name} className="db-rival-person num">
                        <span className="db-rival-name">{p.name === props.member ? `${p.name} (you)` : p.name}</span>
                        <span className="db-rival-in">{p.amountLabel} in</span>
                        <span className={`db-rival-pnl tone-${pnl.tone}`}>{pnl.text}</span>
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

/** "dec 2". */
const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" }).toLowerCase();

// --- Shared ----------------------------------------------------------------------------------------------------

function Skeleton() {
  return (
    <div className="db-skel" aria-busy="true" aria-label="loading your numbers">
      <span className="db-skel-equity" />
      <span className="db-skel-line" />
      <span className="db-skel-row" />
      <span className="db-skel-row" />
      <span className="db-skel-row" />
    </div>
  );
}

/** The server's own line when it said one ("you're already in."), else `fallback`. */
function problem(e: unknown, fallback: string): string {
  if (e instanceof PublicApiError && e.reason) return e.reason;
  if (e instanceof PublicApiError && e.status === 401) return "sign in first.";
  return fallback;
}
