// Belief → portfolio, shared by the landing's studio and the dashboard's builder: the request (one at a time, the
// newest answer wins) and the holdings it came back with. Each page lays these out on its own sheet.
import { useRef, useState } from "react";
import { usd } from "../lib/payoff.ts";
import { buildPortfolio, PublicApiError, type PortfolioBuildResponse, type PortfolioHolding } from "../public-api.ts";
import "./portfolio.css";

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

/** Each holding as a tile: where it's held, its share (and dollars at `amountUsd`), and why it's in. */
export function HoldingTiles({ holdings, amountUsd, className }: { holdings: readonly PortfolioHolding[]; amountUsd?: number | null; className?: string }) {
  return (
    <ul className={`pf-tiles${className ? ` ${className}` : ""}`} aria-label="proposed holdings">
      {holdings.map((h) => (
        <li key={`${h.venueKind}-${h.symbol}-${h.side}`} className="pf-tile">
          <span className="pf-venue">{holdingVenue(h)}</span>
          <span className="pf-share num">
            {sharePct(h.targetBps)}
            {amountUsd ? ` · ${usd((amountUsd * h.targetBps) / 10_000)}` : ""}
          </span>
          <span className="pf-why">{h.rationale}</span>
        </li>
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
