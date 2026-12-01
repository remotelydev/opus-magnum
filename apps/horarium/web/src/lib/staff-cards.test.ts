import assert from "node:assert/strict";
import { test } from "node:test";
import type { Account, Staff } from "./api.ts";
import { nameWords, sharedCards, suggestCard } from "./staff-cards.ts";

const card = (id: number, name: string): Staff => ({
  id,
  name,
  kind: "person",
  title: null,
  phone: null,
  email: null,
  active: true,
  sortOrder: id,
  color: null,
  sites: [],
});
const account = (id: number, name: string, login: string, staffId: number | null = null, pending = false): Account => ({
  id,
  login,
  name,
  role: "doctor",
  staffId,
  staffName: null,
  active: !pending,
  pending,
  twoFactor: false,
  requestedAt: null,
  lastLoginAt: null,
});

const cards = [card(1, "lek. dent. Bartłomiej Nowak"), card(2, "Anna Kowalska"), card(3, "dr Anna Wiśniewska")];

test("names without titles or Polish letters", () => {
  assert.deepEqual(nameWords("lek. dent. Bartłomiej Nowak"), ["bartlomiej", "nowak"]);
  assert.deepEqual(nameWords("dr n. med. Żaneta Łęcka-Ślusarz"), ["zaneta", "lecka", "slusarz"]);
});

test("suggests the card by surname, short first name or login", () => {
  assert.equal(suggestCard(account(10, "Bart", "bart"), cards, [])?.id, 1);
  assert.equal(suggestCard(account(10, "B. Nowak", "bnowak"), cards, [])?.id, 1);
  assert.equal(suggestCard(account(10, "Ania", "a.wisniewska"), cards, [])?.id, 3);
});

test("no guess when two cards fit as well or nothing fits", () => {
  assert.equal(suggestCard(account(10, "Anna", "anna"), cards, []), null);
  assert.equal(suggestCard(account(10, "Zofia Lis", "zlis"), cards, []), null);
});

test("a card already tied to someone else is not suggested", () => {
  assert.equal(suggestCard(account(10, "Anna", "anna"), cards, [account(11, "Anna W.", "aw", 3)])?.id, 2);
});

test("cards tied to more than one account", () => {
  const shared = sharedCards([
    account(1, "Bart", "b", 1),
    account(2, "Bartek", "bt", 1),
    account(3, "Anna", "a", 2),
    account(4, "Nowy", "n", 2, true),
  ]);
  assert.deepEqual([...shared], [[1, ["Bart", "Bartek"]]]);
});
