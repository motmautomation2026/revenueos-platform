import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseTaskId,
  percent,
  periods,
  rates,
  ratio,
  signupTotals,
  summariseResults,
  zero,
  type ResultLeadRow,
} from "../lib/brain/results";
import { managerNoteOf, type BrainDecisionRow } from "../lib/brain/view";

// Wed 16 Dec 2026 12:00 India time: the week starts Mon 14 Dec, the month 1 Dec (India midnight = 18:30 UTC before).
const NOW = new Date("2026-12-16T06:30:00Z");

const row = (task_id: string | null, channel: string, first_at: string | null, over: Partial<ResultLeadRow> = {}): ResultLeadRow => ({
  task_id,
  channel,
  delivered: true,
  opened: false,
  replied: false,
  bounced: false,
  opted_out: false,
  interested: false,
  first_at,
  ...over,
});

test("periods: Monday and the 1st at India midnight", () => {
  assert.deepEqual(periods(NOW), {
    weekStart: "2026-12-13T18:30:00.000Z",
    monthStart: "2026-11-30T18:30:00.000Z",
    monday: "2026-12-14",
  });
  // Monday 00:10 India time is still that Monday (UTC says Sunday)
  assert.equal(periods(new Date("2026-12-13T18:40:00Z")).monday, "2026-12-14");
});

test("task ids: R3 per campaign, the old one-batch ids, the plan's own, anything else", () => {
  assert.deepEqual(parseTaskId("W2-C1-EMAIL-B"), { campaign: "C1", version: "B" });
  assert.deepEqual(parseTaskId("W10-C12-WA-A"), { campaign: "C12", version: "A" });
  assert.deepEqual(parseTaskId("W1-CALL-A"), { campaign: "All campaigns", version: "A" });
  assert.deepEqual(parseTaskId("C3-EMAIL"), { campaign: "C3", version: "—" });
  assert.deepEqual(parseTaskId("T7"), { campaign: "Other", version: "—" });
  assert.deepEqual(parseTaskId(null), { campaign: "Other", version: "—" });
});

test("rates: of sent (bounced) and of delivered (open / read, reply); nothing to divide by = null, shown —", () => {
  const c = { ...zero(), sent: 200, delivered: 190, bounced: 10, opened: 57, replied: 19 };
  assert.deepEqual(rates(c), { bounced: 0.05, opened: 0.3, replied: 0.1 });
  assert.deepEqual(rates(zero()), { bounced: null, opened: null, replied: null });
  assert.equal(ratio(3, 0), null);
  assert.equal(percent(null), "—");
  assert.equal(percent(0), "0%");
  assert.equal(percent(1 / 3), "33.3%");
  assert.equal(percent(0.05), "5%");
});

test("results: per campaign / channel / version, this week vs month to date; last month left out", () => {
  const r = summariseResults(
    [
      row("W1-C1-EMAIL-A", "email", "2026-12-15T05:00:00Z", { opened: true, replied: true, interested: true }),
      row("W1-C1-EMAIL-A", "email", "2026-12-15T06:00:00Z", { delivered: false, bounced: true }),
      row("W1-C1-EMAIL-A", "email", "2026-12-08T06:00:00Z", { opened: true }), // earlier this month
      row("W1-C1-EMAIL-B", "email", "2026-12-15T06:00:00Z", { opted_out: true }),
      row("W1-C2-WA-A", "whatsapp", "2026-12-14T03:00:00Z", { opened: true, replied: true }),
      row("W1-EMAIL-A", "email", "2026-12-02T03:00:00Z"), // an old one-batch week
      row("W4-C1-EMAIL-A", "email", "2026-11-28T03:00:00Z", { interested: true }), // November
      row("W1-C1-EMAIL-A", "email", null), // no time: never counted
    ],
    NOW,
  );
  const line = (campaign: string, channel: string, version: string) =>
    r.lines.find((l) => l.campaign === campaign && l.channel === channel && l.version === version)!;
  assert.deepEqual(
    r.lines.map((l) => `${l.campaign} ${l.channel} ${l.version}`),
    ["C1 email A", "C1 email B", "C2 whatsapp A", "All campaigns email A"],
  );
  const a = line("C1", "email", "A");
  assert.deepEqual(a.week, { sent: 2, delivered: 1, bounced: 1, opened: 1, replied: 1, interested: 1, optedOut: 0 });
  assert.equal(a.month.sent, 3);
  assert.equal(a.month.opened, 2);
  assert.deepEqual(rates(a.week), { bounced: 0.5, opened: 1, replied: 1 });
  assert.equal(line("C1", "email", "B").week.optedOut, 1);
  assert.equal(rates(line("C2", "whatsapp", "A").week).opened, 1); // WhatsApp read rate
  assert.equal(line("All campaigns", "email", "A").week.sent, 0);
  assert.deepEqual(r.month, { sent: 6, delivered: 5, bounced: 1, opened: 3, replied: 2, interested: 1, optedOut: 1 });
});

test("results: a week that started last month counts its first days in the week, not in the month", () => {
  // Thu 1 Jul 2027: the week starts Mon 28 Jun (June), the month on 1 Jul.
  const now = new Date("2027-07-01T06:30:00Z");
  const r = summariseResults([row("W1-C1-EMAIL-A", "email", "2027-06-29T06:00:00Z")], now);
  assert.equal(r.lines[0].week.sent, 1);
  assert.equal(r.lines[0].month.sent, 0);
  assert.equal(r.month.sent, 0);
});

test("results: no rows = no lines, zero totals (no division)", () => {
  const r = summariseResults([], NOW);
  assert.deepEqual(r.lines, []);
  assert.deepEqual(rates(r.month), { bounced: null, opened: null, replied: null });
});

test("sign-ups: this week's typed number and the month's sum", () => {
  const weeks = [
    { week_start: "2026-11-30", signups: 9 },
    { week_start: "2026-12-07", signups: 2 },
    { week_start: "2026-12-14", signups: 3 },
  ];
  assert.deepEqual(signupTotals(weeks, "2026-12-14"), { thisWeek: 3, month: 5 });
  assert.deepEqual(signupTotals([], "2026-12-14"), { thisWeek: null, month: 0 });
  assert.deepEqual(signupTotals([{ week_start: "2026-12-14", signups: 0 }], "2026-12-14"), { thisWeek: 0, month: 0 });
});

test("manager note: per-campaign channels ('C1 email') and the AI's campaign notes", () => {
  const note = managerNoteOf([
    {
      id: 1,
      run_id: 1,
      task_row_id: null,
      kind: "weekly_review",
      status: "answered",
      answer: "saved",
      decided_by: "brain",
      reason: "",
      created_at: "2026-12-14T04:00:00Z",
      answered_at: "2026-12-14T04:00:00Z",
      question: {
        week: 1,
        manager: { channels: { "C1 email": { winner: "B", why: "B won" }, email: { winner: "A" } }, ladder: [] },
        campaigns: [
          { campaign: "C1", explanation: "B got 3 replies.", change: "audience", why: "0 interested.", needs_person: true },
          { campaign: "", explanation: "dropped" },
        ],
      },
    } as unknown as BrainDecisionRow,
  ])!;
  assert.deepEqual(note.channels.map((c) => c.channel), ["C1 Email", "Email"]);
  assert.deepEqual(note.campaigns, [
    { campaign: "C1", explanation: "B got 3 replies.", change: "audience", why: "0 interested.", needsPerson: true },
  ]);
});
