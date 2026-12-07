// A belief's receipt commitment: a canonical payload and its SHA-256. Only the commitment goes
// on-chain, so the chain never sees a phone number, handle or the quote itself. Anyone holding the
// payload can recompute the hash.
//
// Version 2 (plain receipts) and version 3 (frozen-forecast receipts) name the group and member by
// hashes salted with 16 random bytes per receipt. The salt stays with focal, never in the payload: a
// published salt would let anyone try every phone number against memberHash in seconds. So a v2 or v3
// payload can be shown on /r/:id and hashed in the viewer's browser. Version 3 additionally anchors
// the forecast's safe grading terms (market, title, side, cutoff, rule version, lock time) with no
// raw identity or message ID. Version 1 (older receipts) hashed with a fixed prefix only, which a
// phone-number sweep reverses: its other fields and its commitment are all a sweep needs, so no public
// route serves a v1 receipt at all (http/public-api.ts).
import { createHash, randomBytes } from "node:crypto";
import type { Belief } from "../basket/types.ts";

/** Safe locked grading terms anchored into a v3 receipt payload (no raw identity or message ID). */
export interface ReceiptForecastTerms {
  marketId: string;
  marketTitle: string;
  side: "yes" | "no";
  cutoffAt: number;
  ruleVersion: 1;
  lockedAt: number;
}

export interface BeliefReceiptPayload {
  version: 1 | 2 | 3;
  beliefId: string;
  groupHash: string;
  memberHash: string;
  kind: "price" | "event";
  quote: string;
  subject: string | null;
  direction: string | null;
  claim: string | null;
  stance: string | null;
  horizon: string;
  confidence: string;
  at: number;
  forecast?: ReceiptForecastTerms;
}

export const MEMO_PREFIX = "focal:v1:";
export const LEGACY_MEMO_PREFIX = "bluff:v1:";

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** A new receipt's salt: 16 random bytes, as 32 lowercase hex characters. */
export const receiptSalt = () => randomBytes(16).toString("hex");

const saltPattern = /^[0-9a-f]{32}$/;

/**
 * A v3 payload with the receipt's salt and locked grading terms; a v2 payload with the receipt's
 * salt alone; or a v1 payload (older receipts) when the salt is null.
 */
export function canonicalPayload(
  belief: Belief,
  salt: string | null,
  forecast?: ReceiptForecastTerms,
): BeliefReceiptPayload {
  if (salt !== null && !saltPattern.test(salt)) throw new Error("A receipt salt is 32 lowercase hex characters");
  if (forecast !== undefined && salt === null) throw new Error("A v3 receipt requires a salt");
  const salted = (kind: "group" | "member", id: string) =>
    sha256(salt === null ? `bluff:${kind}:${id}` : `bluff:${kind}:${salt}:${id}`).slice(0, 16);
  const base = {
    beliefId: belief.id,
    groupHash: salted("group", belief.groupId),
    memberHash: salted("member", belief.memberId),
    kind: belief.kind,
    quote: belief.quote,
    subject: belief.kind === "price" ? belief.subject : null,
    direction: belief.kind === "price" ? belief.direction : null,
    claim: belief.kind === "event" ? belief.claim : null,
    stance: belief.kind === "event" ? belief.stance : null,
    horizon: belief.horizon,
    confidence: belief.confidence,
    at: belief.at,
  };
  if (forecast !== undefined) {
    return {
      version: 3,
      ...base,
      forecast: {
        marketId: forecast.marketId,
        marketTitle: forecast.marketTitle,
        side: forecast.side,
        cutoffAt: forecast.cutoffAt,
        ruleVersion: forecast.ruleVersion,
        lockedAt: forecast.lockedAt,
      },
    };
  }
  return {
    version: salt === null ? 1 : 2,
    ...base,
  };
}

/** JSON with keys sorted at every level, so the same payload always gives the same bytes. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** 64 lowercase hex characters. */
export function commitmentHash(payload: BeliefReceiptPayload): string {
  return sha256(canonicalJson(payload));
}

/**
 * The memo stamped on-chain: `focal:v1:<hash>`, 73 bytes, for any payload version: the memo's
 * format is v1, whatever the payload's. Nothing from the payload but the hash goes on-chain, since a
 * belief's subject is free text from chat.
 */
export function formatMemo(payload: BeliefReceiptPayload, hash: string): string {
  if ((payload.version !== 1 && payload.version !== 2 && payload.version !== 3) || !/^[0-9a-f]{64}$/.test(hash)) {
    throw new Error("Not a belief commitment");
  }
  return `${MEMO_PREFIX}${hash}`;
}

export function isValidReceiptMemo(payload: BeliefReceiptPayload, hash: string, memoText: string): boolean {
  return memoText === formatMemo(payload, hash) || memoText === `${LEGACY_MEMO_PREFIX}${hash}`;
}

/** Whether the belief, with its receipt's salt (null for a v1 receipt) and optional forecast terms, gives the expected commitment. */
export function verifyCommitment(
  belief: Belief,
  expectedHash: string,
  salt: string | null = null,
  forecast?: ReceiptForecastTerms,
): boolean {
  return commitmentHash(canonicalPayload(belief, salt, forecast)) === expectedHash.toLowerCase();
}
