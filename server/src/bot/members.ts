// Who is in each group, what Bluff calls them, and each call's progress.
//
// A member's name comes from Bluff's own record, never from the model. The first of:
//   1. the name they chose at setup, on the wallet of the member their chat identity is bound to
//   2. the name they gave with "call me sam"
//   3. the chat app's own name for them, kept per group and refreshed whenever they speak or react:
//      a Telegram first name (iMessage has none)
//   4. their handle's last four digits, "…1234"
// Two members of one group whose names read the same are told apart in its chat by those digits, "sam …1234", which
// the group already sees. Public pages number them instead, from roster() (publicNames in http/public-api.ts).
import type { DatabaseSync } from "node:sqlite";
import { displayName } from "../wallets/api.ts";
import { ChatIdentities } from "../wallets/identities.ts";
import type { ChatApp } from "../wallets/identities.ts";
import type { WalletStorage } from "../wallets/storage.ts";
import { handleFallback } from "./transport.ts";

/**
 * What became of a call. Only "done", "ambiguous" and a claimed call still in flight (no outcome yet)
 * mean the member is in.
 */
export type CallOutcome =
  | "done" | "ambiguous" | "insufficient_funds" | "below_minimum" | "failed"
  | "already_in" | "expired" | "too_big" | "no_wallet" | "paused"
  /** A plain call, fade or 👍: Bluff asked how much. */
  | "no_amount";

/** A call claimed under a confirmation but never finished, because the process stopped in between. */
export interface UnfinishedCall {
  offerId: string;
  /** The member's phone handle, which the confirmation is under. */
  handle: string;
  confirmationId: number;
  amountMicros: bigint;
}

const holding = "(outcome IN ('done', 'ambiguous') OR (outcome IS NULL AND confirmation_id IS NOT NULL))";

/** A member of one group, named from Bluff's own record, never from the model. */
export interface GroupMember {
  handle: string;
  name: string;
}

/** A person in a group, named as Bluff names them before any two alike are told apart. */
export interface RosterPerson {
  /** Who they are (Person.key): a handle, so it's only ever a key, never shown. */
  key: string;
  name: string;
}

/** One person as Bluff names them. */
interface Person {
  /** Who they are: their member (phone handle) once their chat identity is bound, else that chat handle. */
  key: string;
  member: string | undefined;
  name: string;
  /** Their chat handle's last four digits, "…1234". */
  digits: string;
}

export class ChatMembers {
  private readonly db: DatabaseSync;
  private readonly wallets: Pick<WalletStorage, "member" | "setDisplayName">;
  private readonly identities: Pick<ChatIdentities, "member" | "handleOf">;

  constructor(
    db: DatabaseSync, wallets: Pick<WalletStorage, "member" | "setDisplayName">, identities: Pick<ChatIdentities, "member" | "handleOf">,
  ) {
    this.db = db;
    this.wallets = wallets;
    this.identities = identities;
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_members (
        group_id TEXT NOT NULL, handle TEXT NOT NULL, fallback TEXT NOT NULL, seen_at INTEGER NOT NULL,
        PRIMARY KEY (group_id, handle)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS member_names (
        handle TEXT PRIMARY KEY, name TEXT NOT NULL, updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS chat_calls (
        event_id TEXT PRIMARY KEY, offer_id TEXT NOT NULL, handle TEXT NOT NULL, outcome TEXT, at INTEGER NOT NULL,
        confirmation_id INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS chat_calls_member ON chat_calls (offer_id, handle);
    `);
    const columns = db.prepare("SELECT name FROM pragma_table_info('chat_calls')").all().map((c) => c.name);
    if (!columns.includes("confirmation_id")) db.exec("ALTER TABLE chat_calls ADD COLUMN confirmation_id INTEGER");
    const memberColumns = db.prepare("SELECT name FROM pragma_table_info('chat_members')").all().map((c) => c.name);
    if (!memberColumns.includes("username")) db.exec("ALTER TABLE chat_members ADD COLUMN username TEXT");
  }

  /**
   * A member spoke, reacted or joined. `fallback` is the transport's fallbackName: the chat app's name for them, or their
   * digits. `username` (InboundMessage.username) replaces the one kept when given, null included; undefined keeps it.
   */
  see(groupId: string, handle: string, fallback: string, at: number, username?: string | null): void {
    this.db.prepare(`
      INSERT INTO chat_members (group_id, handle, fallback, seen_at, username) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET fallback = excluded.fallback, seen_at = excluded.seen_at,
        username = CASE WHEN ? THEN excluded.username ELSE username END
    `).run(groupId, handle, fallback, at, username ?? null, username === undefined ? 0 : 1);
  }

  /** Each member's Telegram username in the group, by chat handle: only those who have one. */
  usernames(groupId: string): Map<string, string> {
    return new Map(this.db.prepare("SELECT handle, username FROM chat_members WHERE group_id = ? AND username IS NOT NULL")
      .all(groupId).map(({ handle, username }) => [String(handle), String(username)]));
  }

  leave(groupId: string, handle: string): void {
    this.db.prepare("DELETE FROM chat_members WHERE group_id = ? AND handle = ?").run(groupId, handle);
  }

  /** The group's members by chat handle, each named as names() names them. */
  list(app: ChatApp | undefined, groupId: string): GroupMember[] {
    const nameOf = this.names(app, groupId);
    return this.db.prepare("SELECT handle FROM chat_members WHERE group_id = ? ORDER BY handle")
      .all(groupId).map(({ handle }) => ({ handle: String(handle), name: nameOf(String(handle)) }));
  }

  /**
   * What Bluff calls each member in this group, looked up by their chat handle or by their member
   * (phone) handle. Read when called: a name given later isn't in it. `app` is the group's chat app;
   * without it no chat identity is resolved to its member.
   */
  names(app: ChatApp | undefined, groupId: string): (handle: string) => string {
    const people = this.group(app, groupId);
    const keys = new Map<string, Set<string>>();
    for (const { key, name } of people.values()) keys.set(name, (keys.get(name) ?? new Set()).add(key));
    return (handle) => {
      const person = people.get(handle) ?? this.outsider(app, handle);
      const alike = [...keys.get(person.name) ?? []].some((key) => key !== person.key);
      return alike && person.name !== person.digits ? `${person.name} ${person.digits}` : person.name;
    };
  }

  /**
   * The group's people, each once, named as names() names them but with no two alike told apart: whoever `first` lists
   * (handles, in that order), then the group's other members in the order Bluff first saw them there. `of` finds
   * anyone, in the group or not, by either of their handles, as names() does.
   */
  roster(app: ChatApp | undefined, groupId: string, first: Iterable<string>): { people: RosterPerson[]; of(handle: string): RosterPerson } {
    const group = this.group(app, groupId);
    const of = (handle: string): RosterPerson => {
      const { key, name } = group.get(handle) ?? this.outsider(app, handle);
      return { key, name };
    };
    const joined = this.db.prepare("SELECT handle FROM chat_members WHERE group_id = ? ORDER BY rowid").all(groupId);
    const people = new Map<string, RosterPerson>();
    for (const handle of [...first, ...joined.map((row) => String(row.handle))]) {
      const person = of(handle);
      if (!people.has(person.key)) people.set(person.key, person);
    }
    return { people: [...people.values()], of };
  }

  /** "call me sam": a name that already passed displayName(). It's also the setup name of the member the identity is bound to. */
  setName(app: ChatApp, handle: string, name: string, at: number): void {
    this.db.prepare(`
      INSERT INTO member_names (handle, name, updated_at) VALUES (?, ?, ?)
      ON CONFLICT DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at
    `).run(handle, name, at);
    const member = this.identities.member(app, handle);
    if (member !== undefined && this.wallets.member(member)) this.wallets.setDisplayName(member, name, at);
  }

  /**
   * A valid setup display name focal already learned for this member from "call me ..." or from a bound
   * chat app (such as a Telegram first name). Digits like "…1234" never pass displayName(), so iMessage
   * phones without a chosen name return null and still ask during /setup.
   */
  knownName(memberHandle: string): string | null {
    const bound = this.db.prepare("SELECT handle FROM chat_identities WHERE member_handle = ? ORDER BY linked_at DESC")
      .all(memberHandle).map((row) => String(row.handle));
    const handles = [memberHandle, ...bound];
    const readChosen = this.db.prepare("SELECT name FROM member_names WHERE handle = ?");
    for (const h of handles) {
      const row = readChosen.get(h);
      const valid = row ? displayName(String(row.name)) : null;
      if (valid) return valid;
    }
    const readFallback = this.db.prepare("SELECT fallback FROM chat_members WHERE handle = ? ORDER BY seen_at DESC LIMIT 1");
    for (const h of handles) {
      const row = readFallback.get(h);
      const valid = row ? displayName(String(row.fallback)) : null;
      if (valid) return valid;
    }
    return null;
  }

  /** The group's members by chat handle, and by member (phone) handle too once their chat identity is bound. */
  private group(app: ChatApp | undefined, groupId: string): Map<string, Person> {
    const people = new Map<string, Person>();
    for (const row of this.db.prepare("SELECT handle, fallback FROM chat_members WHERE group_id = ? ORDER BY seen_at DESC").all(groupId)) {
      people.set(String(row.handle), this.person(app, String(row.handle), String(row.fallback)));
    }
    // A member's phone handle (trades are under it) is the same person as their chat identity here.
    for (const person of [...people.values()]) if (person.member !== undefined && !people.has(person.member)) people.set(person.member, person);
    return people;
  }

  /** A chat identity as Bluff names it, with `fallback` from its chat_members row. */
  private person(app: ChatApp | undefined, handle: string, fallback: string | undefined): Person {
    const member = (app && this.identities.member(app, handle)) || (this.wallets.member(handle) ? handle : undefined);
    const chosen = this.db.prepare("SELECT name FROM member_names WHERE handle = ?").get(handle);
    const digits = handleFallback(handle);
    const name = (member === undefined ? undefined : this.wallets.member(member)?.displayName)
      ?? (chosen ? String(chosen.name) : undefined) ?? (fallback || digits);
    return { key: member ?? handle, member, name, digits };
  }

  /**
   * Someone with no row in the group (they left, or a trade's phone handle whose chat identity never spoke
   * there): their bound chat identity, with the chat app's name for it from wherever it was seen last.
   */
  private outsider(app: ChatApp | undefined, handle: string): Person {
    const chat = app && !ChatIdentities.isMember(app, handle) ? this.identities.handleOf(app, handle) ?? handle : handle;
    const seen = this.db.prepare("SELECT fallback FROM chat_members WHERE handle = ? ORDER BY seen_at DESC LIMIT 1").get(chat);
    return this.person(app, chat, seen ? String(seen.fallback) : undefined);
  }

  /**
   * Whether this chat event was already handled. A call the process stopped in the middle of comes
   * back as unfinished, to be finished under its confirmation.
   */
  seenCall(eventId: string): { unfinished?: UnfinishedCall } | undefined {
    const select = this.db.prepare(`
      SELECT c.offer_id, c.handle, c.outcome, c.confirmation_id, m.amount_micros FROM chat_calls c
      LEFT JOIN money_confirmations m ON m.id = c.confirmation_id WHERE c.event_id = ?
    `);
    select.setReadBigInts(true);
    const row = select.get(eventId);
    if (!row) return;
    if (row.outcome !== null || row.confirmation_id === null || row.amount_micros === null) return {};
    return { unfinished: {
      offerId: String(row.offer_id), handle: String(row.handle), confirmationId: Number(row.confirmation_id),
      amountMicros: BigInt(row.amount_micros as bigint),
    } };
  }

  /** Whether the member holds a basket from this card, or has a call on it in flight. */
  holds(offerId: string, handle: string): boolean {
    return this.db.prepare(`SELECT 1 FROM chat_calls WHERE offer_id = ? AND handle = ? AND ${holding}`).get(offerId, handle) !== undefined;
  }

  /** Who holds (or has in flight) each of these offers, oldest call first, each handle once. */
  holders(offerIds: readonly string[]): string[] {
    const select = this.db.prepare(`SELECT handle FROM chat_calls WHERE offer_id = ? AND ${holding} ORDER BY at, rowid`);
    return [...new Set(offerIds.flatMap((offerId) => select.all(offerId).map((row) => String(row.handle))))];
  }

  /** Whether the member holds (or has in flight) any of these offers: a card and its variants. */
  holdsAny(offerIds: readonly string[], handle: string): boolean {
    return offerIds.some((offerId) => this.holds(offerId, handle));
  }

  /** Records a call that stopped before any confirmation, once per chat event. */
  refuseCall(eventId: string, offerId: string, handle: string, outcome: CallOutcome, at: number): void {
    this.db.prepare(`
      INSERT INTO chat_calls (event_id, offer_id, handle, outcome, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
    `).run(eventId, offerId, handle, outcome, at);
  }

  /**
   * Claims the call for this chat event and records the member's confirmation (`confirm`, which
   * joins this transaction) together, so a crash leaves both or neither. "already_in" when the
   * member holds this card already, or any of `related` (the card and its variants: a member holds
   * one basket per card, whichever side or leg); then nothing is confirmed.
   */
  claimCall(
    eventId: string, offerId: string, handle: string, at: number, confirm: () => number, related: readonly string[] = [offerId],
  ): { confirmationId: number } | "seen" | "already_in" {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      let result: { confirmationId: number } | "seen" | "already_in";
      if (this.db.prepare("SELECT 1 FROM chat_calls WHERE event_id = ?").get(eventId)) {
        result = "seen";
      } else if (this.holdsAny([offerId, ...related], handle)) {
        this.refuseCall(eventId, offerId, handle, "already_in", at);
        result = "already_in";
      } else {
        const confirmationId = confirm();
        this.db.prepare("INSERT INTO chat_calls (event_id, offer_id, handle, outcome, at, confirmation_id) VALUES (?, ?, ?, NULL, ?, ?)")
          .run(eventId, offerId, handle, at, confirmationId);
        result = { confirmationId };
      }
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** A call's outcome: null while it's in flight (or was, when the process stopped), undefined for no such call. */
  callOutcome(eventId: string): CallOutcome | null | undefined {
    const row = this.db.prepare("SELECT outcome FROM chat_calls WHERE event_id = ?").get(eventId);
    return row ? (row.outcome as CallOutcome | null) : undefined;
  }

  finishCall(eventId: string, outcome: CallOutcome): void {
    this.db.prepare("UPDATE chat_calls SET outcome = ? WHERE event_id = ?").run(outcome, eventId);
  }
}
