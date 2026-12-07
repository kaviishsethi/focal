// Belief → portfolio: the request (one at a time, the newest answer wins), an amount, and the holdings it came back
// with: one hairline row each, by share, never grouped by venue; then what was left out, the payoff and the receipt.
// With nothing built yet, three beliefs sit under the field as chips, one tap from it. It lays itself out by its own
// width: one column in a narrow place, the holdings beside the payoff on a full page like the dashboard's Explore.
// A result arrives as a reveal: a 30-dot strip splits the amount across the holdings, then each row springs in turn
// with a bar for its share, and what was left out is struck through as it lands. While a build runs, a scanline
// sweeps the studio. The strip, the bars and the swatches are decoration (aria-hidden); the rows' words carry it.
// Nothing ever waits dimmed: every arrival moves into place at full strength, and stands still under reduced motion.
import { useEffect, useId, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { motion } from "motion/react";
import { describeFor } from "../lib/cards.ts";
import { canMove, SPRING_UI } from "../lib/motion.ts";
import { curveAt, pnlAt, usd } from "../lib/payoff.ts";
import { buildPortfolio, PublicApiError, type PayoffView, type PortfolioBuildResponse, type PortfolioHolding } from "../public-api.ts";
import { apportion } from "./Dots.tsx";
import { PayoffScrubber } from "./PayoffScrubber.tsx";
import { Segmented } from "./Segmented.tsx";
import "./portfolio.css";

const AMOUNTS = [20, 50, 100] as const;
const EXAMPLES = [
  "rate cuts send money back into ai and crypto this year, no memes",
  "on-chain trading keeps taking volume from central exchanges",
  "fed cuts rates before the end of the year",
];

export interface PortfolioBuild {
  result: PortfolioBuildResponse | null;
  busy: boolean;
  error: string | null;
  /** Builds from `belief`; false when the words were refused before anything was sent. */
  build: (belief: string, amountUsd?: number) => Promise<boolean>;
}

export function usePortfolioBuild(): PortfolioBuild {
  const [result, setResult] = useState<PortfolioBuildResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  async function build(belief: string, amountUsd?: number) {
    const words = belief.trim();
    if (words.length < 3 || words.length > 280) {
      setError("a belief is 3 to 280 characters.");
      return false;
    }
    const ask = ++latest.current;
    setError(null);
    setBusy(true);
    try {
      const built = await buildPortfolio(words, amountUsd);
      if (ask === latest.current) setResult(built);
    } catch (e) {
      if (ask === latest.current) setError(e instanceof PublicApiError && e.reason ? e.reason : "couldn't build that portfolio. try again.");
    } finally {
      if (ask === latest.current) setBusy(false);
    }
    return true;
  }

  return { result, busy, error, build };
}

const VENUE: Record<PortfolioHolding["venueKind"], string> = { spot: "Jupiter Spot", perp: "Phoenix 1x", event: "Jupiter Prediction" };

/** "SOL · Jupiter Spot", "TSLA · Phoenix 1x short", "YES · Fed cuts in December". */
export function holdingVenue(h: PortfolioHolding): string {
  if (h.venueKind === "event") return `${h.side.toUpperCase()} · ${h.name}`;
  return `${h.symbol.toUpperCase()} · ${VENUE[h.venueKind]}${h.side === "short" ? " short" : ""}`;
}

/** "25%", "33.3%". */
export const sharePct = (bps: number) => `${Math.round(bps / 10) / 10}%`;

/** A holding's turn in the reveal. Its swatch colour is `data-k`, one of five. */
const place = (i: number) => ({ "--i": i }) as CSSProperties;

/** The amount as 30 dots split across the holdings by share, a gap between holdings. Decoration: the rows say it. */
export function HoldingStrip({ holdings }: { holdings: readonly PortfolioHolding[] }) {
  const sizes = apportion(
    holdings.map((h) => h.targetBps),
    30,
  );
  let n = 0;
  return (
    <span className="pf-strip" aria-hidden="true">
      {sizes.map((size, i) => (
        <span key={i} className="pf-strip-run" data-k={i % 5} style={place(i)}>
          {Array.from({ length: size }, () => (
            <span key={n} className="pf-strip-dot" style={{ "--d": n++ } as CSSProperties} />
          ))}
        </span>
      ))}
    </span>
  );
}

/** Each holding as a tile: where it's held, its share (and dollars at `amountUsd`), and why it's in. */
export function HoldingTiles({ holdings, amountUsd, className }: { holdings: readonly PortfolioHolding[]; amountUsd?: number | null; className?: string }) {
  const [moving] = useState(canMove);
  return (
    <ul className={`pf-tiles${className ? ` ${className}` : ""}`} aria-label="proposed holdings">
      {holdings.map((h, i) => (
        <motion.li
          key={`${h.venueKind}-${h.symbol}-${h.side}`}
          className="pf-tile"
          data-k={i % 5}
          style={place(i)}
          initial={moving ? { y: 14, scale: 0.97 } : false}
          animate={{ y: 0, scale: 1 }}
          transition={{ ...SPRING_UI, delay: 0.16 + i * 0.07 }}
        >
          <span className="pf-swatch" aria-hidden="true" />
          <span className="pf-weight" aria-hidden="true" style={{ "--w": `${Math.min(100, h.targetBps / 100)}%` } as CSSProperties} />
          <span className="pf-venue">{holdingVenue(h)}</span>
          <span className="pf-share num">
            {sharePct(h.targetBps)}
            {amountUsd ? ` · ${usd((amountUsd * h.targetBps) / 10_000)}` : ""}
          </span>
          <span className="pf-why">{h.rationale}</span>
        </motion.li>
      ))}
    </ul>
  );
}

/** What didn't go in and why, then what the build looked at. */
export function LeftOut({ result }: { result: PortfolioBuildResponse }) {
  return (
    <div className="pf-notes">
      {result.shortfall && <p className="pf-shortfall">{result.shortfall}</p>}
      {result.leftOut.length > 0 && (
        <dl className="pf-left-out" aria-label="left out">
          {result.leftOut.map((item) => (
            <div key={item.ticker}>
              <dt>{item.ticker}</dt>
              <dd>{item.reason}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className="pf-coverage">{result.coverage}</p>
    </div>
  );
}

/** Where a move curve first pays, so the scrubber opens on an upside. */
function positiveRestMove(curve: PayoffView["curve"]) {
  if (curve.kind === "binary") return undefined;
  return [20, 30, 40, 50, 60].find((move) => pnlAt(curve.points, move) >= 0.005) ?? 20;
}

/**
 * The studio: a belief, an amount, Build; then the portfolio. Nothing here signs or moves money. A `seed` fills the
 * field and builds from it once, on arrival (the dashboard's command menu hands a typed belief over this way).
 */
export function PortfolioStudio({ className, seed }: { className?: string; seed?: string }) {
  const build = usePortfolioBuild();
  const fieldId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [belief, setBelief] = useState(seed ?? "");
  const seeded = useRef(false);
  const [amount, setAmount] = useState<number>(AMOUNTS[0]);
  const { result } = build;
  const take = result?.take ?? null;
  const curve = take ? curveAt(take, amount) : null;
  const minimum = result?.minCallUsd ?? 0;

  // A result's minimum lifts the amount to the first preset that covers it.
  useEffect(() => {
    if (minimum > amount) setAmount(AMOUNTS.find((a) => a >= minimum) ?? amount);
    // only a new minimum moves the amount
  }, [minimum]);

  useEffect(() => {
    if (seeded.current || !seed || seed.trim().length < 3) return;
    seeded.current = true;
    void build.build(seed, amount);
    // the seed builds once, on arrival
  }, []);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void build.build(belief, amount);
  }

  return (
    <section className={`pf-studio${className ? ` ${className}` : ""}`} aria-label="portfolio studio" data-busy={build.busy || undefined}>
      <form className="pf-form" onSubmit={onSubmit}>
        <label className="calm-sr" htmlFor={fieldId}>your belief</label>
        <textarea
          ref={field}
          id={fieldId}
          className="pf-field"
          rows={2}
          maxLength={280}
          value={belief}
          placeholder="rate cuts send money back into ai and crypto this year, no memes"
          onChange={(e) => setBelief(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void build.build(belief, amount);
          }}
        />
        <div className="pf-bar">
          <Segmented label="amount" options={AMOUNTS.map((a) => ({ value: a, label: `$${a}`, disabled: a < minimum }))} value={amount} onChange={setAmount} />
          <button type="submit" className="btn-primary btn-sm" disabled={build.busy} aria-busy={build.busy}>
            {build.busy ? "Building…" : "Build"}
          </button>
        </div>
      </form>
      {build.error && <p className="pf-error" role="alert">{build.error}</p>}
      <div className="pf-result" aria-live="polite" aria-busy={build.busy}>
        {result ? (
          <>
            <header className="pf-head">
              <h3>{result.name}</h3>
              {result.summary && <p>{result.summary}</p>}
            </header>
            <div className="pf-body" key={result.id}>
              <div className="pf-holdings">
                {result.holdings.length > 0 && <HoldingStrip holdings={result.holdings} />}
                {result.holdings.length > 0 && <HoldingTiles holdings={result.holdings} amountUsd={amount} />}
                <LeftOut result={result} />
              </div>
              {curve && take && (
                <div className="pf-payoff">
                  {minimum > amount && <p className="pf-note">Minimum for this one is ${minimum}.</p>}
                  <PayoffScrubber key={take.id} curve={curve} maxLossUsd={amount} describe={describeFor(take)} restMove={positiveRestMove(curve)} />
                </div>
              )}
            </div>
            <p className="pf-note">
              Nothing moves until you confirm an amount in iMessage.
              {take?.receiptId && <> <a className="calm-link" href={`/r/${encodeURIComponent(take.receiptId)}`}>Receipt</a></>}
              {take && take.legs.length > 0 && <> <a className="calm-link" href={`/t/${encodeURIComponent(take.id)}`}>Open the card</a></>}
            </p>
          </>
        ) : build.busy ? (
          <p className="pf-empty" role="status">
            <span className="pf-scan" aria-hidden="true">
              {Array.from({ length: 12 }, (_, i) => (
                <span key={i} style={{ "--d": i } as CSSProperties} />
              ))}
            </span>
            Checking Solana venues…
          </p>
        ) : (
          <ul className="pf-ideas" aria-label="ideas">
            {EXAMPLES.map((example) => (
              <li key={example}>
                <button
                  type="button"
                  className="pf-idea"
                  title={example}
                  onClick={() => {
                    setBelief(example);
                    field.current?.focus();
                  }}
                >
                  {example}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
