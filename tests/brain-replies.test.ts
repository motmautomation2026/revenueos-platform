// "What people replied" / "What people said" on the Email and Calls pages (lib/brain/replies.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildReplies, replyOnly, type ReplyLeadRow } from "../lib/brain/replies";

const row = (over: Partial<ReplyLeadRow>): ReplyLeadRow => ({
  contact_id: "c1",
  quickicp_person_id: 7,
  run_key: "x-2026-12",
  task_id: "W2-C1-EMAIL-A",
  channel: "email",
  replied: false,
  answered: false,
  interested: false,
  call_outcome: null,
  replied_at: null,
  reply_text: null,
  first_at: "2026-12-21T05:00:00Z",
  ...over,
});
const people = new Map([["7", { name: "Asha Rao", role: "Sales Head", company: "Acme Forgings" }]]);
const names = { runKey: "x-2026-12", names: new Map([["C1", "Auto component makers"]]) };

test("an email reply shows who, what they wrote (without the quoted mail) and where it came from", () => {
  const [r, ...rest] = buildReplies(
    [
      row({ replied: true, replied_at: "2026-12-22T06:00:00Z", reply_text: "Yes, send details.\n\nOn Mon, 21 Dec 2026 at 10:00, Team wrote:\n> Hi Asha" }),
      row({ contact_id: "c2", quickicp_person_id: 8 }), // sent, never replied
    ],
    "email",
    people,
    names
  );
  assert.equal(rest.length, 0);
  assert.equal(r.who, "Asha Rao");
  assert.equal(r.about, "Sales Head · Acme Forgings");
  assert.equal(r.label, "Replied");
  assert.equal(r.text, "Yes, send details.");
  assert.equal(r.where, "Batch 2 · Auto component makers · version A");
});

test("interested is marked; another month's C1 is not given this month's name; newest first", () => {
  const out = buildReplies(
    [
      row({ replied: true, reply_text: "Old", replied_at: "2026-11-10T00:00:00Z", run_key: "x-2026-11", contact_id: "c9" }),
      row({ replied: true, reply_text: "Book a demo", interested: true, replied_at: "2026-12-23T00:00:00Z" }),
    ],
    "email",
    people,
    names
  );
  assert.deepEqual(out.map((r) => r.text), ["Book a demo", "Old"]);
  assert.equal(out[0].label, "Interested");
  assert.equal(out[0].interested, true);
  assert.equal(out[1].where, "Batch 2 · campaign 1 · version A");
  assert.equal(out[1].who, "Asha Rao");
});

test("calls: answered and outcomes count, a no-answer does not; a missing summary stays null; retries named", () => {
  const out = buildReplies(
    [
      row({ channel: "call", task_id: "W1-C1-CALL-B", answered: true, call_outcome: "no_answer", contact_id: "a" }),
      row({ channel: "call", task_id: "W1-C1-CALL-B", answered: true, call_outcome: null, contact_id: "b", first_at: "2026-12-20T00:00:00Z" }),
      row({ channel: "call", task_id: "W1-C1-CALL-A-R1", call_outcome: "not_interested", reply_text: "Already has a vendor.", contact_id: "c", first_at: "2026-12-22T00:00:00Z" }),
      row({ channel: "email", replied: true, reply_text: "email, not a call", contact_id: "d" }),
    ],
    "call",
    people,
    names
  );
  assert.deepEqual(out.map((r) => [r.label, r.text]), [
    ["Not interested", "Already has a vendor."],
    ["Answered", null],
  ]);
  assert.equal(out[0].where, "Batch 1 · Auto component makers · version A · retry 1");
  assert.equal(out[1].at, "2026-12-20T00:00:00Z");
});

test("an unknown person, and one line per person per campaign", () => {
  const out = buildReplies(
    [row({ replied: true, quickicp_person_id: null }), row({ replied: true, quickicp_person_id: null })],
    "email",
    new Map()
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].who, "Someone on the list");
  assert.equal(out[0].about, "");
  assert.equal(out[0].text, null);
});

test("replyOnly keeps the whole text when there is nothing quoted", () => {
  assert.equal(replyOnly("  Call me tomorrow  "), "Call me tomorrow");
  assert.equal(replyOnly("Thanks\r\n-----Original Message-----\r\nFrom: x"), "Thanks");
  assert.equal(replyOnly("> only quoted"), "> only quoted");
  assert.equal(
    replyOnly("yes I am interested\r\nWhen we can schedule a meeting..\r\n\r\nOn Mon, Nov 9, 2026 at 6:50 PM Team <\r\nteam@x.com> wrote:\r\n> Hi"),
    "yes I am interested\nWhen we can schedule a meeting.."
  );
  assert.equal(replyOnly("On Monday we can talk.\nThanks"), "On Monday we can talk.\nThanks");
});
