// The member's dashboard: an investing app shell. A left sidebar names the pages (Home, Explore, Portfolio, Agents,
// Activity, and Ideas only while a group chat has one open or money on both sides of one) and pins the member's
// status, wallet and Add money at its foot. Home is the overview: equity over a horizon you can scrub, the KPI bar, a
// holdings snapshot, trending markets and active agents. Explore lists every live market by asset class, never by
// venue, with one-tap Buy / Short / Yes / No, then belief ideas that open Build. Portfolio is the full holdings table,
// each row opening into its legs and closing only after the dollar figure is read back. Agents runs the analysts and
// triggers; Activity is the closed-trade ledger. Home, Explore and Portfolio keep a Trade | Build rail beside them;
// the other pages take the width. Below 1080px the rail stacks under the page; below 768px the sidebar becomes a
// top bar and a bottom tab bar.
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import focalMark from "../../../docs/brand/focal-mark-mid.svg";
import { BrandFooter } from "../components/BrandFooter.tsx";
import { ConvictionSplit } from "../components/ConvictionTicket.tsx";
import { apportion, DotRow } from "../components/Dots.tsx";
import { FocalIris } from "../components/FocalIris.tsx";
import { HorizonChart } from "../components/HorizonChart.tsx";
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
  buyDashboardAsset,
  createDashboardAgent,
  deleteDashboardAgent,
  fetchDashboardAgents,
  fetchDashboardSummary,
  fetchLiveMarkets,
  fetchWalletBalance,
  foldDashboardPosition,
  PublicApiError,
  setDashboardAgentStatus,
  type DashboardAgent,
  type DashboardAgentsResponse,
  type DashboardBuyInput,
  type DashboardLeg,
  type DashboardOpenCard,
  type DashboardPosition,
  type DashboardSettledItem,
  type DashboardSummaryResponse,
  type LiveMarketsResponse,
  type SourceKind,
  type WalletBalanceResponse,
} from "../public-api.ts";
import { SessionContext, type Session } from "../session.ts";
import { AddFunds } from "./AddFunds.tsx";
import "../sheet.css";

export type View = "home" | "explore" | "portfolio" | "agents" | "activity" | "ideas";
type Rivalry = DashboardSummaryResponse["rivalries"][number];
type Source = "all" | SourceKind;
type Token = () => Promise<string>;
type Landed = (next: DashboardSummaryResponse, message: string, then?: View) => void;
type Ticket = "trade" | "build";
/** The member's agents: never in the way of the dashboard, so a server without them just reads as offline. */
type Agents = { state: "loading" } | { state: "ready"; list: DashboardAgent[] } | { state: "offline" };
/** The live feed, shared by Home, Explore and the ticket; offline never holds up the rest of the page. */
type Markets = { state: "loading" } | { state: "ready"; assets: Asset[] } | { state: "offline" };
/** An asset and side picked on a page, for the ticket to load. A new object each time, so the same pick re-applies. */
type Order = { key: string; side: TradeSide };

const VIEWS: readonly View[] = ["home", "explore", "portfolio", "agents", "activity", "ideas"];
/** The pages the Trade | Build rail stays beside. */
const RAILED: ReadonlySet<View> = new Set(["home", "explore", "portfolio"]);
const SOURCES: readonly SourceKind[] = ["imessage", "telegram", "web", "x"];
const PRESETS = [10, 20, 50, 100] as const;
/** The server's ceiling for one trade on an idea (CardActionInput). */
const MAX_CALL_USD = 10_000;
/** The rail's ticket, which picks on a page scroll to when the rail is stacked. */
const TICKET_ID = "ticket";
/** Where the rail sticks: 24px under the top of the window. */
const RAIL_TOP = 24;
/** The longest the live feed may take before the ticket says it's offline and offers a retry. */
const MARKETS_WAIT_MS = 8_000;
/** Below this width the rail stacks under the page (sheet.css says the same). */
const STACKED = "(max-width: 1079px)";

export function Dashboard() {
  const session = useContext(SessionContext);
  if (session?.ready && session.address) return <DashboardAccount key={session.address} session={session} />;
  return (
    <div className="db brand brand-calm">
      <SiteNav current="/dashboard" />
      <main id="main" className="db-main">
        <section className="db-signin db-wrap" aria-labelledby="db-signin-title">
          <div className="db-signin-copy">
            <h1 id="db-signin-title" className="db-signin-title">Your focal portfolio</h1>
            {session && !session.ready ? (
              <p className="db-quiet" role="status">Loading your account…</p>
            ) : (
              <>
                <p className="db-lead">Every belief you text focal becomes a live position here: what it’s worth, what it holds, and the receipt.</p>
                {session ? (
                  <button type="button" className="btn-primary" onClick={() => void session.signIn()}>
                    Sign in with phone
                  </button>
                ) : (
                  <a className="btn-primary" href="/setup">
                    Sign in with phone
                  </a>
                )}
              </>
            )}
          </div>
          <FocalIris className="db-signin-iris" />
        </section>
      </main>
      <BrandFooter />
    </div>
  );
}

// --- Pages and the URL -------------------------------------------------------------------------------------------

/** The page a URL names, `?view=explore` or `/dashboard/explore`; Home for anything else. */
export function viewOf(pathname: string, search = ""): View {
  const named = new URLSearchParams(search).get("view") ?? pathname.replace(/^\/dashboard\/?/, "").split("/")[0] ?? "";
  return (VIEWS as readonly string[]).includes(named) ? (named as View) : "home";
}

/** Where a page lives: `/dashboard` for Home, `/dashboard/<view>` for the rest. */
const pathOf = (view: View) => (view === "home" ? "/dashboard" : `/dashboard/${view}`);

/** The page to open on: the one the address bar names when it's a dashboard address. */
function firstView(): View {
  if (typeof window === "undefined" || !window.location.pathname.startsWith("/dashboard")) return "home";
  return viewOf(window.location.pathname, window.location.search);
}

/** Says the page in the address bar without a new history entry, and only on a dashboard address. */
function writeView(view: View) {
  if (typeof window === "undefined" || typeof window.history?.replaceState !== "function") return;
  const { pathname, search, hash } = window.location;
  if (!pathname.startsWith("/dashboard")) return;
  const rest = new URLSearchParams(search);
  rest.delete("view");
  const query = rest.toString();
  const next = `${pathOf(view)}${query ? `?${query}` : ""}${hash}`;
  if (next !== `${pathname}${search}${hash}`) window.history.replaceState(window.history.state, "", next);
}

const matchesMedia = (query: string) => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;

/** On a stacked layout the ticket sits under the page: bring it up, and put focus on it. */
function revealTicket() {
  if (!matchesMedia(STACKED)) return;
  const el = document.getElementById(TICKET_ID);
  el?.scrollIntoView?.({ block: "start", behavior: matchesMedia("(prefers-reduced-motion: reduce)") ? "auto" : "smooth" });
  el?.focus({ preventScroll: true });
}

// --- The account ---------------------------------------------------------------------------------------------------

/** The live feed, read once the summary is in. A slow, failed or half-shaped answer settles as offline, never hangs. */
function useMarkets(enabled: boolean): { markets: Markets; retry: () => void } {
  const [markets, setMarkets] = useState<Markets>({ state: "loading" });
  const [reads, setReads] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setMarkets({ state: "loading" });
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("live markets took too long")), MARKETS_WAIT_MS);
    });
    // assetsOf runs inside the chain, so a response it can't read lands in the offline branch too.
    Promise.race([fetchLiveMarkets(), late])
      .then((feed) => assetsOf(feed))
      .then(
        (assets) => {
          if (live) setMarkets({ state: "ready", assets });
        },
        () => {
          if (live) setMarkets({ state: "offline" });
        },
      )
      .finally(() => clearTimeout(timer));
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [enabled, reads]);
  return { markets, retry: () => setReads((n) => n + 1) };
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
  const [view, setView] = useState<View>(firstView);
  const [funding, setFunding] = useState(false);
  const [ticket, setTicket] = useState<Ticket>("trade");
  const [order, setOrder] = useState<Order | null>(null);
  const [seed, setSeed] = useState<{ belief: string } | null>(null);
  // A browser wallet, connected read-only: its mainnet balance, without a Privy sign-in.
  const wallet = useSolanaWallet();
  const [agents, setAgents] = useState<Agents>({ state: "loading" });
  const [agentReads, setAgentReads] = useState(0);
  const loaded = data !== null;
  const { markets, retry: retryMarkets } = useMarkets(loaded);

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

  // Agents load beside the summary and never hold it up: a refresh that fails keeps the list already on screen.
  useEffect(() => {
    let live = true;
    token().then(fetchDashboardAgents).then(
      (res) => {
        if (live) setAgents({ state: "ready", list: res.agents });
      },
      () => {
        if (live) setAgents((was) => (was.state === "ready" ? was : { state: "offline" }));
      },
    );
    return () => {
      live = false;
    };
    // session changes identity only when sign-in does
  }, [session, loads, agentReads]);

  // Refresh when the member returns after trading elsewhere.
  useEffect(() => {
    const again = () => setLoads((n) => n + 1);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);

  // Escape closes the add-money sheet, like any dialog.
  useEffect(() => {
    if (!funding) return;
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && setFunding(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [funding]);

  // Ideas exists only while a group chat has one open or money on both sides of one; a solo investor never sees it.
  const group = data !== null && (data.openCards.length > 0 || data.rivalries.length > 0);
  const page: View = view === "ideas" && data !== null && !group ? "home" : view;
  const railed = RAILED.has(page);

  // The rail sticks while it fits the window; taller, it scrolls with the page and then sticks by its bottom edge,
  // so every module stays reachable without a scroll box of its own.
  const rail = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = rail.current;
    if (!el) return;
    const place = () => el.style.setProperty("--rail-top", `${Math.min(RAIL_TOP, window.innerHeight - el.offsetHeight - 24)}px`);
    place();
    window.addEventListener("resize", place);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(el);
    return () => {
      window.removeEventListener("resize", place);
      observer?.disconnect();
    };
  }, [loaded]);

  const go = (next: View) => {
    setView(next);
    writeView(next);
    if (typeof window !== "undefined" && window.scrollY > 0) window.scrollTo({ top: 0 });
  };
  const landed: Landed = (next, message, then) => {
    setData(next);
    setNotice(message);
    if (then) go(then);
  };
  const fund = () => setFunding(true);
  // The empty account's last step: open Build, then put the cursor in its field (it must be visible to take focus).
  const startBuild = () => {
    flushSync(() => setTicket("build"));
    const field = document.querySelector<HTMLTextAreaElement>(`#${TICKET_ID} textarea`);
    field?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    field?.focus({ preventScroll: true });
  };
  const trade = (asset: Asset, side: TradeSide) => {
    flushSync(() => {
      setTicket("trade");
      setOrder({ key: asset.key, side });
    });
    revealTicket();
  };
  const buildFrom = (belief: string) => {
    flushSync(() => {
      setTicket("build");
      setSeed({ belief });
    });
    revealTicket();
  };
  const traded = (next: DashboardSummaryResponse) => {
    setData(next);
    setNotice(null);
    go("portfolio");
  };

  return (
    <div className="db brand brand-calm ws">
      <a className="nav-skip" href="#main">
        Skip to content
      </a>
      <Sidebar
        view={page}
        data={data}
        group={group}
        agents={agents}
        onFund={fund}
        go={(next) => {
          setNotice(null);
          go(next);
        }}
      />
      <main id="main" className={`ws-main${railed ? " ws-railed" : ""}`}>
        {failure && !data && (
          <section className="db-state">
            <p className="db-quiet">{failure}</p>
            <button type="button" className="calm-btn" onClick={() => setLoads((n) => n + 1)}>
              Try again
            </button>
          </section>
        )}
        {!data && !failure && (
          <section className="db-state" aria-busy="true">
            <p className="db-quiet">Loading your numbers…</p>
          </section>
        )}
        {data && (
          <div className="ws-body">
            <div className="db-col">
              {notice && (
                <p className="db-notice" role="status">
                  {notice}
                </p>
              )}
              {page === "home" && (
                <HomeView data={data} markets={markets} retryMarkets={retryMarkets} agents={agents} go={go} onTrade={trade} onFund={fund} onBuild={startBuild} />
              )}
              {page === "explore" && <ExploreView markets={markets} retry={retryMarkets} onTrade={trade} onBuild={buildFrom} />}
              {page === "portfolio" && <PortfolioView data={data} token={token} landed={landed} onFund={fund} onBuild={startBuild} />}
              {page === "agents" && (
                <AgentsView
                  agents={agents}
                  token={token}
                  onList={(list) => setAgents({ state: "ready", list })}
                  retry={() => {
                    setAgents({ state: "loading" });
                    setAgentReads((n) => n + 1);
                  }}
                />
              )}
              {page === "activity" && <ActivityView data={data} />}
              {page === "ideas" && <IdeasView data={data} token={token} landed={landed} />}
            </div>
            {/* Mounted on every page, so the ticket keeps its work; shown beside the pages that trade. */}
            <aside ref={rail} className="db-rail" aria-label="account" hidden={!railed}>
              <TicketModule
                ticket={ticket}
                setTicket={setTicket}
                member={data.member}
                token={token}
                traded={traded}
                markets={markets}
                retry={retryMarkets}
                order={order}
                seed={seed}
              />
              <Wallets data={data} wallet={wallet} />
            </aside>
          </div>
        )}
      </main>
      {funding && (
        <AddFunds
          initialAmount="25"
          onClose={() => {
            setFunding(false);
            setLoads((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}

// --- Sidebar -------------------------------------------------------------------------------------------------------

const NAV_LABEL: Record<View, string> = { home: "Home", explore: "Explore", portfolio: "Portfolio", agents: "Agents", activity: "Activity", ideas: "Ideas" };

/** 24-unit stroke glyphs, drawn at 16px in the sidebar and 18px in the bottom bar. */
const NAV_ICON: Record<View, ReactNode> = {
  home: <path d="M4 10.4 12 4l8 6.4V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z" />,
  explore: (
    <>
      <circle cx="12" cy="12" r="8.25" />
      <path d="m15.4 8.6-2.1 4.7-4.7 2.1 2.1-4.7z" />
    </>
  ),
  portfolio: (
    <>
      <path d="M11 4.05A8 8 0 1 0 19.95 13H11z" />
      <path d="M14 3.5a7 7 0 0 1 6.5 6.5H14z" />
    </>
  ),
  agents: (
    <>
      <circle cx="12" cy="12" r="8.25" />
      <circle cx="12" cy="12" r="3.75" />
      <path d="m12 12 5.6-5.6" />
    </>
  ),
  activity: <path d="M3.75 12h3.5l2.5-6.25 4.5 12.5 2.5-6.25h3.5" />,
  ideas: <path d="M4.75 5.25h14.5v10h-7.5l-4 3.5v-3.5h-3z" />,
};

function NavIcon({ view }: { view: View }) {
  return (
    <svg className="ws-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {NAV_ICON[view]}
    </svg>
  );
}

function Sidebar(props: { view: View; data: DashboardSummaryResponse | null; group: boolean; agents: Agents; onFund: () => void; go: (view: View) => void }) {
  const { data } = props;
  // A count shows only when there's something to count: never a page that reads 0.
  const some = (n: number) => (n > 0 ? n : null);
  const liveAgents = props.agents.state === "ready" ? props.agents.list.filter((a) => a.status === "live").length : 0;
  const items: { key: View; count: number | null }[] = [
    { key: "home", count: null },
    { key: "explore", count: null },
    { key: "portfolio", count: some(data?.positions.length ?? 0) },
    { key: "agents", count: some(liveAgents) },
    { key: "activity", count: null },
    ...(props.group ? [{ key: "ideas" as const, count: some(data?.openCards.length ?? 0) }] : []),
  ];

  function follow(e: MouseEvent<HTMLAnchorElement>, view: View) {
    // A modified click opens the page in a new tab, as a link should.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    props.go(view);
  }

  return (
    <header className="ws-side">
      <div className="ws-brand">
        <a className="lockup" href="/" aria-label="focal home">
          <img src={focalMark} alt="" width={24} height={24} />
          <span>focal</span>
        </a>
        {data?.mode === "paper" && <span className="db-tag">Paper</span>}
      </div>
      <nav className="ws-nav" aria-label="Workspace">
        <ul>
          {items.map((item) => (
            <li key={item.key}>
              <a className="ws-link" href={pathOf(item.key)} aria-current={props.view === item.key ? "page" : undefined} onClick={(e) => follow(e, item.key)}>
                <NavIcon view={item.key} />
                <span className="ws-label">{NAV_LABEL[item.key]}</span>
                {item.count !== null && <> <span className="ws-count num">{item.count}</span></>}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      {data && <Account member={data.member} onFund={props.onFund} />}
    </header>
  );
}

/** The sidebar's foot: who's signed in and whether focal can trade, the focal wallet, Add money, Text focal. */
function Account({ member, onFund }: { member: DashboardSummaryResponse["member"]; onFund: () => void }) {
  const signer = signerOf(member);
  const address = member.walletAddress;
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(t);
  }, [copied]);

  async function copy() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
    } catch {
      // The address stays on screen to select by hand.
    }
  }

  return (
    <div className="ws-foot" aria-label="wallet and access" role="group">
      <a className="db-status" href={signer.href}>
        <span className={`db-dot${signer.on ? " db-dot-on" : ""}`} aria-hidden="true" />
        <span className="db-status-name">{member.displayName}</span> <span className="db-status-state">· {signer.label}</span>
      </a>
      {address && (
        <p className="ws-addr">
          <span className="addr num" title={address}>
            {shortAddress(address)}
          </span>
          <button type="button" className="calm-link" aria-label={copied ? "Address copied" : "Copy address"} onClick={() => void copy()}>
            {copied ? "Copied" : "Copy"}
          </button>
        </p>
      )}
      <div className="ws-actions">
        <button type="button" className="calm-btn calm-btn-sm" onClick={onFund}>
          Add money
        </button>
        <a className="calm-link ws-text" href="/setup">
          Text focal
        </a>
      </div>
    </div>
  );
}

// --- Performance -------------------------------------------------------------------------------------------------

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

/** Who's signed in and whether focal can trade for them: "sam · Active", linked to where it's changed. */
function signerOf(member: DashboardSummaryResponse["member"]) {
  if (member.paused) return { label: "Paused", href: "/access", on: false };
  if (member.signer === "active") return { label: "Active", href: "/access", on: true };
  return { label: "Finish setup", href: "/setup", on: false };
}

function Performance({ data }: { data: DashboardSummaryResponse }) {
  const { metrics, member } = data;
  const [whole, cents] = equityParts(metrics.totalEquityUsd);
  const net = signedUsd(metrics.netPnlUsd);
  const path = pnlPath(data);
  const labels = pathLabels(data);
  const [at, setAt] = useState<number | null>(null);
  const point = at ?? path.length - 1;
  const read = signedUsd(path[point]!);
  const last = Math.max(1, path.length - 1);

  // While scrubbing, a date pill rides above the column it reads, its centre kept inside the chart; a guide marks it.
  const plot = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLParagraphElement>(null);
  const [place, setPlace] = useState<{ guide: number; pill: number } | null>(null);
  useLayoutEffect(() => {
    const box = plot.current;
    if (!box || at === null) return;
    const measure = () => {
      const width = box.getBoundingClientRect().width;
      if (width <= 0) return;
      const guide = horizonColumn(width, point / last).x;
      const half = (pill.current?.offsetWidth ?? 0) / 2;
      setPlace({ guide, pill: Math.min(Math.max(guide, half), width - half) });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [at, point, last]);

  function onMove(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    const nx = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    setAt(Math.round(nx * last));
  }

  return (
    <section className="db-perf" aria-labelledby="db-perf-title">
      <div className="db-head">
        <h1 id="db-perf-title" className="db-label">
          Portfolio value
        </h1>
        {member.connectedSources.length > 0 && (
          <span className="db-sources" title="Where you text focal">
            {member.connectedSources.map((s) => SOURCE_NAME[s]).join(" · ")}
          </span>
        )}
      </div>
      <p className="db-big num">
        {whole}
        <span className="db-cents">{cents}</span>
      </p>
      <p className="db-delta num">
        <span className={`tone-${read.tone}`}>{read.text}</span>
        <span className="db-quiet">Net P&amp;L · {at === null ? "All time" : labels[point]}</span>
      </p>
      <div
        ref={plot}
        className="db-plot"
        onPointerMove={onMove}
        onPointerLeave={() => {
          setAt(null);
          setPlace(null);
        }}
      >
        {at !== null && (
          <>
            {place && <span className="db-guide" style={{ left: place.guide }} aria-hidden="true" />}
            <p ref={pill} className="db-readout num" style={place ? { left: place.pill } : { visibility: "hidden" }} aria-hidden="true">
              {labels[point]}
            </p>
          </>
        )}
        <HorizonChart
          className={`db-chart tone-${net.tone}`}
          values={path}
          focus={at === null ? null : at / last}
          label={`net p&l over time, ${data.settled.length} settled: now ${net.text}`}
        />
      </div>
      <Kpis data={data} />
    </section>
  );
}

/** Four figures under the chart, split by hairlines: cash, what's invested, how it's doing, and what's been banked. */
function Kpis({ data }: { data: DashboardSummaryResponse }) {
  const { metrics, member } = data;
  const open = signedUsd(metrics.unrealizedPnlUsd);
  const realized = signedUsd(metrics.realizedPnlUsd);
  const basis = metrics.totalDeployedUsd;
  return (
    <dl className="db-kpis" aria-label="account figures">
      <div className="db-kpi">
        <dt>Buying power</dt>
        <dd className="num">{member.balanceUsd === null ? "—" : usd(member.balanceUsd, true)}</dd>
        <dd className="db-kpi-sub">USDC</dd>
      </div>
      <div className="db-kpi">
        <dt>Invested</dt>
        <dd className="num">{usd(basis, true)}</dd>
        <dd className="db-kpi-sub num">{metrics.openCount} open</dd>
      </div>
      <div className="db-kpi">
        <dt>Unrealized P&amp;L</dt>
        <dd className={`num tone-${open.tone}`}>{open.text}</dd>
        <dd className={`db-kpi-sub num tone-${open.tone}`}>{basis > 0 ? signedPct((metrics.unrealizedPnlUsd / basis) * 100) : "Nothing in play"}</dd>
      </div>
      <div className="db-kpi">
        <dt>Realized P&amp;L</dt>
        <dd className={`num tone-${realized.tone}`}>{realized.text}</dd>
        <dd className="db-kpi-sub num">{metrics.closedCount} closed</dd>
      </div>
    </dl>
  );
}

/** "$1,240" and ".50": the cents are dimmed on the equity numeral only. */
function equityParts(value: number): [string, string] {
  const cents = Math.round(Math.abs(value) * 100);
  const whole = Math.floor(cents / 100).toLocaleString("en-US");
  return [`${value < 0 ? "−" : ""}$${whole}`, `.${String(cents % 100).padStart(2, "0")}`];
}

/** "+6.2%", "−3%", "0%". */
function signedPct(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  if (rounded === 0) return "0%";
  return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded)}%`;
}

// --- Pages ---------------------------------------------------------------------------------------------------------

/** Every page but Home opens on its name, one line of what it's for, and its tools. */
function PageHead(props: { title: string; sub: ReactNode; children?: ReactNode }) {
  return (
    <header className="db-page-head">
      <h1 className="db-title">{props.title}</h1>
      <p className="db-page-sub">{props.sub}</p>
      {props.children}
    </header>
  );
}

/** A section under a page: its title, and an action at the right. */
function SectionHead(props: { id: string; title: string; action?: ReactNode }) {
  return (
    <div className="db-section-head">
      <h2 id={props.id} className="db-h2">
        {props.title}
      </h2>
      {props.action}
    </div>
  );
}

/** A quiet "go there" button: "View all →". */
function GoLink({ children, onClick }: { children: string; onClick: () => void }) {
  return (
    <button type="button" className="db-go" onClick={onClick}>
      {children}
      <span aria-hidden="true">→</span>
    </button>
  );
}

/** Home: the portfolio at a glance, what's moving, and who's watching. */
function HomeView(props: {
  data: DashboardSummaryResponse;
  markets: Markets;
  retryMarkets: () => void;
  agents: Agents;
  go: (view: View) => void;
  onTrade: (asset: Asset, side: TradeSide) => void;
  onFund: () => void;
  onBuild: () => void;
}) {
  const { data } = props;
  const base = useId();
  return (
    <>
      <Performance data={data} />
      <section className="db-section" aria-labelledby={`${base}-holdings`}>
        <SectionHead id={`${base}-holdings`} title="Holdings" action={data.positions.length > 0 && <GoLink onClick={() => props.go("portfolio")}>View all</GoLink>} />
        {data.positions.length === 0 ? <GetStarted data={data} onFund={props.onFund} onBuild={props.onBuild} /> : <Snapshot data={data} />}
      </section>
      <div className="db-strips">
        <section className="db-section" aria-labelledby={`${base}-trending`}>
          <SectionHead id={`${base}-trending`} title="Trending markets" action={<GoLink onClick={() => props.go("explore")}>Explore</GoLink>} />
          <Trending markets={props.markets} retry={props.retryMarkets} onTrade={props.onTrade} />
        </section>
        <section className="db-section" aria-labelledby={`${base}-agents`}>
          <SectionHead
            id={`${base}-agents`}
            title="Active agents"
            action={props.agents.state === "ready" && props.agents.list.length > 0 && <GoLink onClick={() => props.go("agents")}>Manage agents</GoLink>}
          />
          <AgentStrip agents={props.agents} onAgents={() => props.go("agents")} />
        </section>
      </div>
    </>
  );
}

/** How many holdings Home shows before View all. */
const SNAPSHOT = 4;

/** The biggest holdings by value, then cash: name, value, and return. Each opens in Portfolio. */
function Snapshot({ data }: { data: DashboardSummaryResponse }) {
  const top = [...data.positions].sort((a, b) => b.currentValueUsd - a.currentValueUsd).slice(0, SNAPSHOT);
  const cash = data.member.balanceUsd;
  return (
    <ul className="db-rows" aria-label="top holdings">
      {top.map((pos) => {
        const pnl = signedUsd(pos.pnlUsd);
        return (
          <li key={pos.id} className="db-snap-grid db-snap">
            <span className="db-snap-main">
              <span className="db-asset">{holdingName(pos.legs, pos.quote)}</span>
              <span className="db-meta">{SOURCE_NAME[pos.source]}</span>
            </span>
            <span className="db-figure db-end num">{usd(pos.currentValueUsd, true)}</span>
            <span className={`db-end num tone-${pnl.tone}`}>
              <span className="db-figure">{pnl.text}</span>
            </span>
          </li>
        );
      })}
      <li className="db-snap-grid db-snap">
        <span className="db-snap-main">
          <span className="db-asset">Cash</span>
          <span className="db-meta">USDC</span>
        </span>
        <span className="db-figure db-end num">{cash === null ? "—" : usd(cash, true)}</span>
        <span />
      </li>
    </ul>
  );
}

/** How many live markets Home shows. */
const TRENDING = 5;

/** The feed's lead names on Home: each one tap from the ticket. */
function Trending(props: { markets: Markets; retry: () => void; onTrade: (asset: Asset, side: TradeSide) => void }) {
  if (props.markets.state !== "ready") return <MarketsState markets={props.markets} retry={props.retry} />;
  const lead = featured(props.markets.assets).slice(0, TRENDING);
  if (lead.length === 0) return <p className="db-empty">No markets are open right now.</p>;
  return (
    <ul className="db-rows" aria-label="trending">
      {lead.map((asset) => (
        <li key={asset.key}>
          <button type="button" className="db-trend" aria-label={`Trade ${titleOf(asset)}`} onClick={() => props.onTrade(asset, sideFor(asset, "buy"))}>
            <span className="db-snap-main">
              <span className="db-asset">{titleOf(asset)}</span>
              <span className="db-meta">{subOf(asset)}</span>
            </span>
            <span className="db-figure num">{quoteOf(asset)}</span>
            <span className="db-trend-go">Trade</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Loading, or offline with a retry; Home and Explore say it the same way as the ticket. */
function MarketsState({ markets, retry }: { markets: Markets; retry: () => void }) {
  if (markets.state === "loading") return <p className="db-empty">Loading live markets…</p>;
  return (
    <div className="db-agents-off">
      <p className="db-quiet">Live markets are offline right now. Your portfolio is unaffected.</p>
      <button type="button" className="calm-link" onClick={retry}>
        Try again
      </button>
    </div>
  );
}

/** How many agents Home shows. */
const AGENT_STRIP = 3;

/** Up to three agents, live first, each with its readout; or a way to make the first one. */
function AgentStrip({ agents, onAgents }: { agents: Agents; onAgents: () => void }) {
  if (agents.state === "loading") return <p className="db-empty">Loading your agents…</p>;
  if (agents.state === "offline") return <p className="db-empty">Agents are offline right now.</p>;
  const order = { live: 0, triggered: 1, paused: 2 } as const;
  const shown = [...agents.list].sort((a, b) => order[a.status] - order[b.status]).slice(0, AGENT_STRIP);
  if (shown.length === 0) {
    return (
      <div className="db-agents-off">
        <p className="db-quiet">Make focal your analyst, or have it text you when a price or the odds cross a line.</p>
        <button type="button" className="calm-btn calm-btn-sm" onClick={onAgents}>
          New agent
        </button>
      </div>
    );
  }
  return (
    <ul className="db-rows" aria-label="active agents">
      {shown.map((agent) => {
        const readout = agentReadout(agent);
        return (
          <li key={agent.id} className="db-strip-agent">
            <span className="db-agent-head">
              <span className="db-asset">{agent.name}</span>
              <span className={`db-agent-state db-agent-${agent.status}`}>
                <span className="db-dot" aria-hidden="true" />
                {AGENT_STATUS[agent.status]}
              </span>
            </span>
            {readout && <span className="db-agent-read num">{readout}</span>}
          </li>
        );
      })}
    </ul>
  );
}

/** Explore's asset classes, in this order; each shows only while it has a market. */
const SHELVES: readonly { key: Shelf; label: string }[] = [
  { key: "stocks", label: "Stocks" },
  { key: "crypto", label: "Crypto" },
  { key: "macro", label: "Commodities & FX" },
  { key: "events", label: "Events" },
];
const SHELF_NAME: Record<Shelf, string> = { stocks: "Stocks", crypto: "Crypto", macro: "Commodities & FX", events: "Event" };

/** Beliefs to build from: one tap opens Build with the words in its field. */
const BELIEFS = [
  { belief: "Rate cuts send money back into AI and crypto, no memes", note: "Majors and AI names that gain from cheaper money, with memecoins left out." },
  { belief: "Hedge a tech pullback with gold and a TSLA short", note: "A safe haven paired with a short on a high-beta name." },
  { belief: "Solana DeFi and liquid staking", note: "The tokens that run Solana's on-chain markets and staking." },
];

/** Explore: every live market by asset class, one tap from the ticket, then beliefs to build a portfolio from. */
function ExploreView(props: { markets: Markets; retry: () => void; onTrade: (asset: Asset, side: TradeSide) => void; onBuild: (belief: string) => void }) {
  const base = useId();
  const [query, setQuery] = useState("");
  const [shelf, setShelf] = useState<Shelf | "all">("all");
  const assets = props.markets.state === "ready" ? props.markets.assets : [];
  const stocked = SHELVES.filter((s) => s.key === shelf || assets.some((a) => shelfOf(a) === s.key));
  const q = query.trim().toLowerCase();
  const shown = featured(assets).filter((a) => (shelf === "all" || shelfOf(a) === shelf) && (!q || matches(a, q)));

  return (
    <>
      <PageHead
        title="Explore markets"
        sub={props.markets.state === "ready" && assets.length > 0 ? `${assets.length} live markets: stocks, crypto, commodities and event odds.` : "Stocks, crypto, commodities, and live event odds."}
      >
        <div className="db-tools">
          <label className="db-search db-tools-search">
            <span className="calm-sr">search markets</span>
            <input type="search" value={query} placeholder="Search NVDA, gold, the Fed…" autoComplete="off" onChange={(e) => setQuery(e.target.value)} />
          </label>
          {stocked.length > 0 && (
            <Segmented
              className="db-classes"
              label="asset class"
              options={[{ value: "all" as const, label: "All" }, ...stocked.map((s) => ({ value: s.key, label: s.label }))]}
              value={shelf}
              onChange={setShelf}
            />
          )}
        </div>
      </PageHead>
      {props.markets.state !== "ready" ? (
        <MarketsState markets={props.markets} retry={props.retry} />
      ) : shown.length === 0 ? (
        <p className="db-empty">{q ? `Nothing live matches “${query.trim()}”.` : "No markets are open right now."}</p>
      ) : (
        <>
          <div className="db-thead db-mkt-grid" aria-hidden="true">
            <span>Asset</span>
            <span className="db-mkt-class">Class</span>
            <span className="db-end">Price / Odds</span>
            <span className="db-end db-mkt-lev">Max lev</span>
            <span />
          </div>
          <ul className="db-rows" aria-label="markets">
            {shown.map((asset) => (
              <MarketRow key={asset.key} asset={asset} onTrade={props.onTrade} />
            ))}
          </ul>
        </>
      )}
      <section className="db-section" aria-labelledby={`${base}-ideas`}>
        <SectionHead id={`${base}-ideas`} title="Portfolio ideas" />
        <p className="db-meta db-section-note">Say a belief and focal builds the portfolio. Nothing moves until you confirm.</p>
        <ul className="db-beliefs" aria-label="portfolio ideas">
          {BELIEFS.map((b) => (
            <li key={b.belief} className="db-belief">
              <p className="db-quote">{b.belief}</p>
              <p className="db-meta">{b.note}</p>
              <button type="button" className="calm-btn calm-btn-sm" aria-label={`Build portfolio: ${b.belief}`} onClick={() => props.onBuild(b.belief)}>
                Build portfolio
              </button>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

/** One market: what it is, its class, its price or odds, its leverage cap, and the two sides it trades. */
function MarketRow({ asset, onTrade }: { asset: Asset; onTrade: (asset: Asset, side: TradeSide) => void }) {
  const title = titleOf(asset);
  const sides: { side: TradeSide; label: string; disabled?: boolean }[] =
    asset.kind === "event"
      ? [
          { side: "yes", label: "Yes" },
          { side: "no", label: "No" },
        ]
      : [
          { side: "buy", label: "Buy" },
          { side: "short", label: "Short", disabled: !asset.perp },
        ];
  return (
    <li className="db-mkt-grid db-mkt">
      <button type="button" className="db-mkt-main" aria-label={`Trade ${title}`} onClick={() => onTrade(asset, sideFor(asset, "buy"))}>
        <span className="db-asset">{title}</span>
        <span className="db-meta">{subOf(asset)}</span>
      </button>
      <span className="db-mkt-class db-meta">{SHELF_NAME[shelfOf(asset)]}</span>
      <span className="db-figure db-end num">{quoteOf(asset)}</span>
      <span className="db-mkt-lev db-end db-meta num">{asset.kind === "price" && asset.perp ? `${asset.perp.maxLeverage}x` : "—"}</span>
      <span className="db-mkt-act">
        {sides.map((s) => (
          <button
            key={s.side}
            type="button"
            className="calm-btn calm-btn-sm"
            aria-label={`${s.label} ${title}`}
            disabled={s.disabled}
            title={s.disabled ? "Only held spot, so it can't be shorted" : undefined}
            onClick={() => onTrade(asset, s.side)}
          >
            {s.label}
          </button>
        ))}
      </span>
    </li>
  );
}

/** Portfolio: the whole holdings table, cash its last row. */
function PortfolioView(props: { data: DashboardSummaryResponse; token: Token; landed: Landed; onFund: () => void; onBuild: () => void }) {
  const { metrics, member } = props.data;
  return (
    <>
      <PageHead
        title="Portfolio"
        sub={
          <span className="num">
            {usd(metrics.totalEquityUsd, true)} total · {member.balanceUsd === null ? "—" : usd(member.balanceUsd, true)} cash to invest
          </span>
        }
      />
      <Positions data={props.data} token={props.token} landed={props.landed} onFund={props.onFund} onBuild={props.onBuild} />
    </>
  );
}

function AgentsView(props: { agents: Agents; token: Token; onList: (list: DashboardAgent[]) => void; retry: () => void }) {
  const live = props.agents.state === "ready" ? props.agents.list.filter((a) => a.status === "live").length : 0;
  return (
    <>
      <PageHead
        title="Agents"
        sub={
          <>
            {live > 0 && <span className="db-page-count">{live} live · </span>}
            Make focal your analyst or set live price and odds triggers. Texts you in iMessage — nothing trades until you confirm.
          </>
        }
      />
      <AgentsPanel agents={props.agents} token={props.token} onList={props.onList} retry={props.retry} />
    </>
  );
}

function IdeasView({ data, token, landed }: { data: DashboardSummaryResponse; token: Token; landed: Landed }) {
  return (
    <>
      <PageHead title="Ideas" sub="Ideas open in your group chats, and who's ahead on the ones with money on both sides." />
      <Ideas data={data} token={token} landed={landed} />
    </>
  );
}

// --- Positions ---------------------------------------------------------------------------------------------------

/**
 * Each open position's and idle cash's share of everything the member has, cash last; shares add up to 100. Cash
 * that can't be read counts as nothing, so the positions still split the whole.
 */
export function weightsOf(positions: readonly Pick<DashboardPosition, "currentValueUsd">[], cashUsd: number | null): { positions: number[]; cash: number } {
  const pcts = apportion([...positions.map((p) => p.currentValueUsd), cashUsd ?? 0], 100);
  return { positions: pcts.slice(0, -1), cash: pcts.at(-1) ?? 0 };
}

/** A share as read: "41%", "<1%" for something too small to round up, "0%" for nothing. */
function Weight({ pct, value }: { pct: number; value: number }) {
  return (
    <span className="db-pos-wt db-end num">
      {pct === 0 && value > 0 ? "<1%" : `${pct}%`}
      <span className="db-wt-of"> of all</span>
    </span>
  );
}

function Positions(props: { data: DashboardSummaryResponse; token: Token; landed: Landed; onFund: () => void; onBuild: () => void }) {
  const { data } = props;
  const [source, setSource] = useState<Source>("all");
  // Only sources with something open (and the one picked); no filter at all when one source has it all.
  const filled = SOURCES.filter((s) => s === source || data.positions.some((p) => p.source === s));
  const shown = source === "all" ? data.positions : data.positions.filter((p) => p.source === source);
  const cash = data.member.balanceUsd;
  const weights = weightsOf(data.positions, cash);
  const weightOf = (pos: DashboardPosition) => weights.positions[data.positions.indexOf(pos)] ?? 0;

  if (data.positions.length === 0) return <GetStarted data={data} onFund={props.onFund} onBuild={props.onBuild} />;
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
      <div className="db-thead db-pos-grid" aria-hidden="true">
        <span>Holding</span>
        <span className="db-end">Weight</span>
        <span className="db-end">Value</span>
        <span className="db-end">Return</span>
        <span />
      </div>
      <ul className="db-rows">
        {shown.map((pos) => (
          <PositionRow
            key={pos.id}
            pos={pos}
            weight={weightOf(pos)}
            rivalry={rivalryCue(pos, data.rivalries, data.member.displayName)}
            token={props.token}
            landed={props.landed}
          />
        ))}
        {source === "all" && (
          <li className="db-pos-grid db-cash" aria-label="cash">
            <span className="db-cash-main">
              <span className="db-asset">Cash</span>
              <span className="db-meta">USDC · ready to trade</span>
            </span>
            {cash === null ? <span className="db-pos-wt db-end num">—</span> : <Weight pct={weights.cash} value={cash} />}
            <span className="db-pos-val db-end num">
              <span className="db-figure">{cash === null ? "—" : usd(cash, true)}</span>
            </span>
            <span className="db-pos-ret" />
            <span className="db-pos-act">
              <button type="button" className="calm-btn calm-btn-sm" onClick={props.onFund}>
                Add
              </button>
            </span>
          </li>
        )}
      </ul>
    </>
  );
}

/** With nothing open: three steps, each one tap from done. A done step keeps its row, marked. */
function GetStarted({ data, onFund, onBuild }: { data: DashboardSummaryResponse; onFund: () => void; onBuild: () => void }) {
  const balance = data.member.balanceUsd ?? 0;
  const steps: { title: string; detail: string; done: boolean }[] = [
    {
      title: "Add funds",
      detail: balance > 0 ? `${usd(balance, true)} USDC ready` : "Card, Apple Pay, or USDC from any Solana wallet.",
      done: balance > 0,
    },
    {
      title: "Text focal an investment idea",
      detail: data.metrics.beliefsLogged > 0 ? `${data.metrics.beliefsLogged} ideas sent so far` : "Say what you think will happen. focal builds the portfolio in iMessage.",
      done: data.metrics.beliefsLogged > 0,
    },
    { title: "Build your first portfolio", detail: "Type a belief in the Build ticket and see what it holds.", done: false },
  ];
  const body = (step: (typeof steps)[number], n: number) => (
    <>
      <span className={`db-step-mark num${step.done ? " db-step-done" : ""}`} aria-hidden="true">
        {step.done ? "✓" : n}
      </span>
      <span className="db-step-text">
        <span className="db-step-title">{step.title}</span>
        <span className="db-meta">{step.done ? `Done · ${step.detail}` : step.detail}</span>
      </span>
      <span className="db-step-go" aria-hidden="true">
        →
      </span>
    </>
  );
  return (
    <ol className="db-steps" aria-label="get started">
      <li>
        <button type="button" className="db-step" onClick={onFund}>
          {body(steps[0]!, 1)}
        </button>
      </li>
      <li>
        <a className="db-step" href="/setup">
          {body(steps[1]!, 2)}
        </a>
      </li>
      <li>
        <a
          className="db-step"
          href={`#${TICKET_ID}`}
          onClick={(e) => {
            e.preventDefault();
            onBuild();
          }}
        >
          {body(steps[2]!, 3)}
        </a>
      </li>
    </ol>
  );
}

/**
 * Who a position is up against, when its group idea has money on the other side: "vs maya · you're ahead".
 * A rivalry is keyed by the idea's offer, so the other side's position (its own offer) still finds it.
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

/**
 * A leg by what it holds, never where: "SOL", "NVDA · Long 3x", "NVDA · Short 5x", "Fed cuts in december · Yes". An
 * event reads its claim from the label ("yes on fed cuts…"), else the first part of its market ID; a word in it that
 * names one of `tickers` (the position's other assets) is printed as that ticker, so "BTC · Short + BTC dips…" never
 * reads "Btc dips".
 */
export function assetName(leg: Pick<DashboardLeg, "kind" | "symbol" | "side" | "label" | "leverage">, tickers: readonly string[] = []): string {
  const lev = leg.leverage ?? 1;
  if (leg.kind === "event") {
    const said = leg.label.replace(/^(yes|no)\s+on\s+/i, "").trim() || leg.symbol.split(/[-_:]/)[0]!;
    const upper = new Set(tickers.map((t) => t.toUpperCase()));
    const claim = said.replace(/[A-Za-z]+/g, (w) => (upper.has(w.toUpperCase()) ? w.toUpperCase() : w));
    return `${claim.charAt(0).toUpperCase()}${claim.slice(1)} · ${leg.side === "no" ? "No" : "Yes"}`;
  }
  const symbol = leg.symbol.toUpperCase();
  if (leg.kind === "spot") return symbol;
  if (leg.side === "short") return `${symbol} · Short${lev > 1 ? ` ${lev}x` : ""}`;
  return lev > 1 ? `${symbol} · Long ${lev}x` : symbol;
}

/** Where a leg was filled, said once inside its drawer: "Spot", "Phoenix 5x isolated", "Event". */
export function legProof(leg: Pick<DashboardLeg, "kind" | "leverage">): string {
  if (leg.kind === "spot") return "Spot";
  if (leg.kind === "perp") return `Phoenix ${leg.leverage ?? 1}x isolated`;
  return "Event";
}

/** The non-event symbols a position holds, which its event claims print as tickers. */
const tickersOf = (legs: readonly Pick<DashboardLeg, "kind" | "symbol">[]) => legs.filter((l) => l.kind !== "event").map((l) => l.symbol);

/** A holding by what it holds: each leg's name, joined; the idea itself when it holds nothing yet. */
export function holdingName(legs: readonly Pick<DashboardLeg, "kind" | "symbol" | "side" | "label" | "leverage">[], quote: string): string {
  const tickers = tickersOf(legs);
  return legs.length ? legs.map((leg) => assetName(leg, tickers)).join(" + ") : quote;
}

function PositionRow(props: { pos: DashboardPosition; weight: number; rivalry: string | null; token: Token; landed: Landed }) {
  const { pos } = props;
  const panel = useId();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pnl = signedUsd(pos.pnlUsd);
  const name = holdingName(pos.legs, pos.quote);

  async function close() {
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
    <li className={`db-pos${open ? " db-pos-open" : ""}`}>
      <div className="db-pos-grid db-pos-row">
        <button type="button" className="db-pos-main" aria-expanded={open} aria-controls={panel} onClick={() => setOpen((o) => !o)}>
          <span className="db-asset">{name}</span>
          <span className="db-meta">
            “{pos.quote}” · {SOURCE_NAME[pos.source]}
            {props.rivalry && <span className="db-rival-cue"> · {props.rivalry}</span>}
          </span>
        </button>
        <Weight pct={props.weight} value={pos.currentValueUsd} />
        <span className="db-pos-val db-end num">
          <span className="db-figure">{usd(pos.currentValueUsd, true)}</span>
          <span className="db-cost">{usd(pos.amountUsd, true)} cost</span>
        </span>
        <span className={`db-pos-ret db-end num tone-${pnl.tone}`}>
          <span className="db-figure">{pnl.text}</span>
          <span className="db-ret-pct">{signedPct(pos.pnlPct)}</span>
        </span>
        <span className="db-pos-act">
          {!confirming && (
            <button
              type="button"
              className="calm-btn calm-btn-sm"
              aria-label={`Close ${name}`}
              onClick={() => {
                setError(null);
                setConfirming(true);
              }}
            >
              Close
            </button>
          )}
        </span>
      </div>
      {confirming && (
        <div className="db-confirm">
          <span className="num">Close for ~{usd(pos.currentValueUsd, true)}?</span>
          <span className="db-confirm-actions">
            <button type="button" className="calm-btn calm-btn-sm db-danger" disabled={busy} aria-busy={busy} onClick={() => void close()}>
              {busy ? "Closing…" : "Confirm"}
            </button>
            <button type="button" className="calm-btn calm-btn-sm" disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </span>
        </div>
      )}
      {error && (
        <p className="db-error" role="alert">
          {error}
        </p>
      )}
      {open && (
        <div className="db-detail" id={panel}>
          <div className="db-legs-wrap">
            <table className="db-legs">
              <thead>
                <tr>
                  <th scope="col">Holding</th>
                  <th scope="col">Entry</th>
                  <th scope="col">Mark</th>
                  <th scope="col">Spend</th>
                  <th scope="col">P&amp;L</th>
                </tr>
              </thead>
              <tbody>
                {pos.legs.map((leg) => {
                  const legPnl = signedUsd(leg.pnlUsd);
                  return (
                    <tr key={`${leg.kind}-${leg.symbol}-${leg.side}`}>
                      <th scope="row">
                        <span className="db-leg-name">{assetName(leg, tickersOf(pos.legs))}</span>
                        <span className="db-meta">
                          {legProof(leg)} · {leg.reason}
                        </span>
                      </th>
                      <td className="num">{mark(leg.entryLabel)}</td>
                      <td className="num">{mark(leg.markLabel)}</td>
                      <td className="num">{usd(leg.spendUsd, true)}</td>
                      <td className={`num tone-${legPnl.tone}`}>{legPnl.text}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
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

/** A position's curve is along its own axis: its way, or against it. */
function describeMove(kind: "moves" | "binary") {
  if (kind === "binary") return (m: number) => (m >= 0 ? "if you're right" : "if you're wrong");
  return (m: number) => (m === 0 ? "if nothing moves" : `if it moves ${Math.abs(m)}% ${m > 0 ? "your way" : "against you"}`);
}

/** The server marks an unreadable price with a dash; say it in words. */
const mark = (label: string) => (label === "—" || label === "-" ? "no mark yet" : label);

// --- Ideas: open group ideas, then head-to-head ------------------------------------------------------------------

/** Group-chat ideas still open to invest in, then every group idea with money on both sides. */
function Ideas({ data, token, landed }: { data: DashboardSummaryResponse; token: Token; landed: Landed }) {
  const now = Date.now();
  const member = data.member;
  const blocked = member.paused ? "focal is paused. Turn it back on in Access." : member.signer !== "active" ? "Finish setup to invest from here." : null;
  return (
    <>
      {data.openCards.length > 0 && (
        <ul className="db-rows" aria-label="open ideas">
          {data.openCards.map((card) => (
            <CardRow key={card.offerId} card={card} now={now} token={token} blocked={blocked} landed={landed} />
          ))}
        </ul>
      )}
      {data.rivalries.length > 0 && (
        <>
          <h2 className="db-group-title">Head to head</h2>
          <HeadToHead rivalries={data.rivalries} member={member.displayName} />
        </>
      )}
    </>
  );
}

function CardRow(props: { card: DashboardOpenCard; now: number; token: Token; blocked: string | null; landed: Landed }) {
  const { card } = props;
  const min = card.minCallUsd;
  const start = card.previewUsd;
  const [amount, setAmount] = useState<number>(start);
  const [custom, setCustom] = useState(PRESETS.includes(start as (typeof PRESETS)[number]) ? "" : String(start));
  const [drop, setDrop] = useState<"none" | "perp" | "event">("none");
  // "call" and "fade" are the server's words for investing in an idea and taking the other side of it.
  const [busy, setBusy] = useState<"call" | "fade" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pairable = card.legs.some((l) => l.kind === "perp") && card.legs.some((l) => l.kind === "event");
  const typed = custom === "" ? amount : Number(custom);

  function check(value: number): string | null {
    if (!Number.isFinite(value) || value <= 0) return "Say an amount, like 20.";
    if (Math.round(value * 100) !== value * 100) return "Whole cents only.";
    if (value < min) return `${usd(value)} is under the ${usd(min)} minimum.`;
    if (value > MAX_CALL_USD) return `${usd(MAX_CALL_USD)} is the most one trade takes.`;
    return null;
  }

  async function act(side: "call" | "fade") {
    const refused = check(typed);
    setError(refused);
    if (refused) return;
    setBusy(side);
    try {
      const done = await actOnDashboardCard(card.offerId, { side, amountUsd: typed, ...(side === "call" && drop !== "none" ? { dropLeg: drop } : {}) }, await props.token());
      props.landed(done.summary, done.message, "portfolio");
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
      <div className="db-card-what">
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
      </div>
      <div className="db-card-ticket">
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
        </div>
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
        <div className="db-card-actions">
          <button type="button" className="calm-btn calm-btn-ink" disabled={busy !== null || props.blocked !== null} aria-busy={busy === "call"} onClick={() => void act("call")}>
            Invest {label}
          </button>
          <button
            type="button"
            className="calm-btn"
            disabled={busy !== null || props.blocked !== null || drop !== "none"}
            aria-busy={busy === "fade"}
            onClick={() => void act("fade")}
          >
            Take other side {label}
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
                ? "The other side takes the whole idea."
                : `Min ${usd(min)} · ${card.callersCount} in · ${card.fadersCount} on the other side${left > 0 ? ` · ${until(left)} left` : ""}`)}
          </p>
        )}
      </div>
    </li>
  );
}

/** Time left on a card: "40m", "3h", "2d". */
function until(ms: number): string {
  return ms < 60_000 ? "1m" : ago(0, ms);
}

// --- Agents ------------------------------------------------------------------------------------------------------

/** One tap fills the field with a mandate to edit or send as is. */
const STARTERS = ["Cover everything on NVDA", "If SOL drops below $190, text me to buy $50", "If Fed cut odds cross 70%, message me"];
const AGENT_STATUS: Record<DashboardAgent["status"], string> = { live: "Live", paused: "Paused", triggered: "Triggered" };

/** A price line or mark: "$190" when whole, else "$218.50" or "$0.01234". */
const level = (v: number) => (Number.isInteger(v) && v >= 1 ? usd(v) : price(v));

/** "just now", "2h ago". */
function since(at: number): string {
  const said = ago(at, Date.now());
  return said === "just now" ? said : `${said} ago`;
}

/** Odds as cents, whether the server sends 0.7 or 70. */
const oddsCents = (v: number) => `${Math.round(v <= 1 ? v * 100 : v)}¢`;

/**
 * What an agent watches, read off live: "Below $190 · now $218.50 · ready $50 buy", "Odds ≥ 70¢ · now 62¢", or an
 * analyst's beat, "Watching NVDA, SOL". Null for an analyst with no symbols yet.
 */
export function agentReadout(agent: Pick<DashboardAgent, "trigger" | "symbols">): string | null {
  const t = agent.trigger;
  if (!t) return agent.symbols.length ? `Watching ${agent.symbols.join(", ")}` : null;
  const fmt = t.kind === "odds" ? oddsCents : level;
  const line = t.kind === "odds" ? `Odds ${t.direction === "above" ? "≥" : "≤"} ${fmt(t.targetValue)}` : `${t.direction === "above" ? "Above" : "Below"} ${fmt(t.targetValue)}`;
  const now = t.currentValue === null ? "no read yet" : `now ${fmt(t.currentValue)}`;
  const lev = t.action?.leverage ?? 1;
  const ready = t.action ? ` · ready ${usd(t.action.amountUsd)} ${t.action.side}${lev > 1 ? ` ${lev}x` : ""}` : "";
  return `${line} · ${now}${ready}`;
}

function AgentsPanel(props: { agents: Agents; token: Token; onList: (list: DashboardAgent[]) => void; retry: () => void }) {
  const field = useId();
  const input = useRef<HTMLInputElement>(null);
  const [focus, setFocus] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (props.agents.state === "loading") return <p className="db-empty">Loading your agents…</p>;
  if (props.agents.state === "offline") {
    return (
      <div className="db-agents-off">
        <p className="db-quiet">Agents are offline right now. Your portfolio is unaffected.</p>
        <button type="button" className="calm-link" onClick={props.retry}>
          Try again
        </button>
      </div>
    );
  }
  const list = props.agents.list;

  async function add(e: FormEvent) {
    e.preventDefault();
    const text = focus.trim();
    if (text.length < 3) return setError("Say what to watch, like “NVDA analyst”.");
    setBusy(true);
    setError(null);
    try {
      const res = await createDashboardAgent({ focus: text }, await props.token());
      props.onList(res.agents);
      setFocus("");
    } catch (err) {
      setError(problem(err, "Couldn’t add that agent. Try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form className="db-make" onSubmit={(e) => void add(e)}>
        <label className="db-tk-label" htmlFor={field}>
          Make focal your…
        </label>
        <div className="db-make-row">
          <div className="db-search">
            <input
              ref={input}
              id={field}
              value={focus}
              placeholder="e.g. NVDA analyst, or if SOL drops below $190 text me to buy $50"
              autoComplete="off"
              maxLength={280}
              onChange={(e) => {
                setFocus(e.target.value);
                setError(null);
              }}
            />
          </div>
          <button type="submit" className="calm-btn calm-btn-ink" disabled={busy} aria-busy={busy}>
            Add agent
          </button>
        </div>
        <ul className="db-chips" aria-label="starters">
          {STARTERS.map((s) => (
            <li key={s}>
              <button
                type="button"
                className="db-chip"
                title={s}
                onClick={() => {
                  setFocus(s);
                  setError(null);
                  input.current?.focus();
                }}
              >
                {s}
              </button>
            </li>
          ))}
        </ul>
        {error && (
          <p className="db-error" role="alert">
            {error}
          </p>
        )}
      </form>
      {list.length === 0 ? (
        <p className="db-empty">No agents yet. Start from one above, or say your own.</p>
      ) : (
        <ul className="db-rows db-agents" aria-label="agents">
          {list.map((agent) => (
            <AgentRow key={agent.id} agent={agent} token={props.token} onList={props.onList} />
          ))}
        </ul>
      )}
    </>
  );
}

function AgentRow(props: { agent: DashboardAgent; token: Token; onList: (list: DashboardAgent[]) => void }) {
  const { agent } = props;
  const [busy, setBusy] = useState<"status" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Pause a live agent; Resume a paused one; Re-arm one that fired, which sets it live again.
  const toggle = agent.status === "live" ? "Pause" : agent.status === "paused" ? "Resume" : "Re-arm";
  const readout = agentReadout(agent);

  async function run(kind: "status" | "remove", call: (bearer: string) => Promise<DashboardAgentsResponse>) {
    setBusy(kind);
    setError(null);
    try {
      props.onList((await call(await props.token())).agents);
    } catch (e) {
      setError(problem(e, "Didn’t go through. Try again."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className="db-agent">
      <div className="db-agent-what">
        <p className="db-agent-head">
          <span className="db-asset">{agent.name}</span>
          <span className={`db-agent-state db-agent-${agent.status}`}>
            <span className="db-dot" aria-hidden="true" />
            {AGENT_STATUS[agent.status]}
          </span>
          <span className="db-tag">{agent.kind === "analyst" ? "Analyst" : "Trigger"}</span>
        </p>
        <p className="db-agent-focus">{agent.focus}</p>
        {readout && <p className="db-agent-read num">{readout}</p>}
        {agent.lastAlertText && (
          <p className="db-meta">
            Last text{agent.lastAlertAt ? ` · ${since(agent.lastAlertAt)}` : ""} · “{agent.lastAlertText}”
          </p>
        )}
        {error && (
          <p className="db-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="db-agent-act">
        <button
          type="button"
          className="calm-btn calm-btn-sm"
          aria-label={`${toggle} ${agent.name}`}
          disabled={busy !== null}
          aria-busy={busy === "status"}
          onClick={() => void run("status", (bearer) => setDashboardAgentStatus(agent.id, agent.status === "live" ? "paused" : "live", bearer))}
        >
          {toggle}
        </button>
        <button
          type="button"
          className="calm-btn calm-btn-sm"
          aria-label={`Remove ${agent.name}`}
          disabled={busy !== null}
          aria-busy={busy === "remove"}
          onClick={() => void run("remove", (bearer) => deleteDashboardAgent(agent.id, bearer))}
        >
          Remove
        </button>
      </div>
    </li>
  );
}

// --- Head-to-head ------------------------------------------------------------------------------------------------

/** The two sides of a group idea: the people who invested in it, and the people who took the other side. */
const SIDE_NAME = { callers: "Invested", faders: "Other side" } as const;

/** "Other side ahead", "Invested won", "Tied", "Closed even". */
function leaderLine(leader: Rivalry["leader"], settled: boolean): string {
  if (leader === "tied") return settled ? "Closed even" : "Tied";
  return `${SIDE_NAME[leader]} ${settled ? "won" : "ahead"}`;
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

/** Every group idea with money on both sides: the idea, the split, each side's people and who's ahead. */
function HeadToHead(props: { rivalries: readonly Rivalry[]; member: string }) {
  return (
    <ul className="db-rows" aria-label="head to head">
      {props.rivalries.map((r) => (
        <li key={r.offerId} className="db-rival">
          <span className="db-quote">“{r.quote}”</span>
          <span className="db-rival-line db-meta">
            {r.subject} · {r.settled ? "Closed" : "Live"} · <strong>{leaderLine(r.leader, r.settled)}</strong>
          </span>
          <ConvictionSplit
            callers={r.callers.length}
            faders={r.faders.length}
            label={`${r.callers.length} invested, ${r.faders.length} on the other side`}
            callLabel={`${r.callers.length} invested · ${staked(r.callers)}`}
            fadeLabel={`${r.faders.length} other side · ${staked(r.faders)}`}
          />
          <span className="db-rival-sides">
            {(["callers", "faders"] as const).map((key) => (
              <span key={key} className={`db-rival-side${r.leader === key ? " db-rival-lead" : ""}`}>
                <span className="db-rival-title">{SIDE_NAME[key]}</span>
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

// --- Activity ----------------------------------------------------------------------------------------------------

/** How a closed trade ended: the thesis played out, it didn't, or the member closed it first. */
const STATUS: Record<DashboardSettledItem["outcome"], string> = { right: "Right", wrong: "Wrong", closed: "Closed" };
/** Which way the money went: with the idea (long) or against it (short); an idea said with no money on it, Idea. */
const DIRECTION = { call: "Long", fade: "Short" } as const;

type Ledger = "all" | "closed" | "settled";
/** "Closed" is what the member closed early; "Settled" is what played out, right or wrong. */
const ledgerOf = (item: DashboardSettledItem): Exclude<Ledger, "all"> => (item.outcome === "closed" ? "closed" : "settled");
const LEDGERS = [
  { value: "closed", label: "Closed" },
  { value: "settled", label: "Settled" },
] as const;

/** Activity: realized P&L, then the closed-trade ledger, filtered by how each one ended. */
function ActivityView({ data }: { data: DashboardSummaryResponse }) {
  const { metrics, settled } = data;
  const [ledger, setLedger] = useState<Ledger>("all");
  const realized = signedUsd(metrics.realizedPnlUsd);
  // Only kinds with something in them (and the one picked); no filter at all when one kind has it all.
  const filled = LEDGERS.filter((l) => l.value === ledger || settled.some((item) => ledgerOf(item) === l.value));
  const shown = ledger === "all" ? settled : settled.filter((item) => ledgerOf(item) === ledger);
  return (
    <>
      <PageHead
        title="Activity"
        sub={
          <span className="db-summary num">
            <span className={`tone-${realized.tone}`}>{realized.text}</span> realized · {metrics.closedCount} closed
          </span>
        }
      >
        {(filled.length > 1 || ledger !== "all") && (
          <Segmented className="db-filter" label="ledger" options={[{ value: "all" as Ledger, label: "All" }, ...filled]} value={ledger} onChange={setLedger} />
        )}
      </PageHead>
      {settled.length === 0 ? <p className="db-empty">No closed trades yet. Everything you close or that settles lands here.</p> : <History items={shown} />}
    </>
  );
}

function History({ items }: { items: readonly DashboardSettledItem[] }) {
  return (
    <>
      <div className="db-thead db-hist-grid" aria-hidden="true">
        <span>Date</span>
        <span>Asset</span>
        <span>Direction</span>
        <span>Status</span>
        <span className="db-end">Realized P&amp;L</span>
        <span className="db-end">Receipt</span>
      </div>
      <ul className="db-rows" aria-label="ledger">
        {items.map((item) => {
          const pnl = item.pnlUsd === null ? null : signedUsd(item.pnlUsd);
          return (
            <li key={item.id} className="db-hist-grid db-hist">
              <span className="db-hist-date db-meta num">{day(item.settledAt)}</span>
              <span className="db-hist-what">
                <span className="db-quote">“{item.quote}”</span>
                <span className="db-meta">{item.verdictLine}</span>
              </span>
              <span className={`db-hist-side${item.side ? ` db-side db-side-${DIRECTION[item.side].toLowerCase()}` : " db-meta"}`}>{item.side ? DIRECTION[item.side] : "Idea"}</span>
              <span className="db-hist-result">{STATUS[item.outcome]}</span>
              <span className={`db-hist-pnl db-end num tone-${pnl?.tone ?? "flat"}`}>{pnl ? pnl.text : "No money on it"}</span>
              <span className="db-hist-receipt">
                {item.receiptId && (
                  <a className="calm-link db-stamped" href={`/r/${encodeURIComponent(item.receiptId)}`}>
                    <DotRow count={1} />
                    Receipt
                  </a>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** "Dec 2". */
const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });

// --- Rail: buying power ---------------------------------------------------------------------------------------------

/** What the ticket spends, and a browser wallet read from mainnet. The focal wallet and Add money live in the sidebar. */
function Wallets({ data, wallet }: { data: DashboardSummaryResponse; wallet: WalletState }) {
  const { member } = data;
  const [whole, cents] = member.balanceUsd === null ? ["—", ""] : equityParts(member.balanceUsd);
  return (
    <section className="db-module" aria-label="wallets">
      <h2 className="db-module-title">Buying power</h2>
      <p className="db-power-figure num">
        {whole}
        <span className="db-cents">{cents}</span> <span className="db-unit">USDC</span>
      </p>
      {member.balanceUsd === null && <p className="db-meta">Couldn’t read the wallet balance just now.</p>}
      <dl className="db-acct">
        <div>
          <dt>External wallet</dt>
          <dd>{wallet.address ? <Mainnet address={wallet.address} onDisconnect={() => void wallet.disconnect()} /> : <WalletConnect wallet={wallet} label="Connect wallet" />}</dd>
        </div>
      </dl>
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

// --- Rail: the ticket --------------------------------------------------------------------------------------------

/** The human asset classes Explore groups by: never the venue. */
export type Shelf = "stocks" | "crypto" | "macro" | "events";

/** A price asset is one entry however many venues quote it; the route is picked from the side and the leverage. */
export interface PriceAsset {
  kind: "price";
  key: string;
  symbol: string;
  name: string;
  shelf: Exclude<Shelf, "events">;
  spot: { markUsd: number } | null;
  perp: { markUsd: number; maxLeverage: number } | null;
}
export interface EventAsset {
  kind: "event";
  key: string;
  /** The Jupiter market ID, which the buy takes as its symbol. */
  symbol: string;
  name: string;
  eventTitle: string;
  yesCents: number;
  noCents: number;
}
export type Asset = PriceAsset | EventAsset;
type TradeSide = "buy" | "short" | "yes" | "no";

/** Popular chips, in this order when they're live. */
const POPULAR = ["NVDA", "SOL", "BTC", "ETH", "TSLA"];
const LEVERAGES = [1, 2, 3, 5, 10, 20] as const;
const RESULTS = 6;
/** The cap a perp is read with when the server doesn't say one: the policy's ceiling. */
const DEFAULT_MAX_LEVERAGE = 20;

/** A perp's class as the server names it ("equity", "commodity", "fx", "crypto"), as Explore groups it. */
const SHELF_OF_CLASS: Record<string, PriceAsset["shelf"]> = { equity: "stocks", stock: "stocks", commodity: "macro", fx: "macro", crypto: "crypto" };

/** A feed from any server version: a list may be missing, and an entry may be missing a field. */
type Feed = { [K in "featuredSpots" | "featuredPerps" | "featuredEvents"]?: Partial<LiveMarketsResponse[K][number]>[] | null } | null | undefined;

const listOf = <T,>(value: readonly T[] | null | undefined): readonly T[] => (Array.isArray(value) ? value : []);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/**
 * The live feed as one list: spot and perp quotes for a symbol merged into one asset, then events by volume. Reads any
 * server version: a missing list is empty, a missing leverage cap is the policy's, and an entry without a symbol or a
 * price is left out rather than shown wrong.
 */
export function assetsOf(live: Feed): Asset[] {
  const prices = new Map<string, PriceAsset>();
  for (const s of listOf(live?.featuredSpots)) {
    if (!s || !text(s.symbol) || !finite(s.markUsd) || s.markUsd <= 0) continue;
    const symbol = s.symbol.toUpperCase();
    prices.set(symbol, { kind: "price", key: symbol, symbol, name: text(s.name) ? s.name : symbol, shelf: "crypto", spot: { markUsd: s.markUsd }, perp: null });
  }
  for (const p of listOf(live?.featuredPerps)) {
    if (!p || !text(p.symbol) || !finite(p.markUsd) || p.markUsd <= 0) continue;
    const symbol = p.symbol.toUpperCase();
    const perp = { markUsd: p.markUsd, maxLeverage: Math.max(1, Math.floor(finite(p.maxLeverage) ? p.maxLeverage : DEFAULT_MAX_LEVERAGE)) };
    const shelf = SHELF_OF_CLASS[String(p.assetClass ?? "").toLowerCase()];
    const had = prices.get(symbol);
    prices.set(
      symbol,
      had
        ? { ...had, shelf: shelf ?? had.shelf, perp }
        : { kind: "price", key: symbol, symbol, name: text(p.name) ? p.name : symbol, shelf: shelf ?? "crypto", spot: null, perp },
    );
  }
  const events: EventAsset[] = listOf(live?.featuredEvents)
    .filter((e) => e && text(e.marketId) && finite(e.yesCents) && finite(e.noCents))
    .map((e) => ({ e, volume: finite(e.volumeUsd) ? e.volumeUsd : 0 }))
    .sort((a, b) => b.volume - a.volume)
    .map(({ e }) => {
      const title = text(e.title) ? e.title : text(e.eventTitle) ? e.eventTitle : e.marketId!;
      return { kind: "event", key: `event:${e.marketId}`, symbol: e.marketId!, name: title, eventTitle: text(e.eventTitle) ? e.eventTitle : title, yesCents: e.yesCents!, noCents: e.noCents! };
    });
  return [...prices.values(), ...events];
}

/** The feed in the order people look for it: the popular names, the rest of the prices, then events by volume. */
export function featured(assets: readonly Asset[]): Asset[] {
  const lead = POPULAR.flatMap((symbol) => assets.filter((a) => a.kind === "price" && a.symbol === symbol));
  return [...lead, ...assets.filter((a) => a.kind === "price" && !lead.includes(a)), ...assets.filter((a) => a.kind === "event")];
}

const shelfOf = (asset: Asset): Shelf => (asset.kind === "event" ? "events" : asset.shelf);
/** An asset by its ticker, or an event by its claim. */
const titleOf = (asset: Asset) => (asset.kind === "event" ? asset.name : asset.symbol);
/** The quiet line under it: the company or token, or the event. */
const subOf = (asset: Asset) => (asset.kind === "event" ? asset.eventTitle : asset.name);
/** Its price, or an event's Yes odds. */
const quoteOf = (asset: Asset) => (asset.kind === "event" ? `Yes ${asset.yesCents}¢` : price(markOf(asset)));

/** The side a ticket can take on `asset`: an event's Yes or No, else Buy, or Short where there's a perp. */
function sideFor(asset: Asset, wanted: TradeSide): TradeSide {
  if (asset.kind === "event") return wanted === "no" ? "no" : "yes";
  return wanted === "short" && asset.perp ? "short" : "buy";
}

/** The presets `asset` allows: 1x always, then up to its perp's cap. */
const leveragesOf = (asset: Asset) => (asset.kind === "price" && asset.perp ? LEVERAGES.filter((l) => l <= asset.perp!.maxLeverage) : [1]);

/**
 * What the ticket sends: Buy at 1x holds spot where there's spot; Buy with leverage, or on a perp-only asset, is an
 * isolated long; Short is an isolated short; Yes or No buys that side of the market. Null when the asset can't.
 */
export function routeOf(asset: Asset, side: TradeSide, leverage: number, amountUsd: number): DashboardBuyInput | null {
  if (asset.kind === "event") return side === "yes" || side === "no" ? { kind: "event", symbol: asset.symbol, side, amountUsd } : null;
  if (side === "short") return asset.perp ? { kind: "perp", symbol: asset.symbol, side: "short", amountUsd, leverage } : null;
  if (side !== "buy") return null;
  if (asset.spot && (leverage <= 1 || !asset.perp)) return { kind: "spot", symbol: asset.symbol, side: "buy", amountUsd };
  return asset.perp ? { kind: "perp", symbol: asset.symbol, side: "long", amountUsd, leverage } : null;
}

/** "$150.10", "$96,400.00", "$0.01234". */
function price(mark: number): string {
  return mark >= 1 ? usd(mark, true) : `$${mark.toLocaleString("en-US", { maximumSignificantDigits: 4 })}`;
}

const markOf = (asset: PriceAsset) => (asset.spot ?? asset.perp)!.markUsd;

/** Words a search matches: symbol, name, and an event's title. */
const matches = (asset: Asset, q: string) =>
  asset.symbol.toLowerCase().startsWith(q) || asset.name.toLowerCase().includes(q) || (asset.kind === "event" && asset.eventTitle.toLowerCase().includes(q));

function TicketModule(props: {
  ticket: Ticket;
  setTicket: (t: Ticket) => void;
  member: DashboardSummaryResponse["member"];
  token: Token;
  traded: (next: DashboardSummaryResponse) => void;
  markets: Markets;
  retry: () => void;
  order: Order | null;
  seed: { belief: string } | null;
}) {
  const base = useId();
  const refs = useRef<Partial<Record<Ticket, HTMLButtonElement | null>>>({});
  const tabs: { key: Ticket; label: string }[] = [
    { key: "trade", label: "Trade" },
    { key: "build", label: "Build" },
  ];
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const next: Ticket = e.key === "Home" ? "trade" : e.key === "End" ? "build" : props.ticket === "trade" ? "build" : "trade";
    props.setTicket(next);
    refs.current[next]?.focus();
  }
  return (
    <section id={TICKET_ID} className="db-module db-ticket" aria-label="ticket" tabIndex={-1}>
      <div role="tablist" aria-label="ticket" className="db-switch" onKeyDown={onKey}>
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
            aria-selected={props.ticket === t.key}
            tabIndex={props.ticket === t.key ? 0 : -1}
            className="db-switch-tab"
            onClick={() => props.setTicket(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {/* Both stay mounted, so each keeps its work while the other is open. */}
      <div role="tabpanel" id={`${base}-trade-panel`} aria-labelledby={`${base}-trade-tab`} hidden={props.ticket !== "trade"}>
        <TradeTicket member={props.member} token={props.token} traded={props.traded} markets={props.markets} retry={props.retry} order={props.order} />
      </div>
      <div role="tabpanel" id={`${base}-build-panel`} aria-labelledby={`${base}-build-tab`} hidden={props.ticket !== "build"}>
        <PortfolioStudio seed={props.seed} />
      </div>
    </section>
  );
}

function TradeTicket(props: {
  member: DashboardSummaryResponse["member"];
  token: Token;
  traded: (next: DashboardSummaryResponse) => void;
  markets: Markets;
  retry: () => void;
  order: Order | null;
}) {
  const { markets } = props;
  const [picked, setPicked] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [wanted, setWanted] = useState<TradeSide>("buy");
  const [leverage, setLeverage] = useState(1);
  const [amount, setAmount] = useState<number>(20);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // A pick on Home or Explore loads that asset and side here.
  useEffect(() => {
    if (!props.order) return;
    setPicked(props.order.key);
    setWanted(props.order.side);
    setQuery("");
    setError(null);
    setDone(null);
  }, [props.order]);

  const assets = markets.state === "ready" ? markets.assets : [];
  const popular = useMemo(() => {
    const prices = POPULAR.flatMap((symbol) => assets.filter((a) => a.kind === "price" && a.symbol === symbol));
    return [...prices, ...assets.filter((a) => a.kind === "event").slice(0, 2)];
  }, [assets]);
  const q = query.trim().toLowerCase();
  const results = q ? assets.filter((a) => matches(a, q)).slice(0, RESULTS) : [];
  const asset = assets.find((a) => a.key === picked) ?? popular[0] ?? assets[0] ?? null;

  if (markets.state === "loading") return <p className="db-quiet db-tk-state">Loading live markets…</p>;
  if (markets.state === "offline" || !asset) {
    return (
      <div className="db-tk-state">
        <p className="db-quiet">{markets.state === "offline" ? "Live markets are offline right now. Your portfolio is unaffected." : "No markets are open right now."}</p>
        <button type="button" className="calm-link" onClick={props.retry}>
          Try again
        </button>
      </div>
    );
  }

  const side = sideFor(asset, wanted);
  const levels = leveragesOf(asset);
  const lev = Math.max(...levels.filter((l) => l <= leverage));
  const typed = custom === "" ? amount : Number(custom);
  const valid = Number.isFinite(typed) && typed > 0;
  const route = routeOf(asset, side, lev, valid ? typed : 0);
  const blocked = props.member.paused
    ? { line: "focal is paused.", link: "Turn it back on", href: "/access" }
    : props.member.signer !== "active"
      ? { line: "Finish setup to trade from here.", link: "Set up signer", href: "/setup" }
      : null;

  const reset = () => {
    setError(null);
    setDone(null);
  };
  function pick(next: Asset) {
    setPicked(next.key);
    setQuery("");
    reset();
  }

  function check(value: number): string | null {
    if (!Number.isFinite(value) || value <= 0) return "Say an amount, like 20.";
    if (Math.round(value * 100) !== value * 100) return "Whole cents only.";
    if (value > MAX_CALL_USD) return `${usd(MAX_CALL_USD)} is the most one trade takes.`;
    return null;
  }

  async function confirm(e: FormEvent) {
    e.preventDefault();
    if (blocked || busy || !route) return;
    const refused = check(typed);
    setError(refused);
    setDone(null);
    if (refused) return;
    setBusy(true);
    try {
      const res = await buyDashboardAsset(route, await props.token());
      props.traded(res.summary);
      setDone(res.message);
    } catch (err) {
      setError(problem(err, "Didn’t go through. Nothing moved."));
    } finally {
      setBusy(false);
    }
  }

  const amountLabel = valid ? ` · ${usd(typed)}` : "";
  const verb =
    asset.kind === "event"
      ? `Buy ${side === "no" ? "No" : "Yes"}`
      : side === "short"
        ? `Short ${asset.symbol}${lev > 1 ? ` ${lev}x` : ""}`
        : `Buy ${asset.symbol}${route?.kind === "perp" && lev > 1 ? ` ${lev}x` : ""}`;
  const stake = valid ? typed : 0;
  const cents = asset.kind === "event" ? (side === "no" ? asset.noCents : asset.yesCents) : 0;

  return (
    <form className="db-tk" onSubmit={(e) => void confirm(e)}>
      <div className="db-tk-find">
        <label className="db-search">
          <span className="calm-sr">search assets</span>
          <input
            type="search"
            value={query}
            placeholder="Search NVDA, SOL, the Fed…"
            autoComplete="off"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              if (results[0]) pick(results[0]);
            }}
          />
        </label>
        {q ? (
          results.length ? (
            <ul className="db-results" aria-label="results">
              {results.map((a) => (
                <li key={a.key}>
                  <button type="button" className="db-result" onClick={() => pick(a)}>
                    <span className="db-result-name">
                      <span className="db-result-sym">{a.kind === "event" ? a.name : a.symbol}</span>
                      <span className="db-meta">{a.kind === "event" ? a.eventTitle : a.name}</span>
                    </span>
                    <span className="num">{a.kind === "event" ? `Yes ${a.yesCents}¢` : price(markOf(a))}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="db-meta">Nothing live matches “{query.trim()}”.</p>
          )
        ) : (
          <ul className="db-chips" aria-label="popular">
            {popular.map((a) => (
              <li key={a.key}>
                <button type="button" className="db-chip" aria-pressed={a.key === asset.key} title={a.kind === "event" ? a.name : undefined} onClick={() => pick(a)}>
                  {a.kind === "event" ? a.name : a.symbol}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="db-tk-asset">
        <span className="db-tk-what">
          <span className="db-asset">{asset.kind === "event" ? asset.name : asset.symbol}</span>
          <span className="db-meta">{asset.kind === "event" ? asset.eventTitle : asset.name}</span>
        </span>
        {asset.kind === "price" && <span className="db-tk-mark num">{price(markOf(asset))}</span>}
      </div>

      <Segmented
        className="db-tk-seg"
        label="side"
        options={
          asset.kind === "event"
            ? [
                { value: "yes" as TradeSide, label: `Yes ${asset.yesCents}¢` },
                { value: "no" as TradeSide, label: `No ${asset.noCents}¢` },
              ]
            : [
                { value: "buy" as TradeSide, label: "Buy" },
                { value: "short" as TradeSide, label: "Short", disabled: !asset.perp },
              ]
        }
        value={side}
        onChange={(next) => {
          setWanted(next);
          reset();
        }}
      />

      {levels.length > 1 && (
        <div className="db-tk-field">
          <span className="db-tk-label">Leverage</span>
          <Segmented
            className="db-tk-seg"
            label="leverage"
            options={levels.map((l) => ({ value: l, label: `${l}x` }))}
            value={lev}
            onChange={(next) => {
              setLeverage(next);
              reset();
            }}
          />
        </div>
      )}

      <div className="db-tk-field">
        <span className="db-tk-label">Amount</span>
        <div className="db-tk-amount">
          <Segmented
            className="db-tk-seg"
            label="trade amount"
            options={PRESETS.map((a) => ({ value: a, label: `$${a}` }))}
            value={custom === "" ? amount : null}
            onChange={(a) => {
              setAmount(a);
              setCustom("");
              reset();
            }}
          />
          <label className="db-custom">
            <span aria-hidden="true">$</span>
            <input
              aria-label="other trade amount"
              inputMode="decimal"
              placeholder="Other"
              value={custom}
              onChange={(e) => {
                setCustom(e.target.value.replace(/[^\d.]/g, ""));
                reset();
              }}
            />
          </label>
        </div>
      </div>

      <dl className="db-preview num" aria-label="trade preview">
        {asset.kind === "event" ? (
          <div>
            <dt>Est. payout</dt>
            <dd>{cents > 0 ? `~${usd(stake / (cents / 100), true)} if ${side === "no" ? "No" : "Yes"}` : "—"}</dd>
          </div>
        ) : (
          <div>
            <dt>Exposure</dt>
            <dd>
              {usd(stake * (route?.kind === "perp" ? lev : 1), true)}
              {route?.kind === "perp" && lev > 1 && <span className="db-quiet"> on {usd(stake)} at {lev}x</span>}
            </dd>
          </div>
        )}
        <div>
          <dt>Max loss</dt>
          <dd>
            {usd(stake, true)}
            {route?.kind === "perp" && <span className="db-quiet"> isolated</span>}
          </dd>
        </div>
        {route?.kind === "perp" && lev > 1 && (
          <div>
            <dt>Est. liq. move</dt>
            <dd>~{Math.round(90 / lev)}% against you</dd>
          </div>
        )}
      </dl>

      <button type="submit" className="btn-primary db-tk-go" disabled={blocked !== null || busy || route === null} aria-busy={busy}>
        {verb}
        {amountLabel}
      </button>
      {blocked && (
        <p className="db-meta db-tk-note">
          {blocked.line}{" "}
          <a className="calm-link" href={blocked.href}>
            {blocked.link}
          </a>
        </p>
      )}
      {error && (
        <p className="db-error" role="alert">
          {error}
        </p>
      )}
      {done && (
        <p className="db-done" role="status">
          <span className="db-dot db-dot-on" aria-hidden="true" />
          <span>{done}</span>
        </p>
      )}
    </form>
  );
}

// --- Shared ------------------------------------------------------------------------------------------------------

/** The server's own line when it said one ("you're already in."), else `fallback`. */
function problem(e: unknown, fallback: string): string {
  if (e instanceof PublicApiError && e.reason) return e.reason;
  if (e instanceof PublicApiError && e.status === 401) return "sign in first.";
  return fallback;
}
