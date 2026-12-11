import assert from "node:assert/strict";
import { test } from "node:test";
import { applyTotals, callOutcomeLine, emailLine, interestedLine, summariseTotals, type LeadRow } from "../lib/brain/totals";
import type { FunnelStage } from "../lib/brain/tools";

const lead = (channel: string, contact_id: string, over: Partial<LeadRow> = {}): LeadRow => ({
  channel,
  contact_id,
  replied: false,
  interested: false,
  ...over,
});

const totals = summariseTotals({
  companies: 284,
  people: 309,
  leads: [
    lead("email", "a"),
    lead("email", "a"), // same person in a second campaign: one person
    lead("email", "b", { replied: true }),
    lead("call", "a", { interested: true }),
    lead("whatsapp", "c", { interested: true }),
  ],
  calls: [{ status: "completed" }, { status: "no_answer" }, { status: "completed" }, { status: null }],
  emailStatus: [{ SENT: 400, UNKNOWN_OUTCOME: 50, SKIPPED: 40 }, { SENT: 65, UNKNOWN_OUTCOME: 4, SKIPPED: 9, FAILED: 3 }],
  whatsappSent: 175,
});

test("people are distinct contacts; sent is tool-confirmed only", () => {
  assert.deepEqual(totals.leads, { companies: 284, people: 309 });
  assert.equal(totals.email.people, 2);
  assert.equal(totals.email.replied, 1);
  assert.equal(totals.email.sent, 465);
  assert.equal(totals.email.unconfirmed, 54);
  assert.equal(totals.email.skipped, 49);
  assert.equal(totals.calls.total, 4);
  assert.equal(totals.calls.interested, 1);
  assert.equal(totals.whatsapp.sent, 175);
  assert.equal(totals.reached, 3);
});

test("interested is unique people across channels", () => {
  // quickhowl-3e11e3: 1 interested after a call + Robin Philip on WhatsApp = 2.
  assert.equal(totals.interested, 2);
  assert.equal(interestedLine(totals), "1 call · 1 WhatsApp");
  // The same person interested on two channels is one person.
  const twice = summariseTotals({
    companies: 0,
    people: 0,
    leads: [lead("call", "a", { interested: true }), lead("whatsapp", "a", { interested: true })],
    calls: [],
    emailStatus: [],
    whatsappSent: 0,
  });
  assert.equal(twice.interested, 1);
});

test("email line and call outcomes read as the tiles show them", () => {
  assert.equal(
    emailLine({ ...totals.email, people: 225 }),
    "465 emails to 225 people · 54 unconfirmed · 49 skipped",
  );
  assert.equal(emailLine({ ...totals.email, sent: 1, people: 1, unconfirmed: 0, skipped: 0 }), "1 email to 1 person");
  assert.equal(callOutcomeLine(totals.calls), "2 completed · 1 no answer · 1 unknown");
});

test("the pipeline takes results from the totals and keeps the plan's targets", () => {
  const stage = (key: string, target: number): FunnelStage => ({
    key,
    label: key,
    taskId: "T",
    agent: "A",
    status: "done",
    achieved: 242,
    target,
    planTarget: target,
  });
  const funnel = applyTotals([stage("accounts", 300), stage("emails", 250), stage("calls", 200), stage("opportunities", 5)], totals);
  assert.deepEqual(
    funnel.map((s) => [s.key, s.label, s.achieved, s.target]),
    [
      ["accounts", "accounts", 284, 300],
      ["emails", "People emailed", 2, 250],
      ["calls", "calls", 4, 200],
      ["interested", "Interested after calls", 1, null],
      ["opportunities", "opportunities", 242, 5],
    ],
  );
  assert.equal(applyTotals([stage("emails", 1)], null)[0].achieved, 242);
});
