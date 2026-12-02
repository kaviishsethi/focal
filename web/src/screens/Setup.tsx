// /setup: the one link a member opens, once. Five steps on one page:
//   1. sign in with their phone number (Privy), which makes their wallet
//   2. what Bluff should call them, since the iMessage line gets no display names
//   3. let Bluff act on their calls: Privy's addSigners with the server's signers, verbatim
//   4. add money (Apple Pay or Send USDC), or skip
//   5. done, back to the chat
// A member who comes back lands on the first step they haven't finished, so one who already has a
// name skips step 2.
// A link with ?t= (sent to a Telegram member or an iMessage email) ties that chat to the member right
// after sign in, once. A spent or expired one says so with the same centred hero as the other notes.
// Step 2 follows Bevel's "First Name Entry" (Appllama onb_besu7), as do Lyfta (onb_nsnsm) and Zest
// (onb_3pmb5): a centred question, one field with the keyboard up, continue disabled until it's a
// name. The button sits under the field, not at the bottom, so the keyboard never covers it.
// Step 3 follows Feenko's "Bank Connection Intro" (Appllama oth_gv11i): chip, a headline that
// states the boundary, a one-line subhead, three icon rows, one button and a caption.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError } from "../api.ts";
import { bounded, displayName, type ReadyState } from "../contract.ts";
import { positive } from "../money.ts";
import { useSession } from "../session.ts";
import { ActionBar, Hero, problem, SignIn, useApi, useSetupState } from "../ui.tsx";
import { AddFunds } from "./AddFunds.tsx";

type Step = "name" | "approve" | "add_money" | "done";

function firstUnfinished(state: ReadyState, skipped: boolean): Step {
  if (!state.displayName) return "name";
  if (state.signer !== "active") return "approve";
  if (!skipped && !(state.balanceUsd !== null && positive(state.balanceUsd))) return "add_money";
  return "done";
}

/** Sends the setup link's token once the member is signed in, and only once. */
function useChatLink(token: string | null, signedIn: boolean) {
  const api = useApi();
  const [status, setStatus] = useState<"linking" | "linked" | "expired" | "failed">(token ? "linking" : "linked");
  const sent = useRef(false);
  const send = () => {
    if (!token) return;
    sent.current = true;
    setStatus("linking");
    api.link(token).then(() => {
      setStatus("linked");
      // A spent token is no use on a reload.
      window.history.replaceState(null, "", "/setup");
    }, (e: unknown) => setStatus(e instanceof ApiError && e.status === 410 ? "expired" : "failed"));
  };
  useEffect(() => {
    if (signedIn && !sent.current) send();
  });
  return { status, retry: send };
}

export function Setup({ linkToken = null }: { linkToken?: string | null }) {
  const session = useSession();
  const { state, set, failed, reload } = useSetupState();
  const link = useChatLink(linkToken, session.address !== null);
  const [skipped, setSkipped] = useState(false);
  // Whether this visit started already set up: only then does Done link to /access.
  const [returning, setReturning] = useState<boolean | null>(null);

  if (state?.status === "not_ready") return <Hero title="bluff isn't set up yet" sub="try the link again in a bit." />;
  if (session.ready && !session.address) return <SignIn title="set up bluff" />;
  if (link.status === "expired") return <Hero title="that link's expired" sub="say call in the chat for a new one." />;
  if (link.status === "failed") {
    return (
      <Hero title="couldn't link your chat">
        <ActionBar label="try again" onPress={link.retry} error="couldn't reach bluff. try again." />
      </Hero>
    );
  }
  if (failed) {
    return (
      <Hero title="couldn't load your setup">
        <ActionBar label="try again" onPress={reload} error={failed} />
      </Hero>
    );
  }
  if (!state || link.status === "linking") return <main className="page" aria-busy="true" />;

  const step = firstUnfinished(state, skipped);
  if (returning === null) setReturning(step === "done");

  if (step === "name") return <Name state={state} onDone={set} />;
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
      // Ask the server first: a retry after a dropped response finds the signer already on, and
      // adding it again would give the wallet a second copy.
      let next = await api.signer();
      if (next.status === "ready" && next.signer !== "active") {
        // Privy adds to the wallet's signers, so a wrong one has to go first.
        if (next.signer === "mismatch") await session.removeSigners();
        await session.addSigners(state.signers);
        next = await api.signer();
      }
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

/** What Bluff should call the member. Prefilled with the name the server has, if any. */
export function Name({ state, onDone }: { state: ReadyState; onDone: (state: ReadyState) => void }) {
  const api = useApi();
  const [value, setValue] = useState(state.displayName ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = displayName(value);

  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (!name || busy) return;
    setError(null);
    setBusy(true);
    try {
      const next = await api.name(name);
      if (next.status !== "ready") throw new Error("not ready");
      onDone(next);
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page name-step">
      <form className="name-form" onSubmit={save}>
        <h1 className="name-question">
          <label htmlFor="display-name">what should bluff call you?</label>
        </h1>
        <input
          id="display-name"
          className="name-field"
          placeholder="sam"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={20}
          autoFocus
          autoComplete="given-name"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="done"
        />
        <button className="primary" type="submit" disabled={!name || busy} aria-busy={busy}>
          continue
        </button>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
    </main>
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
