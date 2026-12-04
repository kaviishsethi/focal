import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { ChatMembers } from "../../src/bot/members.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const at = Date.parse("2026-12-03T12:00:00Z");
const group = "-100";
const other = "-200";
// The founder's live test: Telegram user …6665, first name "Kaviish", set up from this phone as "kav".
const kav = "1234566665";
const phone = "+14155550042";

let db: DatabaseSync;
let wallets: WalletStorage;
let identities: ChatIdentities;
let members: ChatMembers;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  wallets = new WalletStorage(db);
  identities = new ChatIdentities(db);
  members = new ChatMembers(db, wallets, identities);
});

/** The member finishes setup: a wallet under their phone, the name they chose, their Telegram identity bound to it. */
function setUp(handle: string, memberHandle: string, name: string | undefined): void {
  wallets.saveMember({ handle: memberHandle, privyUserId: `privy-${handle}`, walletId: `wallet-${handle}`, address: `addr-${handle}` }, at);
  if (name) wallets.setDisplayName(memberHandle, name, at);
  expect(identities.link(identities.issue("telegram", handle, at, "web"), memberHandle, at)).toBe(true);
}

describe("member names", () => {
  it("names a Telegram member who finished setup by their setup name, through their identity's binding", () => {
    members.see(group, kav, "kaviish", at);
    expect(members.names("telegram", group)(kav)).toBe("kaviish");
    setUp(kav, phone, "kav");
    const nameOf = members.names("telegram", group);
    // By the chat handle their messages carry and by the phone handle their trades are under.
    expect([nameOf(kav), nameOf(phone)]).toEqual(["kav", "kav"]);
    expect(members.list("telegram", group)).toEqual([{ handle: kav, name: "kav" }]);
  });

  it("puts the setup name over \"call me\", and \"call me\" over the Telegram first name", () => {
    members.see(group, kav, "kaviish", at);
    members.setName("telegram", kav, "kavi", at);
    expect(members.names("telegram", group)(kav)).toBe("kavi");
    setUp(kav, phone, "kav");
    expect(members.names("telegram", group)(kav)).toBe("kav");
    // "call me" once set up renames their wallet, as it does on iMessage.
    members.setName("telegram", kav, "kv", at);
    expect(wallets.member(phone)?.displayName).toBe("kv");
    expect(members.names("telegram", group)(kav)).toBe("kv");
  });

  it("names a member with no row in the group by their bound identity, never by their phone's digits", () => {
    members.see(other, kav, "kaviish", at);
    setUp(kav, phone, undefined);
    expect(members.names("telegram", group)(phone)).toBe("kaviish");
    members.leave(other, kav);
    expect(members.names("telegram", group)(phone)).toBe("…6665");
  });

  it("tells apart two members of a group who share a name by their last four digits, in that group only", () => {
    members.see(group, "1001234", "sam", at);
    members.see(group, "1005678", "sam", at + 1);
    members.see(group, "1009999", "…9999", at);
    members.see(group, "2009999", "…9999", at);
    members.see(other, "1001234", "sam", at);
    members.see(other, "1003333", "maya", at);
    const here = members.names("telegram", group);
    expect(["1001234", "1005678"].map(here)).toEqual(["sam …1234", "sam …5678"]);
    // Digits are never doubled.
    expect(["1009999", "2009999"].map(here)).toEqual(["…9999", "…9999"]);
    expect(members.list("telegram", other)).toEqual([{ handle: "1001234", name: "sam" }, { handle: "1003333", name: "maya" }]);
    // A setup name that reads like someone else's is told apart too, by the chat handle's digits, under either handle.
    members.see(group, kav, "kaviish", at);
    setUp(kav, phone, "sam");
    const now = members.names("telegram", group);
    expect([now(kav), now(phone), now("1001234")]).toEqual(["sam …6665", "sam …6665", "sam …1234"]);
  });

  it("names iMessage members as before: setup name, then \"call me\", then the last four digits", () => {
    const sam = "+14155550001";
    const maya = "+14155550002";
    members.see(group, sam, "…0001", at);
    members.see(group, maya, "…0002", at);
    expect(members.list("imessage", group)).toEqual([{ handle: sam, name: "…0001" }, { handle: maya, name: "…0002" }]);
    members.setName("imessage", maya, "maya", at);
    wallets.saveMember({ handle: sam, privyUserId: "privy-sam", walletId: "wallet-sam", address: "addr-sam" }, at);
    wallets.setDisplayName(sam, "sammy", at);
    expect(members.list("imessage", group)).toEqual([{ handle: sam, name: "sammy" }, { handle: maya, name: "maya" }]);
    members.setName("imessage", sam, "sam", at);
    expect(wallets.member(sam)?.displayName).toBe("sam");
  });
});
