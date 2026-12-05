import { useEffect, useState, type FormEvent } from "react";
import { BrandFooter } from "../components/BrandFooter.tsx";
import { BrandHeader } from "../components/BrandHeader.tsx";
import { ConvictionTicket } from "../components/ConvictionTicket.tsx";
import { HeroStampArt } from "../components/HeroStampArt.tsx";
import { PayoffScrubber } from "../components/PayoffScrubber.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { ago, describeFor, legDetail, NO_OFFER, readOf } from "../lib/cards.ts";
import { curveAt, legShares, usd } from "../lib/payoff.ts";
import {
  fetchLiveMarkets, fetchPublicTakes, PublicApiError, submitPublicTake, type LiveMarketsResponse, type PublicTakeResponse,
} from "../public-api.ts";
import "../landing.css";

const AMOUNTS = [10, 20, 50, 100] as const;
type MarketsState = LiveMarketsResponse | "unavailable" | null;

export function Landing() {
  const [takes, setTakes] = useState<PublicTakeResponse[] | null>(null);
  const [takesUnavailable, setTakesUnavailable] = useState(false);
  const [markets, setMarkets] = useState<MarketsState>(null);

  useEffect(() => {
    let active = true;
    fetchPublicTakes().then(
      ({ takes }) => { if (active) setTakes(takes); },
      () => { if (active) setTakesUnavailable(true); },
    );
    fetchLiveMarkets().then(
      (data) => { if (active) setMarkets(data.source === "live" ? data : "unavailable"); },
      () => { if (active) setMarkets("unavailable"); },
    );
    return () => { active = false; };
  }, []);

  return (
    <div className="lp brand">
      <BrandHeader dark />
      <main>
        <section className="lp-stage brand-dark" aria-labelledby="lp-title">
          <div className="lp-wrap lp-stage-grid">
            <div className="lp-stage-head">
              <h1 id="lp-title" className="lp-h1">bluff keeps the receipts.</h1>
              <p className="lp-lede">
                make a call in Telegram. Bluff saves the receipt, grades it when the market resolves, and ranks your group by who got it right.
              </p>
              <div className="lp-hero-actions">
                <a className="btn btn-call lp-hero-cta" href="/setup">set up Bluff</a>
                <a className="btn lp-hero-ghost" href="#lp-studio">price a take</a>
              </div>
            </div>
            <HeroStampArt />
          </div>
        </section>
        <Studio markets={markets} />
        <section className="lp-arena brand-dark" id="public-takes" aria-labelledby="lp-arena-title">
          <div className="lp-wrap">
            <h2 id="lp-arena-title" className="lp-h2">public takes.</h2>
            {takes?.length ? (
              <ul className="lp-rail">
                {takes.slice(0, 3).map((take) => (
                  <li key={take.id} className="lp-rail-item">
                    <ConvictionTicket
                      author={take.authorName}
                      meta={`${take.source} · ${ago(take.createdAt, Date.now())}`}
                      quote={take.quote}
                      clamp
                      legs={take.legs.map((leg) => ({ label: leg.label, detail: legDetail(leg) }))}
                      stub={<a className="b-link lp-rail-link" href={`/t/${encodeURIComponent(take.id)}`}>open the card</a>}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="lp-body" role="status">
                {takesUnavailable ? "public takes are unavailable right now." : takes ? "no public takes yet." : "loading public takes…"}
              </p>
            )}
          </div>
        </section>
      </main>
      <BrandFooter />
    </div>
  );
}

function Studio({ markets }: { markets: MarketsState }) {
  const [text, setText] = useState("");
  const [take, setTake] = useState<PublicTakeResponse | null>(null);
  const [amount, setAmount] = useState<number>(20);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function price(input: string) {
    const trimmed = input.trim();
    if (trimmed.length < 3 || trimmed.length > 280) {
      setError("a take is 3 to 280 characters.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const priced = await submitPublicTake({ text: trimmed, source: "web" });
      setTake(priced);
      setAmount(AMOUNTS.find((preset) => preset >= Math.max(20, priced.minCallUsd ?? 0)) ?? AMOUNTS[3]);
    } catch (e) {
      setError(e instanceof PublicApiError && e.reason ? e.reason : "couldn't price that take. try again.");
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void price(text);
  }

  const minimum = take?.minCallUsd ?? 0;
  const shares = take && legShares(take, amount);
  const curve = take && curveAt(take, amount);

  return (
    <section id="lp-studio" className="lp-studio" aria-labelledby="lp-studio-title">
      <div className="lp-wrap">
        <h2 id="lp-studio-title" className="lp-h2">price a take.</h2>
        <p className="lp-body lp-body-l">type a take or paste an x.com link. Bluff finds matching markets and estimates the payoff.</p>
        <form className="lp-take-form" onSubmit={onSubmit}>
          <label htmlFor="lp-take" className="lp-visually-hidden">your take</label>
          <input id="lp-take" className="lp-take-input" value={text} maxLength={280} autoComplete="off"
            placeholder="say what you believe" onChange={(event) => setText(event.target.value)} />
          <button type="submit" className="btn btn-ink lp-take-go" disabled={busy} aria-busy={busy}>
            {busy ? "reading" : "price it"}
          </button>
        </form>
        {error && <p className="lp-error" role="alert">{error}</p>}
        {take && (
          <div className={`lp-studio-result${take.legs.length === 0 ? " lp-studio-empty" : ""}`} aria-busy={busy}>
            <ConvictionTicket
              className="lp-studio-ticket"
              author={take.source === "web" ? "you" : take.authorName}
              meta={`${take.source} · ${ago(take.createdAt, Date.now())}`}
              quote={take.quote}
              read={readOf(take)}
              face={take.legs.length === 0 ? "smirk" : "poker"}
              legs={take.legs.map((leg, i) => ({ label: leg.label, detail: legDetail(leg), share: shares ? usd(shares[i]!) : undefined }))}
              stub={
                <p className="ticket-note">
                  {take.legs.length ? "call or fade in your group chat." : NO_OFFER[take.noOfferReason ?? ""] ?? "no basket for this one right now."}
                  {take.receiptId && <> <a className="b-link" href={`/r/${encodeURIComponent(take.receiptId)}`}>receipt</a></>}
                </p>
              }
            />
            {curve && (
              <div className="lp-payoff-panel">
                <div className="lp-amount">
                  <span className="lp-amount-label">at</span>
                  <Segmented label="amount"
                    options={AMOUNTS.map((a) => ({ value: a, label: `$${a}`, disabled: a < minimum }))}
                    value={amount} onChange={setAmount} />
                </div>
                <PayoffScrubber curve={curve} maxLossUsd={amount} describe={describeFor(take)} restMove={curve.kind === "moves" ? 20 : undefined} />
              </div>
            )}
          </div>
        )}
        {markets === "unavailable" ? (
          <p className="lp-markets lp-body" role="status">market prices are unavailable right now.</p>
        ) : markets && <Markets markets={markets} onBack={setText} />}
      </div>
    </section>
  );
}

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
      <h3 id="lp-markets-title" className="lp-markets-title">
        live solana prices
      </h3>
      <div className="lp-venues-grid">
        {perps.length > 0 && (
          <div className="lp-venue-card">
            <div className="lp-venue-head">
              <span className="lp-venue-name num">{markets.perpCount.toLocaleString("en-US")} phoenix perps</span>
              <span className="lp-venue-tag">use in a take</span>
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
              <span className="lp-venue-name num">{markets.eventCount.toLocaleString("en-US")} jupiter markets</span>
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
