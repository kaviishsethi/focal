// /demo: the whole product in one page, with no chat app and no wallet. Left: the group chat Bluff
// reads. Right: the markets it tracks, the board it keeps and the receipts it stamps. Everything
// the page shows comes back from the server; the page never invents a message or a number.
import { useEffect, useRef, useState } from "react";
import chip from "../../../docs/brand/bluff-poker-face.svg";
import { ApiError } from "../api.ts";
import {
  fetchDemoState,
  moveDemoMarket,
  resetDemo,
  sendDemoMessage,
  sendDemoReaction,
  type DemoMarketMove,
  type DemoMessage,
  type DemoStateResponse,
} from "../public-api.ts";
import { BoardSections } from "./Board.tsx";

type Pane = "chat" | "inspector";
type InspectorTab = "markets" | "board" | "receipts";

const SCENARIOS = [
  "lol jensen's cooking again, i'm not selling",
  "the fed cuts in december",
  "lowkey think sol pumps this week",
  "fade 20",
  "fold",
  "if btc is above 100k friday, maya buys dinner $120",
  "dinner was $184, split 4",
  "bags",
  "board",
  "all talk",
  "recap",
];

export function Demo() {
  const [data, setData] = useState<DemoStateResponse | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pane, setPane] = useState<Pane>("chat");
  const [tab, setTab] = useState<InspectorTab>("markets");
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
    const element = thread.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages.length, busy]);

  const member = data?.members.find((m) => m.id === selectedId) ?? data?.members[0] ?? null;
  const byId = new Map(messages.map((message) => [message.id, message]));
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

  async function send(text: string, replyToId?: string) {
    if (!member || busy) return;
    const body = text.trim();
    if (!body) return;
    const sent = await run(() =>
      sendDemoMessage({ memberId: member.id, text: body, ...(replyToId ? { replyTo: replyToId } : {}) }),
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

  return (
    <main className="wide-page demo-page">
      <nav className="site-bar">
        <a className="site-mark" href="/">
          <img src={chip} alt="" width={28} height={28} />
          <span>bluff</span>
        </a>
        <span className="bar-spacer" />
        <span className="bar-note">the group chat, no chat app required.</span>
        {data && (
          <a className="bar-link" href={`/g/${encodeURIComponent(data.groupId)}`}>
            open the board
          </a>
        )}
      </nav>

      {!data && !failure && <p className="page-note" aria-busy="true">waking up the group…</p>}

      {failure && data && (
        <p className="demo-error demo-banner" role="alert">
          {failure}
        </p>
      )}

      {failure && !data && (
        <div className="empty-state">
          <p className="empty-title">the demo isn't here</p>
          <p className="empty-sub">{failure}</p>
          <button className="button-ghost" type="button" onClick={() => setLoads((n) => n + 1)}>
            try again
          </button>
        </div>
      )}

      {data && (
        <div className="demo-shell" data-pane={pane}>
          <div className="mobile-tabs" role="tablist" aria-label="demo views">
            <button type="button" role="tab" aria-selected={pane === "chat"} onClick={() => setPane("chat")}>
              chat
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={pane === "inspector" && tab === "markets"}
              onClick={() => {
                setTab("markets");
                setPane("inspector");
              }}
            >
              markets
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={pane === "inspector" && tab === "board"}
              onClick={() => {
                setTab("board");
                setPane("inspector");
              }}
            >
              board
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={pane === "inspector" && tab === "receipts"}
              onClick={() => {
                setTab("receipts");
                setPane("inspector");
              }}
            >
              receipts
            </button>
          </div>

          <section className="chat-pane" aria-label="harbor crew group chat">
            <header className="chat-head">
              <div className="chat-title-row">
                <img src={chip} alt="" width={34} height={34} />
                <div>
                  <h1 className="chat-title">harbor crew</h1>
                  <p className="chat-sub">4 friends, one group chat. bluff is reading.</p>
                </div>
              </div>
              <div className="member-switch" role="group" aria-label="talk as">
                {data.members.map((option) => (
                  <button
                    type="button"
                    className="member-pill"
                    key={option.id}
                    aria-pressed={option.id === member?.id}
                    onClick={() => setSelectedId(option.id)}
                  >
                    <span className="member-pill-name">{option.name}</span>
                    <span className="member-pill-balance">${option.balanceUsd}</span>
                  </button>
                ))}
              </div>
            </header>

            <div className="chat-scroll" ref={thread}>
              {messages.length === 0 && <p className="panel-empty">no messages yet. say something.</p>}
              {messages.map((message) => (
                <ChatMessage
                  key={message.id}
                  message={message}
                  mine={message.senderId === member?.id}
                  memberId={member?.id ?? ""}
                  replyTo={message.replyTo ? byId.get(message.replyTo) : undefined}
                  busy={busy}
                  onReact={(emoji) => react(message.id, emoji)}
                  onReply={() => {
                    setReplyTo(message.id);
                    input.current?.focus();
                  }}
                  onAction={(text) => void send(text, message.id)}
                />
              ))}
              {busy && <p className="typing">bluff is reading…</p>}
            </div>

            <div className="chat-foot">
              <p className="scenarios-label">try a scenario</p>
              <div className="scenarios" aria-label="try a scenario">
                {SCENARIOS.map((scenario) => (
                  <button
                    type="button"
                    className="scenario"
                    key={scenario}
                    disabled={busy || !member}
                    onClick={() => void send(scenario)}
                  >
                    {scenario}
                  </button>
                ))}
              </div>

              <form
                className="composer"
                onSubmit={(event) => {
                  event.preventDefault();
                  void send(draft, replyTo);
                }}
              >
                {replyTarget && (
                  <div className="reply-banner">
                    <span className="reply-banner-text">
                      replying to <strong>{replyTarget.senderName}</strong> · {replyTarget.text}
                    </span>
                    <button type="button" className="reply-cancel" aria-label="cancel reply" onClick={() => setReplyTo(undefined)}>
                      ×
                    </button>
                  </div>
                )}
                <div className="composer-row">
                  <input
                    className="composer-input"
                    ref={input}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    placeholder={`message harbor crew as ${member?.name ?? "a member"}`}
                    aria-label="message harbor crew"
                    autoComplete="off"
                  />
                  <button className="send-button" type="submit" disabled={busy || !draft.trim()}>
                    send
                  </button>
                </div>
              </form>
            </div>
          </section>

          <aside className="inspector-pane" aria-label="live inspector">
            <div className="inspector-tabs" role="tablist" aria-label="what bluff is tracking">
              {(["markets", "board", "receipts"] as const).map((name) => (
                <button
                  type="button"
                  role="tab"
                  key={name}
                  className="inspector-tab"
                  aria-selected={tab === name}
                  onClick={() => setTab(name)}
                >
                  {name}
                </button>
              ))}
            </div>

            {tab === "markets" && <Markets data={data} busy={busy} onMove={move} />}
            {tab === "board" && (
              <div className="inspector-body">
                <div className="inspector-actions">
                  <a className="button-ghost" href={data.board.cardPngUrl} download="bluff-board.png">
                    download board png
                  </a>
                </div>
                <BoardSections board={data.board} compact />
              </div>
            )}
            {tab === "receipts" && (
              <div className="inspector-body">
                <p className="inspector-note">every belief is logged and stamped, traded or not. open one to see the proof.</p>
                {data.board.receipts.length === 0 ? (
                  <p className="panel-empty">no beliefs stamped yet. say something worth backing.</p>
                ) : (
                  <ul className="receipt-feed">
                    {data.board.receipts.map((receipt) => (
                      <li key={receipt.beliefId}>
                        <a className="receipt-row" href={receipt.url || `/r/${receipt.shortHash}`}>
                          <span className={`status-dot status-${receipt.status}`} role="img" aria-label={`receipt ${receipt.status}`} />
                          <span className="receipt-row-main">
                            <span className="receipt-row-top">
                              <span className="member-name">{receipt.memberName}</span>
                              <span className="hash-chip mono">{receipt.shortHash}</span>
                            </span>
                            <span className="receipt-quote-sm">“{receipt.quote}”</span>
                            <span className="receipt-meta">{when(receipt.beliefAt, true)}</span>
                          </span>
                          <span className="receipt-arrow" aria-hidden="true">
                            ↗
                          </span>
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="demo-reset">
                  <button className="button-ghost destructive" type="button" disabled={busy} onClick={() => void run(resetDemo)}>
                    reset the demo
                  </button>
                  <span className="badge badge-outline sandbox-pill">isolated sandbox</span>
                  <p className="fineprint">puts every member, message and basket back to the start. only yours: everyone gets their own.</p>
                </div>
              </div>
            )}
          </aside>
        </div>
      )}
    </main>
  );
}

function Markets({ data, busy, onMove }: { data: DemoStateResponse; busy: boolean; onMove: (move: DemoMarketMove) => void }) {
  return (
    <div className="inspector-body">
      <section className="inspector-section" aria-labelledby="perps-title">
        <div className="inspector-head">
          <h3 className="inspector-title" id="perps-title">
            phoenix perps
          </h3>
          <span className="inspector-count">{data.markets.perps.length} live</span>
        </div>
        {data.markets.perps.map((perp) => (
          <div className="market-row" key={perp.symbol}>
            <div className="market-id">
              <span className="market-name">{perp.symbol}</span>
              <span className="market-mark">${perp.markUsd}</span>
            </div>
            <span className={`market-change delta-${perp.changePct > 0 ? "up" : perp.changePct < 0 ? "down" : "flat"}`}>
              {perp.changePct > 0 ? "+" : ""}
              {perp.changePct}%
            </span>
            <div className="market-actions">
              <button type="button" className="mini" disabled={busy} aria-label={`move ${perp.symbol} up 15%`} onClick={() => onMove({ kind: "perp", symbol: perp.symbol, deltaPct: 15 })}>
                +15%
              </button>
              <button type="button" className="mini" disabled={busy} aria-label={`move ${perp.symbol} down 15%`} onClick={() => onMove({ kind: "perp", symbol: perp.symbol, deltaPct: -15 })}>
                −15%
              </button>
            </div>
          </div>
        ))}
        <p className="inspector-note">a move posts to the chat: the tracker, the roast and any dinner on it.</p>
      </section>

      <section className="inspector-section" aria-labelledby="events-title">
        <div className="inspector-head">
          <h3 className="inspector-title" id="events-title">
            jupiter events
          </h3>
          <span className="inspector-count">{data.markets.events.length} open</span>
        </div>
        {data.markets.events.map((event) => (
          <div className="market-row" key={event.marketId}>
            <div className="market-id">
              <span className="market-name">{event.title}</span>
              <span className="market-mark">{event.resolved ? "resolved" : `${event.yesPriceCents}¢ yes`}</span>
            </div>
            {event.resolved ? (
              <span className={`badge badge-${event.resolved === "yes" ? "ink" : "outline"}`}>resolved {event.resolved}</span>
            ) : (
              <div className="market-actions">
                <button type="button" className="mini" disabled={busy} aria-label={`resolve ${event.title} yes`} onClick={() => onMove({ kind: "event", marketId: event.marketId, resolve: "yes" })}>
                  resolve yes
                </button>
                <button type="button" className="mini" disabled={busy} aria-label={`resolve ${event.title} no`} onClick={() => onMove({ kind: "event", marketId: event.marketId, resolve: "no" })}>
                  resolve no
                </button>
              </div>
            )}
          </div>
        ))}
        <p className="inspector-note">resolution pays the bet: winners up, losers down, dinner served.</p>
      </section>
    </div>
  );
}

function ChatMessage(props: {
  message: DemoMessage;
  mine: boolean;
  memberId: string;
  replyTo: DemoMessage | undefined;
  busy: boolean;
  onReact: (emoji: string) => void;
  onReply: () => void;
  onAction: (text: string) => void;
}) {
  const { message, mine, memberId, replyTo, busy } = props;
  const bluff = message.senderId === "bluff";
  const groups = groupReactions(message.reactions);

  return (
    <div className={`msg-row${mine ? " mine" : ""}${bluff ? " bluff" : ""}`}>
      {bluff ? (
        <img className="avatar avatar-chip" src={chip} alt="" width={30} height={30} />
      ) : (
        <span className="avatar" aria-hidden="true">
          {initials(message.senderName)}
        </span>
      )}
      <div className="msg-body">
        {!mine && <p className="msg-name">{message.senderName}</p>}
        <div className={`bubble${message.isCard ? " card-bubble" : ""}`}>
          {message.isCard && <p className="card-kicker">bluff's card</p>}
          {replyTo && (
            <div className="reply-preview">
              <span className="reply-name">{replyTo.senderName}</span>
              <span className="reply-text">{replyTo.text}</span>
            </div>
          )}
          <p className="msg-text">{message.text}</p>
          {message.receiptUrl && (
            <a className="receipt-link" href={message.receiptUrl}>
              open the receipt ↗
            </a>
          )}
          {message.isCard && (
            <div className="card-actions">
              <button type="button" className="quick quick-primary" disabled={busy} onClick={() => props.onAction("call")}>
                👍 call
              </button>
              <button type="button" className="quick" disabled={busy} onClick={() => props.onAction("fade 20")}>
                fade $20
              </button>
              <button type="button" className="quick" disabled={busy} onClick={() => props.onAction("fold")}>
                fold
              </button>
              <button type="button" className="quick quiet" disabled={busy} onClick={props.onReply}>
                reply
              </button>
            </div>
          )}
        </div>

        <div className="reactions">
          {groups.map((group) => (
            <button
              type="button"
              key={group.emoji}
              className={`tapback${group.by.includes(memberId) ? " mine" : ""}`}
              disabled={busy}
              aria-label={`react ${group.emoji} to ${message.senderName}`}
              onClick={() => props.onReact(group.emoji)}
            >
              {group.emoji}
              {group.by.length > 1 && <span className="tapback-count">{group.by.length}</span>}
            </button>
          ))}
          {["👀", "👍"]
            .filter((emoji) => !groups.some((group) => group.emoji === emoji))
            .map((emoji) => (
            <button
              type="button"
              key={`add-${emoji}`}
              className="tapback tapback-add"
              disabled={busy}
              aria-label={`react ${emoji} to ${message.senderName}`}
              onClick={() => props.onReact(emoji)}
            >
              {emoji}
            </button>
          ))}
          <span className="msg-time">{clock(message.at)}</span>
        </div>
      </div>
    </div>
  );
}

function groupReactions(reactions: DemoMessage["reactions"]): { emoji: string; by: string[] }[] {
  const groups: { emoji: string; by: string[] }[] = [];
  for (const reaction of reactions) {
    const group = groups.find((candidate) => candidate.emoji === reaction.emoji);
    if (group) group.by.push(reaction.by);
    else groups.push({ emoji: reaction.emoji, by: [reaction.by] });
  }
  return groups;
}

function initials(name: string): string {
  return name.trim().slice(0, 1).toLowerCase();
}

function problem(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 404) return "the demo isn't on this server yet.";
    if (e.status === 400) return "bluff couldn't read that one. try the exact wording.";
    if (e.status === 409) return "that already happened. try something else.";
  }
  return "bluff didn't answer. check the server and try again.";
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).toLowerCase();
}

function when(ms: number, withTime = false): string {
  return new Date(ms)
    .toLocaleString(undefined, withTime ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric" })
    .toLowerCase();
}
