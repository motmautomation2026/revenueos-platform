import assert from "node:assert/strict";
import { test } from "node:test";
import { channelStory, nextMonday, openQuestions, outcomeOf, searchBatches, shortIdea, followUpsLine, notEmailedLine, toolBatches, toolQuestions } from "../lib/brain/tool-work";
import { buildActivity, buildResearchReport, buildWhatsAppReport } from "../lib/brain/tools";
import { buildExecutionView, type BrainDecisionRow, type BrainRunRow, type BrainTaskRow } from "../lib/brain/view";

const run: BrainRunRow = {
  id: 1, run_key: "x-2026-12", customer: "x", status: "running", test_mode: false, stop_reason: null,
  created_at: "2026-12-19T00:00:00Z", updated_at: "2026-12-19T00:00:00Z",
  plan: { campaigns: [{ id: "C1", name: "Pune" }, { id: "C2", name: "Mumbai" }] },
};
let id = 0;
const task = (task_id: string, agent: string, output_type: string, over: Partial<BrainTaskRow> = {}): BrainTaskRow => ({
  id: ++id, run_id: 1, task_id, agent, output_type, depends_on: [], week: 1,
  work_order: task_id.startsWith("W2") ? { week_start: "2026-12-28" } : task_id.startsWith("W1") ? { week_start: "2026-12-21" } : {},
  target_number: null, achieved_number: null, status: "pending", waiting_for: null, result: null, last_error: null,
  started_at: null, finished_at: null, ...over,
});
const decision = (over: Partial<BrainDecisionRow>): BrainDecisionRow => ({
  id: 1, run_id: 1, task_row_id: null, kind: "plan_approval", status: "open", question: null, answer: null, decided_by: null,
  reason: null, created_at: "2026-12-21T06:00:00Z", answered_at: null, ...over,
});

const tasks = [
  task("C1-ACC", "QuickICP", "accounts", { status: "stopped", last_error: "replaced by weekly batches" }),
  task("W1-C1-ACC", "QuickICP", "accounts", { status: "done", target_number: 50, achieved_number: 40, result: { company_ids: [1, 2] } }),
  task("W1-C1-CON", "QuickICP", "contacts", { status: "done", target_number: 80, achieved_number: 60, result: { people_ids: [10] } }),
  task("W1-C2-ACC", "QuickICP", "accounts", { status: "done", target_number: 50, achieved_number: 45, result: { company_ids: [2, 3] } }),
  task("W1-C1-WA-A", "WhatsApp Agent", "messages", { status: "done", target_number: 6, achieved_number: 6, result: { reference: "WA-1" } }),
  task("W2-C1-WA-A", "WhatsApp Agent", "messages", { status: "waiting_human", target_number: 9 }),
  task("W2-C1-CON", "QuickICP", "contacts", { target_number: 80, result: { people_ids: [11] } }),
];
const wa2 = tasks[5];
const decisions = [
  decision({ id: 5, task_row_id: tasks[4].id, kind: "whatsapp_send", status: "answered", answer: "yes", question: { reference: "WA-1", samples: [{ name: "A", phone: "91", text: "Hi A" }, { name: "B", text: "" }] } }),
  decision({ id: 6, task_row_id: wa2.id, kind: "whatsapp_send", question: { text: "Send to 9 contacts?", samples: [{ name: "C", phone: "92", text: "Hi C" }] } }),
];
const view = buildExecutionView({ run, tasks, decisions, toolCalls: [] });

test("a tool's work: newest batch first, without the month-plan tasks that moved into the batches", () => {
  const batches = toolBatches(view, "whatsapp", new Map([[wa2.id, "item"]]));
  assert.deepEqual(batches.map((b) => b.label), ["Batch 2 — week of 28 Dec", "Batch 1 — week of 21 Dec"]);
  assert.equal(batches[0].campaigns[0].name, "Pune");
  assert.deepEqual(batches[0].campaigns[0].rows.map((r) => [r.card.version, r.state, r.item]), [["A", "person", "item"]]);
  assert.deepEqual(toolBatches(view, "companies").flatMap((b) => b.campaigns.map((c) => c.name)), ["Pune", "Mumbai"]);
});

test("searches: companies and people are two rows of one campaign; a batch with only a people search still shows", () => {
  const batches = searchBatches(view);
  const rows = (label: string) => batches.find((b) => b.label.startsWith(label))!.campaigns.map((c) => [c.name, c.rows.map((r) => r.card.step)]);
  assert.deepEqual(rows("Batch 1"), [["Pune", ["companies", "people"]], ["Mumbai", ["companies"]]]);
  assert.deepEqual(rows("Batch 2"), [["Pune", ["people"]]]);
  assert.deepEqual(batches.map((b) => b.label.slice(0, 7)), ["Batch 2", "Batch 1"]);
});

test("each tool page shows only its own questions; the activity log shows all", () => {
  assert.equal(openQuestions(view).length, 1);
  assert.match(toolQuestions(view, ["whatsapp"])[0].place, /Pune · Version A · Batch 2/);
  assert.deepEqual(toolQuestions(view, ["email"]), []);
});

test("WhatsApp messages come with each campaign, before and after the answer", () => {
  const [first, second] = buildWhatsAppReport({ tasks, decisions, toolCalls: [] });
  assert.equal(first.reference, "WA-1");
  assert.deepEqual(first.samples.map((s) => s.text), ["Hi A"]);
  assert.equal(first.approval?.open, false);
  assert.equal(second.approval?.open, true);
});

test("the companies and people used are those of every campaign, not only the first", () => {
  const report = buildResearchReport({ tasks, decisions, toolCalls: [] });
  assert.deepEqual([...new Set(report.usedCompanyIds)].sort(), [1, 2, 3]);
  assert.deepEqual([...new Set(report.usedPeopleIds)].sort(), [10, 11]);
});

test("the Brain's bookmarks between searches are not activity, unless one failed", () => {
  const call = (n: number, status: string) => ({
    id: n, task_row_id: tasks[1].id, tool: "quickicp", step: "state", status, error: null, paid: false,
    started_at: "2026-12-21T06:00:00Z", finished_at: null,
  });
  assert.equal(buildActivity({ tasks, decisions: [], toolCalls: [call(1, "done")] }).length, 0);
  assert.equal(buildActivity({ tasks, decisions: [], toolCalls: [call(1, "failed")] }).length, 1);
});

test("a version says what its message is and what it achieved; a batch adds them up", () => {
  const plan = {
    campaigns: [{ id: "C1", name: "Auto Components in Pune", messages: { A: { angle: "Verified decision-makers, fast" }, B: { angle: "AI-powered contact data" } } }],
  };
  const rows = [
    task("W1-C1-WA-A", "WhatsApp Agent", "messages", { status: "done", achieved_number: 6, result: { tracking: true } }),
    task("W1-C1-WA-B", "WhatsApp Agent", "messages", { status: "done", achieved_number: 6, result: { tracking: true } }),
    task("W2-C1-WA-A", "WhatsApp Agent", "messages", { status: "done", target_number: 25, last_error: "STOPPED: no Indian mobile number among the 4 contact(s) for WhatsApp.", result: { skipped: true } }),
    task("W2-C1-WA-B", "WhatsApp Agent", "messages", { status: "done", target_number: 25, achieved_number: 0, result: { nothing_to_send: "STOPPED: no Indian mobile number among the 2 contact(s) for WhatsApp." } }),
  ];
  const v = buildExecutionView({ run: { ...run, plan }, tasks: rows, decisions: [], toolCalls: [] });
  const counts = { sent: 6, delivered: 5, bounced: 0, opened: 0, replied: 0, interested: 0, optedOut: 0 };
  const batches = toolBatches(v, "whatsapp", new Map(), { "W1-C1-WA-A": counts, "W1-C1-WA-B": { ...counts, delivered: 6, replied: 1 } });
  const [week2, week1] = batches;
  assert.deepEqual(week1.campaigns[0].rows.map((r) => [r.idea, r.label, r.line]), [
    ["Verified decision-makers, fast", "Done", "6 sent · 5 delivered · 0 replied"],
    ["AI-powered contact data", "Done", "6 sent · 6 delivered · 1 replied"],
  ]);
  assert.equal(week1.summary, "12 sent · 11 delivered · 1 replied");
  assert.equal(week2.summary, "Nothing sent: no one new with a mobile number");
  assert.deepEqual(channelStory("whatsapp", batches, new Date("2026-12-26T06:00:00Z")), [
    "Batch 2 sent nothing: no one new with a mobile number.",
    "Batch 1: 12 sent, 11 delivered, 1 replied.",
    "Next batch: Monday 28 Dec.",
  ]);
});

test("results in each channel's words; nothing sent = no line", () => {
  const c = { sent: 18, delivered: 12, bounced: 6, opened: 8, replied: 0, interested: 1, optedOut: 0 };
  assert.equal(outcomeOf("email", c), "18 emailed · 12 delivered · 0 replied · 1 interested");
  assert.equal(
    followUpsLine([{ sent: 28, waiting: 10, lastSentAt: "2026-12-26T06:28:54Z" }, { sent: 18, waiting: 6, lastSentAt: "2026-12-26T06:22:25Z" }]),
    "Follow-up emails are going out: 46 emails sent in all (latest 26 Dec), 16 more scheduled."
  );
  assert.equal(followUpsLine([{ sent: 28, waiting: 0, lastSentAt: null }]), null);
  // QuickICP Main, 26 Dec: 89 people in the campaigns, 77 emailed; a campaign not counted this month is left out.
  assert.equal(
    notEmailedLine([{ recipients: 19, emailed: 18 }, { recipients: 18, emailed: 15 }, { recipients: 20, emailed: 16 }, { recipients: 20, emailed: 16 }, { recipients: 12, emailed: 12 }, { recipients: 40, emailed: null }]),
    "12 of the 89 people in these campaigns have not had a first email yet (still queued, held back by the email tool, or not confirmed as sent)."
  );
  assert.equal(notEmailedLine([{ recipients: 12, emailed: 12 }]), null);
  assert.equal(shortIdea("QuickICP helps you find verified decision-makers in auto component clusters fast"), "QuickICP helps you find verified decision-makers in…");
  assert.equal(outcomeOf("calls", { sent: 6, delivered: 5 }), "6 called · 5 answered");
  assert.equal(outcomeOf("whatsapp", { sent: 0 }), null);
  assert.equal(outcomeOf("companies", c), null);
  assert.equal(nextMonday(new Date("2026-12-26T06:00:00Z")), "28 Dec");
  assert.equal(nextMonday(new Date("2026-12-28T03:00:00Z")), "4 Jan");    // on a Monday: the next one
});
