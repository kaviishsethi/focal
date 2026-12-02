import type { ChatReaction } from "./types.ts";

// The only words that confirm, compared whole: the payer confirms a readback with "yes" or "right", a member confirms
// their own line with "pay". Case, surrounding space and a trailing "." or "!" aside, nothing else counts: not "yes but",
// not "sure", not "yeah".
export const readbackWords = ["yes", "right"] as const;
export const shareWords = ["pay"] as const;

// A 👍: the like tapback, or a custom 👍 in any skin tone.
function thumbsUp(reaction: string, emoji: string | undefined): boolean {
  return reaction === "like" || (reaction === "custom" && /^👍[\u{1F3FB}-\u{1F3FF}]?$/u.test(emoji ?? ""));
}

// The message a reaction is on.
export function reactedTo(reaction: ChatReaction): string {
  return reaction.kind === "tapback" ? reaction.messageId : reaction.replyTo;
}

// True when `reaction` is `memberId` confirming Bluff's message `messageId`: a 👍 on it, or a reply to it that is
// exactly one of `words`. Anyone else's reaction, or a reaction on any other message, confirms nothing.
export function confirms(
  reaction: ChatReaction,
  target: { messageId: string; memberId: string },
  words: readonly string[],
): boolean {
  if (reaction.memberId !== target.memberId || reactedTo(reaction) !== target.messageId) return false;
  if (reaction.kind === "tapback") return thumbsUp(reaction.reaction, reaction.emoji);
  const said = reaction.text.normalize("NFKC").trim().toLowerCase().replace(/[.!]+$/, "");
  return words.includes(said);
}
