// The member's dashboard: an investing app shell. A left sidebar names the pages (Home, Explore, Portfolio, Agents,
// Activity, and Ideas only while a group chat has one open or money on both sides of one) and pins the member's
// status, wallet and Add money at its foot. Every page takes one calm 960px canvas, and none of them carries an order
// ticket: Home is the overview (equity over a horizon you can scrub, the KPI bar, the biggest holdings, markets to
// watch, active agents); Explore lists every live market by asset class, never by venue, then builds a portfolio
// from a belief; Portfolio is the full holdings table, each row closing only after the dollar figure is read back.
// Any asset, wherever it's shown, opens its own page at /dashboard/asset/<symbol>: its price or odds, what the order
// could make or lose, the member's position on it, the agents watching it, and the one ticket that trades it. ⌘K (or
// Ctrl+K, or "/") opens a command menu over all of it, and a belief typed there builds on Explore. Below 768px the
// sidebar becomes a top bar and a floating bottom tab bar.
// Motion is quick and never in the way: each page rises 8px into place in 180ms, nothing enters dimmed, and under
// reduced motion everything stands still.
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { BrandFooter } from "../components/BrandFooter.tsx";
import { CommandPalette, useCommandShortcut, type PaletteItem } from "../components/CommandPalette.tsx";
import { ConvictionSplit } from "../components/ConvictionTicket.tsx";
import { apportion, DotRow, OddsGrid } from "../components/Dots.tsx";
import { FocalIris } from "../components/FocalIris.tsx";
import { HorizonChart } from "../components/HorizonChart.tsx";
import { AssetLogo, PriceAreaChart, Sparkline, type ChartMarker } from "../components/MarketChart.tsx";
import { PayoffScrubber } from "../components/PayoffScrubber.tsx";
import { PortfolioStudio } from "../components/PortfolioBuild.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { SiteNav } from "../components/SiteNav.tsx";
import { ThemeToggle } from "../components/ThemeToggle.tsx";
import { WalletConnect } from "../components/WalletConnect.tsx";
import { ago, legName, SOURCE_NAME } from "../lib/cards.ts";
import { horizonColumn, irisDots, ridge } from "../lib/dots.ts";
import { canMove, EASE_OUT, SPRING_UI } from "../lib/motion.ts";
import { signedUsd, usd } from "../lib/payoff.ts";
import { shortAddress, useSolanaWallet, type WalletState } from "../lib/solana-wallet.ts";
import { toggleTheme, useFocalMark, useTheme } from "../lib/theme.ts";
import {
  actOnDashboardCard,
  buyDashboardAsset,
  createDashboardAgent,
  deleteDashboardAgent,
  fetchDashboardAgents,
  fetchDashboardSummary,
  fetchLiveMarkets,
  fetchMarketChart,
  fetchMarketSparklines,
  fetchWalletBalance,
  foldDashboardPosition,
  PublicApiError,
  setDashboardAgentStatus,
  type ChartPoint,
  type ChartRange,
  type DashboardAgent,
  type DashboardAgentsResponse,
  type DashboardBuyInput,
  type DashboardLeg,
  type DashboardOpenCard,
  type DashboardPosition,
  type DashboardSettledItem,
  type DashboardSummaryResponse,
  type LiveMarketsResponse,
  type MarketChartResponse,
  type SparklineItem,
  type WalletBalanceResponse,
} from "../public-api.ts";
import { SessionContext, type Session } from "../session.ts";
import { AddFunds } from "./AddFunds.tsx";
import "../sheet.css";

export type View = "home" | "explore" | "portfolio" | "agents" | "activity" | "ideas";
type Rivalry = DashboardSummaryResponse["rivalries"][number];
type Token = () => Promise<string>;
type Landed = (next: DashboardSummaryResponse, message: string, then?: View) => void;
/** The member's agents: never in the way of the dashboard, so a server without them just reads as offline. */
type Agents = { state: "loading" } | { state: "ready"; list: DashboardAgent[] } | { state: "offline" };
/** The live feed, shared by Home, Explore and the asset pages; offline never holds up the rest of the page. */
type Markets = { state: "loading" } | { state: "ready"; assets: Asset[] } | { state: "offline" };
/** An open asset page: the symbol it shows, and the page it was opened from, which its back link returns to. */
type Spot = { symbol: string; from: View };
/** Opens an asset's page by its symbol (an event by its market ID). */
type Open = (symbol: string) => void;

const VIEWS: readonly View[] = ["home", "explore", "portfolio", "agents", "activity", "ideas"];
const PRESETS = [10, 20, 50, 100] as const;
/** The server's ceiling for one trade (CardActionInput and the buy route). */
const MAX_CALL_USD = 10_000;
/** The longest the live feed may take before the pages say it's offline and offer a retry. */
const MARKETS_WAIT_MS = 8_000;
/** Explore's builder, which Home's banner and the empty account's last step open. */
const BUILD_ID = "build";

export function Dashboard() {
  const session = useContext(SessionContext);
  if (session?.ready && session.address) return <DashboardAccount key={session.address} session={session} />;
  return (
    <div className="db brand brand-calm">
      <SiteNav current="/dashboard" />
      <main id="main" className="db-main">
        <section className="db-signin db-wrap" aria-labelledby="db-signin-title">
          <div className="db-signin-aura" aria-hidden="true" />
          <div className="db-signin-copy">
            <h1 id="db-signin-title" className="db-signin-title">
              Your focal <em className="serif-accent">portfolio</em>
            </h1>
            {session && !session.ready ? (
              <p className="db-quiet" role="status">Loading your account…</p>
            ) : (
              <>
                <p className="db-lead">Every belief you text focal becomes a live position here: what it’s worth, what it holds, and the receipt.</p>
                <Magnetic>
                  {session ? (
                    <button type="button" className="btn-primary db-cta" onClick={() => void session.signIn()}>
                      Sign in with phone
                    </button>
                  ) : (
                    <a className="btn-primary db-cta" href="/setup">
                      Sign in with phone
                    </a>
                  )}
                </Magnetic>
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

/** Leans its child a few pixels toward a mouse pointer over it, and settles back when it leaves. Still under reduced motion. */
function Magnetic({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const still = useReducedMotion();
  const lean = (e: PointerEvent<HTMLSpanElement>) => {
    const el = ref.current;
    if (!el || still || e.pointerType !== "mouse") return;
    const box = el.getBoundingClientRect();
    if (box.width <= 0) return;
    const dx = (e.clientX - (box.left + box.width / 2)) / box.width;
    const dy = (e.clientY - (box.top + box.height / 2)) / box.height;
    el.style.transform = `translate(${(dx * 10).toFixed(1)}px, ${(dy * 8).toFixed(1)}px)`;
  };
  return (
    <span ref={ref} className="db-magnet" onPointerMove={lean} onPointerLeave={() => ref.current?.style.removeProperty("transform")}>
      {children}
    </span>
  );
}

// --- Pages and the URL -------------------------------------------------------------------------------------------

/** The page a URL names, `?view=explore` or `/dashboard/explore`; Home for anything else. */
export function viewOf(pathname: string, search = ""): View {
  const named = new URLSearchParams(search).get("view") ?? pathname.replace(/^\/dashboard\/?/, "").split("/")[0] ?? "";
  return (VIEWS as readonly string[]).includes(named) ? (named as View) : "home";
}

/** The asset a URL opens, `/dashboard/asset/NVDA` or `?view=asset&symbol=NVDA`; null for every other address. */
export function assetOf(pathname: string, search = ""): string | null {
  const query = new URLSearchParams(search);
  if (query.get("view") === "asset") return query.get("symbol")?.trim() || null;
  const named = /^\/dashboard\/asset\/([^/?#]+)/.exec(pathname)?.[1];
  if (!named) return null;
  try {
    return decodeURIComponent(named).trim() || null;
  } catch {
    return null;
  }
}

/** Where a page lives: `/dashboard` for Home, `/dashboard/<view>` for the rest. */
const pathOf = (view: View) => (view === "home" ? "/dashboard" : `/dashboard/${view}`);
/** Where an asset's page lives. */
const assetPath = (symbol: string) => `/dashboard/asset/${encodeURIComponent(symbol)}`;

const onDashboard = () => typeof window !== "undefined" && window.location.pathname.startsWith("/dashboard");

/** The page to open on: the one the address bar names when it's a dashboard address. */
function firstView(): View {
  return onDashboard() ? viewOf(window.location.pathname, window.location.search) : "home";
}

/** The asset page to open on, when the address names one; its back link goes to Explore. */
function firstSpot(): Spot | null {
  const symbol = onDashboard() ? assetOf(window.location.pathname, window.location.search) : null;
  return symbol ? { symbol, from: "explore" } : null;
}

/** Says where the member is in the address bar without a new history entry, and only on a dashboard address. */
function writePath(path: string) {
  if (!onDashboard() || typeof window.history?.replaceState !== "function") return;
  const { pathname, search, hash } = window.location;
  const rest = new URLSearchParams(search);
  rest.delete("view");
  rest.delete("symbol");
  const query = rest.toString();
  const next = `${path}${query ? `?${query}` : ""}${hash}`;
  if (next !== `${pathname}${search}${hash}`) window.history.replaceState(window.history.state, "", next);
}

const matchesMedia = (query: string) => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;

/** A plain click on a link opens it in place; a modified one opens a new tab, as a link should. */
function inPlace(e: MouseEvent<HTMLAnchorElement>, open: () => void) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  e.preventDefault();
  open();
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

type SparkMap = Record<string, SparklineItem>;

/** Batch-fetches 30D sparklines + 24h changes for the visible price symbols; degrades silently if offline. */
function useSparklines(symbols: readonly string[]): SparkMap {
  const key = [...new Set(symbols.map((s) => s.toUpperCase()).filter(Boolean))].sort().slice(0, 24).join(",");
  const [map, setMap] = useState<SparkMap>({});
  useEffect(() => {
    if (!key) return;
    let live = true;
    fetchMarketSparklines(key.split(",")).then(
      (res) => {
        if (live && res?.sparklines) setMap(res.sparklines);
      },
      () => {
        // Sparklines are progressive enhancement; keep tables instant without them.
      },
    );
    return () => {
      live = false;
    };
  }, [key]);
  return map;
}

const CHART_RANGES: readonly ChartRange[] = ["1D", "1W", "1M", "3M", "1Y", "ALL"];

/** Fetches historical OHLCV close series for a price asset on its detail page; returns null when offline. */
function useMarketChart(symbol: string | null, range: ChartRange): { chart: MarketChartResponse | null; loading: boolean } {
  const [state, setState] = useState<{ key: string; chart: MarketChartResponse | null }>({ key: "", chart: null });
  const reqKey = symbol ? `${symbol.toUpperCase()}:${range}` : "";
  useEffect(() => {
    if (!symbol) return;
    let live = true;
    fetchMarketChart(symbol, range).then(
      (res) => {
        if (live) setState({ key: reqKey, chart: res });
      },
      () => {
        if (live) setState({ key: reqKey, chart: null });
      },
    );
    return () => {
      live = false;
    };
  }, [symbol, range, reqKey]);
  return { chart: state.key === reqKey ? state.chart : null, loading: Boolean(reqKey) && state.key !== reqKey };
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
  const [spot, setSpot] = useState<Spot | null>(firstSpot);
  const [funding, setFunding] = useState(false);
  const [walletModal, setWalletModal] = useState(false);
  const [moving] = useState(canMove);
  // A browser wallet, connected read-only: its mainnet balance, without a Privy sign-in.
  const wallet = useSolanaWallet();
  const [agents, setAgents] = useState<Agents>({ state: "loading" });
  const [agentReads, setAgentReads] = useState(0);
  // The command menu, and a belief it handed to Explore's builder (n remounts the builder for each new one).
  const [palette, setPalette] = useState(false);
  const [seed, setSeed] = useState<{ text: string; n: number } | null>(null);
  useCommandShortcut(palette, setPalette);
  const { markets, retry: retryMarkets } = useMarkets(data !== null);
  const sparkSymbols = useMemo(() => {
    if (markets.state !== "ready") return [];
    const out: string[] = [];
    if (data) {
      for (const pos of data.positions) {
        const sym = primaryOf(pos);
        if (sym && pos.legs.some((l) => l.kind !== "event" && sameSymbol(l.symbol, sym))) out.push(sym);
      }
    }
    for (const a of featured(markets.assets)) {
      if (a.kind === "price") out.push(a.symbol);
    }
    return out.slice(0, 24);
  }, [data, markets]);
  const sparklines = useSparklines(sparkSymbols);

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

  // Escape closes the add-money or wallet modal, like any dialog.
  useEffect(() => {
    if (!funding && !walletModal) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        setFunding(false);
        setWalletModal(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [funding, walletModal]);

  // Ideas exists only while a group chat has one open or money on both sides of one; a solo investor never sees it.
  const group = data !== null && (data.openCards.length > 0 || data.rivalries.length > 0);
  const page: View = view === "ideas" && data !== null && !group ? "home" : view;

  const toTop = () => {
    if (typeof window !== "undefined" && window.scrollY > 0) window.scrollTo({ top: 0 });
  };
  const go = (next: View) => {
    setSpot(null);
    setView(next);
    writePath(pathOf(next));
    toTop();
  };
  // An asset opened from another asset's page keeps the first page's way back.
  const openAsset: Open = (symbol) => {
    setSpot((was) => ({ symbol, from: was?.from ?? page }));
    setNotice(null);
    writePath(assetPath(symbol));
    toTop();
  };
  const landed: Landed = (next, message, then) => {
    setData(next);
    setNotice(message);
    if (then) go(then);
  };
  const fund = () => setFunding(true);
  const openWalletModal = () => setWalletModal(true);
  // Home's banner, the empty account's last step and the command menu: Explore's builder, with the cursor in its
  // field; a belief from the command menu arrives in it and builds.
  const startBuild = (belief?: string) => {
    flushSync(() => {
      if (belief) setSeed((was) => ({ text: belief, n: (was?.n ?? 0) + 1 }));
      setNotice(null);
      go("explore");
    });
    const field = document.querySelector<HTMLTextAreaElement>(`#${BUILD_ID} textarea`);
    field?.scrollIntoView?.({ block: "center", behavior: matchesMedia("(prefers-reduced-motion: reduce)") ? "auto" : "smooth" });
    field?.focus({ preventScroll: true });
  };
  const build = () => startBuild();
  const onAgents = (list: DashboardAgent[]) => setAgents({ state: "ready", list });
  // Built each render (a few dozen entries), so every command closes over the page as it is now.
  const commands = paletteItems({ data, markets, agents, group, go, openAsset, fund, openWallet: openWalletModal, build });

  return (
    <div className="db brand brand-calm ws">
      <a className="nav-skip" href="#main">
        Skip to content
      </a>
      <div className="db-aura" aria-hidden="true" />
      <Sidebar
        view={spot ? spot.from : page}
        data={data}
        group={group}
        agents={agents}
        onFund={fund}
        onWallet={openWalletModal}
        onSearch={() => setPalette(true)}
        go={(next) => {
          setNotice(null);
          go(next);
        }}
      />
      <main id="main" className="ws-main">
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
          <div className={`ws-body${spot ? " ws-wide" : ""}`}>
            <div className="db-col">
              <motion.div
                className="db-page"
                key={spot ? `asset:${spot.symbol}` : page}
                initial={moving ? { y: 8 } : false}
                animate={{ y: 0 }}
                transition={{ duration: 0.18, ease: EASE_OUT }}
              >
              {spot ? (
                <AssetRoute
                  key={spot.symbol}
                  spot={spot}
                  data={data}
                  markets={markets}
                  retry={retryMarkets}
                  agents={agents}
                  token={token}
                  landed={landed}
                  traded={setData}
                  onAgents={onAgents}
                  back={() => go(spot.from)}
                  openAsset={openAsset}
                />
              ) : (
                <>
                  {page === "home" && (
                    <HomeView
                      data={data}
                      markets={markets}
                      sparklines={sparklines}
                      retryMarkets={retryMarkets}
                      agents={agents}
                      token={token}
                      onList={onAgents}
                      go={go}
                      openAsset={openAsset}
                      onFund={fund}
                      onBuild={build}
                    />
                  )}
                  {page === "explore" && <ExploreView markets={markets} sparklines={sparklines} retry={retryMarkets} openAsset={openAsset} seed={seed} />}
                  {page === "portfolio" && <PortfolioView data={data} sparklines={sparklines} wallet={wallet} token={token} landed={landed} openAsset={openAsset} onFund={fund} onBuild={build} />}
                  {page === "agents" && (
                    <AgentsView
                      agents={agents}
                      token={token}
                      onList={onAgents}
                      retry={() => {
                        setAgents({ state: "loading" });
                        setAgentReads((n) => n + 1);
                      }}
                    />
                  )}
                  {page === "activity" && <ActivityView data={data} go={go} />}
                  {page === "ideas" && <IdeasView data={data} token={token} landed={landed} />}
                </>
              )}
              </motion.div>
            </div>
          </div>
        )}
      </main>
      <div className="db-notice-slot">
        <Presence moving={moving}>{notice && <Notice key={notice} text={notice} moving={moving} onDone={() => setNotice(null)} />}</Presence>
      </div>
      {funding && (
        <AddFunds
          initialAmount="25"
          walletAddress={data?.member.walletAddress ?? null}
          onClose={() => {
            setFunding(false);
            setLoads((n) => n + 1);
          }}
        />
      )}
      {walletModal && data && (
        <WalletAccessModal
          member={data.member}
          onFund={() => {
            setWalletModal(false);
            setFunding(true);
          }}
          onClose={() => setWalletModal(false)}
        />
      )}
      <CommandPalette
        open={palette}
        onClose={() => setPalette(false)}
        items={commands}
        onBelief={(belief) => startBuild(belief)}
        note={markets.state === "offline" ? "Live markets are offline right now." : markets.state === "loading" && data ? "Loading live markets…" : null}
      />
    </div>
  );
}

/** AnimatePresence where things move, so a leaving child can finish going; plain children where nothing moves. */
function Presence({ moving, children }: { moving: boolean; children: ReactNode }) {
  return moving ? <AnimatePresence initial={false}>{children}</AnimatePresence> : <>{children}</>;
}

/** How long a settlement's island stays before it goes by itself. */
const NOTICE_MS = 6_000;
/** The island's bloom: a livelier spring than the UI's, so it lands with a little give. */
const SPRING_ISLAND = { type: "spring" as const, stiffness: 380, damping: 24 };

/**
 * What just settled, as an island: a dark-glass pill that blooms at the top of the canvas and floats over the page,
 * its sage dots popping in beside the words. It goes by itself after a few seconds, or on Dismiss; the page under it
 * never moves.
 */
function Notice({ text, moving, onDone }: { text: string; moving: boolean; onDone: () => void }) {
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const timer = window.setTimeout(() => done.current(), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <motion.div
      className="db-notice"
      initial={moving ? { scale: 0.82, y: -12 } : false}
      animate={{ scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.92, y: -8, transition: { duration: 0.16, ease: EASE_OUT } }}
      transition={SPRING_ISLAND}
    >
      <DotRow count={3} className="db-notice-dots" />
      <p className="db-notice-text" role="status">
        {text}
      </p>
      <button type="button" className="db-notice-x" aria-label="Dismiss" onClick={onDone}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M7 7l10 10M17 7 7 17" />
        </svg>
      </button>
    </motion.div>
  );
}

/** Everything the command menu can open: the pages, two actions, live markets, the member's positions and agents. */
function paletteItems(ctx: {
  data: DashboardSummaryResponse | null;
  markets: Markets;
  agents: Agents;
  group: boolean;
  go: (view: View) => void;
  openAsset: Open;
  fund: () => void;
  openWallet: () => void;
  build: () => void;
}): PaletteItem[] {
  const pages = VIEWS.filter((v) => v !== "ideas" || ctx.group).map((v) => ({
    id: `page-${v}`,
    group: "Pages",
    label: NAV_LABEL[v],
    icon: <NavIcon view={v} />,
    run: () => ctx.go(v),
  }));
  const actions: PaletteItem[] = ctx.data
    ? [
        { id: "act-fund", group: "Actions", label: "Add money", keywords: "deposit fund cash usdc apple pay card", run: ctx.fund },
        { id: "act-wallet", group: "Actions", label: "Wallet & Access", keywords: "wallet address access signing pause solana", run: ctx.openWallet },
        { id: "act-theme", group: "Actions", label: "Toggle dark mode", keywords: "theme dark light black appearance", run: () => { toggleTheme(); } },
        { id: "act-build", group: "Actions", label: "Build a portfolio from a belief", keywords: "thesis studio idea", run: ctx.build },
      ]
    : [];
  const markets: PaletteItem[] =
    ctx.markets.state === "ready"
      ? featured(ctx.markets.assets).map((a) => ({
          id: `mkt-${a.key}`,
          group: "Markets",
          label: titleOf(a),
          hint: quoteOf(a),
          keywords: `${a.name} ${shelfName(a) ?? ""}${a.kind === "event" ? ` ${a.eventTitle} odds` : ""}`,
          icon: <AssetLogo symbol={a.symbol} logoUri={a.kind === "price" ? a.logoUri : undefined} kind={a.kind} size={22} />,
          run: () => ctx.openAsset(a.symbol),
        }))
      : [];
  const positions: PaletteItem[] = unifyPositions(ctx.data?.positions ?? []).map((pos) => {
    const symbol = primaryOf(pos);
    return {
      id: `pos-${pos.id}`,
      group: "Your positions",
      label: holdingName(pos.legs, pos.quote),
      hint: usd(pos.currentValueUsd, true),
      keywords: pos.quote,
      run: () => (symbol ? ctx.openAsset(symbol) : ctx.go("portfolio")),
    };
  });
  const agents: PaletteItem[] =
    ctx.agents.state === "ready"
      ? ctx.agents.list.map((a) => ({ id: `agent-${a.id}`, group: "Agents", label: a.name, hint: AGENT_STATUS[a.status], keywords: `${a.focus} ${a.symbols.join(" ")}`, run: () => ctx.go("agents") }))
      : [];
  return [...pages, ...actions, ...markets, ...positions, ...agents];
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

/** "⌘K" on a Mac, "Ctrl K" elsewhere. */
const shortcutLabel = () => (typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent) ? "⌘K" : "Ctrl K");

function Sidebar(props: {
  view: View;
  data: DashboardSummaryResponse | null;
  group: boolean;
  agents: Agents;
  onFund: () => void;
  onWallet: () => void;
  onSearch: () => void;
  go: (view: View) => void;
}) {
  const { data } = props;
  const focalMark = useFocalMark();
  const still = useReducedMotion();
  // A count shows only when there's something to count: never a page that reads 0.
  const some = (n: number) => (n > 0 ? n : null);
  const liveAgents = props.agents.state === "ready" ? props.agents.list.filter((a) => a.status === "live").length : 0;
  const items: { key: View; count: number | null }[] = [
    { key: "home", count: null },
    { key: "explore", count: null },
    { key: "portfolio", count: some(data ? unifyPositions(data.positions).length : 0) },
    { key: "agents", count: some(liveAgents) },
    { key: "activity", count: null },
    ...(props.group ? [{ key: "ideas" as const, count: some(data?.openCards.length ?? 0) }] : []),
  ];

  return (
    <header className="ws-side">
      <div className="ws-rail">
      <div className="ws-brand">
        <a className="lockup" href="/" aria-label="focal home">
          <img src={focalMark} alt="" width={24} height={24} />
          <span>focal</span>
        </a>
      </div>
      <button type="button" className="ws-search" aria-haspopup="dialog" aria-keyshortcuts="Meta+K Control+K" onClick={props.onSearch}>
        <svg className="ws-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="6.5" />
          <path d="m16 16 4.5 4.5" />
        </svg>
        <span className="ws-search-text">Search</span>
        <kbd className="ws-kbd" aria-hidden="true">
          {shortcutLabel()}
        </kbd>
      </button>
      <ThemeToggle className="ws-theme-mobile" />
      <nav className="ws-nav" aria-label="Workspace">
        <ul>
          {items.map((item) => (
            <li key={item.key}>
              <a className="ws-link" href={pathOf(item.key)} aria-current={props.view === item.key ? "page" : undefined} onClick={(e) => inPlace(e, () => props.go(item.key))}>
                {props.view === item.key && <motion.span layoutId="ws-pill" className="ws-pill" aria-hidden="true" transition={still ? { duration: 0 } : SPRING_UI} />}
                <NavIcon view={item.key} />
                <span className="ws-label">{NAV_LABEL[item.key]}</span>
                {item.count !== null && <> <span className="ws-count num">{item.count}</span></>}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      {data && <Account member={data.member} onFund={props.onFund} onWallet={props.onWallet} />}
      </div>
    </header>
  );
}

/** The sidebar's foot: primary Add money button, clean member identity, wallet address, and modal trigger. */
function Account({ member, onFund, onWallet }: { member: DashboardSummaryResponse["member"]; onFund: () => void; onWallet: () => void }) {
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
      <button type="button" className="btn-primary ws-deposit" onClick={onFund}>
        <svg className="ws-deposit-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
        Add money
      </button>
      <div className="ws-profile">
        <span className="ws-avatar" aria-hidden="true">
          {(member.displayName.trim().charAt(0) || "f").toUpperCase()}
        </span>
        <div className="ws-profile-meta">
          <div className="ws-member-row">
            <span className="ws-member-name">{member.displayName}</span>
            {!signer.on && (
              <a className="calm-link ws-member-warn" href={signer.href}>
                {signer.label}
              </a>
            )}
            <span className="ws-member-actions">
              <ThemeToggle className="ws-theme-btn" />
              <button type="button" className="ws-wallet-btn" aria-label="Wallet and access" title="Wallet & Access" onClick={onWallet}>
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="11" width="18" height="11" rx="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
              </button>
            </span>
          </div>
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
        </div>
      </div>
      <div className="ws-actions">
        {member.balanceUsd !== null && (
          <span className="ws-cash num" aria-label="wallet cash">
            {usd(member.balanceUsd, true)} USDC
          </span>
        )}
        <a className="calm-link ws-text" href="/setup">
          Text focal
        </a>
      </div>
    </div>
  );
}

/** Compact glass modal for Wallet & Access (replaces the redundant sidebar Money section). */
function WalletAccessModal({
  member,
  onFund,
  onClose,
}: {
  member: DashboardSummaryResponse["member"];
  onFund: () => void;
  onClose: () => void;
}) {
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
      // ignore
    }
  }

  return (
    <div className="db-modal-layer" onClick={onClose}>
      <div className="db-modal-card" role="dialog" aria-modal="true" aria-label="Wallet and access" onClick={(e) => e.stopPropagation()}>
        <header className="db-modal-head">
          <h2>Wallet &amp; Access</h2>
          <button type="button" className="db-modal-x" aria-label="Close" onClick={onClose}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </header>
        <div className="db-modal-body">
          <div className="db-modal-row">
            <span className="db-modal-k">Buying power</span>
            <span className="db-modal-v num">{member.balanceUsd === null ? "—" : `${usd(member.balanceUsd, true)} USDC`}</span>
          </div>
          {address && (
            <div className="db-modal-row">
              <span className="db-modal-k">Solana wallet</span>
              <span className="db-modal-v-act">
                <span className="addr num" title={address}>
                  {shortAddress(address)}
                </span>
                <button type="button" className="calm-btn calm-btn-sm" onClick={() => void copy()}>
                  {copied ? "Copied" : "Copy"}
                </button>
              </span>
            </div>
          )}
          <div className="db-modal-row">
            <span className="db-modal-k">Signing access</span>
            <span className="db-modal-v">{signer.on ? "Confirm-only · Active" : signer.label}</span>
          </div>
        </div>
        <div className="db-modal-foot">
          <button type="button" className="btn-primary db-modal-primary" onClick={onFund}>
            Add money
          </button>
          <a className="calm-btn db-modal-secondary" href={signer.href}>
            Manage access →
          </a>
        </div>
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

/** The plot's size, kept current; null before layout and where there's no layout (jsdom). */
function useBox(ref: { current: HTMLElement | null }) {
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const { width, height } = el.getBoundingClientRect();
      setBox((was) => (width > 0 && height > 0 ? (was && Math.abs(was.width - width) < 1 && Math.abs(was.height - height) < 1 ? was : { width, height }) : null));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return box;
}

/**
 * A light that follows a mouse pointer round the rim of `ref` and of every `.db-glow` inside it: --mx and --my (the
 * pointer, in each one's own pixels) at most once a frame, and data-lit while the pointer is over it. Touch, pen and
 * reduced motion leave it dark.
 */
function useSpecular(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const host = ref.current;
    if (!host || !canMove()) return;
    let frame = 0;
    let x = 0;
    let y = 0;
    const paint = () => {
      frame = 0;
      const lit = [host, ...host.querySelectorAll<HTMLElement>(".db-glow")];
      // Every read, then every write, so a frame lays out at most once.
      const boxes = lit.map((el) => el.getBoundingClientRect());
      lit.forEach((el, i) => {
        el.style.setProperty("--mx", `${(x - boxes[i]!.left).toFixed(1)}px`);
        el.style.setProperty("--my", `${(y - boxes[i]!.top).toFixed(1)}px`);
      });
    };
    const move = (e: globalThis.PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      x = e.clientX;
      y = e.clientY;
      if (!("lit" in host.dataset)) host.dataset.lit = "";
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const leave = () => {
      delete host.dataset.lit;
    };
    host.addEventListener("pointermove", move);
    host.addEventListener("pointerleave", leave);
    return () => {
      cancelAnimationFrame(frame);
      host.removeEventListener("pointermove", move);
      host.removeEventListener("pointerleave", leave);
      delete host.dataset.lit;
    };
  }, [ref]);
}

/**
 * A figure that rolls up into place on arrival, each character rising in turn; plain text where motion isn't wanted
 * (reduced motion, or no browser). Keyed by its text, so a new figure rolls again.
 */
function Roll({ text }: { text: string }) {
  const [moving] = useState(canMove);
  if (!moving) return <>{text}</>;
  return (
    <span className="db-roll">
      {[...text].map((ch, i) => (
        <span key={i} className={/\d/.test(ch) ? "db-roll-ch db-roll-d" : "db-roll-ch"} style={{ "--i": i } as CSSProperties}>
          {ch}
        </span>
      ))}
    </span>
  );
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

  // While scrubbing, a glass date pill rides above the column it reads, its centre kept inside the chart; a guide
  // marks it. Each settlement is a dot on the crest, lit while it's the one read.
  const plot = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLParagraphElement>(null);
  const hero = useRef<HTMLElement>(null);
  const box = useBox(plot);
  // The line draws itself in on arrival, then its latest point breathes as a beacon; both still under reduced motion.
  const [moving] = useState(canMove);
  useSpecular(hero);
  const [place, setPlace] = useState<{ guide: number; pill: number } | null>(null);
  useLayoutEffect(() => {
    const el = plot.current;
    if (!el || at === null) return;
    const measure = () => {
      const width = el.getBoundingClientRect().width;
      if (width <= 0) return;
      const guide = horizonColumn(width, point / last).x;
      const half = (pill.current?.offsetWidth ?? 0) / 2;
      setPlace({ guide, pill: Math.min(Math.max(guide, half), width - half) });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [at, point, last]);

  const marks = box
    ? path.slice(1, -1).map((_, k) => {
        const i = k + 1;
        const col = horizonColumn(box.width, i / last);
        return { i, x: col.x, y: box.height - ridge(path, col.index / Math.max(1, col.cols - 1)) * box.height };
      })
    : [];
  const tip = box ? { x: horizonColumn(box.width, 1).x, y: box.height - ridge(path, 1) * box.height } : null;

  function onMove(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const nx = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    setAt(Math.round(nx * last));
  }
  function onLeave() {
    setAt(null);
    setPlace(null);
  }

  // Invested against idle cash, by what each is worth now: the same shares Portfolio's weights read.
  const weights = weightsOf(data.positions, member.balanceUsd);
  const heldValue = data.positions.reduce((sum, p) => sum + p.currentValueUsd, 0);
  const investedPct = 100 - weights.cash;

  return (
    <section ref={hero} className="db-perf db-surface db-glow" data-tone={net.tone} aria-labelledby="db-perf-title">
      <div className="db-perf-aura" aria-hidden="true" />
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
      <p className="db-big num num-display">
        <Roll key={whole} text={whole} />
        <span className="db-cents">{cents}</span>
      </p>
      <p className="db-delta num">
        <span className={`db-delta-pill tone-${read.tone}`}>{read.text}</span>
        <span className="db-quiet">Net P&amp;L · {at === null ? "All time" : labels[point]}</span>
      </p>
      <div ref={plot} className={`db-plot${at !== null ? " db-plot-on" : ""}`} onPointerMove={onMove} onPointerLeave={onLeave} onPointerCancel={onLeave}>
        {marks.map((m) => (
          <span key={m.i} className={`db-mark${m.i === at ? " db-mark-on" : ""}`} style={{ left: m.x, top: m.y }} aria-hidden="true" />
        ))}
        {tip && moving && <span className={`db-beacon tone-${net.tone}`} style={{ left: tip.x, top: tip.y }} aria-hidden="true" />}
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
          trace
          sweep={moving ? "go" : "still"}
          label={`net p&l over time, ${data.settled.length} settled: now ${net.text}`}
        />
      </div>
      {data.positions.length > 0 && weights.cash > 0 && (
        <div className="db-split">
          <div className="db-split-bar" aria-hidden="true">
            <span className="db-split-inv" style={{ width: `${Math.max(investedPct, 1)}%` }} />
            <span className="db-split-cash" />
          </div>
          <p className="db-split-key">
            <span className="db-split-k db-split-k-inv">{`Invested ${investedPct === 0 && heldValue > 0 ? "<1" : investedPct}%`}</span>
            <span className="db-split-k db-split-k-cash">{`Cash ${weights.cash}%`}</span>
          </p>
        </div>
      )}
      <Kpis data={data} />
    </section>
  );
}

/** Four figures under the chart, as tiles: cash, what's invested, how it's doing, and what's been banked. */
function Kpis({ data }: { data: DashboardSummaryResponse }) {
  const { metrics, member } = data;
  const open = signedUsd(metrics.unrealizedPnlUsd);
  const realized = signedUsd(metrics.realizedPnlUsd);
  const basis = metrics.totalDeployedUsd;
  return (
    <dl className="db-kpis" aria-label="account figures">
      <div className="db-kpi db-glow">
        <dt>Buying power</dt>
        <dd className="num">{member.balanceUsd === null ? "—" : usd(member.balanceUsd, true)}</dd>
        <dd className="db-kpi-sub">USDC</dd>
      </div>
      <div className="db-kpi db-glow">
        <dt>Invested</dt>
        <dd className="num">{usd(basis, true)}</dd>
        <dd className="db-kpi-sub num">{metrics.openCount} open</dd>
      </div>
      <div className="db-kpi db-glow" data-tone={open.tone}>
        <dt>Unrealized P&amp;L</dt>
        <dd className={`num tone-${open.tone}`}>{open.text}</dd>
        <dd className={`db-kpi-sub num tone-${open.tone}`}>{basis > 0 ? signedPct((metrics.unrealizedPnlUsd / basis) * 100) : "Nothing in play"}</dd>
      </div>
      <div className="db-kpi db-glow" data-tone={realized.tone}>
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

/** A link to an asset's page: a real address, so it opens in a new tab too; a plain click opens it in place. */
function AssetLink(props: { symbol: string; openAsset: Open; className?: string; children: ReactNode }) {
  return (
    <a className={props.className} href={assetPath(props.symbol)} onClick={(e) => inPlace(e, () => props.openAsset(props.symbol))}>
      {props.children}
    </a>
  );
}

/** The trailing chevron on a row that opens a page. */
const RowGo = () => (
  <span className="db-row-go" aria-hidden="true">
    →
  </span>
);

/** Home: the portfolio at a glance, what to watch, who's watching, and a way to build from a belief. */
function HomeView(props: {
  data: DashboardSummaryResponse;
  markets: Markets;
  sparklines: SparkMap;
  retryMarkets: () => void;
  agents: Agents;
  token: Token;
  onList: (list: DashboardAgent[]) => void;
  go: (view: View) => void;
  openAsset: Open;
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
        {data.positions.length === 0 ? <GetStarted data={data} onFund={props.onFund} onBuild={props.onBuild} /> : <Snapshot data={data} sparklines={props.sparklines} openAsset={props.openAsset} />}
      </section>
      <div className="db-strips">
        <section className="db-section" aria-labelledby={`${base}-watch`}>
          <SectionHead id={`${base}-watch`} title="Markets to watch" action={<GoLink onClick={() => props.go("explore")}>Explore all</GoLink>} />
          <Watchlist markets={props.markets} sparklines={props.sparklines} retry={props.retryMarkets} openAsset={props.openAsset} />
        </section>
        <section className="db-section" aria-labelledby={`${base}-agents`}>
          <SectionHead
            id={`${base}-agents`}
            title="Active agents"
            action={props.agents.state === "ready" && props.agents.list.length > 0 && <GoLink onClick={() => props.go("agents")}>Manage agents</GoLink>}
          />
          <AgentStrip agents={props.agents} token={props.token} onList={props.onList} onAgents={() => props.go("agents")} />
        </section>
      </div>
      <section className="db-banner db-composer" aria-labelledby={`${base}-build`}>
        <span className="db-composer-mark" aria-hidden="true">
          <IrisMini />
        </span>
        <p className="db-banner-copy">
          <span id={`${base}-build`} className="db-banner-title">
            Have a market thesis?
          </span>{" "}
          <span className="db-quiet">Build a portfolio from any belief.</span>
        </p>
        <button type="button" className="btn-primary db-composer-btn" onClick={props.onBuild}>
          Build portfolio
        </button>
      </section>
    </>
  );
}

/** How many holdings Home shows before View all. */
const SNAPSHOT = 4;

/** Unified holdings on Home: grouped cleanly by holding without chat-source or venue splits. */
function Snapshot({ data, sparklines, openAsset }: { data: DashboardSummaryResponse; sparklines: SparkMap; openAsset: Open }) {
  const unified = unifyPositions(data.positions);
  const top = [...unified].sort((a, b) => b.currentValueUsd - a.currentValueUsd).slice(0, SNAPSHOT);
  const cash = data.member.balanceUsd;
  return (
    <ul className="db-rows" aria-label="top holdings">
      {top.map((pos) => {
        const pnl = signedUsd(pos.pnlUsd);
        const symbol = primaryOf(pos);
        const isEvent = pos.legs.length > 0 && pos.legs.every((l) => l.kind === "event");
        const spark = symbol && !isEvent ? sparklines[symbol.toUpperCase()] : undefined;
        // An event holding has no price line to draw: its column shows the side's live odds instead.
        const odds = isEvent ? oddsOf(pos.legs[0]!) : null;
        const cells = (
          <>
            <span className="db-asset-cell">
              <AssetLogo symbol={symbol ?? "F"} kind={isEvent ? "event" : "price"} size={34} />
              <span className="db-snap-main">
                <span className="db-asset">{holdingName(pos.legs, pos.quote)}</span>
                <span className="db-meta">{pos.legs.length > 1 ? `${pos.legs.length} legs` : isEvent ? "Event" : "Position"}</span>
                <LegStrip legs={pos.legs} />
              </span>
            </span>
            <span className="db-snap-spark">
              {spark ? (
                <Sparkline prices={spark.prices} positive={pos.pnlUsd >= 0} width={68} height={22} />
              ) : odds ? (
                <span className="db-snap-odds">
                  <span className="db-snap-odds-read num">
                    {odds.cents}¢ <span className="db-snap-odds-side">{odds.side}</span>
                  </span>
                  <span className="db-event-bar" aria-hidden="true">
                    <span style={{ width: `${odds.cents}%` }} />
                  </span>
                </span>
              ) : null}
            </span>
            <span className="db-figure db-end num">{usd(pos.currentValueUsd, true)}</span>
            <span className="db-end">
              <span className={`db-pill num tone-${pnl.tone}`}>{pnl.text}</span>
            </span>
            {symbol ? <RowGo /> : <span />}
          </>
        );
        return (
          <li key={pos.id}>
            {symbol ? (
              <AssetLink className="db-snap-grid db-row-link" symbol={symbol} openAsset={openAsset}>
                {cells}
              </AssetLink>
            ) : (
              <div className="db-snap-grid">{cells}</div>
            )}
          </li>
        );
      })}
      <li>
        <div className="db-snap-grid">
          <span className="db-asset-cell">
            <AssetLogo symbol="USDC" kind="cash" size={34} />
            <span className="db-snap-main">
              <span className="db-asset">Cash</span>
              <span className="db-meta">USDC</span>
            </span>
          </span>
          <span className="db-snap-spark" />
          <span className="db-figure db-end num">{cash === null ? "—" : usd(cash, true)}</span>
          <span />
          <span />
        </div>
      </li>
    </ul>
  );
}

/** An event leg's live odds from its mark ("68¢"), with the side it holds; null until the leg has a mark. */
function oddsOf(leg: Pick<DashboardLeg, "side" | "markLabel">): { cents: number; side: "Yes" | "No" } | null {
  const hit = /^(\d{1,2}(?:\.\d+)?)¢$/.exec(leg.markLabel.trim());
  return hit ? { cents: Number(hit[1]), side: leg.side === "no" ? "No" : "Yes" } : null;
}

/** A holding's legs as one thin bar, each leg's width its spend, toned by what it is. Decoration: the name says it. */
function LegStrip({ legs }: { legs: readonly DashboardLeg[] }) {
  if (legs.length < 2) return null;
  return (
    <span className="db-legstrip" aria-hidden="true">
      {legs.map((leg) => (
        <span key={`${leg.kind}-${leg.symbol}-${leg.side}`} className={`db-legstrip-${leg.kind}`} style={{ flexGrow: Math.max(leg.spendUsd, 0.01) }} />
      ))}
    </span>
  );
}

/** The focal iris, small: a golden-angle spiral of dots round a pupil, few and large enough to read at 36px. `live`
 * breathes it. */
const IRIS_SMALL = irisDots(30);
function IrisMini({ live = false }: { live?: boolean }) {
  return (
    <svg className={`db-iris${live ? " db-iris-live" : ""}`} viewBox="0 0 100 100" aria-hidden="true">
      <g className="db-iris-ring">
        {IRIS_SMALL.map((d, i) => (
          <circle key={i} cx={d.x} cy={d.y} r={Math.max(2.6, d.r * 1.9)} fillOpacity={0.45 + 0.55 * (1 - d.depth)} />
        ))}
      </g>
      <circle className="db-iris-pupil" cx="50" cy="50" r="11" />
    </svg>
  );
}

/** How many live markets Home shows. */
const WATCH = 5;

/** The feed's lead names on Home: each opens its asset's page. */
function Watchlist(props: { markets: Markets; sparklines: SparkMap; retry: () => void; openAsset: Open }) {
  if (props.markets.state !== "ready") return <MarketsState markets={props.markets} retry={props.retry} />;
  const lead = featured(props.markets.assets).slice(0, WATCH);
  if (lead.length === 0) return <p className="db-empty">No markets are open right now.</p>;
  return (
    <ul className="db-rows" aria-label="markets to watch">
      {lead.map((asset) => {
        const spark = asset.kind === "price" ? props.sparklines[asset.symbol.toUpperCase()] : undefined;
        const pct = spark?.changePct ?? null;
        return (
          <li key={asset.key}>
            <AssetLink className="db-watch db-row-link" symbol={asset.symbol} openAsset={props.openAsset}>
              <span className="db-asset-cell">
                <AssetLogo symbol={asset.symbol} logoUri={asset.kind === "price" ? asset.logoUri : undefined} kind={asset.kind} size={32} />
                <span className="db-snap-main">
                  <span className="db-asset">{titleOf(asset)}</span>
                  <span className="db-meta">{subOf(asset)}</span>
                </span>
              </span>
              <span className="db-watch-spark">{spark ? <Sparkline prices={spark.prices} positive={(pct ?? 0) >= 0} width={56} height={22} /> : null}</span>
              <span className="db-watch-price db-end">
                <span className="db-figure num">{quoteOf(asset)}</span>
                {pct !== null && <span className={`db-watch-pct num tone-${pct >= 0 ? "gain" : "loss"}`}>{signedPct(pct)}</span>}
              </span>
              <RowGo />
            </AssetLink>
          </li>
        );
      })}
    </ul>
  );
}

/** Loading, or offline with a retry; every page that reads the feed says it the same way. */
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

/** Up to three agents, live first, each with its readout, its last word and its controls; or a way to make one. */
function AgentStrip({ agents, token, onList, onAgents }: { agents: Agents; token: Token; onList: (list: DashboardAgent[]) => void; onAgents: () => void }) {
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
    <>
      <ul className="db-rows db-agent-rail" aria-label="active agents">
        {shown.map((agent) => (
          <AgentLine key={agent.id} agent={agent} controls={{ token, onList }} />
        ))}
      </ul>
      <p className="db-meta db-rail-foot">Text focal to add an agent.</p>
    </>
  );
}

/** What an agent last did, from what it reported: its last text, else when it last looked. */
function agentTrace(agent: Pick<DashboardAgent, "lastAlertAt" | "lastAlertText" | "lastCheckedAt">): string | null {
  if (agent.lastAlertText) return `Last text${agent.lastAlertAt ? ` · ${since(agent.lastAlertAt)}` : ""} · “${agent.lastAlertText}”`;
  if (agent.lastCheckedAt) return `Checked ${since(agent.lastCheckedAt)}`;
  return null;
}

/** One agent in a short list: its iris (breathing while live), name, status, live readout and last word. */
function AgentLine({ agent, controls }: { agent: DashboardAgent; controls?: { token: Token; onList: (list: DashboardAgent[]) => void } }) {
  const readout = agentReadout(agent);
  const trace = agentTrace(agent);
  return (
    <li className="db-strip-agent" data-status={agent.status}>
      <span className="db-agent-avatar">
        <IrisMini live={agent.status === "live"} />
      </span>
      <span className="db-agent-text">
        <span className="db-agent-head">
          <span className="db-asset">{agent.name}</span>
          <span className={`db-tag db-agent-${agent.status}`}>{AGENT_STATUS[agent.status]}</span>
        </span>
        {readout && <span className="db-agent-read num">{readout}</span>}
        {trace && <span className="db-agent-trace">{trace}</span>}
      </span>
      {controls && <AgentControls agent={agent} token={controls.token} onList={controls.onList} compact />}
    </li>
  );
}

/** Pause a live agent, Resume a paused one, Re-arm one that fired (which sets it live again); or Remove it. */
function useAgentControl(agent: DashboardAgent, token: Token, onList: (list: DashboardAgent[]) => void) {
  const [busy, setBusy] = useState<"status" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = agent.status === "live" ? "Pause" : agent.status === "paused" ? "Resume" : "Re-arm";
  async function run(kind: "status" | "remove", call: (bearer: string) => Promise<DashboardAgentsResponse>) {
    setBusy(kind);
    setError(null);
    try {
      onList((await call(await token())).agents);
    } catch (e) {
      setError(problem(e, "Didn’t go through. Try again."));
    } finally {
      setBusy(null);
    }
  }
  return {
    busy,
    error,
    toggle,
    flip: () => run("status", (bearer) => setDashboardAgentStatus(agent.id, agent.status === "live" ? "paused" : "live", bearer)),
    remove: () => run("remove", (bearer) => deleteDashboardAgent(agent.id, bearer)),
  };
}

function AgentControls({ agent, token, onList, compact = false }: { agent: DashboardAgent; token: Token; onList: (list: DashboardAgent[]) => void; compact?: boolean }) {
  const control = useAgentControl(agent, token, onList);
  return (
    <span className={`db-agent-act${compact ? " db-agent-act-compact" : ""}`}>
      <button
        type="button"
        className="calm-btn calm-btn-sm"
        aria-label={`${control.toggle} ${agent.name}`}
        disabled={control.busy !== null}
        aria-busy={control.busy === "status"}
        onClick={() => void control.flip()}
      >
        {control.toggle}
      </button>
      <button
        type="button"
        className="calm-btn calm-btn-sm"
        aria-label={`Remove ${agent.name}`}
        disabled={control.busy !== null}
        aria-busy={control.busy === "remove"}
        onClick={() => void control.remove()}
      >
        Remove
      </button>
      {control.error && (
        <span className="db-error" role="alert">
          {control.error}
        </span>
      )}
    </span>
  );
}

/** Explore's asset classes, prioritizing RWAs, perps & prediction markets alongside spot crypto. */
const SHELVES: readonly { key: Shelf; label: string }[] = [
  { key: "stocks", label: "Stocks" },
  { key: "macro", label: "Commodities & FX" },
  { key: "events", label: "Events" },
  { key: "crypto", label: "Crypto" },
];
/** A market's class, said once in its row or on its page. */
const SHELF_NAME: Record<Shelf, string> = { stocks: "Stock", crypto: "Crypto", macro: "Commodities & FX", events: "Event" };

/** How many markets Explore's table and its event cards show before Show all. */
const TABLE_ROWS = 12;
const EVENT_CARDS = 6;

/** The four price markets that moved most on their latest move, else the lead names while the moves load. */
function topMovers(assets: readonly Asset[], sparklines: SparkMap): PriceAsset[] {
  const prices = assets.filter((a): a is PriceAsset => a.kind === "price");
  const moved = prices
    .map((a) => ({ a, pct: sparklines[a.symbol.toUpperCase()]?.changePct ?? null }))
    .filter((m): m is { a: PriceAsset; pct: number } => m.pct !== null)
    .sort((x, y) => Math.abs(y.pct) - Math.abs(x.pct))
    .map((m) => m.a);
  return [...moved, ...prices.filter((a) => !moved.includes(a))].slice(0, 4);
}

/** A class as it reads mid-sentence, in Explore's order. */
const CAP_NAME: Record<Exclude<Shelf, "events">, string> = { stocks: "stocks", crypto: "crypto", macro: "commodities & FX" };

/** The most leverage each class of market offers, said once for the page: "up to 10x on stocks · 20x on crypto". */
function leverageCaps(assets: readonly Asset[]): string | null {
  const caps = new Map<Exclude<Shelf, "events">, number>();
  for (const a of assets) if (a.kind === "price" && a.perp && a.shelf) caps.set(a.shelf, Math.max(caps.get(a.shelf) ?? 1, a.perp.maxLeverage));
  const said = (Object.keys(CAP_NAME) as Exclude<Shelf, "events">[]).filter((k) => caps.has(k)).map((k) => `${caps.get(k)}x on ${CAP_NAME[k]}`);
  return said.length ? `Isolated leverage up to ${said.join(" · ")}. Max loss is what you put in.` : null;
}

/**
 * Explore: the biggest movers, the market's breadth, every price market in one table by class, each live event once
 * as a card with its odds, and the belief builder. Events never sit in the table: they're cards, so each shows once.
 */
function ExploreView(props: { markets: Markets; sparklines: SparkMap; retry: () => void; openAsset: Open; seed: { text: string; n: number } | null }) {
  const base = useId();
  const [query, setQuery] = useState("");
  const [shelf, setShelf] = useState<Shelf | "all">("all");
  const [allRows, setAllRows] = useState(false);
  const [allEvents, setAllEvents] = useState(false);
  const [heat, setHeat] = useState<{ a: PriceAsset; pct: number } | null>(null);
  const assets = props.markets.state === "ready" ? props.markets.assets : [];
  const stocked = SHELVES.filter((s) => s.key === shelf || assets.some((a) => shelfOf(a) === s.key));
  const q = query.trim().toLowerCase();
  const lead = featured(assets);
  const hit = (a: Asset) => !q || matches(a, q);
  const prices = shelf === "events" ? [] : lead.filter((a): a is PriceAsset => a.kind === "price" && (shelf === "all" || shelfOf(a) === shelf) && hit(a));
  const events = shelf === "all" || shelf === "events" ? lead.filter((a): a is EventAsset => a.kind === "event" && hit(a)) : [];
  const rows = allRows || q ? prices : prices.slice(0, TABLE_ROWS);
  const cards = allEvents || q ? events : events.slice(0, EVENT_CARDS);
  const browsing = !q && shelf === "all";
  const movers = browsing ? topMovers(lead, props.sparklines) : [];
  const moves = lead.flatMap((a) => (a.kind === "price" && props.sparklines[a.symbol.toUpperCase()]?.changePct != null ? [{ a, pct: props.sparklines[a.symbol.toUpperCase()]!.changePct! }] : []));
  const up = moves.filter((m) => m.pct > 0).length;
  const down = moves.filter((m) => m.pct < 0).length;
  const caps = leverageCaps(assets);

  return (
    <>
      <PageHead title="Explore" sub="RWAs, perps, prediction markets, and spot crypto.">
        <div className="db-tools">
          <label className="db-search db-tools-search">
            <span className="calm-sr">search markets</span>
            <svg className="db-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" />
              <path d="m16 16 4.5 4.5" />
            </svg>
            <input type="search" value={query} placeholder="Search NVDA, XAU, SPY, SOL, or events…" autoComplete="off" onChange={(e) => setQuery(e.target.value)} />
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
      {movers.length > 0 && (
        <section className="db-section db-movers-wrap" aria-labelledby={`${base}-movers`}>
          <SectionHead
            id={`${base}-movers`}
            title="Top movers"
            action={
              moves.length > 0 && (
                <span className="db-breadth" onMouseLeave={() => setHeat(null)}>
                  {/* A pointer shortcut: each market is also a row below, so the tiles stay out of the tab order. */}
                  <span className="db-heat" aria-hidden="true">
                    {[...moves]
                      .sort((x, y) => y.pct - x.pct)
                      .map((m, k) => (
                        <a
                          key={m.a.key}
                          className={m.pct >= 0 ? "db-heat-up" : "db-heat-down"}
                          href={assetPath(m.a.symbol)}
                          tabIndex={-1}
                          style={{ "--heat": 0.35 + Math.min(0.65, Math.abs(m.pct) / 6), "--i": k } as CSSProperties}
                          onMouseEnter={() => setHeat(m)}
                          onClick={(e) => inPlace(e, () => props.openAsset(m.a.symbol))}
                        />
                      ))}
                  </span>
                  <span className={`db-meta num db-heat-read${heat ? ` tone-${heat.pct >= 0 ? "gain" : "loss"}` : ""}`}>
                    {heat ? `${heat.a.symbol} ${signedPct(heat.pct)}` : `${up} up · ${down} down`}
                  </span>
                </span>
              )
            }
          />
          <div className="db-movers" aria-label="featured movers">
            {movers.map((asset) => {
              const spark = props.sparklines[asset.symbol.toUpperCase()];
              const pct = spark?.changePct ?? null;
              return (
                <AssetLink key={asset.key} className="db-surface db-mover" symbol={asset.symbol} openAsset={props.openAsset}>
                  <span className="db-mover-top">
                    <span className="db-asset-cell">
                      <AssetLogo symbol={asset.symbol} logoUri={asset.logoUri} size={30} />
                      <span className="db-snap-main">
                        <span className="db-asset">{asset.symbol}</span>
                        <span className="db-meta">{asset.name}</span>
                      </span>
                    </span>
                    {pct !== null && <span className={`num db-pill tone-${pct >= 0 ? "gain" : "loss"}`}>{signedPct(pct)}</span>}
                  </span>
                  <span className="db-mover-foot">
                    <span className="db-mover-price num num-display">{quoteOf(asset)}</span>
                    {spark && <Sparkline prices={spark.prices} positive={(pct ?? 0) >= 0} width={84} height={30} />}
                  </span>
                </AssetLink>
              );
            })}
          </div>
        </section>
      )}
      {props.markets.state !== "ready" ? (
        <MarketsState markets={props.markets} retry={props.retry} />
      ) : prices.length === 0 && events.length === 0 ? (
        <p className="db-empty">{q ? `Nothing live matches “${query.trim()}”.` : "No markets are open right now."}</p>
      ) : (
        <>
          {prices.length > 0 && (
            <div className="db-table">
              <div className="db-thead db-mkt-grid" aria-hidden="true">
                <span>Asset</span>
                <span className="db-mkt-class">Class</span>
                <span className="db-mkt-trend">30D trend</span>
                <span className="db-end">Price</span>
                <span />
              </div>
              <ul className="db-rows" aria-label="markets">
                {rows.map((asset) => {
                  const spark = props.sparklines[asset.symbol.toUpperCase()];
                  const pct = spark?.changePct ?? null;
                  return (
                    <li key={asset.key}>
                      <AssetLink className="db-mkt-grid db-mkt db-row-link" symbol={asset.symbol} openAsset={props.openAsset}>
                        <span className="db-asset-cell">
                          <AssetLogo symbol={asset.symbol} logoUri={asset.logoUri} kind="price" size={34} />
                          <span className="db-snap-main">
                            <span className="db-asset">{asset.symbol}</span>
                            <span className="db-meta">{asset.name}</span>
                          </span>
                        </span>
                        <span className="db-mkt-class db-meta">{shelfName(asset)}</span>
                        <span className="db-mkt-trend">{spark ? <Sparkline prices={spark.prices} positive={(pct ?? 0) >= 0} width={84} height={26} /> : null}</span>
                        <span className="db-mkt-price db-end">
                          <span className="db-figure num">{quoteOf(asset)}</span>
                          {pct !== null && <span className={`db-watch-pct num tone-${pct >= 0 ? "gain" : "loss"}`}>{signedPct(pct)}</span>}
                        </span>
                        <RowGo />
                      </AssetLink>
                    </li>
                  );
                })}
              </ul>
              <div className="db-table-foot">
                {caps && <p className="db-meta">{caps}</p>}
                {!q && prices.length > TABLE_ROWS && (
                  <button type="button" className="db-go" aria-expanded={allRows} onClick={() => setAllRows((v) => !v)}>
                    {allRows ? "Show fewer" : `Show all ${prices.length} markets`}
                  </button>
                )}
              </div>
            </div>
          )}
          {events.length > 0 && (
            <section className="db-section" aria-labelledby={`${base}-events`}>
              <SectionHead id={`${base}-events`} title="Live event markets" action={<span className="db-meta">Each contract settles to $1 or $0</span>} />
              <ul className="db-event-cards" aria-label="event markets">
                {cards.map((ev, i) => (
                  <li key={ev.key} style={{ "--i": i } as CSSProperties}>
                    <AssetLink className="db-event-card" symbol={ev.symbol} openAsset={props.openAsset}>
                      <span className="db-event-top">
                        <span className="db-event-text">
                          <span className="db-asset">{ev.name}</span>
                          <span className="db-meta">{ev.closesAt !== null ? `Closes ${day(ev.closesAt)}` : "Event odds"}</span>
                        </span>
                        <span className="db-event-grid" aria-hidden="true">
                          <OddsGrid filled={ev.yesCents} label={`${ev.yesCents} in 100`} />
                        </span>
                      </span>
                      <span className="db-event-bar" aria-hidden="true">
                        <span style={{ width: `${Math.max(0, Math.min(100, ev.yesCents))}%` }} />
                      </span>
                      <span className="db-event-quotes num">
                        <span className="db-event-yes">Yes {ev.yesCents}¢</span>
                        <span className="db-event-no">No {ev.noCents}¢</span>
                      </span>
                    </AssetLink>
                  </li>
                ))}
              </ul>
              {!q && events.length > EVENT_CARDS && (
                <button type="button" className="db-go db-more" aria-expanded={allEvents} onClick={() => setAllEvents((v) => !v)}>
                  {allEvents ? "Show fewer" : `Show all ${events.length} events`}
                </button>
              )}
            </section>
          )}
        </>
      )}
      <section id={BUILD_ID} className="db-section db-build" aria-labelledby={`${base}-build`}>
        <SectionHead id={`${base}-build`} title="Build a portfolio from a belief" />
        <p className="db-meta db-section-note">Say what you think will happen and focal picks the holdings. Nothing moves until you confirm.</p>
        <PortfolioStudio key={props.seed?.n ?? 0} seed={props.seed?.text} />
      </section>
    </>
  );
}

/** Allocation tones: sage, green, sky, sand, stone. Never coral, which means a loss. */
const ALLOC_PALETTE_LIGHT = ["#486635", "#99b383", "#32302f", "#ff8a71", "#94908d"] as const;
const ALLOC_PALETTE_DARK = ["#99b383", "#fcfcfc", "#ff8a71", "#c6c2be", "#686664"] as const;

/** Portfolio: boxed Allocation summary by asset, then the flush holdings table, cash last, then external wallet. */
function PortfolioView(props: {
  data: DashboardSummaryResponse;
  sparklines: SparkMap;
  wallet: WalletState;
  token: Token;
  landed: Landed;
  openAsset: Open;
  onFund: () => void;
  onBuild: () => void;
}) {
  const theme = useTheme();
  const palette = theme === "dark" ? ALLOC_PALETTE_DARK : ALLOC_PALETTE_LIGHT;
  const { metrics, member, positions } = props.data;
  const weights = weightsOf(positions, member.balanceUsd);
  const unreal = signedUsd(metrics.unrealizedPnlUsd);
  const [whole, cents] = equityParts(metrics.totalEquityUsd);
  const segments = [
    ...positions.map((pos, i) => ({
      key: pos.id,
      label: primaryOf(pos) ?? holdingName(pos.legs, pos.quote),
      pct: weights.positions[i] ?? 0,
      color: palette[i % palette.length]!,
    })),
    ...(weights.cash > 0 ? [{ key: "cash", label: "Cash", pct: weights.cash, color: theme === "dark" ? "#262626" : "#e4e2e1" }] : []),
  ].filter((s) => s.pct > 0);

  return (
    <>
      <PageHead
        title="Portfolio"
        sub={
          <span className="num">
            {usd(metrics.totalEquityUsd, true)} total · {member.balanceUsd === null ? "—" : usd(member.balanceUsd, true)} cash available
          </span>
        }
      />
      {segments.length > 0 && (
        <section className="db-surface db-alloc" aria-label="portfolio allocation">
          <div className="db-alloc-top">
            <div className="db-alloc-val">
              <span className="db-alloc-big num">
                {whole}
                <span className="db-cents">{cents}</span>
              </span>
              <span className={`num tone-${unreal.tone}`}>{unreal.text} unrealized</span>
            </div>
            <span className="db-meta num">{member.balanceUsd === null ? "—" : `${usd(member.balanceUsd, true)} cash (${weights.cash}%)`}</span>
          </div>
          <div className="db-alloc-bar" aria-hidden="true">
            {segments.map((seg) => (
              <span key={seg.key} style={{ width: `${seg.pct}%`, background: seg.color }} />
            ))}
          </div>
          <div className="db-alloc-legend">
            {segments.map((seg) => (
              <span key={seg.key} className="db-alloc-item">
                <span className="db-alloc-swatch" style={{ background: seg.color }} aria-hidden="true" />
                {seg.label} {seg.pct}%
              </span>
            ))}
          </div>
        </section>
      )}
      <Positions data={props.data} sparklines={props.sparklines} token={props.token} landed={props.landed} openAsset={props.openAsset} onFund={props.onFund} onBuild={props.onBuild} />
      <ExternalWallet wallet={props.wallet} />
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
            Make focal your analyst or set live price and odds triggers. Texts you in iMessage and Telegram — nothing trades until you confirm.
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

/**
 * Consolidates positions holding the exact same unified holding name across venues or chat sources into one row,
 * while preserving the underlying positions for Details, Receipts, and Close.
 */
interface UnifiedHolding extends DashboardPosition {
  members: DashboardPosition[];
}

function unifyPositions(positions: readonly DashboardPosition[]): UnifiedHolding[] {
  const byKey = new Map<string, UnifiedHolding>();
  for (const pos of positions) {
    const key = holdingName(pos.legs, pos.quote).toUpperCase();
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...pos, legs: [...pos.legs], members: [pos] });
      continue;
    }
    const amountUsd = existing.amountUsd + pos.amountUsd;
    const currentValueUsd = existing.currentValueUsd + pos.currentValueUsd;
    const pnlUsd = existing.pnlUsd + pos.pnlUsd;
    const pnlPct = amountUsd > 0 ? (pnlUsd / amountUsd) * 100 : 0;
    existing.amountUsd = amountUsd;
    existing.currentValueUsd = currentValueUsd;
    existing.pnlUsd = pnlUsd;
    existing.pnlPct = pnlPct;
    existing.pnlDirection = pnlUsd > 0 ? "up" : pnlUsd < 0 ? "down" : "flat";
    existing.members.push(pos);
  }
  return [...byKey.values()];
}

function Positions(props: { data: DashboardSummaryResponse; sparklines: SparkMap; token: Token; landed: Landed; openAsset: Open; onFund: () => void; onBuild: () => void }) {
  const { data } = props;
  const shown = unifyPositions(data.positions);
  const cash = data.member.balanceUsd;
  const weights = weightsOf(shown, cash);

  if (data.positions.length === 0) return <GetStarted data={data} onFund={props.onFund} onBuild={props.onBuild} />;
  return (
    <>
      <div className="db-thead db-pos-grid" aria-hidden="true">
        <span>Holding</span>
        <span className="db-end">Weight</span>
        <span className="db-end">Value</span>
        <span className="db-end">Return</span>
        <span />
      </div>
      <ul className="db-rows">
        {shown.map((pos, idx) => (
          <PositionRow
            key={pos.id}
            pos={pos}
            sparklines={props.sparklines}
            weight={weights.positions[idx] ?? 0}
            rivalry={rivalryCue(pos, data.rivalries, data.member.displayName)}
            token={props.token}
            landed={props.landed}
            openAsset={props.openAsset}
          />
        ))}
        <li className="db-pos-grid db-cash" aria-label="cash">
          <span className="db-asset-cell">
            <AssetLogo symbol="USDC" kind="cash" size={34} />
            <span className="db-pos-main">
              <span className="db-asset">Cash</span>
              <span className="db-meta">USDC · ready to trade</span>
            </span>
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
    { title: "Build your first portfolio", detail: "Say a belief on Explore and see what it would hold.", done: false },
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
      <RowGo />
    </>
  );
  return (
    <ol className="db-steps" aria-label="get started">
      <li>
        <button type="button" className="db-step db-row-link" onClick={onFund}>
          {body(steps[0]!, 1)}
        </button>
      </li>
      <li>
        <a className="db-step db-row-link" href="/setup">
          {body(steps[1]!, 2)}
        </a>
      </li>
      <li>
        <a className="db-step db-row-link" href={`${pathOf("explore")}#${BUILD_ID}`} onClick={(e) => inPlace(e, onBuild)}>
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
  if (leg.kind === "event") return `${claimOf(leg, tickers)} · ${leg.side === "no" ? "No" : "Yes"}`;
  const symbol = leg.symbol.toUpperCase();
  if (leg.kind === "spot") return symbol;
  if (leg.side === "short") return `${symbol} · Short${lev > 1 ? ` ${lev}x` : ""}`;
  return lev > 1 ? `${symbol} · Long ${lev}x` : symbol;
}

/** An event leg's claim, capitalised, with the position's tickers in capitals: "NVDA hits $200 by dec 31". */
function claimOf(leg: Pick<DashboardLeg, "symbol" | "label">, tickers: readonly string[] = []): string {
  const said = leg.label.replace(/^(yes|no)\s+on\s+/i, "").trim() || leg.symbol.split(/[-_:]/)[0]!;
  const upper = new Set(tickers.map((t) => t.toUpperCase()));
  const claim = said.replace(/[A-Za-z]+/g, (w) => (upper.has(w.toUpperCase()) ? w.toUpperCase() : w));
  return `${claim.charAt(0).toUpperCase()}${claim.slice(1)}`;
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

/** The asset a holding opens: its first priced leg, else its first leg; null when it holds nothing yet. */
export function primaryOf(pos: Pick<DashboardPosition, "legs">): string | null {
  return (pos.legs.find((l) => l.kind !== "event") ?? pos.legs[0])?.symbol ?? null;
}

/** Closing a position: ask, read the dollar figure back, then close; a refusal is said where it was asked. */
function useClosing(pos: DashboardPosition, token: Token, landed: Landed) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function close() {
    setBusy(true);
    setError(null);
    try {
      const done = await foldDashboardPosition(pos.id, await token());
      landed(done.summary, done.message);
    } catch (e) {
      setError(problem(e, "Didn’t go through. Nothing moved."));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }
  return {
    confirming,
    busy,
    error,
    ask: () => {
      setError(null);
      setConfirming(true);
    },
    cancel: () => setConfirming(false),
    close,
  };
}
type Closing = ReturnType<typeof useClosing>;

/** "Close for ~$24.20?", then Confirm or Cancel; and the refusal, if there was one. */
function CloseConfirm({ pos, closing }: { pos: DashboardPosition; closing: Closing }) {
  return (
    <>
      {closing.confirming && (
        <div className="db-confirm">
          <span className="num">Close for ~{usd(pos.currentValueUsd, true)}?</span>
          <span className="db-confirm-actions">
            <button type="button" className="calm-btn calm-btn-sm db-danger" disabled={closing.busy} aria-busy={closing.busy} onClick={() => void closing.close()}>
              {closing.busy ? "Closing…" : "Confirm"}
            </button>
            <button type="button" className="calm-btn calm-btn-sm" disabled={closing.busy} onClick={closing.cancel}>
              Cancel
            </button>
          </span>
        </div>
      )}
      {closing.error && (
        <p className="db-error" role="alert">
          {closing.error}
        </p>
      )}
    </>
  );
}

/** Receipt and Solscan, when the position has them. */
function ProofLinks({ pos }: { pos: DashboardPosition }) {
  if (!pos.receiptId && !pos.explorerUrl) return null;
  return (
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
  );
}

function PositionRow(props: { pos: UnifiedHolding; sparklines: SparkMap; weight: number; rivalry: string | null; token: Token; landed: Landed; openAsset: Open }) {
  const { pos } = props;
  const panel = useId();
  const [open, setOpen] = useState(false);
  const closing = useClosing(pos, props.token, props.landed);
  const pnl = signedUsd(pos.pnlUsd);
  const name = holdingName(pos.legs, pos.quote);
  const symbol = primaryOf(pos);
  const isEvent = pos.legs.length > 0 && pos.legs.every((l) => l.kind === "event");
  const spark = symbol && !isEvent ? props.sparklines[symbol.toUpperCase()] : undefined;

  return (
    <li className={`db-pos${open ? " db-pos-open" : ""}`}>
      <div className="db-pos-grid db-pos-row">
        <span className="db-asset-cell">
          <AssetLogo symbol={symbol ?? "F"} kind={isEvent ? "event" : "price"} size={34} />
          <span className="db-pos-main">
            {symbol ? (
              <AssetLink className="db-asset db-pos-link" symbol={symbol} openAsset={props.openAsset}>
                {name}
              </AssetLink>
            ) : (
              <span className="db-asset">{name}</span>
            )}
            <span className="db-meta">
              {pos.members.length > 1 ? `${pos.members.length} entries combined` : `“${pos.quote}”`}
              {props.rivalry && <span className="db-rival-cue"> · {props.rivalry}</span>}
              {spark && (
                <span className="db-inline-spark">
                  <Sparkline prices={spark.prices} positive={pos.pnlUsd >= 0} width={52} height={16} />
                </span>
              )}
            </span>
          </span>
        </span>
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
          <button type="button" className="calm-link db-details" aria-label={`Details for ${name}`} aria-expanded={open} aria-controls={panel} onClick={() => setOpen((o) => !o)}>
            Details
          </button>
          {pos.members.length === 1 && !closing.confirming && (
            <button type="button" className="calm-btn calm-btn-sm" aria-label={`Close ${name}`} onClick={closing.ask}>
              Close
            </button>
          )}
        </span>
      </div>
      {pos.members.length === 1 && <CloseConfirm pos={pos} closing={closing} />}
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
                        <AssetLink className="db-leg-name" symbol={leg.symbol} openAsset={props.openAsset}>
                          {assetName(leg, tickersOf(pos.legs))}
                        </AssetLink>
                        {leg.reason && <span className="db-meta">{leg.reason}</span>}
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
          {pos.members.length > 1 ? (
            <div className="db-detail-entries">
              {pos.members.map((m) => (
                <ProofLinks key={m.id} pos={m} />
              ))}
            </div>
          ) : (
            <ProofLinks pos={pos} />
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

/** A browser wallet, read-only from Solana mainnet: one quiet line under the holdings. */
function ExternalWallet({ wallet }: { wallet: WalletState }) {
  return (
    <section className="db-ext" aria-label="wallets">
      <span className="db-ext-label">External wallet</span>
      {wallet.address ? <Mainnet address={wallet.address} onDisconnect={() => void wallet.disconnect()} /> : <WalletConnect wallet={wallet} label="Connect wallet" />}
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
          {STARTERS.map((s, i) => (
            <li key={s} style={{ "--i": i } as CSSProperties}>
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
          {list.map((agent, i) => (
            <AgentRow key={agent.id} agent={agent} order={i} token={props.token} onList={props.onList} />
          ))}
        </ul>
      )}
    </>
  );
}

function AgentRow(props: { agent: DashboardAgent; order: number; token: Token; onList: (list: DashboardAgent[]) => void }) {
  const { agent } = props;
  const [moving] = useState(canMove);
  const readout = agentReadout(agent);
  const progressPct = (() => {
    const t = agent.trigger;
    if (!t || t.currentValue == null || t.targetValue <= 0) return null;
    const ratio = t.direction === "below" ? t.targetValue / t.currentValue : t.currentValue / t.targetValue;
    return Math.max(8, Math.min(100, Math.round(ratio * 100)));
  })();

  // Every card reads the same way down: iris, name on one line, its badges under it, the mandate, the readout, then a
  // foot pinned to the card's bottom (when it last checked, and its controls), so cards in a row line up. Cards rise in
  // on a spring, a few at a time, and glide to their new places when one is added or removed.
  return (
    <motion.li
      layout={moving ? "position" : false}
      className="db-surface db-agent"
      data-status={agent.status}
      initial={moving ? { y: 12 } : false}
      animate={{ y: 0 }}
      transition={{ ...SPRING_UI, delay: Math.min(props.order, 6) * 0.04, layout: SPRING_UI }}
    >
      <div className="db-agent-top">
        <span className="db-agent-avatar db-agent-avatar-lg">
          <IrisMini live={agent.status === "live"} />
        </span>
        <p className="db-agent-head">
          <span className="db-asset" title={agent.name}>
            {agent.name}
          </span>
          <span className="db-agent-badges">
            <span className={`db-tag db-agent-${agent.status}`}>{AGENT_STATUS[agent.status]}</span>
            <span className="db-tag">{agent.kind === "analyst" ? "Analyst" : "Trigger"}</span>
          </span>
        </p>
      </div>
      <p className="db-agent-focus">{agent.focus}</p>
      {(readout || agent.lastAlertText) && (
        <div className="db-agent-body">
          {readout && <p className="db-agent-read num">{readout}</p>}
          {progressPct !== null && (
            <div className="db-trigger-bar" aria-hidden="true">
              <span style={{ width: `${progressPct}%` }} />
            </div>
          )}
          {agent.lastAlertText && (
            <p className="db-meta">
              Last text{agent.lastAlertAt ? ` · ${since(agent.lastAlertAt)}` : ""} · “{agent.lastAlertText}”
            </p>
          )}
        </div>
      )}
      <div className="db-agent-foot">
        {agent.lastCheckedAt && <p className="db-meta db-agent-cadence">Checked {since(agent.lastCheckedAt)}</p>}
        <AgentControls agent={agent} token={props.token} onList={props.onList} />
      </div>
    </motion.li>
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

/** Activity: realized P&L, then the closed-trade ledger (where venue/source and receipts live). */
function ActivityView({ data, go }: { data: DashboardSummaryResponse; go: (view: View) => void }) {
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
      {settled.length === 0 ? (
        <section className="db-surface db-empty-card" aria-label="No closed trades yet">
          <span className="db-empty-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="22 12 18 12 15 20 9 4 6 12 2 12" />
            </svg>
          </span>
          <h2 className="db-empty-title">No closed trades yet</h2>
          <p className="db-empty-copy">
            Everything you close or that settles lands here—with realized P&amp;L, venue details, and verifiable on-chain receipts.
          </p>
          <div className="db-empty-actions">
            <button type="button" className="btn-primary db-empty-cta" onClick={() => go("explore")}>
              Explore markets
            </button>
            {data.positions.length > 0 && (() => {
              const openCount = unifyPositions(data.positions).length;
              return (
                <button type="button" className="calm-btn" onClick={() => go("portfolio")}>
                  View {openCount} open {openCount === 1 ? "position" : "positions"}
                </button>
              );
            })()}
          </div>
        </section>
      ) : (
        <History items={shown} />
      )}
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
                <span className="db-meta">
                  {item.verdictLine} · {SOURCE_NAME[item.source]}
                </span>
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

// --- Asset pages -----------------------------------------------------------------------------------------------

/** "← Back to Explore": to the page the asset was opened from. */
function BackLink({ from, onBack }: { from: View; onBack: () => void }) {
  return (
    <a className="db-back" href={pathOf(from)} onClick={(e) => inPlace(e, onBack)}>
      <span aria-hidden="true">←</span> Back to {NAV_LABEL[from]}
    </a>
  );
}

/**
 * The asset an address names: the live feed's, else one the member holds (read off its leg's mark), so a held asset
 * still has a page while the feed loads, is offline, or no longer lists it.
 */
function AssetRoute(props: {
  spot: Spot;
  data: DashboardSummaryResponse;
  markets: Markets;
  retry: () => void;
  agents: Agents;
  token: Token;
  landed: Landed;
  traded: (next: DashboardSummaryResponse) => void;
  onAgents: (list: DashboardAgent[]) => void;
  back: () => void;
  openAsset: Open;
}) {
  const { spot, markets } = props;
  const asset = (markets.state === "ready" ? findAsset(markets.assets, spot.symbol) : null) ?? heldAsset(props.data.positions, spot.symbol);
  if (!asset) {
    return (
      <>
        <BackLink from={spot.from} onBack={props.back} />
        {markets.state === "ready" ? (
          <div className="db-agents-off">
            <p className="db-quiet">{spot.symbol} isn’t trading on focal right now.</p>
            <button type="button" className="calm-link" onClick={props.back}>
              Back to {NAV_LABEL[spot.from]}
            </button>
          </div>
        ) : (
          <MarketsState markets={markets} retry={props.retry} />
        )}
      </>
    );
  }
  return <AssetPage {...props} asset={asset} />;
}

/** What the ticket has picked: the side wanted, the leverage, and a preset or a typed amount. */
type OrderPick = { wanted: TradeSide; leverage: number; amount: number; custom: string };

/** A pick read against an asset: the side and leverage it allows, the stake, and what it would send. */
function priceOrder(asset: Asset, pick: OrderPick) {
  const side = sideFor(asset, pick.wanted);
  const levels = leveragesOf(asset);
  const lev = Math.max(...levels.filter((l) => l <= pick.leverage));
  const typed = pick.custom === "" ? pick.amount : Number(pick.custom);
  const stake = Number.isFinite(typed) && typed > 0 ? typed : 0;
  const route = routeOf(asset, side, lev, stake);
  // Spot is held at 1x whatever the pills say; only a perp is levered.
  const exposure = route?.kind === "perp" ? lev : 1;
  return { side, levels, lev, typed, stake, route, exposure };
}
type Priced = ReturnType<typeof priceOrder>;

const sameSymbol = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();
/** How an asset is said in a sentence: its ticker, or an event's claim. */
const refOf = (asset: Asset) => (asset.kind === "event" ? asset.name : asset.symbol);

/** One asset: its price or odds, real historical price chart, the member's position, stats & bio, watchers, and its ticket. */
function AssetPage(props: {
  asset: Asset;
  spot: Spot;
  data: DashboardSummaryResponse;
  agents: Agents;
  token: Token;
  landed: Landed;
  traded: (next: DashboardSummaryResponse) => void;
  onAgents: (list: DashboardAgent[]) => void;
  back: () => void;
  openAsset: Open;
}) {
  const { asset, data } = props;
  const base = useId();
  const [pick, setPick] = useState<OrderPick>({ wanted: asset.kind === "event" ? "yes" : "buy", leverage: 1, amount: 20, custom: "" });
  const [range, setRange] = useState<ChartRange>("1M");
  const [hovered, setHovered] = useState<ChartPoint | null>(null);
  const { chart, loading: chartLoading } = useMarketChart(asset.kind === "price" ? asset.symbol : null, range);
  const order = priceOrder(asset, pick);
  const held = data.positions.filter((p) => p.legs.some((l) => sameSymbol(l.symbol, asset.symbol)));
  // focal's own moments on the chart: when the member opened a position here, and when an agent texted about it.
  const markers: ChartMarker[] = [
    ...held.map((pos) => ({ t: pos.openedAt, kind: "fill" as const, label: `You opened · ${usd(pos.amountUsd)}` })),
    ...(props.agents.state === "ready" ? props.agents.list : [])
      .filter((a) => a.lastAlertAt !== null && watches(a, asset.symbol))
      .map((a) => ({ t: a.lastAlertAt!, kind: "alert" as const, label: `${a.name} texted you` })),
  ];
  // The rail (ticket, position, watchers) rides along while it fits the window; a taller one scrolls with the page,
  // so nothing in it is ever out of reach.
  const rail = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(false);
  useLayoutEffect(() => {
    const el = rail.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const check = () => setFits(el.offsetHeight + 48 <= window.innerHeight);
    const observer = new ResizeObserver(check);
    observer.observe(el);
    window.addEventListener("resize", check);
    check();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", check);
    };
  }, []);
  return (
    <article className="db-asset-page" aria-labelledby={`${base}-title`}>
      <div className="db-asset-head">
        <BackLink from={props.spot.from} onBack={props.back} />
        <AssetHeader
          asset={asset}
          id={`${base}-title`}
          range={range}
          onRange={setRange}
          chart={chart}
          hovered={hovered}
        />
        {asset.kind === "event" ? (
          <OddsView asset={asset} side={order.side} />
        ) : (
          <PriceHistory asset={asset} order={order} range={range} chart={chart} loading={chartLoading} onHover={setHovered} markers={markers} />
        )}
      </div>
      <div ref={rail} className={`db-asset-rail${fits ? " db-rail-stick" : ""}`}>
        <OrderTicket asset={asset} member={data.member} token={props.token} traded={props.traded} pick={pick} setPick={setPick} order={order} />
        {held.length > 0 && (
          <section className="db-section db-rail-card" aria-labelledby={`${base}-held`}>
            <SectionHead id={`${base}-held`} title={`Your position on ${refOf(asset)}`} />
            <ul className="db-held-list" aria-label="your position">
              {held.map((pos) => (
                <HeldRow key={pos.id} pos={pos} symbol={asset.symbol} token={props.token} landed={props.landed} />
              ))}
            </ul>
          </section>
        )}
        <Watchers asset={asset} agents={props.agents} token={props.token} onAgents={props.onAgents} />
      </div>
      <div className="db-asset-rest">
        <Specs asset={asset} order={order} />
        {asset.kind === "price" && asset.description && (
          <section className="db-section" aria-labelledby={`${base}-about`}>
            <SectionHead id={`${base}-about`} title={`About ${asset.name}`} />
            <p className="db-about-copy">{asset.description}</p>
          </section>
        )}
      </div>
    </article>
  );
}

/** The logo, ticker, name, class, timeframe switcher, and live price (or hover-scrubbed historical price). */
function AssetHeader(props: {
  asset: Asset;
  id: string;
  range: ChartRange;
  onRange: (r: ChartRange) => void;
  chart: MarketChartResponse | null;
  hovered: ChartPoint | null;
}) {
  const { asset, id, chart, hovered } = props;
  const shelf = shelfName(asset);
  const still = useReducedMotion();
  const liveMark = asset.kind === "price" ? markOf(asset) : 0;
  const displayPrice = hovered?.price ?? liveMark;
  const changePct = chart?.changePct ?? null;
  return (
    <header className="db-asset-header">
      <div className="db-asset-top">
        <div className="db-asset-title">
          <AssetLogo symbol={asset.symbol} logoUri={asset.kind === "price" ? asset.logoUri : undefined} kind={asset.kind} size={44} />
          <div className="db-asset-id">
            <div className="db-asset-id-line">
              <h1 id={id} className="db-asset-sym">
                {titleOf(asset)}
              </h1>
              {asset.kind === "price" && asset.name !== asset.symbol && <span className="db-asset-name">{asset.name}</span>}
              {shelf && <span className="db-tag">{shelf}</span>}
            </div>
          </div>
        </div>
        {asset.kind === "price" && (
          <div className="db-tf-bar" role="group" aria-label="chart timeframe">
            {CHART_RANGES.map((r) => (
              <button
                key={r}
                type="button"
                className={`db-tf-btn${props.range === r ? " db-tf-on" : ""}`}
                aria-pressed={props.range === r}
                onClick={() => props.onRange(r)}
              >
                {props.range === r && <motion.span layoutId={`${id}-tf`} className="db-tf-thumb" aria-hidden="true" transition={still ? { duration: 0 } : SPRING_UI} />}
                {r}
              </button>
            ))}
          </div>
        )}
      </div>
      {asset.kind === "event" ? (
        <p className="db-asset-price num num-display">
          {asset.yesCents}¢ <span className="db-asset-unit">Yes</span>
        </p>
      ) : (
        <div className={`db-asset-price-row${hovered ? " db-scrubbing" : ""}`}>
          <p className="db-asset-price num num-display">{price(displayPrice)}</p>
          {hovered ? (
            <span className="db-meta num">{new Date(hovered.t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</span>
          ) : (
            <>
              {changePct !== null && (
                <span className={`num db-pill db-asset-chg tone-${changePct >= 0 ? "gain" : "loss"}`}>
                  {signedPct(changePct)} · {props.range}
                </span>
              )}
              {chart && chart.low !== null && chart.high !== null && (
                <span className="db-range num">
                  <span>
                    <span className="db-range-k">Low</span> {price(chart.low)}
                  </span>
                  <span>
                    <span className="db-range-k">High</span> {price(chart.high)}
                  </span>
                </span>
              )}
            </>
          )}
        </div>
      )}
    </header>
  );
}

/** The price moves the scenario strip reads, as the price itself moves. */
const SCENARIOS = [-20, -10, 10, 20] as const;

/**
 * P&L on `stake` at `leverage` when the price moves `wayPct` the order's way (a long's way is up, a short's down).
 * An isolated perp is closed out about 90/leverage percent against it, so the loss stops at the stake; spot can lose
 * no more than the stake either.
 */
export function scenarioPnl(leverage: number, stake: number, wayPct: number): number {
  if (leverage > 1 && wayPct <= -90 / leverage) return -stake;
  return Math.max(-stake, (stake * leverage * wayPct) / 100);
}

/** Real historical price chart above the fold, followed by the compact 4-move order payoff strip. */
function PriceHistory(props: {
  asset: PriceAsset;
  order: Priced;
  range: ChartRange;
  chart: MarketChartResponse | null;
  loading: boolean;
  onHover: (point: ChartPoint | null) => void;
  markers: readonly ChartMarker[];
}) {
  const { asset, order, chart, loading, range } = props;
  const { stake, exposure } = order;
  const short = order.side === "short";
  const hasPoints = Boolean(chart && chart.points.length >= 2);
  const positive = (chart?.changePct ?? 0) >= 0;
  return (
    <div className="db-scenarios">
      <div className={`db-price-chart-wrap${hasPoints ? "" : " db-chart-wait"}`}>
        {hasPoints ? (
          <PriceAreaChart
            points={chart!.points}
            range={range}
            positive={positive}
            label={`${asset.symbol} ${range} price history`}
            onHover={props.onHover}
            markers={props.markers}
          />
        ) : (
          <p className="db-chart-empty">{loading ? `Loading ${range} chart…` : `Live mark ${price(markOf(asset))} · ${range} price history unavailable.`}</p>
        )}
      </div>
      {stake > 0 && (
        <dl className="db-scen" aria-label="scenarios">
          {SCENARIOS.map((move) => {
            const value = scenarioPnl(exposure, stake, short ? -move : move);
            const pnl = signedUsd(value);
            return (
              <div key={move} className="db-scen-cell" data-tone={pnl.tone}>
                <dt className="num">
                  {asset.symbol} {signedPct(move)}
                </dt>
                <dd className={`num tone-${pnl.tone}`}>
                  {pnl.text}
                  <span className="db-scen-bar" aria-hidden="true" style={{ "--w": `${Math.min(100, (Math.abs(value) / stake) * 100)}%` } as CSSProperties} />
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </div>
  );
}

/** An event's odds as 100 dots, filled for the side picked, beside both prices and what a contract pays. */
function OddsView({ asset, side }: { asset: EventAsset; side: TradeSide }) {
  const no = side === "no";
  const cents = no ? asset.noCents : asset.yesCents;
  return (
    <div className="db-odds">
      <OddsGrid className="db-odds-grid" filled={cents} label={`${cents} in 100: the market's odds on ${no ? "No" : "Yes"}`} />
      <div className="db-odds-read">
        <dl className="db-odds-sides num">
          <div className={no ? undefined : "db-odds-on"}>
            <dt>Yes</dt>
            <dd>{asset.yesCents}¢</dd>
          </div>
          <div className={no ? "db-odds-on" : undefined}>
            <dt>No</dt>
            <dd>{asset.noCents}¢</dd>
          </div>
        </dl>
        <p className="db-meta">Pays $1 per contract if {no ? "it doesn't happen" : "it happens"}.</p>
      </div>
    </div>
  );
}

/** One holding with this asset in it: its value, cost, entry and mark, P&L, proof, and Close. */
function HeldRow({ pos, symbol, token, landed }: { pos: DashboardPosition; symbol: string; token: Token; landed: Landed }) {
  const closing = useClosing(pos, token, landed);
  const leg = pos.legs.find((l) => sameSymbol(l.symbol, symbol))!;
  const pnl = signedUsd(pos.pnlUsd);
  const name = holdingName(pos.legs, pos.quote);
  return (
    <li className="db-surface db-held">
      <div className="db-held-top">
        <span className="db-snap-main">
          <span className="db-asset">{name}</span>
          <span className="db-meta">
            “{pos.quote}” · {SOURCE_NAME[pos.source]}
          </span>
        </span>
        {!closing.confirming && (
          <button type="button" className="calm-btn calm-btn-sm" aria-label={`Close ${name}`} onClick={closing.ask}>
            Close
          </button>
        )}
      </div>
      <dl className="db-held-figs">
        <div>
          <dt>Value</dt>
          <dd className="num">{usd(pos.currentValueUsd, true)}</dd>
        </div>
        <div>
          <dt>Cost basis</dt>
          <dd className="num">{usd(pos.amountUsd, true)}</dd>
        </div>
        <div>
          <dt>Entry → mark</dt>
          <dd className="num db-held-path">
            {mark(leg.entryLabel)} → {mark(leg.markLabel)}
          </dd>
        </div>
        <div>
          <dt>Unrealized P&amp;L</dt>
          <dd className={`num tone-${pnl.tone}`}>
            {pnl.text} <span className="db-ret-pct">{signedPct(pos.pnlPct)}</span>
          </dd>
        </div>
      </dl>
      <ProofLinks pos={pos} />
      <CloseConfirm pos={pos} closing={closing} />
    </li>
  );
}

/** Does `agent` watch `symbol`, by its beat or its trigger. */
const watches = (agent: DashboardAgent, symbol: string) => agent.symbols.some((s) => sameSymbol(s, symbol)) || (agent.trigger !== null && sameSymbol(agent.trigger.symbol, symbol));

/** The member's agents on this asset, and one tap to make focal its analyst. */
function Watchers(props: { asset: Asset; agents: Agents; token: Token; onAgents: (list: DashboardAgent[]) => void }) {
  const { asset, agents } = props;
  const base = useId();
  const ref = refOf(asset);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const watching = agents.state === "ready" ? agents.list.filter((a) => watches(a, asset.symbol)) : [];
  const analyst = made || watching.some((a) => a.kind === "analyst");

  async function make() {
    setBusy(true);
    setError(null);
    try {
      const res = await createDashboardAgent({ focus: `Cover everything on ${ref}` }, await props.token());
      props.onAgents(res.agents);
      setMade(true);
    } catch (e) {
      setError(problem(e, "Couldn’t add that agent. Try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="db-section" aria-labelledby={`${base}-watch`}>
      <SectionHead
        id={`${base}-watch`}
        title={`Agents watching ${ref}`}
        action={analyst && <span className="db-tag">Watching</span>}
      />
      {agents.state === "loading" ? (
        <p className="db-empty">Loading your agents…</p>
      ) : agents.state === "offline" ? (
        <p className="db-empty">Agents are offline right now.</p>
      ) : (
        <>
          {watching.length > 0 ? (
            <ul className="db-rows" aria-label="agents watching">
              {watching.map((agent) => (
                <AgentLine key={agent.id} agent={agent} />
              ))}
            </ul>
          ) : (
            <p className="db-meta db-section-note">No agent watches {ref} yet. It texts you what matters; nothing trades until you confirm.</p>
          )}
          {!analyst && (
            <button type="button" className="calm-btn calm-btn-sm db-make-analyst" disabled={busy} aria-busy={busy} onClick={() => void make()}>
              Make focal your {ref} analyst
            </button>
          )}
          {error && (
            <p className="db-error" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** How the order would fill: "Spot", "Isolated perp · Short 5x", "Event contract". */
function executionOf(order: Priced): string {
  const route = order.route;
  if (!route) return "—";
  if (route.kind === "spot") return "Spot, held in your wallet";
  if (route.kind === "event") return "Event contract";
  return `Isolated perp · ${route.side === "short" ? "Short" : "Long"} ${order.lev}x`;
}

/** Format large share/token supplies cleanly: "24.1B", "520M". */
function formatSupply(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  return n.toLocaleString("en-US");
}

/** The market's key stats as a crisp 4-column grid: class, execution, leverage cap, risk limit, plus Phoenix metadata. */
function Specs({ asset, order }: { asset: Asset; order: Priced }) {
  const base = useId();
  const shelf = shelfName(asset);
  const nextEarnings = asset.kind === "price" && asset.earningsDates?.length
    ? asset.earningsDates.find((d) => new Date(d).getTime() >= Date.now()) ?? asset.earningsDates[0]
    : undefined;
  const rows: [string, string][] =
    asset.kind === "event"
      ? [
          ["Category", "Event"],
          ["Execution", executionOf(order)],
          ["Payout", "$1 per contract if it resolves your way"],
          ...(asset.closesAt !== null ? [["Closes", day(asset.closesAt)] as [string, string]] : []),
          ["Risk limit", "Max loss is the amount you put in"],
        ]
      : [
          ...(shelf ? [["Category", shelf] as [string, string]] : []),
          ["Execution", executionOf(order)],
          ["Max isolated leverage", asset.perp ? `${asset.perp.maxLeverage}x` : "Spot only, no leverage"],
          ["Risk limit", "Max loss capped at confirmed collateral"],
          ...(nextEarnings ? [["Next earnings", day(new Date(nextEarnings).getTime())] as [string, string]] : []),
          ...(asset.circulatingSupply ? [["Circulating supply", formatSupply(asset.circulatingSupply)] as [string, string]] : []),
          ...(asset.perp && asset.circulatingSupply ? [["Implied market cap", `$${formatSupply(asset.perp.markUsd * asset.circulatingSupply)}`] as [string, string]] : []),
          ["Settlement", "USDC on-chain"],
        ];
  return (
    <section className="db-section" aria-labelledby={`${base}-specs`}>
      <SectionHead id={`${base}-specs`} title="Market details" />
      <dl className="db-specs">
        {rows.map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** The one ticket on the page, for this asset only: side, leverage, amount, the preview, and one button. */
function OrderTicket(props: {
  asset: Asset;
  member: DashboardSummaryResponse["member"];
  token: Token;
  traded: (next: DashboardSummaryResponse) => void;
  pick: OrderPick;
  setPick: (next: (was: OrderPick) => OrderPick) => void;
  order: Priced;
}) {
  const { asset, member, pick, order } = props;
  const { side, levels, lev, typed, stake, route } = order;
  const maxLev = levels.at(-1) ?? 1;
  // An isolated perp is closed out about 90/leverage percent against it: that price, from the perp's own mark.
  const perpMark = asset.kind === "price" && asset.perp ? asset.perp.markUsd : null;
  const liq = route?.kind === "perp" && lev > 1 && perpMark !== null ? perpMark * (route.side === "short" ? 1 + 0.9 / lev : 1 - 0.9 / lev) : null;
  const risk = lev <= 1 ? "none" : lev <= 3 ? "low" : lev <= 5 ? "mid" : "high";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const valid = stake > 0;
  const blocked = member.paused
    ? { line: "focal is paused.", link: "Turn it back on", href: "/access" }
    : member.signer !== "active"
      ? { line: "Finish setup to trade from here.", link: "Set up signer", href: "/setup" }
      : null;

  // Any change to the order clears what the last one said.
  const change = (patch: Partial<OrderPick>) => {
    props.setPick((was) => ({ ...was, ...patch }));
    setError(null);
    setDone(null);
  };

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

  const verb =
    asset.kind === "event"
      ? `Buy ${side === "no" ? "No" : "Yes"}`
      : side === "short"
        ? `Short ${asset.symbol}${lev > 1 ? ` ${lev}x` : ""}`
        : `Buy ${asset.symbol}${route?.kind === "perp" && lev > 1 ? ` ${lev}x` : ""}`;
  const cents = asset.kind === "event" ? (side === "no" ? asset.noCents : asset.yesCents) : 0;

  return (
    <section className="db-ticket" aria-label="order ticket">
      <form className="db-tk" onSubmit={(e) => void confirm(e)}>
        <Segmented
          className="db-tk-seg db-tk-side"
          label="side"
          options={
            asset.kind === "event"
              ? [
                  { value: "yes" as TradeSide, label: `Yes ${asset.yesCents}¢` },
                  { value: "no" as TradeSide, label: `No ${asset.noCents}¢` },
                ]
              : [
                  { value: "buy" as TradeSide, label: `Buy ${asset.symbol}` },
                  { value: "short" as TradeSide, label: `Short ${asset.symbol}`, disabled: !asset.perp },
                ]
          }
          value={side}
          onChange={(next) => change({ wanted: next })}
        />
        {asset.kind === "price" && !asset.perp && <p className="db-meta">Held spot only, so it can’t be shorted or levered.</p>}

        {levels.length > 1 && (
          <div className="db-tk-field">
            <span className="db-tk-label-row">
              <span className="db-tk-label">Leverage</span>
              <span className="db-meta">Up to {maxLev}x on this market</span>
            </span>
            <div className="db-lev" data-risk={risk} style={{ "--n": levels.length, "--fill": `${(levels.indexOf(lev) / Math.max(1, levels.length - 1)) * 100}%` } as CSSProperties}>
              <span className="db-lev-track" aria-hidden="true">
                <span className="db-lev-fill" />
              </span>
              <Segmented className="db-lev-seg" label="leverage" options={levels.map((l) => ({ value: l, label: `${l}x` }))} value={lev} onChange={(next) => change({ leverage: next })} />
            </div>
          </div>
        )}

        <div className="db-tk-field">
          <span className="db-tk-label">Amount</span>
          <div className="db-tk-amount">
            <Segmented
              className="db-tk-seg"
              label="trade amount"
              options={PRESETS.map((a) => ({ value: a, label: `$${a}` }))}
              value={pick.custom === "" ? pick.amount : null}
              onChange={(a) => change({ amount: a, custom: "" })}
            />
            <label className="db-custom">
              <span aria-hidden="true">$</span>
              <input aria-label="other trade amount" inputMode="decimal" placeholder="Other" value={pick.custom} onChange={(e) => change({ custom: e.target.value.replace(/[^\d.]/g, "") })} />
            </label>
          </div>
          <p className="db-meta num">Buying power: {member.balanceUsd === null ? "—" : `${usd(member.balanceUsd, true)} USDC`}</p>
        </div>

        <dl className="db-preview num" data-risk={risk} aria-label="trade preview">
          {asset.kind === "event" ? (
            <div>
              <dt>Est. payout</dt>
              <dd>{cents > 0 ? `~${usd(stake / (cents / 100), true)} if ${side === "no" ? "No" : "Yes"}` : "—"}</dd>
            </div>
          ) : (
            <div>
              <dt>Exposure</dt>
              <dd>
                {usd(stake * order.exposure, true)}
                {order.exposure > 1 && (
                  <span className="db-quiet">
                    {" "}
                    on {usd(stake)} at {lev}x
                  </span>
                )}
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
          {order.exposure > 1 && (
            <div className="db-liq">
              <dt>Est. liq. price</dt>
              <dd>
                {liq !== null ? `~${price(liq)}` : "—"}
                <span className="db-quiet"> · {Math.round(90 / lev)}% against you</span>
              </dd>
            </div>
          )}
        </dl>

        {valid && route && (
          <p className="db-meta num db-tk-readback">
            {usd(stake)}
            {route.kind === "perp" ? ` · ${lev}x isolated` : ""}
            {` · max loss ${usd(stake, true)}`}
          </p>
        )}
        <button type="submit" className="btn-primary db-tk-go" disabled={blocked !== null || busy || route === null} aria-busy={busy}>
          {verb}
          {valid ? ` · ${usd(typed)}` : ""}
        </button>
        {blocked && (
          <p className="db-meta">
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
            <DotRow count={route?.kind === "event" ? 1 : 3} className="db-done-dots" />
            <span>{done}</span>
          </p>
        )}
      </form>
    </section>
  );
}

// --- Markets: the live feed as assets, by class ---------------------------------------------------------------

/** The human asset classes Explore groups by: never the venue. */
export type Shelf = "stocks" | "crypto" | "macro" | "events";

/** A price asset is one entry however many venues quote it; the route is picked from the side and the leverage. */
export interface PriceAsset {
  kind: "price";
  key: string;
  symbol: string;
  name: string;
  /** Null for a held asset the feed doesn't list, whose class isn't known. */
  shelf: Exclude<Shelf, "events"> | null;
  spot: { markUsd: number } | null;
  perp: { markUsd: number; maxLeverage: number } | null;
  logoUri?: string;
  description?: string;
  displayColor?: string;
  earningsDates?: string[];
  circulatingSupply?: number;
}
export interface EventAsset {
  kind: "event";
  key: string;
  /** The Jupiter market ID, which the buy takes as its symbol. */
  symbol: string;
  /** The claim as it reads on its own: "Fed cuts in December", "Bitcoin price in 2026 · ↓ 40,000". */
  name: string;
  eventTitle: string;
  yesCents: number;
  noCents: number;
  closesAt: number | null;
}
export type Asset = PriceAsset | EventAsset;
type TradeSide = "buy" | "short" | "yes" | "no";

/** The names people look for first, in this order when they're live. */
const POPULAR = ["NVDA", "SOL", "BTC", "ETH", "TSLA"];
const LEVERAGES = [1, 2, 3, 5, 10, 20] as const;
/** The cap a perp is read with when the server doesn't say one: the policy's ceiling. */
const DEFAULT_MAX_LEVERAGE = 20;

/** A perp's class as the server names it ("equity", "commodity", "fx", "crypto"), as Explore groups it. */
const SHELF_OF_CLASS: Record<string, Exclude<Shelf, "events">> = { equity: "stocks", stock: "stocks", commodity: "macro", fx: "macro", crypto: "crypto" };

/** A feed from any server version: a list may be missing, and an entry may be missing a field. */
type Feed = { [K in "featuredSpots" | "featuredPerps" | "featuredEvents"]?: Partial<LiveMarketsResponse[K][number]>[] | null } | null | undefined;

const listOf = <T,>(value: readonly T[] | null | undefined): readonly T[] => (Array.isArray(value) ? value : []);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** Words in an event's title that don't say what it's about. */
const FILLER = new Set(["the", "will", "price", "prices", "and", "for", "what", "when", "who", "how", "which", "end", "year", "before", "after", "with"]);

/**
 * An event market's claim as it reads on its own. Jupiter titles a market by its outcome inside the event ("↓ 40,000"
 * under "Bitcoin price in 2026"); a title that opens on a symbol or number, or never names what the event is about,
 * is read with the event in front of it: "Bitcoin price in 2026 · ↓ 40,000". One that stands alone is kept as is.
 */
export function eventDisplayTitle(eventTitle: string, title: string): string {
  const event = eventTitle.trim();
  const claim = title.trim();
  if (!claim) return event;
  if (!event || claim.toLowerCase().includes(event.toLowerCase())) return claim;
  const said = claim.toLowerCase();
  const about = (event.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter((w) => !FILLER.has(w));
  const symbolic = !/^[A-Za-z]/.test(claim);
  const named = about.length === 0 || about.some((w) => said.includes(w));
  return symbolic || !named ? `${event} · ${claim}` : claim;
}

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
    prices.set(symbol, {
      kind: "price",
      key: symbol,
      symbol,
      name: text(s.name) ? s.name : symbol,
      shelf: "crypto",
      spot: { markUsd: s.markUsd },
      perp: null,
      ...(text(s.logoUri) ? { logoUri: s.logoUri } : {}),
    });
  }
  for (const p of listOf(live?.featuredPerps)) {
    if (!p || !text(p.symbol) || !finite(p.markUsd) || p.markUsd <= 0) continue;
    const symbol = p.symbol.toUpperCase();
    const perp = { markUsd: p.markUsd, maxLeverage: Math.max(1, Math.floor(finite(p.maxLeverage) ? p.maxLeverage : DEFAULT_MAX_LEVERAGE)) };
    const shelf = SHELF_OF_CLASS[String(p.assetClass ?? "").toLowerCase()];
    const had = prices.get(symbol);
    const meta = {
      ...(text(p.logoUri) ? { logoUri: p.logoUri } : had?.logoUri ? { logoUri: had.logoUri } : {}),
      ...(text(p.description) ? { description: p.description } : {}),
      ...(text(p.displayColor) ? { displayColor: p.displayColor } : {}),
      ...(Array.isArray(p.earningsDates) && p.earningsDates.length ? { earningsDates: p.earningsDates } : {}),
      ...(finite(p.circulatingSupply) ? { circulatingSupply: p.circulatingSupply } : {}),
    };
    prices.set(
      symbol,
      had
        ? { ...had, shelf: shelf ?? had.shelf, perp, ...meta }
        : { kind: "price", key: symbol, symbol, name: text(p.name) ? p.name : symbol, shelf: shelf ?? "crypto", spot: null, perp, ...meta },
    );
  }
  const events: EventAsset[] = listOf(live?.featuredEvents)
    .filter((e) => e && text(e.marketId) && finite(e.yesCents) && finite(e.noCents))
    .map((e) => ({ e, volume: finite(e.volumeUsd) ? e.volumeUsd : 0 }))
    .sort((a, b) => b.volume - a.volume)
    .map(({ e }) => {
      const eventTitle = text(e.eventTitle) ? e.eventTitle.trim() : "";
      const name = eventDisplayTitle(eventTitle, text(e.title) ? e.title : "") || e.marketId!;
      return {
        kind: "event",
        key: `event:${e.marketId}`,
        symbol: e.marketId!,
        name,
        eventTitle: eventTitle || name,
        yesCents: e.yesCents!,
        noCents: e.noCents!,
        closesAt: finite(e.closesAt) ? e.closesAt : null,
      };
    });
  return [...prices.values(), ...events];
}

/** The feed in the order people look for it: the popular names, the rest of the prices, then events by volume. */
export function featured(assets: readonly Asset[]): Asset[] {
  const lead = POPULAR.flatMap((symbol) => assets.filter((a) => a.kind === "price" && a.symbol === symbol));
  return [...lead, ...assets.filter((a) => a.kind === "price" && !lead.includes(a)), ...assets.filter((a) => a.kind === "event")];
}

/** The live asset an address names: a ticker in any case, or an event's market ID. */
export function findAsset(assets: readonly Asset[], id: string): Asset | null {
  return assets.find((a) => a.kind === "price" && sameSymbol(a.symbol, id)) ?? assets.find((a) => a.kind === "event" && sameSymbol(a.symbol, id)) ?? null;
}

/** "$190.10" → 190.1; null for a dash or anything else unreadable. */
const usdOf = (label: string) => {
  const value = /^\$[\d,]+(\.\d+)?$/.test(label.trim()) ? Number(label.trim().replace(/[$,]/g, "")) : NaN;
  return value > 0 ? value : null;
};
/** "34¢" → 34; null otherwise. */
const centsOf = (label: string) => {
  const found = /^(\d{1,2}(?:\.\d+)?)¢$/.exec(label.trim());
  return found ? Math.round(Number(found[1])) : null;
};

/**
 * An asset the member holds, read off the leg that holds it, for when the feed doesn't list it: a price leg's mark
 * (else its entry), or an event leg's cents for its side. Null when nothing held names it or no figure can be read.
 */
export function heldAsset(positions: readonly Pick<DashboardPosition, "legs">[], id: string): Asset | null {
  for (const pos of positions) {
    for (const leg of pos.legs) {
      if (!sameSymbol(leg.symbol, id)) continue;
      if (leg.kind === "event") {
        const cents = centsOf(leg.markLabel) ?? centsOf(leg.entryLabel);
        if (cents === null) continue;
        const yes = leg.side === "no" ? 100 - cents : cents;
        const name = claimOf(leg, tickersOf(pos.legs));
        return { kind: "event", key: `event:${leg.symbol}`, symbol: leg.symbol, name, eventTitle: name, yesCents: yes, noCents: 100 - yes, closesAt: null };
      }
      const markUsd = usdOf(leg.markLabel) ?? usdOf(leg.entryLabel);
      if (markUsd === null) continue;
      const symbol = leg.symbol.toUpperCase();
      return {
        kind: "price",
        key: symbol,
        symbol,
        name: symbol,
        shelf: null,
        spot: leg.kind === "spot" ? { markUsd } : null,
        perp: leg.kind === "perp" ? { markUsd, maxLeverage: DEFAULT_MAX_LEVERAGE } : null,
      };
    }
  }
  return null;
}

const shelfOf = (asset: Asset): Shelf | null => (asset.kind === "event" ? "events" : asset.shelf);
const shelfName = (asset: Asset) => {
  const shelf = shelfOf(asset);
  return shelf ? SHELF_NAME[shelf] : null;
};
/** An asset by its ticker, or an event by its claim. */
const titleOf = (asset: Asset) => (asset.kind === "event" ? asset.name : asset.symbol);
/** The quiet line under it: the company or token, or when the event closes. */
const subOf = (asset: Asset) => (asset.kind === "event" ? (asset.closesAt !== null ? `Closes ${day(asset.closesAt)}` : "Event odds") : asset.name);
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

// --- Shared ------------------------------------------------------------------------------------------------------

/** The server's own line when it said one ("you're already in."), else `fallback`. */
function problem(e: unknown, fallback: string): string {
  if (e instanceof PublicApiError && e.reason) return e.reason;
  if (e instanceof PublicApiError && e.status === 401) return "sign in first.";
  return fallback;
}
