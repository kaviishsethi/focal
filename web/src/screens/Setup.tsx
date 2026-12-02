// /setup: the one link a member opens, once. Four steps on one page:
//   1. sign in with their phone number (Privy), which makes their wallet
//   2. let Bluff act on their calls: Privy's addSigners with the server's signers, verbatim
//   3. add money (Apple Pay or Send USDC), or skip
//   4. done, back to the chat
// A member who comes back lands on the first step they haven't finished.
// Step 2 follows Feenko's "Bank Connection Intro" (Appllama oth_gv11i): chip, a headline that
// states the boundary, a one-line subhead, three icon rows, one button and a caption.
import { useState, type ReactNode } from "react";
import { bounded, type ReadyState } from "../contract.ts";
import { positive } from "../money.ts";
import { useSession } from "../session.ts";
import { ActionBar, Hero, problem, SignIn, useApi, useSetupState } from "../ui.tsx";
import { AddFunds } from "./AddFunds.tsx";

type Step = "approve" | "add_money" | "done";

function firstUnfinished(state: ReadyState, skipped: boolean): Step {
  if (state.signer !== "active") return "approve";
  if (!skipped && !(state.balanceUsd !== null && positive(state.balanceUsd))) return "add_money";
  return "done";
}

export function Setup() {
  const session = useSession();
  const { state, set, failed, reload } = useSetupState();
  const [skipped, setSkipped] = useState(false);
  // Whether this visit started already set up: only then does Done link to /access.
  const [returning, setReturning] = useState<boolean | null>(null);

  if (state?.status === "not_ready") return <Hero title="bluff isn't set up yet" sub="try the link again in a bit." />;
  if (session.ready && !session.address) return <SignIn title="set up bluff" />;
  if (failed) {
    return (
      <Hero title="couldn't load your setup">
        <ActionBar label="try again" onPress={reload} error={failed} />
      </Hero>
    );
  }
  if (!state) return <main className="page" aria-busy="true" />;

  const step = firstUnfinished(state, skipped);
  if (returning === null) setReturning(step === "done");

  if (step === "approve") return <Approve state={state} onDone={set} />;
  if (step === "add_money") return <AddFunds initialAmount="25" onClose={() => setSkipped(true)} onSkip={() => setSkipped(true)} />;
  return (
    <Hero title="you're set." sub="back to the chat.">
      {returning && (
        <a className="text-link hero-link" href="/access">
          pause or remove bluff
        </a>
      )}
    </Hero>
  );
}

function Approve({ state, onDone }: { state: ReadyState; onDone: (state: ReadyState) => void }) {
  const session = useSession();
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function approve() {
    setError(null);
    // Privy treats a signer without a policy as unlimited: never add one.
    if (!bounded(state.signers)) {
      setError("bluff's setup isn't right yet. try again later.");
      return;
    }
    setBusy(true);
    try {
      // Privy adds to the wallet's signers, so a wrong one has to go first.
      if (state.signer === "mismatch") await session.removeSigners();
      await session.addSigners(state.signers);
      const next = await api.signer();
      if (next.status !== "ready" || next.signer !== "active") throw new Error("signer not active");
      onDone(next);
    } catch (e) {
      setError(e instanceof Error && e.message === "signer not active" ? "that didn't take. try again." : problem(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Hero title="bluff moves money only when you say so" sub="you call it in the chat. bluff does the rest.">
      <ul className="promises">
        <Row icon={<path d="M5 6.5h14v9H10l-4 3v-3H5z" />}>only on your “call” or “pay” in the chat</Row>
        <Row icon={<path d="M12 4v16M8 8.5c0-1.7 1.8-2.5 4-2.5s4 .8 4 2.5-1.8 2.3-4 2.9-4 1.3-4 3.1 1.8 2.5 4 2.5 4-.8 4-2.5" />}>
          never more than the amount you say
        </Row>
        <Row icon={<path d="M9 6v12M15 6v12" />}>pause or remove bluff anytime</Row>
      </ul>
      <ActionBar label="let bluff act on my calls" busy={busy} onPress={approve} error={error} note="your wallet stays yours, secured by privy." />
    </Hero>
  );
}

function Row({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="promise">
      <span className="promise-icon">
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
          {icon}
        </svg>
      </span>
      <span>{children}</span>
    </li>
  );
}
