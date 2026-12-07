// The vault: confirm-only made visible. A policy terminal runs the four checks every trade passes, in order, once the
// band scrolls into view (and again on "Replay check"); once all four pass, the receipt feeds out of the slot under
// the terminal (on first paint, and without motion, it already hangs there whole). Beside
// it, a preview of the Access switch: turning it off pauses this page's motion, a tactile stand-in for revoking focal's
// signer, with the real control one link away. Each check names a real rule: the program allowlist and amount cap in
// server/src/wallets/policy.ts and sign.ts, the member's own Privy wallet, and the Solana receipt.
// The theatre, all transform, clip-path and stroke-dashoffset: a luminous pulse dot rides the progress bar's leading
// edge; each row's spinner gives way to a check that draws itself on a spring pop as its status rolls in; then the
// slot lights and the sawtooth slip feeds out, settling on a spring, its lines printing one by one and its dots
// blooming last. The switch's knob stretches under a press and its status pill ripples on every flip.
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { motion } from "motion/react";
import { canMove, SPRING_UI } from "../lib/motion.ts";
import { ReceiptCard, type Receipt } from "./ChatStage.tsx";

const CHECKS = [
  { what: "Venue allowlisted (Jupiter · Phoenix)", done: "✓ verified" },
  { what: "Amount ≤ what you typed ($100.00)", done: "✓ enforced" },
  { what: "Non-custodial Privy policy active", done: "✓ signed" },
  { what: "Solana on-chain receipt stamped", done: "✓ settled · $99.82" },
] as const;

/** How long each check takes to clear. */
const CHECK_MS = 620;

const RECEIPT: Receipt = {
  lines: [
    ["you typed", "invest 100"],
    ["cap enforced", "$100.00"],
    ["signed by", "your Privy wallet"],
  ],
  total: ["Filled", "$99.82"],
  tx: "5Hq8…v9Ta",
  dots: 3,
  stamp: "7 Dec · 9:02 AM",
};

export function PolicyVault({ paused = false }: { paused?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  // How many checks have cleared. Whole on first paint; a browser that can animate runs them once on arrival.
  const [step, setStep] = useState<number>(CHECKS.length);
  const [armed, setArmed] = useState(false);
  const running = step < CHECKS.length;

  useEffect(() => {
    const el = root.current;
    if (!el || !canMove()) return;
    setArmed(true);
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setStep(0);
        io.disconnect();
      },
      { threshold: 0.45 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!running || paused) return;
    const t = window.setTimeout(() => setStep((s) => s + 1), CHECK_MS);
    return () => window.clearTimeout(t);
  }, [step, running, paused]);

  function replay() {
    if (!canMove()) return;
    setStep(0);
  }

  return (
    <div ref={root} className="vault-stack">
      <div className="vault-term" role="group" aria-label="Policy check" data-running={running || undefined}>
        <div className="vault-term-head">
          <span className="vault-term-title">
            <span className="vault-dot" aria-hidden="true" />
            policy check · <span className="num">invest 100</span>
          </span>
          <span className="vault-term-state num">{running ? `checking ${step + 1} of ${CHECKS.length}` : `${CHECKS.length} of ${CHECKS.length} passed`}</span>
        </div>
        <ol className="vault-checks">
          {CHECKS.map((c, i) => {
            const state = i < step ? "done" : i === step ? "run" : "wait";
            return (
              <li key={c.what} data-state={state}>
                <span className="vault-glyph" aria-hidden="true">
                  {state === "done" ? (
                    <svg viewBox="0 0 16 16" width="16" height="16">
                      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" pathLength={1} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  ) : (
                    <span className="vault-spin" />
                  )}
                </span>
                <span className="vault-what">{c.what}</span>
                <span key={state} className="vault-status num">
                  {state === "done" ? c.done : state === "run" ? "checking…" : "queued"}
                </span>
              </li>
            );
          })}
        </ol>
        <div className="vault-term-foot">
          <span className="vault-bar" aria-hidden="true" style={{ "--p": step / CHECKS.length } as CSSProperties}>
            <span className="vault-bar-fill" />
            <span className="vault-bar-head" />
          </span>
          {armed && (
            <button type="button" className="vault-replay" onClick={replay} disabled={running}>
              Replay check
            </button>
          )}
        </div>
      </div>
      <div className="vault-print" data-printed={!running || undefined}>
        <span className="vault-mouth" aria-hidden="true" />
        <ReceiptCard receipt={RECEIPT} className="vault-receipt" />
      </div>
    </div>
  );
}

/**
 * A preview of /access's switch. Off, it pauses this page's motion and says so; the link goes to the real one, which
 * stops focal signing for your wallet.
 */
export function AccessSwitch({ paused, onChange }: { paused: boolean; onChange: (paused: boolean) => void }) {
  const label = useId();
  const on = !paused;
  // Flips since load: each one ripples the status pill once. None on first paint.
  const [flips, setFlips] = useState(0);
  return (
    <div className="access" data-on={on || undefined}>
      <div className="access-row">
        <span className="access-what">
          <span className="access-label" id={label}>
            focal can sign
          </span>
          <span className="access-state">{on ? "Only on trades you confirm." : "Paused. Nothing signs until you switch it back."}</span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby={label}
          className="access-switch"
          onClick={() => {
            setFlips((f) => f + 1);
            onChange(on);
          }}
        >
          <motion.span layout className="access-knob" transition={SPRING_UI}>
            <span className="access-knob-face" />
          </motion.span>
        </button>
      </div>
      <div className="access-meta">
        <span className="access-badge" data-on={on || undefined}>
          {flips > 0 && <span key={flips} className="access-ripple" aria-hidden="true" />}
          <span className="access-badge-dot" aria-hidden="true" />
          {on ? "Active" : "Paused (preview)"}
        </span>
        <span className="access-note">This preview pauses the page&rsquo;s motion. The real switch lives in Access.</span>
      </div>
      <a className="arrow-link access-link" href="/access">
        Manage in Access →
      </a>
    </div>
  );
}
