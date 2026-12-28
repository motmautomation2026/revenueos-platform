import assert from "node:assert/strict";
import { test } from "node:test";
import { describeDecision, withoutAnswers } from "../lib/brain/decision-words";
import { channelRows, monthSteps, onTrackNow, plannedBy } from "../lib/brain/overview";
import { summariseResults } from "../lib/brain/results";
import { buildFunnel, toolsInRun } from "../lib/brain/tools";
import { buildExecutionView, newGroupOf, taskParts, type BrainRunRow, type BrainTaskRow } from "../lib/brain/view";
import { boardCards, lineOf, workBatches } from "../lib/brain/work";

const run: BrainRunRow = {
  id: 1, run_key: "x-2026-12", customer: "x", status: "running", test_mode: false, stop_reason: null,
  created_at: "2026-12-19T00:00:00Z", updated_at: "2026-12-19T00:00:00Z",
  plan: { campaigns: [{ id: "C1", name: "Pune" }, { id: "C2", name: "Mumbai" }] },
};
let id = 0;
const task = (task_id: string, agent: string, output_type: string, over: Partial<BrainTaskRow> = {}): BrainTaskRow => ({
  id: ++id, run_id: 1, task_id, agent, output_type, depends_on: [], week: 1,
  work_order: /^W/.test(task_id) ? { week_start: "2026-12-21" } : {},
  target_number: null, achieved_number: null, status: "pending", waiting_for: null, result: null, last_error: null,
  started_at: null, finished_at: null, ...over,
});
const replaced = { status: "stopped", last_error: "replaced by weekly batches" } as const;
const tasks = [
  task("C1-ACC", "QuickICP", "accounts", { ...replaced, target_number: 450 }),
  task("C2-ACC", "QuickICP", "accounts", { ...replaced, target_number: 300 }),
  task("C1-WA", "WhatsApp Agent", "messages", { ...replaced, target_number: 96 }),
  task("W1-C1-ACC", "QuickICP", "accounts", { status: "done", target_number: 150, achieved_number: 95 }),
  task("W1-C1-EMAIL-A", "Email Agent", "emails", { status: "done", target_number: 75, achieved_number: 19, result: { tracking: true, target: 19 } }),
  task("W1-C1-EMAIL-B", "Email Agent", "emails", { status: "waiting_human", target_number: 75 }),
  task("W1-C2-CALL-A", "Quickhowl", "calls", { status: "failed", target_number: 10 }),
];
const view = buildExecutionView({ run, tasks, decisions: [], toolCalls: [] });

test("task ids give the batch, campaign and version", () => {
  assert.deepEqual(taskParts("W2-C1-EMAIL-A"), { batch: 2, campaign: "C1", version: "A" });
  assert.deepEqual(taskParts("W1-CALL-B"), { batch: 1, campaign: null, version: "B" });
  assert.deepEqual(taskParts("C3-ACC"), { batch: null, campaign: "C3", version: null });
  assert.deepEqual(taskParts("T4"), { batch: null, campaign: null, version: null });
});

test("the month's target is every campaign's, and tasks moved into weekly batches are not counted twice", () => {
  assert.equal(plannedBy(buildFunnel(tasks)).get("accounts"), 750);
  assert.equal(plannedBy(buildFunnel(tasks)).get("messages"), 96);
  assert.deepEqual(view.counts, { total: 4, done: 2 });
  assert.deepEqual(toolsInRun(tasks).unconnected, []);
  assert.ok(view.columns.flatMap((c) => c.cards).every((c) => c.actor === "tool"));
});

test("weekly work: campaigns by steps; a launched campaign is still sending until everything is out", () => {
  const [week, plan] = workBatches(view, { "W1-C1-EMAIL-A": { sent: 10 } });
  assert.equal(week.label, "Batch 1 — week of 21 Dec");
  assert.deepEqual(week.rows.map((r) => r.campaign?.name), ["Pune", "Mumbai"]);
  assert.deepEqual(week.steps, ["companies", "email", "calls"]);
  assert.deepEqual(week.rows[0].cells.map((c) => c && [c.label, c.line]), [["Done", "95 of 150 found"], ["Needs you", "10 of 19 sent"], null]);
  assert.equal(week.rows[1].cells[2]!.label, "Failed");
  assert.equal(plan.plan, true);
  const emails = boardCards(week, { "W1-C1-EMAIL-A": { sent: 10 } }).filter((c) => c.title === "Send emails");
  assert.deepEqual(emails.map((c) => [c.state, c.versions]), [["running", "A"], ["person", "B"]]);
});

test("runs without batches or campaigns have no weekly grid", () => {
  const old = buildExecutionView({ run: { ...run, plan: {} }, tasks: [task("T1", "QuickICP", "accounts")], decisions: [], toolCalls: [] });
  assert.deepEqual(workBatches(old), []);
});

const place = { campaign: null, batch: null, step: "calls" as const, version: "A" };
const ask = (kind: string, text: string, step: "calls" | "people" | "companies" = "calls") =>
  describeDecision({ kind, title: "Title", text, why: "", task: null, review: null, place: { ...place, step } });

test("questions in plain words; an unknown error is quoted, never swallowed", () => {
  const failed = ask("task_failed", "W2-C1-CALL-A failed: STOPPED: no phone number among T4's 4 people.. retry = run it again, skip = x, stop = y.");
  assert.equal(failed.title, "The calls could not start: no phone numbers");
  assert.match(failed.reason, /None of the 4 people/);
  assert.match(ask("task_failed", "W2-C1-CALL-A failed: odd thing. retry = again").reason, /“odd thing\.?”/);
  assert.equal(ask("goal_check", "W2-C3-ACC companies: 134 of 225 (short by 91). continue = go on", "companies").title, "Found 134 of 225 companies");
  const out = ask("goal_check", "W2-C1-ACC: no new companies found for Auto Components. This campaign's search has run out: the 95 companies are from earlier weeks, and most of their people were already contacted, so little will be sent from them. continue = go on with those 95, more = 2 more rounds with a wider search, stop = no companies this week.", "companies");
  assert.equal(out.title, "No new companies left for Auto Components");
  assert.match(out.reason, /The 95 companies/);
  assert.equal(ask("call_start", "W1-CALL-B: START calling 4 contact(s)? Calls run 09:00-19:00 Mon-Sat. yes = go").title, "Start calling 4 people?");
  assert.match(ask("call_start", "START calling 1 contact(s) (TEST MODE: only ours)? Calls run 09:00-19:00").reason, /9 am to 7 pm.*test mode/);
  assert.equal(withoutAnswers("Something new happened. keep = go on, stop = end"), "Something new happened.");
  assert.equal(ask("something_new", "Brand new text").reason, "Brand new text");
});

test("month steps and channel lines", () => {
  const row = (contact_id: string, channel: string, over = {}) => ({
    contact_id, task_id: `W1-C1-${channel === "email" ? "EMAIL" : "WA"}-A`, channel, delivered: true, opened: false, replied: false,
    bounced: false, opted_out: false, interested: false, first_at: "2026-12-15T06:00:00Z", ...over,
  });
  const results = summariseResults(
    [row("a", "email", { replied: true }), row("a", "whatsapp", { replied: true }), ...Array.from({ length: 9 }, (_, i) => row(`b${i}`, "email", i ? {} : { bounced: true, delivered: false }))],
    new Date("2026-12-16T06:30:00Z")
  );
  assert.deepEqual(results.people, { contacted: 10, replied: 1, interested: 0 });
  assert.equal(results.tasks["W1-C1-EMAIL-A"].sent, 10);

  const totals = { leads: { companies: 320, people: 257 } };
  const planned = new Map([["accounts", 900]]);
  const steps = monthSteps({ totals, people: results.people, planned, onlyMonth: true });
  assert.deepEqual(steps.map((s) => s.note), ["of 900 planned", "", "of 257 found", "of 10 contacted"]);
  assert.equal(monthSteps({ totals, people: null, planned, onlyMonth: false })[0].note, "in total so far");

  const calls = { total: 35, byStatus: [{ status: "failed", count: 19 }] };
  const rows = channelRows({ lines: results.lines, planned: new Map(), ticked: ["call"], calls });
  assert.deepEqual(rows.map((r) => [r.key, r.people]), [["email", 10], ["call", 0], ["whatsapp", 1]]);
  assert.match(rows[0].warning!, /1 of 10 could not be delivered/);
  assert.match(rows[1].warning!, /19 of 35 call attempts failed/);
  // A later month: contacted is this month's, never set against every month's people.
  const later = monthSteps({ totals, people: results.people, planned, onlyMonth: false });
  assert.deepEqual([later[2].note, later[2].percent], ["this month", null]);
});

test("a later batch that found an earlier batch's companies again says how many are new", () => {
  const rows = [
    task("W1-C1-ACC", "QuickICP", "accounts", { status: "done", target_number: 150, achieved_number: 95, result: { bought: 95, reused: 0 } }),
    task("W2-C1-ACC", "QuickICP", "accounts", { status: "done", target_number: 675, achieved_number: 95, result: { bought: 0, reused: 95 } }),
    task("W2-C3-CON", "QuickICP", "contacts", { status: "done", target_number: 150, achieved_number: 85, result: { bought: 26, reused: 59 } }),
  ];
  const cards = buildExecutionView({ run, tasks: rows, decisions: [], toolCalls: [] }).columns.flatMap((c) => c.cards);
  const of = (taskId: string, step: "companies" | "people") => lineOf(step, cards.filter((c) => c.taskId === taskId));
  assert.equal(of("W1-C1-ACC", "companies"), "95 of 150 found");                           // all new: nothing to add
  assert.equal(of("W2-C1-ACC", "companies"), "95 of 675 found · 0 new, 95 found before");
  assert.equal(of("W2-C3-CON", "people"), "85 of 150 found · 26 new, 59 found before");
  const old = task("T1", "QuickICP", "accounts", { status: "done", target_number: 40, achieved_number: 30 });
  assert.equal(lineOf("companies", buildExecutionView({ run, tasks: [old], decisions: [], toolCalls: [] }).columns.flatMap((c) => c.cards)), "30 of 40 found");
});

test("a campaign whose target group ran out says where the Brain searches now", () => {
  const to = { industries: ["Auto Parts"], locations: ["Chennai, Tamil Nadu, India", "Coimbatore, India"], company_size: ["51-100"] };
  assert.deepEqual(newGroupOf({ switched: { from: {}, to, new: 30 } }), { words: "Chennai, Coimbatore · Auto Parts", switched: true });
  assert.deepEqual(newGroupOf({ carried_from: "W3-C1-ACC", group: { payload: to } }), { words: "Chennai, Coimbatore · Auto Parts", switched: false });
  assert.equal(newGroupOf({ group: { payload: to } }), null);                 // carried only when it says so
  assert.equal(newGroupOf({ bought: 4 }), null);
  const rows = [
    task("W3-C1-ACC", "QuickICP", "accounts", { status: "done", target_number: 496, achieved_number: 144,
      result: { bought: 49, reused: 95, switched: { from: {}, to, new: 30 } } }),
    task("W4-C1-ACC", "QuickICP", "accounts", { status: "done", target_number: 300, achieved_number: 60,
      result: { bought: 60, reused: 0, carried_from: "W3-C1-ACC", group: { payload: to } } }),
  ];
  const cards = buildExecutionView({ run, tasks: rows, decisions: [], toolCalls: [] }).columns.flatMap((c) => c.cards);
  const of = (taskId: string) => lineOf("companies", cards.filter((c) => c.taskId === taskId));
  assert.equal(of("W3-C1-ACC"), "144 of 496 found · 49 new, 95 found before · old group used up, now: Chennai, Coimbatore · Auto Parts");
  assert.equal(of("W4-C1-ACC"), "60 of 300 found · now: Chennai, Coimbatore · Auto Parts");
});

test("on track: the last check decides unless the live number caught up", () => {
  assert.equal(onTrackNow({ onTrack: false, expectedByNow: 2.5 }, 0), false);
  assert.equal(onTrackNow({ onTrack: false, expectedByNow: 2.5 }, 3), true);
  assert.equal(onTrackNow(null, 3), null);
});

test("an old campaign nobody counted never claims 0 sent", () => {
  const old = task("T3", "Email Agent", "emails", { status: "done", target_number: 250, achieved_number: 240 });
  const card = buildExecutionView({ run, tasks: [old], decisions: [], toolCalls: [] }).columns.flatMap((c) => c.cards);
  assert.equal(lineOf("email", card), "240 people in it");
});

test("a campaign that closed with nobody to contact says so and 0 sent, never Done with the plan's number", () => {
  const rows = [
    // The Brain's own finish (done with 0, result.nothing_to_send) and a person's "skip" on its question.
    task("W2-C1-WA-A", "WhatsApp Agent", "messages", {
      status: "done", target_number: 25, achieved_number: 0,
      result: { nothing_to_send: "STOPPED: no Indian mobile number among the 4 contact(s) for WhatsApp.", launched: 0, person_ids: [] },
    }),
    task("W2-C1-WA-B", "WhatsApp Agent", "messages", {
      status: "done", target_number: 25, last_error: "STOPPED: no Indian mobile number among the 2 contact(s) for WhatsApp.",
      result: { note: "Nobody new with a phone this week; nothing to send", answer: "skip", skipped: true },
    }),
    task("W2-C1-CALL-A", "Quickhowl", "calls", {
      status: "done", target_number: 177, last_error: "STOPPED: all 9 of W2-C1-CALL-A's contacts were reached on some channel in the last 90 days.",
      result: { skipped: true },
    }),
    task("W2-C1-EMAIL-A", "Email Agent", "emails", { status: "done", target_number: 75, achieved_number: 12, result: { tracking: true } }),
  ];
  const v = buildExecutionView({ run, tasks: rows, decisions: [], toolCalls: [] });
  const [week] = workBatches(v);
  const cell = (step: string) => week.rows[0].cells[week.steps.indexOf(step as never)]!;
  assert.deepEqual([cell("whatsapp").label, cell("whatsapp").line], ["Nothing to send", "No one new with a mobile number · 0 sent"]);
  assert.deepEqual([cell("calls").label, cell("calls").line], ["Nothing to send", "Everyone here was already contacted lately · 0 called"]);
  assert.equal(cell("email").label, "Sending");
  const cards = boardCards(week).filter((c) => c.state === "empty");
  assert.deepEqual(cards.map((c) => c.title).sort(), ["Make AI calls", "Send WhatsApp messages"]);
  // One version sent, the other had nobody: the cell keeps the real count of the one that sent.
  const mixed = buildExecutionView({ run, tasks: [rows[0], task("W2-C1-WA-B", "WhatsApp Agent", "messages", { status: "done", achieved_number: 6, result: { tracking: true } })], decisions: [], toolCalls: [] });
  const both = workBatches(mixed)[0].rows[0].cells[0]!;
  assert.equal(both.line, "0 of 6 sent");
  assert.equal(lineOf("whatsapp", mixed.columns.flatMap((c) => c.cards).filter((c) => c.nothingSent)), "No one new with a mobile number · 0 sent");
});
