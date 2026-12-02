// One screen: the bill, your share, everyone's status, one Pay button and a "paid another way"
// link. Follows Partiful's payment options (oth_qxt6t), Splitwise's group and expense views
// (oth_t5vld, oth_qlinv, oth_zdsjb) and Budget's split history (oth_35ojn).
import { useCallback, useEffect, useState } from "react";
import type { ShareStatus, SplitView } from "../contract.ts";
import { baseUnitsToCentsUp, formatUsd, toBaseUnits, USDC_DECIMALS } from "../money.ts";
import { useSession } from "../session.ts";
import { buildSplitTransfer } from "../transfer.ts";
import { ActionBar, Header, problem, Toast, useApi } from "../ui.tsx";
import { AddFunds } from "./AddFunds.tsx";

const STATUS: Record<ShareStatus, string> = { owes: "owes", paid: "paid", payer: "paid the bill" };

export function SplitPage({ splitId }: { splitId: string }) {
  const session = useSession();
  const api = useApi();
  const [split, setSplit] = useState<SplitView | null>(null);
  const [loadFailed, setLoadFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [funding, setFunding] = useState<string | null>(null);

  // Signing in changes what the server can tell us (`you` and `pay`), so reload on it.
  useEffect(() => {
    api.getSplit(splitId).then(setSplit, (e: unknown) => setLoadFailed(problem(e)));
  }, [api, splitId, session.address]);

  const owes = split?.you?.status === "owes" && split.pay !== null;
  const refreshBalance = useCallback(async () => {
    const b = await session.usdcBalance();
    setBalance(b);
    return b;
  }, [session]);
  useEffect(() => {
    if (owes && session.address) refreshBalance().catch(() => setBalance(null));
  }, [owes, session.address, refreshBalance]);

  if (!split) {
    return (
      <main className="page">
        <Header />
        {loadFailed && <p className="page-note">{loadFailed}</p>}
      </main>
    );
  }

  const { you, pay } = split;
  const needed = owes && pay ? toBaseUnits(pay.amountUsd, USDC_DECIMALS) : 0n;
  const short = owes && balance !== null && balance < needed;
  const openFunding = (have: bigint) => setFunding(baseUnitsToCentsUp(needed - have, USDC_DECIMALS));
  const everyonePaid = split.people.every((p) => p.status !== "owes");

  async function payShare() {
    setError(null);
    if (short && balance !== null) return openFunding(balance);
    setBusy(true);
    try {
      const owner = await session.signIn();
      if (!owner) return;
      if (!you || !pay) return; // just signed in: the reload shows the amount before money moves
      const have = await refreshBalance();
      if (have < needed) return openFunding(have);
      const transaction = await buildSplitTransfer({
        owner,
        pay,
        shareUsd: you.shareUsd,
        lifetime: await session.latestBlockhash(),
      });
      await session.signAndSend(transaction);
      setToast(`paid ${formatUsd(pay.amountUsd)} to ${split?.payerName}.`);
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  }

  async function paidElsewhere() {
    setError(null);
    setBusy(true);
    try {
      if (!(await session.signIn())) return;
      setSplit(await api.paidElsewhere(splitId));
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  }

  const showPay = you === null ? !everyonePaid : owes;
  const note =
    you?.status === "paid" ? "you're paid up." : you?.status === "payer" ? "you paid this one." : everyonePaid ? "everyone's paid." : undefined;

  return (
    <main className="page">
      <Header />
      <h1 className="split-title">{split.title}</h1>
      <p className="split-sub">
        {formatUsd(split.totalUsd)} · paid by {split.payerName}
      </p>

      {you && (
        <div className="share">
          <span className="share-label">your share</span>
          <span className="share-amount">{formatUsd(you.shareUsd)}</span>
        </div>
      )}

      <ul className="card people">
        {split.people.map((p) => (
          <li key={p.name} className="person">
            <span className="person-name">{p.name}</span>
            <span className="person-share">{formatUsd(p.shareUsd)}</span>
            <span className={`status status-${p.status}`}>{STATUS[p.status]}</span>
          </li>
        ))}
      </ul>

      {split.items && (
        <>
          <h2 className="section-title">items</h2>
          <ul className="card items">
            {split.items.map((item, i) => (
              <li key={i} className="item">
                <span className="item-label">{item.label}</span>
                <span className="item-amount">{formatUsd(item.amountUsd)}</span>
                <span className="item-who">{item.who.join(", ")}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      {showPay ? (
        <ActionBar
          label={!you || !pay ? "Pay your share" : short ? "Add funds" : `Pay ${formatUsd(pay.amountUsd)}`}
          busy={busy}
          onPress={payShare}
          error={error}
        >
          <button type="button" className="text-link" disabled={busy} onClick={paidElsewhere}>
            paid another way
          </button>
        </ActionBar>
      ) : (
        <ActionBar note={note} error={error} />
      )}

      <Toast
        message={toast}
        onDone={() => {
          setToast(null);
          // The server marks the share paid in `people` once it sees the reference on-chain.
          setSplit((s) => (s && s.you ? { ...s, you: { ...s.you, status: "paid" }, pay: null } : s));
        }}
      />
      {funding !== null && (
        <AddFunds
          initialAmount={funding}
          onClose={() => {
            setFunding(null);
            refreshBalance().catch(() => setBalance(null));
          }}
        />
      )}
    </main>
  );
}
