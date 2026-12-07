// One screen: a big amount, quick chips, a payment-method pill, a keypad and one button.
// Follows Moonshot's Apple Pay deposit (oth_phxdt) and Phantom's Add Cash (oth_di5f7, oth_i2l9x).
// The method sheet follows Coinbase Wallet (oth_s3fg0), MetaMask (oth_eviv0) and Exodus
// (oth_bi6w6); Send USDC shows the address with a QR code and a copy button, like Exodus (oth_2nmy0).
import { useMemo, useState } from "react";
import { encode } from "uqr";
import { formatUsd, USDC_MINT } from "../money.ts";
import { useSession } from "../session.ts";
import { ActionBar } from "../ui.tsx";

type Method = "apple-pay" | "usdc";

const CHIPS = ["10", "25", "50", "100"];
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "back"];

/** Applies one keypad press to the typed amount: dollars and at most two decimals. */
export function press(amount: string, key: string): string {
  if (key === "back") return amount.length > 1 ? amount.slice(0, -1) : "0";
  if (key === ".") return amount.includes(".") ? amount : `${amount}.`;
  const [whole = "", frac] = amount.split(".");
  if (frac !== undefined) return frac.length >= 2 ? amount : amount + key;
  if (whole === "0") return key;
  return whole.length >= 5 ? amount : amount + key;
}

export function AddFunds({
  initialAmount,
  walletAddress,
  onClose,
  onSkip,
}: {
  initialAmount: string;
  walletAddress?: string | null;
  onClose: () => void;
  onSkip?: () => void;
}) {
  const session = useSession();
  const targetAddress = walletAddress ?? session.address;
  const [method, setMethod] = useState<Method>("apple-pay");
  const [picking, setPicking] = useState(false);
  const [amount, setAmount] = useState(initialAmount);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const clean = amount.replace(/\.$/, "");
  const zero = !/[1-9]/.test(clean);

  async function applePay() {
    setError(null);
    setBusy(true);
    try {
      await session.applePay(clean, targetAddress ?? undefined);
      onClose();
    } catch {
      setError("apple pay didn't finish.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!targetAddress) return;
    try {
      await navigator.clipboard.writeText(targetAddress);
      setCopied(true);
    } catch {
      setError("couldn't copy. press and hold the address instead.");
    }
  }

  return (
    <div className="sheet-page" role="dialog" aria-modal="true" aria-label="add money" onClick={onClose}>
      <div className="sheet-card" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <h1>Add money</h1>
          <button type="button" className="icon-button" aria-label="close" onClick={onClose}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </header>

        {method === "apple-pay" ? (
          <div className="sheet-body">
            <div className="amount-wrap">
              <p className="amount" data-testid="amount">
                ${amount}
              </p>
              <span className="amount-ccy">USDC</span>
            </div>
            <MethodPill method={method} onPress={() => setPicking(true)} />
            <div className="chips">
              {CHIPS.map((c) => (
                <button key={c} type="button" className={`chip${amount === c ? " chip-on" : ""}`} onClick={() => setAmount(c)}>
                  ${c}
                </button>
              ))}
            </div>
            <div className="keypad">
              {KEYS.map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-label={k === "back" ? "delete" : k}
                  onClick={() => setAmount((a) => press(a, k))}
                >
                  {k === "back" ? "⌫" : k}
                </button>
              ))}
            </div>
            <ActionBar
              label={zero ? "add money" : `add ${formatUsd(clean)}`}
              disabled={zero}
              busy={busy}
              onPress={applePay}
              error={error}
            >
              {onSkip && <Skip onPress={onSkip} />}
            </ActionBar>
          </div>
        ) : (
          <div className="sheet-body">
            <MethodPill method={method} onPress={() => setPicking(true)} />
            {targetAddress && <Receive address={targetAddress} />}
            <ActionBar label={copied ? "copied" : "copy address"} onPress={copy} error={error}>
              {onSkip && <Skip onPress={onSkip} label={copied ? "done" : "skip for now"} />}
            </ActionBar>
          </div>
        )}
      </div>

      {picking && (
        <div className="sheet-backdrop" onClick={(e) => { e.stopPropagation(); setPicking(false); }}>
          <div className="sheet" role="dialog" aria-label="payment method" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grabber" />
            <h2>Pay with</h2>
            <ul className="methods">
              <MethodRow
                title="Apple Pay"
                detail="Card in your wallet"
                selected={method === "apple-pay"}
                onPress={() => {
                  setMethod("apple-pay");
                  setPicking(false);
                }}
              />
              <MethodRow
                title="Send USDC"
                detail="From any Solana wallet"
                selected={method === "usdc"}
                onPress={() => {
                  setMethod("usdc");
                  setError(null);
                  setPicking(false);
                }}
              />
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

function Skip({ onPress, label = "skip for now" }: { onPress: () => void; label?: string }) {
  return (
    <button type="button" className="text-link" onClick={onPress}>
      {label}
    </button>
  );
}

function MethodPill({ method, onPress }: { method: Method; onPress: () => void }) {
  return (
    <button type="button" className="method-pill" aria-label="payment method" onClick={onPress}>
      {method === "apple-pay" ? "Apple Pay" : "Send USDC"}
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
        <path d="M7 10l5 5 5-5" />
      </svg>
    </button>
  );
}

function MethodRow(props: { title: string; detail: string; selected: boolean; onPress: () => void }) {
  return (
    <li>
      <button type="button" className="method-row" aria-pressed={props.selected} onClick={props.onPress}>
        <span>
          <span className="method-title">{props.title}</span>
          <span className="method-detail">{props.detail}</span>
        </span>
        {props.selected && (
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        )}
      </button>
    </li>
  );
}

/** The wallet address as a Solana Pay link, so a scanning wallet sends USDC rather than SOL. */
function Receive({ address }: { address: string }) {
  const qr = useMemo(() => encode(`solana:${address}?spl-token=${USDC_MINT}`, { border: 2 }), [address]);
  const path = useMemo(() => {
    let d = "";
    qr.data.forEach((row, y) => row.forEach((on, x) => on && (d += `M${x} ${y}h1v1h-1z`)));
    return d;
  }, [qr]);
  return (
    <div className="receive">
      <svg className="qr" viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label="qr code for your address">
        <rect width={qr.size} height={qr.size} fill="#EFECE4" />
        <path d={path} fill="#111312" shapeRendering="crispEdges" />
      </svg>
      <p className="address">{address}</p>
      <p className="receive-hint">send usdc on solana to this address.</p>
    </div>
  );
}
