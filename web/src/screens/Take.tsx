// /t/:id: what a card link opens. The conviction card at full size, the call-vs-fade split, the payoff at any amount,
// and the receipt. Call and Fade play in the visitor's own /demo session (the server never takes real money from the
// web), so the position lands on their demo /dashboard. Under the payoff, "verify before signing" asks the server what
// that call or fade would put where and runs Bluff's guards on it (POST /api/takes/:id/verify): nothing is signed, and
// a connected browser wallet adds a check of its own USDC. BRAND_KIT.md §8.
import { useEffect, useRef, useState } from "react";
import { BrandFooter } from "../components/BrandFooter.tsx";
import { BrandHeader } from "../components/BrandHeader.tsx";
import { ConvictionSplit, ConvictionTicket } from "../components/ConvictionTicket.tsx";
import { PayoffScrubber } from "../components/PayoffScrubber.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { WalletConnect } from "../components/WalletConnect.tsx";
import { ago, describeFor, legDetail, NO_OFFER, readOf } from "../lib/cards.ts";
import { curveAt, legShares, usd } from "../lib/payoff.ts";
import { shortAddress, useSolanaWallet } from "../lib/solana-wallet.ts";
import {
  actOnPublicTake,
  fetchPublicTake,
  PublicApiError,
  verifyTakePlan,
  type GuardLeg,
  type GuardVerificationResponse,
  type PublicTakeResponse,
} from "../public-api.ts";
import "../dashboard.css";

const AMOUNTS = [10, 20, 50, 100] as const;
type Drop = "none" | "perp" | "event";

export function Take({ id }: { id: string }) {
  const [take, setTake] = useState<PublicTakeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loads, setLoads] = useState(0);

  useEffect(() => {
    let live = true;
    setError(null);
    fetchPublicTake(id).then(
      (next) => {
        if (live) setTake(next);
      },
      (e: unknown) => {
        if (!live) return;
        setError(e instanceof PublicApiError && e.status === 404 ? "that take doesn't exist. links are forever, typos aren't." : "couldn't load the take. try again.");
      },
    );
    return () => {
      live = false;
    };
  }, [id, loads]);

  return (
    <div className="tk brand">
      <BrandHeader links={[{ label: "demo", href: "/demo" }]} />
      <main className="tk-main">
        {!take && !error && (
          <p className="tk-note" aria-busy="true">
            loading the card…
          </p>
        )}
        {error && (
          <div className="db-empty">
            <p className="db-line">{error}</p>
            <button type="button" className="btn btn-fade" onClick={() => setLoads((n) => n + 1)}>
              try again
            </button>
          </div>
        )}
        {take && <TakeCard take={take} />}
      </main>
      <BrandFooter />
    </div>
  );
}

/** $20 when the card takes it, else the least preset it does. */
function defaultAmount(take: PublicTakeResponse): number {
  const min = take.minCallUsd ?? 0;
  return AMOUNTS.find((a) => a >= Math.max(20, min)) ?? AMOUNTS[3];
}

function TakeCard({ take }: { take: PublicTakeResponse }) {
  const [amount, setAmount] = useState(() => defaultAmount(take));
  const [drop, setDrop] = useState<Drop>("none");
  const [acting, setActing] = useState<"call" | "fade" | null>(null);
  const [actError, setActError] = useState<string | null>(null);
  const [acted, setActed] = useState<string | null>(null);
  const [counts, setCounts] = useState({ callers: take.callersCount, faders: take.fadersCount });
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const min = take.minCallUsd ?? 0;
  const pairable = take.legs.some((l) => l.kind === "perp") && take.legs.some((l) => l.kind === "event");
  const shares = drop === "none" ? legShares(take, amount) : null;
  const curve = drop === "none" ? curveAt(take, amount) : null;
  const kept = take.legs.find((l) => l.kind !== drop);

  async function act(side: "call" | "fade") {
    setActError(null);
    setActed(null);
    setActing(side);
    try {
      const done = await actOnPublicTake(take.id, { side, amountUsd: amount, ...(side === "call" && drop !== "none" ? { dropLeg: drop } : {}) });
      setActed(done.message);
      setCounts((c) => (side === "call" ? { ...c, callers: c.callers + 1 } : { ...c, faders: c.faders + 1 }));
    } catch (e) {
      setActError(e instanceof PublicApiError && e.reason ? e.reason : "didn't go through. nothing moved.");
    } finally {
      setActing(null);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="tk-col">
      <ConvictionTicket
        author={take.authorName}
        meta={`${take.source} · ${ago(take.createdAt, Date.now())}`}
        quote={take.quote}
        read={readOf(take)}
        face={take.legs.length === 0 ? "smirk" : "poker"}
        legs={take.legs.map((leg, i) => ({
          label: leg.label,
          detail: drop === leg.kind ? "dropped" : legDetail(leg),
          share: drop === "none" ? (shares ? usd(shares[i]!) : undefined) : drop === leg.kind ? "$0" : usd(amount),
        }))}
        stub={
          take.legs.length === 0 ? (
            <p className="ticket-line">{NO_OFFER[take.noOfferReason ?? ""] ?? "no basket for this one right now."}</p>
          ) : (
            <div className="tk-stub">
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
                <button type="button" className="btn btn-call" disabled={acting !== null} aria-busy={acting === "call"} onClick={() => void act("call")}>
                  call {usd(amount)}
                </button>
                <button
                  type="button"
                  className="btn btn-fade"
                  disabled={acting !== null || drop !== "none"}
                  aria-busy={acting === "fade"}
                  onClick={() => void act("fade")}
                >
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
                <p className="ticket-note db-error" role="alert">
                  {actError}
                </p>
              ) : (
                <p className="ticket-note">
                  {drop !== "none" ? "a fade takes the whole card. " : ""}
                  {min > 0 ? `min ${usd(min)} · ` : ""}demo, no real money.
                </p>
              )}
            </div>
          )
        }
      />

      <ConvictionSplit callers={counts.callers} faders={counts.faders} />

      {take.legs.length > 0 && (
        <section className="tk-payoff" aria-label="what it pays">
          <div className="tk-amount">
            <span className="tk-amount-label">at</span>
            <Segmented
              label="amount"
              options={AMOUNTS.map((a) => ({ value: a, label: `$${a}`, disabled: a < min }))}
              value={amount}
              onChange={setAmount}
            />
          </div>
          {curve ? (
            <PayoffScrubber curve={curve} maxLossUsd={amount} describe={describeFor(take)} restMove={curve.kind === "moves" ? 20 : undefined} />
          ) : (
            kept && <p className="tk-note">dropping a leg puts the whole {usd(amount)} on {kept.label}. the most it loses is {usd(amount)}.</p>
          )}
        </section>
      )}

      {take.legs.length > 0 && <Verify takeId={take.id} amount={amount} drop={drop} />}

      <div className="tk-links">
        <button type="button" className="btn btn-fade tk-copy" onClick={() => void copyLink()}>
          {copied ? "link copied" : "copy link"}
        </button>
        {take.receiptId && (
          <a className="b-link" href={`/r/${encodeURIComponent(take.receiptId)}`}>
            the belief receipt
          </a>
        )}
      </div>
    </div>
  );
}

// --- Verify before signing -------------------------------------------------------------------------------------

type Verified = { key: string; plan: GuardVerificationResponse } | { key: string; error: string };

/** The guard preview for the amount, side and legs on show; it runs again whenever one of them (or the wallet) changes. */
function Verify({ takeId, amount, drop }: { takeId: string; amount: number; drop: Drop }) {
  const [side, setSide] = useState<"call" | "fade">("call");
  const wallet = useSolanaWallet();
  // A fade takes the whole card, so a dropped leg only shapes a call.
  const dropLeg = side === "call" && drop !== "none" ? drop : undefined;
  const key = [takeId, side, amount, dropLeg ?? "", wallet.address ?? ""].join("|");
  const [verified, setVerified] = useState<Verified | null>(null);

  useEffect(() => {
    let live = true;
    verifyTakePlan(takeId, {
      side,
      amountUsd: amount,
      ...(dropLeg ? { dropLeg } : {}),
      ...(wallet.address ? { walletAddress: wallet.address } : {}),
    }).then(
      (plan) => live && setVerified({ key, plan }),
      (e: unknown) => live && setVerified({ key, error: e instanceof PublicApiError && e.reason ? e.reason : "couldn't check this one right now." }),
    );
    return () => {
      live = false;
    };
  }, [key]); // the key is every input

  const current = verified?.key === key ? verified : null;
  const plan = current && "plan" in current ? current.plan : null;
  return (
    <section className="tk-verify" aria-labelledby="tk-verify-title" aria-busy={!current}>
      <div className="tk-verify-head">
        <h2 id="tk-verify-title" className="tk-h2">
          verify before signing
        </h2>
        <Segmented
          label="preview side"
          options={[
            { value: "call", label: "call" },
            { value: "fade", label: "fade" },
          ]}
          value={side}
          onChange={setSide}
        />
      </div>

      {!current && <p className="tk-note">checking with bluff's guards</p>}
      {current && "error" in current && (
        <p className="tk-note tone-loss" role="alert">
          {current.error}
        </p>
      )}
      {plan && (
        <>
          <div className="tk-verify-spend">
            <p className="tk-verify-figure num">
              {usd(plan.spendUsd, true)} of {usd(plan.requestedUsd, true)} {plan.side === "call" ? "called" : "faded"}
            </p>
            <p className="tk-note num">
              {usd(plan.remainderUsd, true)} stays in your wallet · max loss {usd(plan.maxLossUsd, true)}
              {side === "fade" && drop !== "none" ? " · a fade takes the whole card" : ""}
            </p>
          </div>
          {plan.legs.length > 0 && (
            <ul className="tk-verify-legs">
              {plan.legs.map((leg) => (
                <li key={leg.kind === "perp" ? `perp-${leg.symbol}` : `event-${leg.marketId}`}>
                  <span className="tk-verify-leg">
                    <span className="tk-verify-label">{leg.label}</span>
                    <span className="tk-verify-detail num">{legLine(leg)}</span>
                  </span>
                  <span className="tk-verify-amount num">{usd(leg.kind === "perp" ? leg.collateralUsd : leg.depositUsd, true)}</span>
                </li>
              ))}
            </ul>
          )}
          <ul className="tk-checks" aria-label="guard checks">
            {plan.checks.map((check) => (
              <li key={check.label} className={check.passed ? "tk-check-pass" : "tk-check-fail"}>
                <span className="tk-check-mark" role="img" aria-label={check.passed ? "passed" : "failed"}>
                  {check.passed ? "✓" : "✕"}
                </span>
                <span className="tk-check-what">
                  <span className="tk-check-label">{check.label}</span>
                  <span className="tk-check-detail">{check.detail}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className={`tk-verdict${plan.allowed ? "" : " tone-loss"}`}>
            {plan.allowed ? "bluff's guards would sign this." : `refused. ${plan.refusalReason ?? ""}`.trim()}
          </p>
        </>
      )}

      <p className="tk-note tk-verify-wallet">
        {wallet.address ? (
          <>
            <span>checking the usdc in {shortAddress(wallet.address)}.</span>
            <button type="button" className="b-link wc-btn" onClick={() => void wallet.disconnect()}>
              disconnect
            </button>
          </>
        ) : (
          <WalletConnect wallet={wallet} label="connect a wallet to check its usdc" />
        )}
      </p>
      <p className="tk-note">nothing is signed here. a live call quotes again when it executes.</p>
    </section>
  );
}

/** A leg's execution in words: "phoenix · 3 lots at $96,400 · 1x isolated", "jupiter · about 11.4 contracts at 44¢ · pays up to $11.00". */
function legLine(leg: GuardLeg): string {
  if (leg.kind === "perp") {
    const digits = leg.markUsd >= 1_000 ? 0 : 2;
    const mark = `$${leg.markUsd.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
    return `phoenix · ${leg.lots} ${leg.lots === 1 ? "lot" : "lots"} at ${mark} · ${leg.leverage}x isolated`;
  }
  const contracts = leg.estimatedContracts.toLocaleString("en-US", { maximumFractionDigits: 1 });
  return `jupiter · about ${contracts} contracts at ${leg.averagePriceCents}¢ · pays up to ${usd(leg.maxPayoutUsd, true)}`;
}
