// The scope the split engine tests post in, and a member's confirmation of a line under a fresh chat
// event, with a stand-in for the amount guard's confirmation.
import type { ChatReaction, ChatScope, SplitStorage } from "../../src/split/index.ts";

export const scope: ChatScope = { app: "imessage", groupId: "g" };

let event = 0;

export function confirmLine(storage: SplitStorage, reaction: ChatReaction, now: number, where: ChatScope = scope) {
  const id = ++event;
  return storage.confirmShare(where, `event-${id}`, reaction, now, () => id)?.confirmation;
}
