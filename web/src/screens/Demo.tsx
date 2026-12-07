// /demo: a playable 1-on-1 DM with focal beside the live group chat. The group side comes back from the server sandbox;
// the DM side is a browser simulation of the same rules (belief -> researched portfolio -> confirm -> fill -> fold).
import { useEffect, useRef, useState } from "react";
import avatar from "../../../docs/brand/focal-avatar.svg";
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
type DemoMode = "dm" | "group";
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
  const [mode, setMode] = useState<DemoMode>("group");
  const dm = useDmSession();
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
        <div className="dm-subbar">
          <div className="dm-modes" role="tablist" aria-label="demo mode">
            <button type="button" role="tab" aria-selected={mode === "dm"} onClick={() => setMode("dm")}>
              1-on-1 DM
            </button>
            <button type="button" role="tab" aria-selected={mode === "group"} onClick={() => setMode("group")}>
              Group chat
            </button>
          </div>
          <p className="dm-note">{mode === "dm" ? "simulated 1:1 · no real money" : "demo · no real money"}</p>
          {mode === "group" && (
            <button type="button" className="dm-reset" disabled={busy} onClick={() => void run(resetDemo)}>
              reset demo
            </button>
          )}
        </div>

        {mode === "dm" ? (
          <DmPane session={dm} />
        ) : (
          <>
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
                        <p className="dm-chat-sub">one focal wallet per friend — trade takes, split tabs, or send dollars in chat.</p>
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
                  {busy && <p className="dm-typing">focal is reading…</p>}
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
                        replying to <strong>{senderLabel(replyTarget)}</strong> · {firstLine(replyTarget.text)}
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
                <div className="dm-side-tabs" role="tablist" aria-label="what focal is tracking">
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

/** The agent's sender id on the wire: "bluff" from servers that predate the rename, "focal" after. */
function isAgent(senderId: string): boolean {
  return senderId === "bluff" || senderId === "focal";
}

/** The name a member sees for a message's sender: always "focal" for the agent. */
function senderLabel(message: Pick<DemoMessage, "senderId" | "senderName">): string {
  return isAgent(message.senderId) ? "focal" : message.senderName;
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
  const agent = isAgent(message.senderId);
  const groups = groupReactions(message.reactions);

  if (message.isCard) {
    const parsed = parseCardMessage(message.text);
    if (parsed) {
      return (
        <div className="dm-msg dm-msg-card">
          <span className="dm-avatar dm-avatar-spacer dm-card-spacer" aria-hidden="true" />
          <div className="dm-msg-body dm-ticket">
            <ConvictionTicket
              author={replyTo ? senderLabel(replyTo) : "focal"}
              authorAvatar={replyTo ? "initial" : "focal"}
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

  const bodyText = agent ? cleanMessageText(message.text) : message.text;

  return (
    <div className={`dm-msg${mine ? " dm-msg-mine" : ""}${first ? "" : " dm-msg-cont"}`}>
      {!last ? (
        <span className="dm-avatar dm-avatar-spacer" aria-hidden="true" />
      ) : agent ? (
        <img className="dm-avatar" src={avatar} alt="" width={26} height={26} />
      ) : (
        <span className="dm-avatar" aria-hidden="true">
          {message.senderName.trim().slice(0, 1).toLowerCase()}
        </span>
      )}
      <div className="dm-msg-body">
        {first && !mine && <p className="dm-sender">{senderLabel(message)}</p>}
        <div className="dm-bubble">
          {replyTo && (
            <div className="dm-reply-ref">
              <strong>{senderLabel(replyTo)}</strong>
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
        {agent && message.payAction && (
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
                aria-label={`react ${group.emoji} to ${senderLabel(message)}`}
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
        <p className="dm-hint">nudge any price to trigger focal's live tracker and roasts in the chat.</p>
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
        <p className="dm-hint">split a bill in the chat. focal keeps the tab and nets it down.</p>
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
    if (e.status === 400) return "focal couldn't read that one.";
    if (e.status === 409) return "that already happened.";
  }
  return "focal didn't answer. check the server and try again.";
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).toLowerCase();
}

// ---------- 1-on-1 DM investing ------------------------------------------------------------------
// A browser simulation of the DM release: the belief is read for a theme and its exclusions, then fixed rules decide
// the holdings, the equal-weight split, the left-out list and the fill. No network, no money, no model.

const DM_PROMPTS = [
  "AI infra + Solana DeFi, no TSLA",
  "Solana ecosystem recovery, no memecoins",
  "Hedge a hawkish Fed with gold and rates",
] as const;

const DM_SUGGESTED_USD = 100;
const DM_CAP_USD = 10_000;

type DmVenue = "spot" | "perp" | "event";
type DmSide = "buy" | "long" | "short" | "yes" | "no";

interface DmHolding {
  /** The venue symbol, or the event's stable key. */
  symbol: string;
  name: string;
  venue: DmVenue;
  side: DmSide;
  /** One plain line on why it fits: no prices, returns or advice. */
  rationale: string;
  /** The demo's fixed mark move, so `portfolio` and `fold` agree. */
  driftPct: number;
}

interface DmLeftOut {
  ticker: string;
  reason: string;
}

interface DmProposal {
  id: string;
  name: string;
  thesis: string;
  summary: string;
  holdings: DmHolding[];
  leftOut: DmLeftOut[];
  coverage: string;
  minimumUsd: number;
}

interface DmPositionLeg {
  holding: DmHolding;
  usd: number;
  valueUsd: number;
}

interface DmPosition {
  id: string;
  name: string;
  amountUsd: number;
  legs: DmPositionLeg[];
  deployedUsd: number;
  keptUsd: number;
  receipt: string;
}

interface DmTheme {
  id: string;
  name: string;
  summary: string;
  keywords: readonly string[];
  holdings: readonly DmHolding[];
  alsoConsidered: readonly string[];
}

type DmEntryInput =
  | { from: "focal" | "you"; kind: "text"; text: string }
  | { from: "focal"; kind: "proposal"; proposal: DmProposal }
  | { from: "focal"; kind: "fill"; position: DmPosition };

type DmEntry = DmEntryInput & { id: number };

interface DmSession {
  entries: DmEntry[];
  proposal: DmProposal | null;
  funded: readonly string[];
  send: (text: string) => void;
}

const DM_THEMES: readonly DmTheme[] = [
  {
    id: "ai-defi",
    name: "AI infrastructure + Solana DeFi",
    summary: "AI compute supply paired with the Solana venues that settle DeFi flow, plus one prediction leg on DeFi growth.",
    keywords: ["ai", "infra", "infrastructure", "nvidia", "nvda", "chips", "semis", "datacenter", "defi", "jupiter", "raydium", "solana defi"],
    holdings: [
      { symbol: "NVDA", name: "NVIDIA", venue: "perp", side: "long", rationale: "the AI infrastructure name Phoenix lists as a 1x perp.", driftPct: 2.4 },
      { symbol: "JUP", name: "Jupiter", venue: "spot", side: "buy", rationale: "the Solana DeFi liquidity hub, held through Jupiter spot.", driftPct: -1.2 },
      { symbol: "RAY", name: "Raydium", venue: "spot", side: "buy", rationale: "a leading Solana DEX, levered to on-chain volume.", driftPct: 0.8 },
      { symbol: "PYTH", name: "Pyth Network", venue: "spot", side: "buy", rationale: "the price-oracle layer both AI and DeFi read.", driftPct: 3.1 },
      { symbol: "DEFI-TVL", name: "Solana DeFi TVL above $10B on Jan 1", venue: "event", side: "yes", rationale: "pays if the DeFi side of the thesis keeps growing.", driftPct: 6.5 },
    ],
    alsoConsidered: ["AMD", "AVGO", "HNT"],
  },
  {
    id: "solana-recovery",
    name: "Solana ecosystem recovery",
    summary: "The Solana assets that carry an ecosystem recovery, with a prediction leg on SOL reclaiming its high.",
    keywords: ["solana", "sol", "jito", "jitosol", "ecosystem", "recovery", "defi", "jup", "ray", "pyth"],
    holdings: [
      { symbol: "SOL", name: "Solana", venue: "spot", side: "buy", rationale: "core Solana beta for the recovery.", driftPct: 2.2 },
      { symbol: "JITOSOL", name: "Jito Staked SOL", venue: "spot", side: "buy", rationale: "staked SOL: the same recovery, plus staking yield.", driftPct: 2.1 },
      { symbol: "JUP", name: "Jupiter", venue: "spot", side: "buy", rationale: "the main DeFi and liquidity beta on Solana.", driftPct: -1.2 },
      { symbol: "RAY", name: "Raydium", venue: "spot", side: "buy", rationale: "DEX volume returns with the ecosystem.", driftPct: 0.8 },
      { symbol: "SOL-250", name: "SOL above $250 on Dec 31", venue: "event", side: "yes", rationale: "pays if the recovery carries SOL back above $250.", driftPct: 6.5 },
    ],
    alsoConsidered: ["HNT", "PYTH"],
  },
  {
    id: "hawkish-fed",
    name: "Hawkish Fed hedge",
    summary: "Gold and a short on long-duration Treasuries if the Fed stays tight, with a firm-dollar leg and a prediction hedge.",
    keywords: ["fed", "hawkish", "rates", "inflation", "gold", "treasuries", "treasury", "yields", "macro", "rate hike"],
    holdings: [
      { symbol: "GOLD", name: "Gold", venue: "perp", side: "long", rationale: "the store-of-value hedge when rates and the dollar stay firm.", driftPct: 1.6 },
      { symbol: "TLT", name: "20+ Year Treasury ETF", venue: "perp", side: "short", rationale: "long-duration Treasuries fall when rates rise; this is the rate leg.", driftPct: 2.8 },
      { symbol: "USDJPY", name: "US dollar / Japanese yen", venue: "perp", side: "long", rationale: "a hawkish Fed tends to keep the dollar firm against the yen.", driftPct: 0.9 },
      { symbol: "WBTC", name: "Wrapped Bitcoin", venue: "spot", side: "buy", rationale: "bitcoin's dollar-denominated scarcity hedge.", driftPct: 1.9 },
      { symbol: "FED-HIKE", name: "Fed hikes again in 2026", venue: "event", side: "yes", rationale: "pays if the hawkish path continues.", driftPct: 6.5 },
    ],
    alsoConsidered: ["SPY", "QQQ", "NVDA"],
  },
  {
    id: "bitcoin",
    name: "Bitcoin and crypto beta",
    summary: "Bitcoin and the listed crypto venues around it, with one prediction leg on BTC holding its level.",
    keywords: ["bitcoin", "btc", "crypto", "ethereum", "eth", "etf", "halving"],
    holdings: [
      { symbol: "WBTC", name: "Wrapped Bitcoin", venue: "spot", side: "buy", rationale: "bitcoin itself, held as a Jupiter spot leg.", driftPct: 1.9 },
      { symbol: "COIN", name: "Coinbase", venue: "perp", side: "long", rationale: "the listed exchange beta to crypto volume.", driftPct: -0.7 },
      { symbol: "MSTR", name: "Strategy", venue: "perp", side: "long", rationale: "a listed bitcoin treasury, as a 1x perp.", driftPct: 2.6 },
      { symbol: "SOL", name: "Solana", venue: "spot", side: "buy", rationale: "the high-beta crypto leg beside bitcoin.", driftPct: 2.2 },
      { symbol: "BTC-120", name: "BTC above $120,000 on Dec 31", venue: "event", side: "yes", rationale: "pays if bitcoin holds its level into year end.", driftPct: 6.5 },
    ],
    alsoConsidered: ["WETH", "BONK"],
  },
  {
    id: "solana-core",
    name: "Solana core",
    summary: "A simple Solana core: SOL, staked SOL, and the DeFi venues that settle on top of them.",
    keywords: [],
    holdings: [
      { symbol: "SOL", name: "Solana", venue: "spot", side: "buy", rationale: "core Solana beta.", driftPct: 2.2 },
      { symbol: "JITOSOL", name: "Jito Staked SOL", venue: "spot", side: "buy", rationale: "staked SOL, with staking yield.", driftPct: 2.1 },
      { symbol: "JUP", name: "Jupiter", venue: "spot", side: "buy", rationale: "the DeFi and liquidity hub on Solana.", driftPct: -1.2 },
      { symbol: "RAY", name: "Raydium", venue: "spot", side: "buy", rationale: "a leading Solana DEX.", driftPct: 0.8 },
      { symbol: "SOL-250", name: "SOL above $250 on Dec 31", venue: "event", side: "yes", rationale: "pays if SOL holds its level into year end.", driftPct: 6.5 },
    ],
    alsoConsidered: ["HNT", "PYTH"],
  },
];

const DM_EXCLUSIONS: Readonly<Record<string, readonly string[]>> = {
  tsla: ["TSLA"], tesla: ["TSLA"],
  nvda: ["NVDA"], nvidia: ["NVDA"], amd: ["AMD"], avgo: ["AVGO"], broadcom: ["AVGO"],
  bonk: ["BONK"], wif: ["WIF"], dogwifhat: ["WIF"],
  memecoin: ["BONK", "WIF"], memecoins: ["BONK", "WIF"], meme: ["BONK", "WIF"], memes: ["BONK", "WIF"],
  gold: ["GOLD"], tlt: ["TLT"], bonds: ["TLT"], treasuries: ["TLT"],
  btc: ["WBTC"], bitcoin: ["WBTC"], wbtc: ["WBTC"], eth: ["WETH"], ethereum: ["WETH"], weth: ["WETH"],
  spy: ["SPY"], qqq: ["QQQ"], coin: ["COIN"], coinbase: ["COIN"], mstr: ["MSTR"], hnt: ["HNT"],
  jup: ["JUP"], jupiter: ["JUP"], raydium: ["RAY"], ray: ["RAY"], pyth: ["PYTH"], sol: ["SOL"], solana: ["SOL", "JITOSOL"],
};

const DM_TICKERS = new Set([
  "BONK", "WIF", "TSLA", "AMD", "AVGO", "HNT", "PYTH", "WETH", "SPY", "QQQ", "NVDA", "GOLD", "TLT",
  "USDJPY", "COIN", "MSTR", "WBTC", "SOL", "JITOSOL", "JUP", "RAY",
]);

/** The words after an exclusion cue ("no TSLA", "avoid memecoins", "without gold"), as canonical tickers. */
function dmExclusions(thesis: string): string[] {
  const found = new Set<string>();
  for (const match of thesis.matchAll(/\b(?:no|not|avoid|without|skip|exclude|leave out)\s+([^.;!?]+)/gi)) {
    const phrase = match[1]?.trim().toLowerCase() ?? "";
    for (const part of phrase.split(/\s*(?:,|\/|\band\b|\bor\b)\s*/)) {
      const term = part.trim().replace(/^\$/, "").split(/\s+/)[0] ?? "";
      if (!term) continue;
      const mapped = DM_EXCLUSIONS[term];
      if (mapped) mapped.forEach((symbol) => found.add(symbol));
      else if (DM_TICKERS.has(term.toUpperCase())) found.add(term.toUpperCase());
    }
  }
  return [...found];
}

function dmThemeFor(thesis: string): DmTheme {
  const lower = thesis.toLowerCase();
  const words = new Set(lower.match(/[a-z0-9]+/g) ?? []);
  const has = (keyword: string) => (keyword.includes(" ") ? lower.includes(keyword) : words.has(keyword));
  let best: DmTheme | null = null;
  let bestScore = 0;
  for (const theme of DM_THEMES) {
    const score = theme.keywords.filter(has).length;
    if (score > bestScore) {
      best = theme;
      bestScore = score;
    }
  }
  return best ?? DM_THEMES[DM_THEMES.length - 1]!;
}

/** The deterministic build: exclusions removed, five holdings at most, equal weights, and what was left out. */
function buildDmProposal(thesis: string): DmProposal {
  const theme = dmThemeFor(thesis);
  const excluded = new Set(dmExclusions(thesis));
  const holdings = theme.holdings.filter((holding) => !excluded.has(holding.symbol)).slice(0, 5);

  if (holdings.length < 2) {
    for (const holding of DM_THEMES[DM_THEMES.length - 1]!.holdings) {
      if (holdings.length >= 2) break;
      if (!excluded.has(holding.symbol) && !holdings.includes(holding)) holdings.push(holding);
    }
  }

  const leftOut: DmLeftOut[] = [];
  const addLeftOut = (ticker: string, reason: string) => {
    if (!leftOut.some((item) => item.ticker === ticker)) leftOut.push({ ticker, reason });
  };
  for (const symbol of excluded) addLeftOut(symbol, "excluded by your rule");
  const capReason = holdings.length >= 5 ? "past the 5 holdings a portfolio holds" : "not held for this thesis";
  for (const ticker of theme.alsoConsidered) {
    if (!excluded.has(ticker)) addLeftOut(ticker, capReason);
  }

  return {
    id: `dm-${theme.id}-${dmHash(thesis)}`,
    name: theme.name,
    thesis,
    summary: theme.summary,
    holdings,
    leftOut,
    coverage: `Checked ${theme.holdings.length + theme.alsoConsidered.length} ideas against 115 Phoenix markets, 10 Jupiter spot tokens and open Jupiter prediction markets.`,
    minimumUsd: Math.max(10, holdings.length * 5),
  };
}

function dmHash(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** A signature-shaped string for the simulated fill; deterministic, so the same thesis gives the same "receipt". */
function dmReceipt(seed: string): string {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  let out = "";
  for (let i = 0; i < 44; i += 1) {
    hash ^= hash << 13;
    hash ^= hash >>> 17;
    hash ^= hash << 5;
    out += BASE58[Math.abs(hash) % BASE58.length]!;
  }
  return `${out.slice(0, 6)}…${out.slice(-4)}`;
}

function dmBps(count: number): number[] {
  if (count <= 0) return [];
  const base = Math.floor(10_000 / count);
  return Array.from({ length: count }, (_, index) => base + (index < 10_000 - base * count ? 1 : 0));
}

function dmPct(bps: number): string {
  const pct = bps / 100;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2)}%`;
}

const dmFloorCents = (usd: number) => Math.floor(usd * 100) / 100;

function dmUsd(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  const sign = rounded < 0 ? "−" : "";
  const abs = Math.abs(rounded);
  return `${sign}$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function dmSigned(value: number): string {
  if (Math.abs(value) < 0.005) return dmUsd(0);
  return `${value < 0 ? "−" : "+"}${dmUsd(Math.abs(value))}`;
}

function dmLegLabel(holding: DmHolding): string {
  if (holding.venue === "spot") return `buy ${holding.symbol}`;
  if (holding.venue === "perp") return `${holding.side} ${holding.symbol} 1x`;
  return `${holding.side} · ${holding.name}`;
}

function dmVenueLabel(venue: DmVenue): string {
  if (venue === "spot") return "spot · jupiter";
  if (venue === "perp") return "perp · phoenix 1x";
  return "prediction · jupiter";
}

/** "invest 100", "buy $50", "call 20", a bare "100" in reply to a card, or 👍 for the suggested $100. */
function parseDmInvest(text: string): number | null {
  const said = text.trim().toLowerCase().replace(/[?!.,]+$/, "").replace(/^\$/, "");
  if (said === "👍" || said === "thumbs up" || said === "+1") return DM_SUGGESTED_USD;
  const withVerb = /^(?:invest|buy|call|put|back)\s+\$?([\d,]+(?:\.\d{1,2})?)$/.exec(said);
  const bare = /^\$?([\d,]+(?:\.\d{1,2})?)$/.exec(said);
  const raw = withVerb?.[1] ?? bare?.[1];
  if (!raw) return null;
  const value = Number(raw.replace(/,/g, ""));
  return Number.isFinite(value) && value > 0 ? value : null;
}

function openDmPosition(proposal: DmProposal, amountUsd: number): DmPosition {
  const feeUsd = Math.min(1.1, dmFloorCents(amountUsd * 0.011));
  const deployableUsd = dmFloorCents(amountUsd - feeUsd);
  const bps = dmBps(proposal.holdings.length);
  const legs = proposal.holdings.map((holding, index): DmPositionLeg => {
    const usd = dmFloorCents((deployableUsd * (bps[index] ?? 0)) / 10_000);
    return { holding, usd, valueUsd: dmFloorCents(usd * (1 + holding.driftPct / 100)) };
  });
  const deployedUsd = dmFloorCents(legs.reduce((total, leg) => total + leg.usd, 0));
  return {
    id: `${proposal.id}-${amountUsd}`,
    name: proposal.name,
    amountUsd,
    legs,
    deployedUsd,
    keptUsd: dmFloorCents(amountUsd - deployedUsd),
    receipt: dmReceipt(`${proposal.thesis}:${amountUsd}`),
  };
}

const dmPositionValue = (position: DmPosition) =>
  dmFloorCents(position.legs.reduce((total, leg) => total + leg.valueUsd, 0));

function dmPortfolioText(positions: readonly DmPosition[]): string {
  if (positions.length === 0) return "nothing open. text me a belief and i'll build a portfolio.";
  const lines: string[] = [];
  let opened = 0;
  let now = 0;
  for (const position of positions) {
    const value = dmPositionValue(position);
    opened += position.amountUsd;
    now += value;
    lines.push(`portfolio · ${dmUsd(position.amountUsd)} in · ${dmUsd(value)} now (${dmSigned(value - position.amountUsd)})`);
    for (const leg of position.legs) {
      lines.push(`${dmLegLabel(leg.holding)} · ${dmUsd(leg.usd)} → ${dmUsd(leg.valueUsd)}`);
    }
  }
  if (positions.length > 1) lines.push(`${positions.length} portfolios · ${dmUsd(opened)} in · ${dmUsd(now)} now`);
  lines.push("say fold to close.");
  return lines.join("\n");
}

function useDmSession(): DmSession {
  const [entries, setEntries] = useState<DmEntry[]>(() => [
    {
      id: 1,
      from: "focal",
      kind: "text",
      text:
        "i'm your line. text me a belief — solana, ai infrastructure, a fed call — and i'll build the portfolio across "
        + "solana spot, 1x perps and prediction markets. i'll tell you what i left out and why.\n"
        + "say portfolio anytime. invest 100 to back it. fold to close.",
    },
  ]);
  const [proposal, setProposal] = useState<DmProposal | null>(null);
  const [positions, setPositions] = useState<DmPosition[]>([]);
  const [funded, setFunded] = useState<string[]>([]);
  const [cashUsd, setCashUsd] = useState(250);
  const nextId = useRef(2);

  function say(entry: DmEntryInput) {
    const id = nextId.current;
    nextId.current += 1;
    setEntries((prev) => [...prev, { ...entry, id } as DmEntry]);
  }

  function text(value: string) {
    say({ from: "focal", kind: "text", text: value });
  }

  function invest(amountUsd: number) {
    if (!proposal) return text("nothing to invest in yet. text me a belief and i'll build the portfolio.");
    if (funded.includes(proposal.id)) return text("you're already in that one. say portfolio to see it, or fold to close.");
    if (amountUsd < proposal.minimumUsd) {
      return text(`${dmUsd(amountUsd)} is under the minimum for this one. invest ${proposal.minimumUsd} or more.`);
    }
    if (amountUsd > DM_CAP_USD) return text(`that's past the ${dmUsd(DM_CAP_USD)} cap on one call. invest less.`);
    if (amountUsd > cashUsd) return text(`not enough in your wallet (have ${dmUsd(cashUsd)}). invest less.`);
    const position = openDmPosition(proposal, amountUsd);
    setPositions((prev) => [...prev, position]);
    setFunded((prev) => [...prev, proposal.id]);
    setCashUsd((prev) => dmFloorCents(prev - amountUsd));
    say({ from: "focal", kind: "fill", position });
  }

  function fold() {
    if (positions.length === 0) return text("nothing open to fold.");
    const value = dmFloorCents(positions.reduce((total, position) => total + dmPositionValue(position), 0));
    const opened = dmFloorCents(positions.reduce((total, position) => total + position.amountUsd, 0));
    setPositions([]);
    setCashUsd((prev) => dmFloorCents(prev + value));
    text(`folded. ${dmUsd(value)} back to your wallet. ${dmSigned(value - opened)} on the ${positions.length === 1 ? "position" : "positions"}.`);
  }

  function send(raw: string) {
    const said = raw.trim();
    if (!said) return;
    say({ from: "you", kind: "text", text: said });
    const lower = said.toLowerCase().replace(/[?!.]+$/, "").trim();

    const amount = parseDmInvest(said);
    if (amount !== null) return invest(amount);

    if (/^(portfolio|bags|positions|holdings|my portfolio|my bets|bets)$/.test(lower)) {
      return text(dmPortfolioText(positions));
    }
    if (/^(balance|bal|wallet|my balance)$/.test(lower)) {
      const value = dmFloorCents(positions.reduce((total, position) => total + dmPositionValue(position), 0));
      const line = positions.length === 0
        ? `${dmUsd(cashUsd)} in your wallet.`
        : `${dmUsd(cashUsd)} in your wallet. ${dmUsd(value)} across ${positions.length} open ${positions.length === 1 ? "position" : "positions"}.`;
      return text(line);
    }
    if (/^(fold|close|sell|exit)$/.test(lower)) return fold();
    if (/^(dashboard|web|my baskets)$/.test(lower)) {
      return text("your dashboard is on the web at /dashboard.");
    }
    if (/^(help|start|commands|menu|\?)$/.test(lower)) {
      return text("text me a belief. i build a portfolio, say what i left out, and wait for your confirm.\ninvest 100 · portfolio · balance · fold · dashboard");
    }
    if (/^(board|leaderboard|score|scores|all talk|alltalk|rivalries|rivalry|fades|recap|tab|tabs|split)$/.test(lower)) {
      return text("add me to a group chat for boards, roasts and splits. here it's just your portfolio.");
    }

    const words = said.match(/[a-z0-9']+/gi) ?? [];
    if (words.length < 3) return text("tell me what you think happens: “sol rips this quarter.”");

    const built = buildDmProposal(said);
    setProposal(built);
    text(`read: “${said}” · ${built.holdings.length} holdings, equal weight. here's the portfolio and what i left out.`);
    say({ from: "focal", kind: "proposal", proposal: built });
  }

  return { entries, proposal, funded, send };
}

function DmPane({ session }: { session: DmSession }) {
  const [draft, setDraft] = useState("");
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [session.entries.length]);

  return (
    <section className="dm-dm" aria-label="1-on-1 chat with focal">
      <header className="dm-dm-head">
        <img src={avatar} alt="" width={36} height={36} />
        <div className="dm-dm-id">
          <h1 className="dm-chat-title">focal</h1>
          <p className="dm-chat-sub">solana investing · 1:1 · imessage</p>
        </div>
        <span className="dm-private">private</span>
      </header>

      <div className="dm-dm-scroll" ref={scroller}>
        {session.entries.map((entry) => {
          if (entry.kind === "proposal") {
            return (
              <div className="dm-msg dm-msg-card" key={entry.id}>
                <img className="dm-avatar" src={avatar} alt="" width={26} height={26} />
                <div className="dm-msg-body dm-dm-card-body">
                  <DmProposalCard
                    proposal={entry.proposal}
                    funded={session.funded.includes(entry.proposal.id)}
                    onInvest={() => session.send(`invest ${DM_SUGGESTED_USD}`)}
                  />
                </div>
              </div>
            );
          }
          if (entry.kind === "fill") {
            return (
              <div className="dm-msg dm-msg-card" key={entry.id}>
                <img className="dm-avatar" src={avatar} alt="" width={26} height={26} />
                <div className="dm-msg-body dm-dm-card-body">
                  <DmFillCard position={entry.position} />
                </div>
              </div>
            );
          }
          const mine = entry.from === "you";
          return (
            <div className={`dm-msg${mine ? " dm-msg-mine" : ""}`} key={entry.id}>
              {!mine && <img className="dm-avatar" src={avatar} alt="" width={26} height={26} />}
              <div className="dm-msg-body">
                <div className="dm-bubble">
                  <p className="dm-text">{entry.text}</p>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <form
        className="dm-composer"
        onSubmit={(event) => {
          event.preventDefault();
          session.send(draft);
          setDraft("");
        }}
      >
        <div className="dm-quick-row" aria-label="belief prompts">
          {DM_PROMPTS.map((prompt) => (
            <button type="button" key={prompt} className="dm-quick" onClick={() => session.send(prompt)}>
              “{prompt}”
            </button>
          ))}
        </div>
        <div className="dm-composer-row">
          <input
            className="dm-input"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="text focal a belief…"
            aria-label="message focal"
            autoComplete="off"
          />
          <button className="btn btn-ink dm-send" type="submit" disabled={!draft.trim()}>
            send
          </button>
        </div>
      </form>
    </section>
  );
}

function DmProposalCard(props: { proposal: DmProposal; funded: boolean; onInvest: () => void }) {
  const { proposal, funded, onInvest } = props;
  const bps = dmBps(proposal.holdings.length);
  return (
    <article className="dm-proposal" aria-label="portfolio proposal">
      <header className="dm-proposal-head">
        <p className="dm-proposal-kicker">portfolio proposal</p>
        <span className="dm-proposal-weight num">equal weight · {proposal.holdings.length} holdings</span>
      </header>
      <h2 className="dm-proposal-name">{proposal.name}</h2>
      <p className="dm-proposal-thesis">“{proposal.thesis}”</p>
      <p className="dm-proposal-summary">{proposal.summary}</p>

      <ul className="dm-holdings">
        {proposal.holdings.map((holding, index) => (
          <li className="dm-holding" key={holding.symbol}>
            <div className="dm-holding-top">
              <span className={`dm-venue dm-venue-${holding.venue}`}>{dmVenueLabel(holding.venue)}</span>
              <span className="dm-holding-name">
                <strong>{dmLegLabel(holding)}</strong> · {holding.name}
              </span>
              <span className="dm-holding-share num">
                <span>{dmPct(bps[index] ?? 0)}</span>
                <span className="dm-holding-usd">{dmUsd((DM_SUGGESTED_USD * (bps[index] ?? 0)) / 10_000)}</span>
              </span>
            </div>
            <p className="dm-holding-why">{holding.rationale}</p>
          </li>
        ))}
      </ul>

      {proposal.leftOut.length > 0 && (
        <div className="dm-leftout">
          <p className="dm-leftout-title">left out</p>
          <ul>
            {proposal.leftOut.map((item) => (
              <li key={item.ticker}>
                <strong>{item.ticker}</strong> — {item.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="dm-coverage">{proposal.coverage}</p>

      <div className="dm-proposal-foot">
        <div className="dm-proposal-min">
          <span className="num">min ${proposal.minimumUsd}</span>
          <span className="dm-proposal-hint">say invest 100 · buy 100 · 👍</span>
        </div>
        <button type="button" className="btn btn-ink dm-invest" disabled={funded} onClick={onInvest}>
          {funded ? `invested ${dmUsd(DM_SUGGESTED_USD)}` : `invest ${DM_SUGGESTED_USD}`}
        </button>
      </div>
    </article>
  );
}

function DmFillCard({ position }: { position: DmPosition }) {
  return (
    <div className="dm-fill">
      <span className="dot-row" aria-hidden="true" />
      <p className="dm-fill-title">
        filled <span className="num">{dmUsd(position.amountUsd)}</span>
      </p>
      <ul className="dm-fill-legs">
        {position.legs.map((leg) => (
          <li key={leg.holding.symbol}>
            <span>{dmLegLabel(leg.holding)}</span>
            <span className="num">{dmUsd(leg.usd)}</span>
          </li>
        ))}
      </ul>
      <p className="dm-fill-note num">
        {dmUsd(position.deployedUsd)} deployed · {dmUsd(position.keptUsd)} kept in USDC for fees
      </p>
      <p className="dm-fill-receipt addr">solana receipt · {position.receipt}</p>
      <p className="dm-fill-next">say portfolio to track it, or fold to close.</p>
    </div>
  );
}
