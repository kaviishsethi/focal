// /demo: live playable group chat (left) beside the live scoreboard, rivalries, market nudges, and the group's tab (right).
// Everything shown comes back from the server sandbox; nothing is fabricated in the browser.
import { useEffect, useRef, useState } from "react";
import avatar from "../../../docs/brand/bluff-avatar.svg";
import { ApiError } from "../api.ts";
import { BrandHeader } from "../components/BrandHeader.tsx";
import { ConvictionTicket, type TicketLeg } from "../components/ConvictionTicket.tsx";
import {
  fetchDemoState,
  moveDemoMarket,
  payDemoSettlement,
  PublicApiError,
  resetDemo,
  sendDemoMessage,
  sendDemoReaction,
  type DemoMarketMove,
  type DemoMessage,
  type DemoStateResponse,
  type DemoTabBalance,
  type DemoTabPendingSettlement,
  type DemoTabState,
  type PublicBoardResponse,
} from "../public-api.ts";
import "../demo.css";

type Pane = "chat" | "side";
type SideTab = "board" | "markets" | "receipts" | "tabs";
type DemoMember = DemoStateResponse["members"][number];

const QUICK_LINES = [
  "sol rips past 250 this week",
  "the fed cuts in december",
  "split 84 4 ways for dinner",
  "send jo $15 for coffee",
  "tabs",
] as const;

/** The side views, in the mobile bar's order after chat. */
const MOBILE_SIDE_TABS = ["board", "markets", "receipts", "tabs"] as const;

const NUDGE_SYMBOLS = ["NVDA", "BTC", "SOL"] as const;

export function Demo() {
  const [data, setData] = useState<DemoStateResponse | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pane, setPane] = useState<Pane>("chat");
  const [tab, setTab] = useState<SideTab>("board");
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<string | undefined>(undefined);
  const [loads, setLoads] = useState(0);
  const thread = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    setFailure(null);
    fetchDemoState().then(
      (next) => {
        if (live) setData(next);
      },
      (e: unknown) => {
        if (live) setFailure(problem(e));
      },
    );
    return () => {
      live = false;
    };
  }, [loads]);

  const messages = data?.messages ?? [];
  useEffect(() => {
    const el = thread.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, busy]);

  const member = data?.members.find((m) => m.id === selectedId) ?? data?.members[0] ?? null;
  const byId = new Map(messages.map((m) => [m.id, m]));
  const replyTarget = replyTo ? byId.get(replyTo) : undefined;

  async function run(work: () => Promise<DemoStateResponse>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setFailure(null);
    try {
      setData(await work());
      return true;
    } catch (e) {
      setFailure(problem(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Sends as the selected friend, or as `as` (who then becomes the selected friend). */
  async function send(text: string, replyToId?: string, as?: DemoMember) {
    const speaker = as ?? member;
    if (!speaker || busy) return;
    const body = text.trim();
    if (!body) return;
    if (as) setSelectedId(as.id);
    const sent = await run(() =>
      sendDemoMessage({ memberId: speaker.id, text: body, ...(replyToId ? { replyTo: replyToId } : {}) }),
    );
    if (sent) {
      setDraft("");
      setReplyTo(undefined);
    }
  }

  const react = (messageId: string, emoji: string) => {
    if (!member) return;
    void run(() => sendDemoReaction({ memberId: member.id, messageId, emoji }));
  };

  const move = (action: DemoMarketMove) => void run(() => moveDemoMarket(action));

  const pay = (settlementId: string) => void run(() => payDemoSettlement(settlementId));

  return (
    <div className="dm brand">
      <BrandHeader links={data ? [{ label: "full board", href: `/g/${encodeURIComponent(data.groupId)}` }] : []} />

      <main className="dm-main">
        {!data && !failure && (
          <p className="dm-state" aria-busy="true">
            waking up the group…
          </p>
        )}

        {failure && !data && (
          <div className="dm-state">
            <p className="dm-error" role="alert">
              {failure}
            </p>
            <button className="btn btn-fade" type="button" onClick={() => setLoads((n) => n + 1)}>
              try again
            </button>
          </div>
        )}

        {data && (
          <>
            <div className="dm-subbar">
              <p className="dm-note">demo · no real money</p>
              <button type="button" className="dm-reset" disabled={busy} onClick={() => void run(resetDemo)}>
                reset demo
              </button>
            </div>

            {failure && (
              <p className="dm-error" role="alert">
                {failure}
              </p>
            )}

            <div className="dm-mobile-tabs" role="tablist" aria-label="demo views">
              <button type="button" role="tab" aria-selected={pane === "chat"} onClick={() => setPane("chat")}>
                chat
              </button>
              {MOBILE_SIDE_TABS.map((id) => (
                <button
                  type="button"
                  role="tab"
                  key={id}
                  aria-selected={pane === "side" && tab === id}
                  onClick={() => {
                    setTab(id);
                    setPane("side");
                  }}
                >
                  {id}
                </button>
              ))}
            </div>

            <div className="dm-shell" data-pane={pane}>
              <section className="dm-chat" aria-label="harbor crew group chat">
                <header className="dm-chat-head">
                  <div className="dm-chat-top">
                    <div className="dm-chat-id">
                      <img src={avatar} alt="" width={32} height={32} />
                      <div>
                        <h1 className="dm-chat-title">harbor crew</h1>
                        <p className="dm-chat-sub">one bluff wallet per friend — trade takes, split tabs, or send dollars in chat.</p>
                      </div>
                    </div>
                  </div>
                  <div className="dm-who" role="group" aria-label="talking as">
                    <span className="dm-who-label">wallet:</span>
                    {data.members.map((option) => (
                      <button
                        type="button"
                        className="dm-member"
                        key={option.id}
                        aria-pressed={option.id === member?.id}
                        onClick={() => setSelectedId(option.id)}
                      >
                        <span>{option.name}</span>
                        <span className="dm-member-bal num">{formatWalletBalance(option.balanceUsd)}</span>
                      </button>
                    ))}
                  </div>
                </header>

                <div className="dm-scroll" ref={thread}>
                  {messages.length === 0 && <p className="dm-empty">no messages yet. say something.</p>}
                  {messages.map((message, idx) => {
                    const prev = messages[idx - 1];
                    const next = messages[idx + 1];
                    const samePrev = !message.isCard && prev && !prev.isCard && prev.senderId === message.senderId;
                    const sameNext = !message.isCard && next && !next.isCard && next.senderId === message.senderId;
                    return (
                      <ChatItem
                        key={message.id}
                        message={message}
                        mine={message.senderId === member?.id}
                        first={!samePrev}
                        last={!sameNext}
                        memberId={member?.id ?? ""}
                        replyTo={message.replyTo ? byId.get(message.replyTo) : undefined}
                        busy={busy}
                        onReact={(emoji) => react(message.id, emoji)}
                        onReply={() => {
                          setReplyTo(message.id);
                          input.current?.focus();
                        }}
                        onAction={(text) => void send(text, message.id)}
                        onPay={pay}
                      />
                    );
                  })}
                  {busy && <p className="dm-typing">bluff is reading…</p>}
                </div>

                <form
                  className="dm-composer"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void send(draft, replyTo);
                  }}
                >
                  {replyTarget && (
                    <div className="dm-reply-bar">
                      <span>
                        replying to <strong>{replyTarget.senderName}</strong> · {firstLine(replyTarget.text)}
                      </span>
                      <button type="button" className="dm-reply-cancel" aria-label="cancel reply" onClick={() => setReplyTo(undefined)}>
                        ×
                      </button>
                    </div>
                  )}
                  <div className="dm-quick-row" aria-label="examples">
                    {QUICK_LINES.map((take) => (
                      <button
                        type="button"
                        key={take}
                        className="dm-quick"
                        disabled={busy || !member}
                        onClick={() => void send(take)}
                      >
                        “{take}”
                      </button>
                    ))}
                  </div>
                  <div className="dm-composer-row">
                    <input
                      className="dm-input"
                      ref={input}
                      value={draft}
                      onChange={(event) => setDraft(event.target.value)}
                      placeholder={`text harbor crew as ${member?.name ?? "sam"}…`}
                      aria-label="message harbor crew"
                      autoComplete="off"
                    />
                    <button className="btn btn-ink dm-send" type="submit" disabled={busy || !draft.trim()}>
                      send
                    </button>
                  </div>
                </form>
              </section>

              <aside className="dm-side" aria-label="live group state">
                <div className="dm-side-tabs" role="tablist" aria-label="what bluff is tracking">
                  {(
                    [
                      { id: "board", label: "live board" },
                      { id: "markets", label: "markets" },
                      { id: "receipts", label: `receipts (${data.board.receipts.length})` },
                      { id: "tabs", label: "tabs" },
                    ] as const
                  ).map((item) => (
                    <button
                      type="button"
                      role="tab"
                      key={item.id}
                      className="dm-side-tab"
                      aria-selected={tab === item.id}
                      onClick={() => setTab(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {tab === "board" && <LiveBoard data={data} busy={busy} onMove={move} />}
                {tab === "markets" && <MarketsTab data={data} busy={busy} onMove={move} />}
                {tab === "receipts" && <ReceiptsTab board={data.board} />}
                {tab === "tabs" && (
                  <TabsTab
                    tab={data.tab}
                    members={data.members}
                    speaker={member}
                    busy={busy}
                    onSend={(text, as) => void send(text, undefined, as)}
                  />
                )}
              </aside>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

// ---------- Chat messages & real notched Conviction Cards ----------

interface ParsedCard {
  quote: string;
  read?: string;
  legs: TicketLeg[];
  min?: string;
  payoff?: string;
}

function parseCardMessage(text: string): ParsedCard | null {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^paper mode\./i.test(l) && !/^call \d+ · fade/i.test(l));
  if (lines.length < 2) return null;
  const quote = lines[0]!;
  let read: string | undefined;
  const legs: TicketLeg[] = [];
  let min: string | undefined;
  let payoff: string | undefined;

  for (const line of lines.slice(1)) {
    if (/^min\s+\$/i.test(line)) {
      min = line;
    } else if (/^at\s+\$/i.test(line)) {
      payoff = line.replace(/-\$/g, "−$");
    } else if (/^(long|short)\s+/i.test(line)) {
      const [left, ...rest] = line.split(" · ");
      legs.push({ label: left!, detail: rest.join(" · ") || undefined });
    } else if (/^(yes|no)\s+\d+¢/i.test(line)) {
      const [price, ...rest] = line.split(" · ");
      const side = price!.split(" ")[0]!;
      const cents = price!.split(" ")[1] ?? "";
      legs.push({ label: `${side} · ${rest.join(" · ")}`, detail: cents || undefined });
    } else if (!read) {
      read = line;
    }
  }

  return { quote, read, legs, min, payoff };
}

function cleanMessageText(text: string): string {
  return text
    .split("\n")
    .filter((l) => !/^paper mode\./i.test(l.trim()))
    .join("\n")
    .trim();
}

function firstLine(text: string): string {
  return text.split("\n")[0]?.trim() ?? text;
}

function ChatItem(props: {
  message: DemoMessage;
  mine: boolean;
  first: boolean;
  last: boolean;
  memberId: string;
  replyTo: DemoMessage | undefined;
  busy: boolean;
  onReact: (emoji: string) => void;
  onReply: () => void;
  onAction: (text: string) => void;
  onPay: (settlementId: string) => void;
}) {
  const { message, mine, first, last, memberId, replyTo, busy } = props;
  const bluff = message.senderId === "bluff";
  const groups = groupReactions(message.reactions);

  if (message.isCard) {
    const parsed = parseCardMessage(message.text);
    if (parsed) {
      return (
        <div className="dm-msg dm-msg-card">
          <span className="dm-avatar dm-avatar-spacer dm-card-spacer" aria-hidden="true" />
          <div className="dm-msg-body dm-ticket">
            <ConvictionTicket
              author={replyTo?.senderName ?? "bluff"}
              authorAvatar={replyTo ? "initial" : "tell"}
              meta={clock(message.at)}
              quote={parsed.quote}
              read={parsed.read}
              legs={parsed.legs}
              stub={
                <>
                  <div className="dm-ticket-actions">
                    <button type="button" className="btn btn-call" disabled={busy} onClick={() => props.onAction("call 20")}>
                      call $20
                    </button>
                    <button type="button" className="btn btn-fade" disabled={busy} onClick={() => props.onAction("fade 20")}>
                      fade $20
                    </button>
                  </div>
                  {parsed.payoff && <p className="dm-ticket-payoff num">{parsed.payoff}</p>}
                  <div className="dm-ticket-meta">
                    <span className="num">{parsed.min ?? ""}</span>
                    <span className="dm-ticket-links">
                      <button type="button" className="dm-text-btn" disabled={busy} onClick={() => props.onAction("fold")}>
                        fold
                      </button>
                      <button type="button" className="dm-text-btn" disabled={busy} onClick={props.onReply}>
                        reply
                      </button>
                      {message.receiptUrl && (
                        <a className="dm-text-btn" href={message.receiptUrl}>
                          receipt ↗
                        </a>
                      )}
                    </span>
                  </div>
                </>
              }
            />
          </div>
        </div>
      );
    }
  }

  const bodyText = bluff ? cleanMessageText(message.text) : message.text;

  return (
    <div className={`dm-msg${mine ? " dm-msg-mine" : ""}${bluff ? " dm-msg-bluff" : ""}${first ? "" : " dm-msg-cont"}`}>
      {!last ? (
        <span className="dm-avatar dm-avatar-spacer" aria-hidden="true" />
      ) : bluff ? (
        <img className="dm-avatar" src={avatar} alt="" width={26} height={26} />
      ) : (
        <span className="dm-avatar" aria-hidden="true">
          {message.senderName.trim().slice(0, 1).toLowerCase()}
        </span>
      )}
      <div className="dm-msg-body">
        {first && !mine && <p className="dm-sender">{message.senderName}</p>}
        <div className="dm-bubble">
          {replyTo && (
            <div className="dm-reply-ref">
              <strong>{replyTo.senderName}</strong>
              {firstLine(replyTo.text)}
            </div>
          )}
          <p className="dm-text">{bodyText}</p>
          {message.receiptUrl && (
            <a className="dm-receipt-inline" href={message.receiptUrl}>
              receipt ↗
            </a>
          )}
        </div>
        {bluff && message.payAction && (
          <button
            type="button"
            className="btn btn-ink dm-pay"
            disabled={busy || message.payAction.settled}
            onClick={() => props.onPay(message.payAction!.settlementId)}
          >
            {message.payAction.purpose === "send"
              ? (message.payAction.settled
                ? <>sent <span className="num">{message.payAction.amountLabel}</span></>
                : <>👍 send <span className="num">{message.payAction.amountLabel}</span> from wallet</>)
              : (message.payAction.settled
                ? <>paid <span className="num">{message.payAction.amountLabel}</span></>
                : <>👍 confirm <span className="num">{message.payAction.amountLabel}</span> (wallet)</>)}
          </button>
        )}
        {(last || groups.length > 0) && (
          <div className="dm-meta-row">
            {groups.map((group) => (
              <button
                type="button"
                key={group.emoji}
                className={`dm-tapback${group.by.includes(memberId) ? " dm-tapback-mine" : ""}`}
                disabled={busy}
                aria-label={`react ${group.emoji} to ${message.senderName}`}
                onClick={() => props.onReact(group.emoji)}
              >
                {group.emoji}
                {group.by.length > 1 && <span className="num">{group.by.length}</span>}
              </button>
            ))}
            {last && <span className="dm-time">{clock(message.at)}</span>}
            <button type="button" className="dm-hover-act" disabled={busy} onClick={props.onReply}>
              reply
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- Right pane tabs ----------

function signedInfo(label: string): { text: string; tone: "gain" | "loss" | "flat"; amount: number } {
  const bare = label.replace(/^[+\-−]/, "");
  const mag = Number(bare.replace(/[^0-9.]/g, "")) || 0;
  if (label.startsWith("+")) return { text: `▲ +${bare}`, tone: "gain", amount: mag };
  if (label.startsWith("-") || label.startsWith("−")) return { text: `▼ −${bare}`, tone: "loss", amount: -mag };
  return { text: bare, tone: "flat", amount: 0 };
}

function LiveBoard({ data, busy, onMove }: { data: DemoStateResponse; busy: boolean; onMove: (move: DemoMarketMove) => void }) {
  const { board } = data;
  const maxAbs = Math.max(1, ...board.leaderboard.map((r) => Math.abs(signedInfo(r.pnlLabel).amount)));
  const quickPerps = data.markets.perps.filter((p) => (NUDGE_SYMBOLS as readonly string[]).includes(p.symbol));

  return (
    <div className="dm-side-body">
      <section className="dm-block" aria-labelledby="dm-stand-title">
        <div className="dm-block-head">
          <h2 id="dm-stand-title" className="dm-h2">scoreboard</h2>
          <span className="dm-count num">{board.leaderboard.length} ranked</span>
        </div>
        {board.leaderboard.length === 0 ? (
          <p className="dm-empty">no money down yet. call a card on the left.</p>
        ) : (
          <ol className="dm-standings">
            {board.leaderboard.map((m, i) => {
              const pnl = signedInfo(m.pnlLabel);
              const pct = Math.max(8, Math.round((Math.abs(pnl.amount) / maxAbs) * 100));
              return (
                <li key={i} className="dm-stand-row">
                  <span className="dm-stand-rank num">{String(i + 1).padStart(2, "0")}</span>
                  <span className="dm-stand-who">
                    <span className="dm-stand-name">{m.name}</span>
                    <span className="dm-stand-sub num">
                      {m.hitRatePct === null ? "no takes scored" : `${m.hitRatePct}% hit rate`} · {m.volumeLabel} in
                    </span>
                  </span>
                  <span className={`dm-stand-pnl num tone-${pnl.tone}`}>{pnl.text}</span>
                  <span className="dm-stand-track" aria-hidden="true">
                    <span className={`dm-stand-bar dm-stand-bar-${pnl.tone}`} style={{ width: `${pct}%` }} />
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section className="dm-block" aria-labelledby="dm-nudge-title">
        <div className="dm-block-head">
          <h2 id="dm-nudge-title" className="dm-h2">nudge a market</h2>
          <span className="dm-count">posts live to chat</span>
        </div>
        <div className="dm-nudges">
          {quickPerps.map((p) => (
            <div className="dm-nudge-row" key={p.symbol}>
              <span className="dm-nudge-id">
                <span className="dm-nudge-sym">{p.symbol}</span>
                <span className="dm-nudge-mark num">${p.markUsd}</span>
              </span>
              <span className={`dm-nudge-chg num tone-${p.changePct > 0 ? "gain" : p.changePct < 0 ? "loss" : "flat"}`}>
                {p.changePct > 0 ? `+${p.changePct}%` : p.changePct < 0 ? `−${Math.abs(p.changePct)}%` : "0%"}
              </span>
              <span className="dm-nudge-btns">
                <button
                  type="button"
                  className="dm-mini"
                  disabled={busy}
                  aria-label={`move ${p.symbol} up 15%`}
                  onClick={() => onMove({ kind: "perp", symbol: p.symbol, deltaPct: 15 })}
                >
                  +15%
                </button>
                <button
                  type="button"
                  className="dm-mini"
                  disabled={busy}
                  aria-label={`move ${p.symbol} down 15%`}
                  onClick={() => onMove({ kind: "perp", symbol: p.symbol, deltaPct: -15 })}
                >
                  −15%
                </button>
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="dm-block" aria-labelledby="dm-rivals-title">
        <div className="dm-block-head">
          <h2 id="dm-rivals-title" className="dm-h2">call vs fade</h2>
          <span className="dm-count num">{board.rivalries.length} active</span>
        </div>
        {board.rivalries.length === 0 ? (
          <p className="dm-empty">no rivalries yet. switch friends and fade a card.</p>
        ) : (
          <div className="dm-rivals">
            {board.rivalries.map((r) => (
              <article key={r.offerId} className="dm-rival">
                <p className="dm-rival-quote">“{r.quote}”</p>
                <div className="dm-rival-sides">
                  <div className="dm-rival-col">
                    <span className="dm-rival-label">called</span>
                    {r.callers.map((c) => {
                      const p = signedInfo(c.pnlLabel);
                      return (
                        <span key={`${c.name}-${c.amountLabel}`} className="num">
                          {c.name} {c.amountLabel} · <span className={`tone-${p.tone}`}>{p.text}</span>
                        </span>
                      );
                    })}
                  </div>
                  <div className="dm-rival-col">
                    <span className="dm-rival-label">faded</span>
                    {r.faders.map((f) => {
                      const p = signedInfo(f.pnlLabel);
                      return (
                        <span key={`${f.name}-${f.amountLabel}`} className="num">
                          {f.name} {f.amountLabel} · <span className={`tone-${p.tone}`}>{p.text}</span>
                        </span>
                      );
                    })}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {board.allTalk.length > 0 && (
        <section className="dm-block" aria-labelledby="dm-talk-title">
          <div className="dm-block-head">
            <h2 id="dm-talk-title" className="dm-h2">all talk</h2>
          </div>
          {board.allTalk.slice(0, 1).map((m, i) => (
            <div key={i} className="dm-talk brand-dark">
              <p className="dm-talk-quote">“{m.latestQuote}”</p>
              <div className="dm-talk-foot">
                <span>
                  {m.name} · {m.beliefsLogged} {m.beliefsLogged === 1 ? "take" : "takes"}
                  {m.hitRatePct !== null ? ` · ${m.hitRatePct}% right` : ""}
                </span>
                <span className="dm-talk-zero num">$0</span>
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

function MarketsTab({ data, busy, onMove }: { data: DemoStateResponse; busy: boolean; onMove: (move: DemoMarketMove) => void }) {
  return (
    <div className="dm-side-body">
      <section className="dm-block" aria-labelledby="dm-perps-title">
        <div className="dm-block-head">
          <h2 id="dm-perps-title" className="dm-h2">phoenix perps</h2>
          <span className="dm-count num">{data.markets.perps.length} live</span>
        </div>
        <p className="dm-hint">nudge any price to trigger Bluff's live tracker and roasts in the chat.</p>
        <div className="dm-market-list">
          {data.markets.perps.map((p) => (
            <div className="dm-market-row" key={p.symbol}>
              <div className="dm-market-title">
                <span className="dm-market-name">{p.symbol}</span>
                <span className="dm-market-sub num">${p.markUsd}</span>
              </div>
              <span className={`dm-nudge-chg num tone-${p.changePct > 0 ? "gain" : p.changePct < 0 ? "loss" : "flat"}`}>
                {p.changePct > 0 ? `+${p.changePct}%` : p.changePct < 0 ? `−${Math.abs(p.changePct)}%` : "0%"}
              </span>
              <span className="dm-nudge-btns">
                <button type="button" className="dm-mini" disabled={busy} aria-label={`move ${p.symbol} up 15%`} onClick={() => onMove({ kind: "perp", symbol: p.symbol, deltaPct: 15 })}>
                  +15%
                </button>
                <button type="button" className="dm-mini" disabled={busy} aria-label={`move ${p.symbol} down 15%`} onClick={() => onMove({ kind: "perp", symbol: p.symbol, deltaPct: -15 })}>
                  −15%
                </button>
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="dm-block" aria-labelledby="dm-events-title">
        <div className="dm-block-head">
          <h2 id="dm-events-title" className="dm-h2">jupiter events</h2>
          <span className="dm-count num">{data.markets.events.length} open</span>
        </div>
        <p className="dm-hint">resolving an event settles every open bet on it immediately.</p>
        <div className="dm-market-list">
          {data.markets.events.map((ev) => (
            <div className="dm-market-row dm-market-row-ev" key={ev.marketId}>
              <div className="dm-market-title">
                <span className="dm-market-name">{ev.title}</span>
                <span className="dm-market-sub num">{ev.resolved ? "resolved" : `${ev.yesPriceCents}¢ yes`}</span>
              </div>
              {ev.resolved ? (
                <span className="dm-resolved">{ev.resolved}</span>
              ) : (
                <span className="dm-nudge-btns">
                  <button type="button" className="dm-mini" disabled={busy} aria-label={`resolve ${ev.title} yes`} onClick={() => onMove({ kind: "event", marketId: ev.marketId, resolve: "yes" })}>
                    yes
                  </button>
                  <button type="button" className="dm-mini" disabled={busy} aria-label={`resolve ${ev.title} no`} onClick={() => onMove({ kind: "event", marketId: ev.marketId, resolve: "no" })}>
                    no
                  </button>
                </span>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function ReceiptsTab({ board }: { board: PublicBoardResponse }) {
  return (
    <div className="dm-side-body">
      <section className="dm-block" aria-labelledby="dm-rcpt-title">
        <div className="dm-block-head">
          <h2 id="dm-rcpt-title" className="dm-h2">stamped receipts</h2>
          <span className="dm-count num">{board.receipts.length} logged</span>
        </div>
        <p className="dm-hint">every take is hashed when it lands, traded or not.</p>
        {board.receipts.length === 0 ? (
          <p className="dm-empty">no receipts yet. drop a take in the chat.</p>
        ) : (
          <ul className="dm-receipts">
            {board.receipts.map((r) => (
              <li key={r.beliefId}>
                <a className="dm-receipt-row" href={r.url || `/r/${r.shortHash}`}>
                  <span className="dm-receipt-main">
                    <span className="dm-receipt-top">
                      <span>{r.memberName}</span>
                      <span className="dm-receipt-hash addr">{r.shortHash}</span>
                    </span>
                    <span className="dm-receipt-q">“{r.quote}”</span>
                  </span>
                  <span aria-hidden="true">↗</span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** A friend by a tab row's name or handle. */
function memberFor(members: DemoMember[], name: string, handle: string): DemoMember | undefined {
  return members.find((m) => m.id === handle) ?? members.find((m) => m.name === name);
}

function TabsTab(props: {
  tab: DemoTabState | undefined;
  members: DemoMember[];
  speaker: DemoMember | null;
  busy: boolean;
  onSend: (text: string, as?: DemoMember) => void;
}) {
  const { tab, members, speaker, busy, onSend } = props;
  const balances = tab?.balances ?? [];
  const pending = tab?.pendingSettlements ?? [];

  // Each button says it as whoever can: the debtor pays, the one owed nudges or says they were paid.
  const nudge = (b: DemoTabBalance) => {
    const debtor = memberFor(members, b.from, b.fromHandle);
    const owed = memberFor(members, b.to, b.toHandle);
    onSend(`nudge ${b.from}`, speaker && speaker.id === debtor?.id ? owed : undefined);
  };
  const pay = (b: DemoTabBalance) => {
    const debtor = memberFor(members, b.from, b.fromHandle);
    const owed = memberFor(members, b.to, b.toHandle);
    if (speaker && speaker.id === owed?.id) onSend(`${b.from} paid me`);
    else onSend(`pay ${b.to}`, speaker && speaker.id === debtor?.id ? undefined : debtor);
  };

  return (
    <div className="dm-side-body">
      <section className="dm-block" aria-labelledby="dm-tab-title">
        <div className="dm-block-head">
          <h2 id="dm-tab-title" className="dm-h2">who owes who</h2>
          {balances.length > 0 && <span className="dm-count num">{balances.length} open</span>}
        </div>
        <p className="dm-hint">split a bill in the chat. bluff keeps the tab and nets it down.</p>
        {!tab ? (
          <p className="dm-empty">the tab isn't on this server yet.</p>
        ) : balances.length === 0 && pending.length === 0 ? (
          <p className="dm-empty">everyone's square.</p>
        ) : (
          <ul className="dm-tab-list">
            {balances.map((b) => (
              <li key={`${b.fromHandle}-${b.toHandle}`} className="dm-tab-row">
                <span className="dm-tab-who">
                  <span className="dm-tab-name">
                    {b.from} owes {b.to}
                  </span>
                  {b.days >= 3 && <span className="dm-tab-sub num">{b.days} days</span>}
                </span>
                <span className="dm-tab-amt num">{b.amountLabel}</span>
                <span className="dm-tab-acts">
                  <button type="button" className="dm-text-btn" disabled={busy} aria-label={`nudge ${b.from}`} onClick={() => nudge(b)}>
                    nudge
                  </button>
                  <button type="button" className="dm-text-btn" disabled={busy} aria-label={`pay: ${b.from} owes ${b.to}`} onClick={() => pay(b)}>
                    pay
                  </button>
                </span>
              </li>
            ))}
            {pending.map((p) => (
              <li key={p.id} className="dm-tab-row dm-tab-row-pending">
                <span className="dm-tab-who">
                  <span className="dm-tab-name">
                    {p.from} → {p.to}
                  </span>
                  <span className="dm-tab-sub">{pendingLine(p)}</span>
                </span>
                <span className="dm-tab-amt num">{p.amountLabel}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** "venmo claim, waiting on sam" / "wallet payment, waiting on maya" / "usdc, submitted". */
function pendingLine(p: DemoTabPendingSettlement): string {
  if (p.rail === "external") return `${p.note ? `${p.note} claim` : "claimed"}, waiting on ${p.to}`;
  if (p.rail === "demo") {
    const kind = p.purpose === "send" ? "wallet send" : "wallet payment";
    return `${kind}, ${p.status === "requested" ? `waiting on ${p.from}` : p.status}`;
  }
  return `usdc, ${p.status}`;
}

function formatWalletBalance(balanceUsd: string): string {
  const value = Number(balanceUsd.replace(/,/g, ""));
  if (!Number.isFinite(value)) return `$${balanceUsd}`;
  const rounded = Math.round(value * 100) / 100;
  const sign = rounded < 0 ? "−" : "";
  const abs = Math.abs(rounded);
  return `${sign}$${Number.isInteger(abs) ? abs.toLocaleString("en-US") : abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function groupReactions(reactions: DemoMessage["reactions"]): { emoji: string; by: string[] }[] {
  const groups: { emoji: string; by: string[] }[] = [];
  for (const r of reactions) {
    const existing = groups.find((g) => g.emoji === r.emoji);
    if (existing) existing.by.push(r.by);
    else groups.push({ emoji: r.emoji, by: [r.by] });
  }
  return groups;
}

function problem(e: unknown): string {
  if (e instanceof PublicApiError && e.reason) return e.reason;
  if (e instanceof ApiError) {
    if (e.status === 404) return "the demo isn't on this server yet.";
    if (e.status === 400) return "bluff couldn't read that one.";
    if (e.status === 409) return "that already happened.";
  }
  return "bluff didn't answer. check the server and try again.";
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).toLowerCase();
}
