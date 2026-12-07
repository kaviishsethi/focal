// The conviction card: what Bluff posts in the chat, on the web. Author, the quote, what it backs, then a tear line
// with one pair of 8px notches above the stub (Call/Fade, a tally, or Bluff's line). BRAND_KIT.md §3 and §7.
import type { ReactNode } from "react";
import nod from "../../../docs/brand/bluff-nod.svg";
import pokerFace from "../../../docs/brand/bluff-poker-face.svg";
import smirk from "../../../docs/brand/bluff-smirk.svg";
import "./brand.css";

export type Expression = "poker" | "smirk" | "nod";
const FACES: Record<Expression, string> = { poker: pokerFace, smirk, nod };

export interface TicketLeg {
  label: string;
  /** The venue and price, in words: "phoenix · $182.40", "jupiter · spot". */
  detail?: string;
  /** "75%" before an amount, "$15" after. */
  share?: string;
}

export function ConvictionTicket(props: {
  author: string;
  authorAvatar?: "initial" | "tell";
  /** "imessage · 2h" */
  meta?: string;
  quote: string;
  /** "bullish nvda · a few weeks · medium" */
  read?: string;
  legs: readonly TicketLeg[];
  stub?: ReactNode;
  face?: Expression;
  /** Clamp the quote to four lines (lists only). */
  clamp?: boolean;
  /** Fold the legs away, for a card that's still being assembled. */
  legsHidden?: boolean;
  className?: string;
  labelledBy?: string;
}) {
  const [initial = "?"] = props.author.trim().replace(/^@/, "");
  const read = props.read?.split(" · ").filter((part) => part.toLowerCase() !== "unspecified").join(" · ");
  return (
    <article className={`ticket brand${props.className ? ` ${props.className}` : ""}`} aria-labelledby={props.labelledBy}>
      <div className="ticket-body">
        <header className="ticket-head">
          {props.authorAvatar === "initial" ? (
            <span className="ticket-initial" aria-hidden="true">{initial.toLowerCase()}</span>
          ) : (
            <img className="ticket-face" src={FACES[props.face ?? "poker"]} alt="" width={32} height={32} />
          )}
          <p className="ticket-author">
            <span className="ticket-name">{props.author}</span>
            {props.meta && <span className="ticket-meta"> · {props.meta}</span>}
          </p>
        </header>
        <blockquote className={`ticket-quote${props.clamp ? " ticket-quote-clamp" : ""}`}>
          <p>“{props.quote}”</p>
        </blockquote>
        {read && <p className="ticket-read">{read}</p>}
        {props.legs.length > 0 && (
          <ul className={`ticket-legs${props.legsHidden ? " ticket-legs-hidden" : ""}`} aria-hidden={props.legsHidden || undefined}>
            {props.legs.map((leg) => (
              <li key={leg.label} className="ticket-leg">
                <span className="ticket-leg-what">
                  <span className="ticket-leg-label">{leg.label}</span>
                  {leg.detail && <span className="ticket-leg-detail">{leg.detail}</span>}
                </span>
                {leg.share && <span className="ticket-leg-share num">{leg.share}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      {props.stub != null && <div className="ticket-stub">{props.stub}</div>}
    </article>
  );
}

/**
 * Call against fade, as a single bar: crimson for the money behind the take, ink for the money against it. With
 * nothing called or faded it's the empty track, so no money shows on either side.
 */
export function ConvictionSplit(props: { callers: number; faders: number; callLabel?: string; fadeLabel?: string }) {
  const total = props.callers + props.faders;
  const callPct = total === 0 ? null : Math.round((props.callers / total) * 100);
  return (
    <div className="split">
      <div
        className={callPct === null ? "split-bar split-bar-empty" : "split-bar"}
        role="img"
        aria-label={`${props.callers} called, ${props.faders} faded`}
        style={callPct === null ? undefined : { ["--call" as string]: `${callPct}%` }}
      />
      <p className="split-legend num">
        <span>{props.callLabel ?? `${props.callers} called`}</span>
        <span>{props.fadeLabel ?? `${props.faders} faded`}</span>
      </p>
    </div>
  );
}
