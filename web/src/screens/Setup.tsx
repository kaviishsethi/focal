// /setup: the one link a member opens, once. Five steps on one page:
//   1. sign in with their phone number (Privy), which makes their wallet
//   2. what focal should call them, since the iMessage line gets no display names
//   3. let focal act on their calls: Privy's addSigners with the server's signers, verbatim
//   4. add money (Apple Pay or Send USDC), or skip
//   5. done, back to the chat
// A member who comes back lands on the first step they haven't finished, so one who already has a
// name skips step 2.
// A link with ?t= (sent privately to a Telegram member or an iMessage email) can tie that chat to the
// member, but never silently: after sign in the page says whose chat it is ("…1234 on telegram") and
// links only on the member's tap, with a "not me" way out. That screen follows Popl's "Partner
// Connection" (Appllama oth_zw7vf): a title, one line saying what linking does, one primary button and
// an exit. Success follows PiyoLog's "Google Link Success" (onb_nja2s): a short confirmation card with
// ok over the page, then the usual steps. A spent or expired link says so with the centred hero.
// Step 2 follows Bevel's "First Name Entry" (Appllama onb_besu7), as do Lyfta (onb_nsnsm) and Zest
// (onb_3pmb5): a centred question, one field with the keyboard up, continue disabled until it's a
// name. The button sits under the field, not at the bottom, so the keyboard never covers it.
// Step 3 follows Feenko's "Bank Connection Intro" (Appllama oth_gv11i): chip, a headline that
// states the boundary, a one-line subhead, three icon rows, one button and a caption.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError } from "../api.ts";
import { WalletControl } from "../components/WalletImportSheet.tsx";
import { bounded, displayName, type LinkPreview, type ReadyState, type SetupContact, type SetupState } from "../contract.ts";
import { positive } from "../money.ts";
import { useSession } from "../session.ts";
import { ActionBar, Hero, problem, SignIn, useApi, useSetupState } from "../ui.tsx";
import { AddFunds } from "./AddFunds.tsx";

type Step = "name" | "approve" | "add_money" | "done";

/** Normalizes a ?fund= query amount to a positive dollar string matching AddFunds' keypad, or null. */
export function parseFundAmount(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [wholeRaw = "0", frac] = trimmed.split(".");
  const whole = wholeRaw.replace(/^0+(?=\d)/, "");
  const normalized = frac !== undefined ? `${whole}.${frac}` : whole;
  return Number(normalized) > 0 ? normalized : null;
}

function firstUnfinished(state: ReadyState, skipped: boolean, requestedFund: string | null): Step {
  if (!state.displayName) return "name";
  if (state.signer !== "active") return "approve";
  if (!skipped && (requestedFund !== null || !(state.balanceUsd !== null && positive(state.balanceUsd)))) return "add_money";
  return "done";
}

type ChatLink =
  | { status: "none" | "checking" | "linking" | "expired" | "failed" }
  | { status: "confirm" | "linked"; preview: LinkPreview };

function useSetupContact(): SetupContact | null {
  const api = useApi();
  const [contact, setContact] = useState<SetupContact | null>(null);
  useEffect(() => {
    let alive = true;
    api.contact().then(
      (c) => {
        if (alive) setContact(c);
      },
      () => {
        // Optional contact hint: never block setup if unreachable.
      },
    );
    return () => {
      alive = false;
    };
  }, [api]);
  return contact;
}

/**
 * A setup link's token: once the member is signed in, asks whose chat it is for, then waits for the
 * member's confirm before linking. Nothing is linked without that tap.
 */
function useChatLink(
  token: string | null,
  signedIn: boolean,
  onLinked: (next: SetupState, app: LinkPreview["app"]) => void,
) {
  const api = useApi();
  const [link, setLink] = useState<ChatLink>({ status: token ? "checking" : "none" });
  const asked = useRef(false);
  const fail = (e: unknown) => setLink({ status: e instanceof ApiError && e.status === 410 ? "expired" : "failed" });
  const drop = () => {
    // A spent or declined token is no use on a reload.
    window.history.replaceState(null, "", "/setup");
  };
  const check = () => {
    if (!token) return;
    asked.current = true;
    setLink({ status: "checking" });
    api.linkPreview(token).then((preview) => setLink({ status: "confirm", preview }), fail);
  };
  useEffect(() => {
    if (signedIn && !asked.current) check();
  });
  return {
    link,
    retry: check,
    confirm(preview: LinkPreview) {
      if (!token) return;
      setLink({ status: "linking" });
      api.link(token).then((next) => {
        drop();
        onLinked(next, preview.app);
        setLink({ status: "linked", preview });
      }, fail);
    },
    decline() {
      drop();
      setLink({ status: "none" });
    },
    dismiss: () => setLink({ status: "none" }),
  };
}

export function Setup({ linkToken = null, fundAmount = null }: { linkToken?: string | null; fundAmount?: string | null }) {
  const session = useSession();
  const { state, set, failed, reload } = useSetupState();
  const contact = useSetupContact();
  const requestedFund = parseFundAmount(fundAmount);
  const [linkedApp, setLinkedApp] = useState<LinkPreview["app"] | null>(null);
  const chat = useChatLink(linkToken, session.address !== null, (next, app) => {
    setLinkedApp(app);
    set(next);
  });
  const { link } = chat;
  const [skipped, setSkipped] = useState(false);
  // Whether this visit started already set up: only then does Done link to /access.
  const [returning, setReturning] = useState<boolean | null>(null);

  if (state?.status === "not_ready") return <Hero title="focal isn’t set up yet" sub="Try the link again in a bit." />;
  if (session.ready && !session.address) {
    if (linkToken) return <SignIn title="Set up focal" />;
    if (requestedFund) return <SignIn title="Add money" />;
    return <SetupStart contact={contact} />;
  }
  if (link.status === "expired") return <Hero title="That link’s expired" sub="Say call in the chat for a new one." />;
  if (link.status === "failed") {
    return (
      <Hero title="Couldn’t link your chat">
        <ActionBar label="Try again" onPress={chat.retry} error="Couldn’t reach focal. Try again." />
      </Hero>
    );
  }
  if (link.status === "confirm") {
    const { app, label } = link.preview;
    const name = appName(app);
    const help = app === "telegram"
      ? `Connect ${label} to this wallet. You’ll confirm call and fade amounts in your Telegram group.`
      : `${label} on ${name} will call and fade from this wallet.`;
    return (
      <Hero title={`Link ${name}`} sub={help}>
        <ActionBar label={app === "telegram" ? "Link Telegram" : "Link it"} onPress={() => chat.confirm(link.preview)} error={null}>
          <button type="button" className="text-link" onClick={chat.decline}>
            Not me
          </button>
        </ActionBar>
      </Hero>
    );
  }
  if (failed) {
    return (
      <Hero title="Couldn’t load your setup">
        <ActionBar label="Try again" onPress={reload} error={failed} />
      </Hero>
    );
  }
  if (!state || link.status === "checking" || link.status === "linking") return <main className="page" aria-busy="true" />;

  const step = firstUnfinished(state, skipped, requestedFund);
  if (returning === null) setReturning(step === "done");
  const finishFunding = () => {
    if (requestedFund !== null) window.history.replaceState(null, "", "/setup");
    setSkipped(true);
  };
  const backLink = chatBackLink(contact, linkedApp);
  const linked = link.status === "linked" && (
    <div className="alert-backdrop">
      <div className="alert" role="alertdialog" aria-modal="true" aria-labelledby="linked-title">
        <h2 id="linked-title">{appName(link.preview.app)} linked</h2>
        <p>{`${link.preview.label} can call and fade from this wallet now.`}</p>
        <button type="button" className="alert-ok" onClick={chat.dismiss} autoFocus>
          OK
        </button>
      </div>
    </div>
  );

  let page: ReactNode;
  if (step === "name") page = <Name state={state} onDone={set} />;
  else if (step === "approve") page = <Approve state={state} onDone={set} />;
  else if (step === "add_money") {
    page = (
      <AddFunds
        initialAmount={requestedFund ?? "25"}
        walletAddress={state.walletAddress}
        onClose={finishFunding}
        onSkip={finishFunding}
      />
    );
  } else {
    page = (
      <Hero title="You’re set." sub="Back to the chat.">
        <div className="setup-done-actions">
          <a className="primary hero-cta" href="/dashboard">
            Open dashboard
          </a>
          {backLink && (
            <a
              className="secondary hero-cta"
              href={backLink.href}
              target={backLink.external ? "_blank" : undefined}
              rel={backLink.external ? "noreferrer" : undefined}
            >
              {backLink.label}
            </a>
          )}
        </div>
        <WalletControl state={state} onChange={set} />
        {returning && (
          <a className="text-link hero-link" href="/access">
            Pause or remove focal
          </a>
        )}
      </Hero>
    );
  }
  return (
    <>
      {page}
      {linked}
    </>
  );
}

function chatBackLink(
  contact: SetupContact | null,
  preferredApp: LinkPreview["app"] | null,
): { label: string; href: string; external: boolean } | null {
  if (preferredApp === "telegram" && contact?.telegram.username) {
    return { label: "Back to Telegram", href: `https://t.me/${encodeURIComponent(contact.telegram.username)}`, external: true };
  }
  if (contact?.imessage.handle) {
    return { label: "Back to iMessage", href: `sms:${encodeURIComponent(contact.imessage.handle)}`, external: false };
  }
  if (contact?.imessage.enabled) {
    return { label: "Back to iMessage", href: "sms:", external: false };
  }
  if (contact?.telegram.username) {
    return { label: "Back to Telegram", href: `https://t.me/${encodeURIComponent(contact.telegram.username)}`, external: true };
  }
  return null;
}

/**
 * Bare /setup (without ?t=): mirrors the real two-step onboarding flow—first text "setup" to focal
 * on iMessage (Photon) or Telegram, then sign in with Privy to create or import a Solana wallet.
 */
function SetupStart({ contact }: { contact: SetupContact | null }) {
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signIn() {
    setError(null);
    setBusy(true);
    try {
      if (!(await session.signIn())) setError("Sign in didn’t finish. Try again.");
    } catch {
      setError("Sign in didn’t finish. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const imessageHandle = contact?.imessage.handle ?? null;
  const telegramUsername = contact?.telegram.username ?? null;
  const smsHref = imessageHandle ? `sms:${encodeURIComponent(imessageHandle)}?&body=setup` : "sms:?&body=setup";

  return (
    <Hero title="Set up focal" sub="Text setup to focal, then connect your wallet with Privy.">
      <ol className="setup-steps" aria-label="How setup works">
        <li className="setup-step">
          <span className="setup-step-num" aria-hidden="true">1</span>
          <div className="setup-step-body">
            <h2 className="setup-step-title">Text “setup” to focal</h2>
            <p className="setup-step-sub">
              Telegram and Apple ID chats get a private link back. iMessage phone numbers can jump straight to step 2.
            </p>
            <div className="setup-channels">
              <a className="setup-channel" href={smsHref}>
                <span>{imessageHandle ? "Text focal on iMessage" : "Open iMessage"}</span>
                <span className="setup-channel-meta">{imessageHandle ?? "Send “setup”"}</span>
              </a>
              {telegramUsername && (
                <a
                  className="setup-channel"
                  href={`https://t.me/${encodeURIComponent(telegramUsername)}?start=setup`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <span>Open Telegram</span>
                  <span className="setup-channel-meta">@{telegramUsername}</span>
                </a>
              )}
            </div>
          </div>
        </li>
        <li className="setup-step">
          <span className="setup-step-num" aria-hidden="true">2</span>
          <div className="setup-step-body">
            <h2 className="setup-step-title">Connect your wallet with Privy</h2>
            <p className="setup-step-sub">
              Sign in with the number you text focal from. Creates a non-custodial Solana wallet, or lets you import your own.
            </p>
          </div>
        </li>
      </ol>
      <ActionBar
        label="Sign in with your number"
        busy={busy}
        onPress={signIn}
        error={error}
        note="You can import an existing Solana wallet right after sign-in."
      />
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
      setError("focal’s setup isn’t right yet. Try again later.");
      return;
    }
    setBusy(true);
    try {
      // Ask the server first: a retry after a dropped response finds the signer already on, and
      // adding it again would give the wallet a second copy.
      let next = await api.signer();
      if (next.status === "ready" && next.signer !== "active") {
        const target = next.walletAddress ?? state.walletAddress ?? undefined;
        // Privy adds to the wallet's signers, so a wrong one has to go first.
        if (next.signer === "mismatch") await session.removeSigners(target);
        await session.addSigners(state.signers, target);
        next = await api.signer();
      }
      if (next.status !== "ready" || next.signer !== "active") throw new Error("signer not active");
      onDone(next);
    } catch (e) {
      setError(e instanceof Error && e.message === "signer not active" ? "That didn’t take. Try again." : problem(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Hero title="focal moves money only when you say so" sub="You call it in the chat. focal does the rest.">
      <ul className="promises">
        <Row icon={<path d="M5 6.5h14v9H10l-4 3v-3H5z" />}>Only on your “call” or “fade” in the chat</Row>
        <Row icon={<path d="M12 4v16M8 8.5c0-1.7 1.8-2.5 4-2.5s4 .8 4 2.5-1.8 2.3-4 2.9-4 1.3-4 3.1 1.8 2.5 4 2.5 4-.8 4-2.5" />}>
          Never more than the amount you say
        </Row>
        <Row icon={<path d="M9 6v12M15 6v12" />}>Pause or remove focal anytime</Row>
      </ul>
      <WalletControl state={state} onChange={onDone} />
      <ActionBar label="Let focal act on my calls" busy={busy} onPress={approve} error={error} note="Your wallet stays yours, secured by Privy." />
    </Hero>
  );
}

/** What focal should call the member. Prefilled with the name the server has, if any. */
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
          <label htmlFor="display-name">What should focal call you?</label>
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
          Continue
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

/** A chat app's own name: "Telegram", "iMessage". */
function appName(app: string): string {
  if (app === "imessage") return "iMessage";
  return app.charAt(0).toUpperCase() + app.slice(1);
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
