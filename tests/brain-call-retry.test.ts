// Same-week retries of unanswered AI calls (the Brain's call_retry.py): how the platform names, orders and counts them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTaskId, retryRound, summariseResults, type ResultLeadRow } from "../lib/brain/results";
import { channelStory, toolBatches } from "../lib/brain/tool-work";
import { buildExecutionView, retryNextWords, retryWords, taskParts, type BrainRunRow, type BrainTaskRow } from "../lib/brain/view";
import { workBatches } from "../lib/brain/work";

const run: BrainRunRow = {
  id: 1, run_key: "x-2026-12", customer: "x", status: "running", test_mode: false, stop_reason: null,
  created_at: "2026-12-19T00:00:00Z", updated_at: "2026-12-19T00:00:00Z",
  plan: { campaigns: [{ id: "C1", name: "Pune" }] },
};
let id = 0;
const task = (task_id: string, over: Partial<BrainTaskRow> = {}): BrainTaskRow => ({
  id: ++id, run_id: 1, task_id, agent: "Quickhowl", output_type: "calls", depends_on: ["W1-C1-CON"], week: 1,
  work_order: { week_start: "2026-12-21" }, target_number: 10, achieved_number: 10, status: "done", waiting_for: null,
  result: { tracking: true }, last_error: null, started_at: null, finished_at: null, ...over,
});
const tasks = [
  task("W1-C1-CALL-A", { result: { tracking: true, retry: { next: "W1-C1-CALL-A-R1", again: [1, 2, 3], gave_up: [] } } }),
  task("W1-C1-CALL-B", { result: { tracking: true, retry: { next: null, again: [], gave_up: [] } } }),
  task("W1-C1-CALL-A-R1", {
    target_number: null, achieved_number: 3,
    work_order: { week_start: "2026-12-21", retry: { round: 1, of: "W1-C1-CALL-A", window: "evening", day: "2026-12-22", people_ids: [1, 2, 3] } },
    result: { tracking: true, retry: { next: "W1-C1-CALL-A-R2", again: [2], gave_up: [] } },
  }),
  task("W1-C1-CALL-A-R2", {
    target_number: null, achieved_number: 1,
    work_order: { week_start: "2026-12-21", retry: { round: 2, of: "W1-C1-CALL-A-R1", window: "morning", day: "2026-12-23", people_ids: [2] } },
    result: { tracking: true, retry: { next: null, again: [], gave_up: [2] } },
  }),
];
const view = buildExecutionView({ run, tasks, decisions: [], toolCalls: [] });
const sent = {
  "W1-C1-CALL-A": { sent: 10, delivered: 7 },
  "W1-C1-CALL-B": { sent: 10, delivered: 8 },
  "W1-C1-CALL-A-R1": { sent: 3, delivered: 2 },
  "W1-C1-CALL-A-R2": { sent: 1, delivered: 0 },
};

test("a retry id belongs to its batch, campaign and version", () => {
  assert.deepEqual(taskParts("W1-C1-CALL-A-R2"), { batch: 1, campaign: "C1", version: "A" });
  assert.deepEqual(parseTaskId("W1-C1-CALL-A-R1"), { campaign: "C1", version: "A" });
  assert.equal(retryRound("W1-C1-CALL-A-R2"), 2);
  assert.equal(retryRound("W1-C1-CALL-A"), null);
});

test("the words: which retry, when, how many; what came after each call", () => {
  const card = view.columns.flatMap((c) => c.cards).find((c) => c.taskId === "W1-C1-CALL-A-R1")!;
  assert.equal(retryWords(card.retry!), "2nd call for people who did not answer · Tue 22 Dec, 4–7 pm");
  assert.equal(retryWords(card.retry!, true), "2nd call for people who did not answer");
  assert.equal(retryNextWords({ next: "x", again: 3, gaveUp: 0, tooLate: false }), "3 called again (call 2 of 3)");
  assert.equal(retryNextWords({ next: null, again: 0, gaveUp: 1, tooLate: false }, 2), "1 not reached after 3 calls");
  assert.equal(retryNextWords({ next: null, again: 0, gaveUp: 0, tooLate: false }), null);
  assert.match(retryNextWords({ next: null, again: 0, gaveUp: 0, tooLate: true })!, /too late/);
});

test("Calls page: each retry right under the version it retries; the batch counts each person once", () => {
  const [batch] = toolBatches(view, "calls", new Map(), sent);
  const rows = batch.campaigns[0].rows;
  assert.deepEqual(rows.map((r) => r.card.taskId), ["W1-C1-CALL-A", "W1-C1-CALL-A-R1", "W1-C1-CALL-A-R2", "W1-C1-CALL-B"]);
  // Who is called again is the call-again row's to say, not repeated on the row above it.
  assert.equal(rows[0].next, null);
  assert.equal(rows[1].next, null);
  assert.equal(rows[2].next, "1 not reached after 3 calls");
  assert.equal(rows[2].retry, "3rd call for people who did not answer · Wed 23 Dec, 9 am–12 pm");
  assert.deepEqual([rows[1].label, rows[1].line], ["Done", "3 called · 2 answered"]);
  assert.equal(rows[3].next, null); // decided, nobody to call again
  // 20 people called (not 24 calls); answered 7 + 8 + 2 on the retry
  assert.equal(batch.summary, "20 called · 17 answered");
});

test("Dashboard cell: people from the first calls, then how many were called again", () => {
  const [batch] = workBatches(view, sent);
  const cell = batch.rows[0].cells.find((c) => c?.step === "calls")!;
  assert.equal(cell.line, "20 of 20 called · 4 called again");
});

test("results: a retry adds its answers and interest, never the same person as called twice", () => {
  const row = (task_id: string, over: Partial<ResultLeadRow> = {}): ResultLeadRow => ({
    task_id, channel: "call", delivered: false, opened: false, replied: false, bounced: false, opted_out: false,
    interested: false, first_at: "2026-12-22T11:00:00Z", ...over,
  });
  const r = summariseResults(
    [row("W1-C1-CALL-A"), row("W1-C1-CALL-A", { delivered: true }), row("W1-C1-CALL-A-R1", { delivered: true, interested: true })],
    new Date("2026-12-23T06:30:00Z")
  );
  assert.equal(r.lines.length, 1);
  assert.deepEqual([r.lines[0].month.sent, r.lines[0].month.delivered, r.lines[0].month.interested], [2, 2, 1]);
  assert.deepEqual([r.tasks["W1-C1-CALL-A-R1"].sent, r.month.sent], [1, 2]);
});

test("a call-again before its window is booked, not calling, and the page says who is rung again when", () => {
  const before = new Date("2026-12-22T08:00:00Z"); // 1:30 pm India, the evening window opens at 4 pm
  const nothingYet = { ...sent, "W1-C1-CALL-A-R1": { sent: 0, delivered: 0 } };
  const [batch] = toolBatches(view, "calls", new Map(), nothingYet, before);
  const r1 = batch.campaigns[0].rows.find((r) => r.card.taskId === "W1-C1-CALL-A-R1")!;
  assert.deepEqual([r1.state, r1.label, r1.line], ["next", "Booked", "Tue 22 Dec, 4–7 pm · 3 people"]);
  assert.equal(r1.retry, "2nd call for people who did not answer");
  const story = channelStory("calls", [batch], before);
  assert.ok(story.includes("Calling again: 3 people who did not answer, Tue 22 Dec, 4–7 pm (up to 3 calls each)."), story.join(" | "));
  assert.ok(!story.some((l) => /being prepared/.test(l)), story.join(" | "));
  // Once the window has opened, the same row is calling.
  const [later] = toolBatches(view, "calls", new Map(), nothingYet, new Date("2026-12-22T11:00:00Z"));
  assert.notEqual(later.campaigns[0].rows.find((r) => r.card.taskId === "W1-C1-CALL-A-R1")!.label, "Booked");
});
