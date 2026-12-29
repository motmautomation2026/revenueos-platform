// Turns the Brain's rows (brain_customer_runs / brain_plan_tasks / brain_decisions /
// brain_tool_calls) into what the Execution page shows. Pure functions: no database, no React.
// The Brain's JSON columns are written by another codebase, so every read here is tolerant.

export type RunStatus = "planning" | "waiting_human" | "running" | "done" | "stopped";
export type TaskStatus = "pending" | "running" | "waiting_human" | "done" | "failed" | "stopped";

export type BrainRunRow = {
  id: number;
  run_key: string;
  customer: string;
  status: RunStatus;
  test_mode: boolean;
  stop_reason: string | null;
  plan: unknown;
  created_at: string;
  updated_at: string;
};

export type BrainTaskRow = {
  id: number;
  run_id: number;
  task_id: string;
  agent: string;
  output_type: string;
  depends_on: unknown;
  week: number | null;
  work_order: unknown;
  target_number: number | null;
  achieved_number: number | null;
  status: TaskStatus;
  waiting_for: string | null;
  result: unknown;
  last_error: string | null;
  started_at: string | null;
  finished_at: string | null;
};

export type BrainDecisionRow = {
  id: number;
  run_id: number;
  task_row_id: number | null;
  kind: string;
  status: "open" | "answered";
  question: unknown;
  answer: string | null;
  decided_by: string | null;
  reason: string | null;
  created_at: string;
  answered_at: string | null;
};

export type BrainToolCallRow = {
  id: number;
  task_row_id: number;
  step: string;
  tool: string;
  paid: boolean;
  status: string;
  error: string | null;
  started_at: string;
  finished_at: string | null;
};

// ---------------------------------------------------------------------------
// View model
// ---------------------------------------------------------------------------

export type ColumnKey = "next" | "running" | "person" | "done" | "stopped";

export type Stat = { label: string; value: string };

/** The five things the tools do for a campaign, in the order they happen. */
export type Step = "companies" | "people" | "email" | "whatsapp" | "calls";

export type ToolCallView = {
  id: number;
  tool: string;
  step: string;
  paid: boolean;
  status: string;
  error: string | null;
  startedAt: string;
};

/** A same-week call retry's work order `retry` (the Brain's call_retry.py). window: "evening" | "morning". */
export type RetryInfo = { round: number; of: string; window: string; day: string; people: number };
/** What the Brain decided after a calls task finished (its result.retry): again = called once more, gaveUp = 3 tries. */
export type RetryNext = { next: string | null; again: number; gaveUp: number; tooLate: boolean };

export type TaskCard = {
  rowId: number;
  taskId: string;
  title: string;
  agent: string;
  /** Who does the work: one of the connected tools, or a person. */
  actor: "tool" | "person";
  outputType: string;
  /** Which tool step it is; null for a person's task or anything else. */
  step: Step | null;
  /** The weekly batch it belongs to (W{n}-…), or null. */
  batch: number | null;
  /** The campaign it works for, by name; null when the task covers every campaign. */
  campaign: { id: string; name: string } | null;
  /** The message version it sends ("A" / "B"), or null. */
  version: string | null;
  /** A month-plan task whose work moved into the weekly batches: closed on purpose, not a failure. */
  replaced: boolean;
  week: number | null;
  /** What to print for its week: "Batch 1 — week of 14 Dec", "Month plan · <note>", or (old runs) "Week 2" / null. */
  weekLabel: string | null;
  status: TaskStatus;
  column: ColumnKey;
  /** The target as the plan words it, e.g. "150 to 200 accounts". */
  targetText: string;
  achieved: number | null;
  /** Companies / people search: how many of `achieved` were new (the rest were found by an earlier batch); null = not said. */
  fresh: number | null;
  /** Companies search: the Brain moved the campaign to a new target group (its old one ran out), in plain words. */
  newGroup?: { words: string; switched: boolean } | null;
  /** A same-week call retry (the Brain's call_retry.py): round, the task it retries, window, its day, people; else null. */
  retry: RetryInfo | null;
  /** A calls task the Brain already decided retries for: who is called again and who was not reached after 3 calls. */
  retryNext: RetryNext | null;
  /** The target this run was actually held to (smaller than the plan target in test mode). */
  target: number | null;
  planTarget: number | null;
  percent: number | null;
  note: string;
  /** Tasks this one is still waiting on. */
  blockedBy: string[];
  waitingFor: string | null;
  lastError: string | null;
  instructions: string[];
  doneWhen: string;
  escalateIf: string;
  revenueLink: string;
  tier: string;
  geography: string;
  stats: Stat[];
  /** Real results after a launch (sent, replied, interested, deals...); empty until counted. */
  results: Stat[];
  /** The Brain is still counting results for this launched campaign. */
  tracking: boolean;
  /** An outreach campaign that closed without sending anything: why, in plain words (nothingSentOf). */
  nothingSent: string | null;
  calls: ToolCallView[];
};

/** The task a decision is about, from the month plan and its work order. */
export type DecisionTask = {
  /** What the task is, in the plan's own words. */
  title: string;
  /** Who does it, e.g. "CAM". */
  agent: string;
  steps: string[];
  doneWhen: string;
  target: string;
  /** Tasks that cannot start until this one is finished. */
  blocks: string[];
};

export type DecisionCard = {
  id: number;
  kind: string;
  title: string;
  taskId: string | null;
  task: DecisionTask | null;
  /** Where the question comes from, for people: the campaign's name, the batch label and the step. */
  place: { campaign: string | null; batch: string | null; step: Step | null; version: string | null };
  text: string;
  why: string;
  followsRule: string;
  allowed: string[];
  samples: { to: string; subject: string; preheader: string; text: string }[];
  contacts: { name: string; company: string; phone: string }[];
  /** Email sample review: which version, how many rounds of changes are left, what our checks found. */
  review: {
    version: number;
    roundsLeft: number;
    checks: string[];
    status: string;
    previousFeedback: string[];
    /** Samples the tool returned without an email ("Pranav, ... at Armstrong Dematic: email 3"). */
    missing: string[];
  } | null;
  /** manager_change: the current lead budget (a new one may be at most 5x it). */
  leadBudget: number | null;
  open: boolean;
  answer: string | null;
  decidedBy: string | null;
  reason: string | null;
  askedAt: string;
};

export type Kpi = { label: string; achieved: number; target: number | null; planTarget: number | null; percent: number | null };

export type ReviewView = {
  reviewedAt: string;
  worked: string[];
  short: string[];
  actions: { id: number | null; text: string; why: string; taskId: string; state: "open" | "accepted" | "rejected" | "suggested" }[];
};

export type ExecutionView = {
  runKey: string;
  month: string;
  status: RunStatus;
  testMode: boolean;
  stopReason: string | null;
  approval: string | null;
  startedAt: string;
  /** Month-plan tasks that moved into the weekly batches are not counted: their work is counted there. */
  counts: { total: number; done: number };
  kpis: Kpi[];
  columns: { key: ColumnKey; title: string; hint: string; cards: TaskCard[] }[];
  /** "By week" lanes: one per weekly batch (+ "Month plan"), or per plan week in old runs. */
  weeks: { label: string; cards: TaskCard[] }[];
  openDecisions: DecisionCard[];
  review: ReviewView | null;
  /** The Brain's Monday reviews of each week (read-only), newest first. */
  weeklyReviews: { week: number | null; label: string | null; at: string; text: string; behind: string | null }[];
  /** The run's weekly batches (W{n} task ids), with the Monday each was planned for. Empty for old runs. */
  batches: { n: number; weekStart: string | null; label: string }[];
  /** The manager's note from the latest Monday review (null before the first one). */
  managerNote: ManagerNote | null;
  plan: {
    /**
     * The month's campaigns in the plan's order (empty for old task-list runs), with each message version's idea
     * (plan.campaigns[].messages.A.angle) so the Tools pages can say what version A and B are.
     */
    campaigns: { id: string; name: string; angles?: Record<string, string> }[];
    objectives: string[];
    blocked: string[];
    kpisToTrack: string[];
    revenue: Stat[];
    /** The approved month target (weekly mode: plan.targets) and its unit (campaign plans: plan.goal.unit). */
    target: number | null;
    goalUnit: string;
  };
};

export type ManagerNote = {
  week: number | null;
  /** "Batch 2 — week of 21 Dec" when the run has that batch; null = show the old "week {n}". */
  label: string | null;
  at: string;
  /** The month's target (interested leads) and what the month has so far. */
  target: number | null;
  soFar: number;
  expectedByNow: number | null;
  /** null when the review has no month numbers (an older review). */
  onTrack: boolean | null;
  /** soFar / target, 0-100 (null without a target). */
  percent: number | null;
  behind: string | null;
  cause: string;
  nextStep: string;
  /** What the checked week got at each stage against its target, in order (empty in older reviews). */
  stages: { key: "accounts" | "contacts" | "sent" | "interested"; got: number; target: number | null }[];
  channels: { channel: string; winner: string | null; why: string; nextChange: string }[];
  ladder: string[];
  listClean: { reason: string; count: number }[];
  /** The AI manager's note per campaign (R3): what happened and the one change it proposes. needsPerson = audience /
   * offer, which a person approves (manager_change); message / timing / volume the manager does itself. */
  campaigns: { campaign: string; explanation: string; change: string; why: string; needsPerson: boolean }[];
};

const CHANNEL_NAMES: Record<string, string> = { email: "Email", call: "Calls", whatsapp: "WhatsApp" };
const CLEAN_REASONS: Record<string, string> = {
  duplicate: "duplicates",
  no_contact: "no email or phone",
  title_mismatch: "job title off target",
  no_email: "no email",
  role_address: "role inbox (info@, sales@ ...)",
  domain_mismatch: "email domain not the company's",
  no_mx: "email domain takes no mail",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The weekly batch number n of a W{n}-… task id (the planner's nth weekly batch of the run); null for any other id. */
export function batchOf(taskId: string): number | null {
  const m = /^W(\d+)-/.exec(taskId);
  return m ? Number(m[1]) : null;
}

/** "W2-C1-EMAIL-A" -> batch 2, campaign C1, version A; "C1-ACC" -> campaign C1; "T4" -> nothing. A call retry
 * "W2-C1-CALL-A-R1" belongs to the same batch, campaign and version (its round: retryOf). */
export function taskParts(taskId: string): { batch: number | null; campaign: string | null; version: string | null } {
  const m = /^(?:W(\d+)-)?(?:(C\d+)-)?[A-Z]+(?:-([A-Z]))?(?:-R\d+)?$/.exec(taskId);
  return { batch: m?.[1] ? Number(m[1]) : null, campaign: m?.[2] ?? null, version: m?.[3] ?? null };
}

/** Calls per person at most: the first call + 2 retries (the Brain's call_retry.MAX_TRIES). */
export const MAX_CALL_TRIES = 3;
const WINDOW_TIMES: Record<string, string> = { evening: "4–7 pm", morning: "9 am–12 pm" };
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function retryOf(order: unknown): RetryInfo | null {
  const r = obj(obj(order).retry);
  const round = num(r.round);
  if (!round) return null;
  return { round, of: str(r.of), window: str(r.window), day: str(r.day), people: list(r.people_ids).length };
}

export function retryNextOf(result: unknown): RetryNext | null {
  const r = obj(obj(result).retry);
  if (!Object.keys(r).length) return null;
  return { next: str(r.next) || null, again: list(r.again).length, gaveUp: list(r.gave_up).length, tooLate: r.too_late === true };
}

/** "Tue 22 Dec" from "2026-12-22" ("" when not a date). */
export function weekdayDay(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!m) return "";
  return `${WEEKDAYS[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()]} ${dayMonth(isoDate)}`;
}

/** India-time hour each call window opens (the Brain's call_retry.WINDOWS). */
const WINDOW_START_HOUR: Record<string, number> = { evening: 16, morning: 9 };

/** When a retry's calling window opens (its day, India time); null = unknown day or window. */
export function retryStartsAt(r: Pick<RetryInfo, "day" | "window">): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(r.day);
  const hour = WINDOW_START_HOUR[r.window];
  if (!m || hour == null) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], hour) - 5.5 * 3600_000);
}

/** "Tue 22 Dec, 4–7 pm" ("" when the day is unknown). */
export function retryWhen(r: Pick<RetryInfo, "day" | "window">): string {
  return [weekdayDay(r.day), WINDOW_TIMES[r.window] ?? r.window].filter(Boolean).join(", ");
}

/**
 * The line under a call-again row: which call this is for those people, and (once it is no longer only booked) when it
 * ran. "2nd call for people who did not answer · Tue 22 Dec, 4–7 pm". booked = its time is already the row's own line.
 */
export function retryWords(r: RetryInfo, booked = false): string {
  const nth = ["1st", "2nd", "3rd"][r.round] ?? `call ${r.round + 1}`;
  return [`${nth} call for people who did not answer`, booked ? "" : retryWhen(r)].filter(Boolean).join(" · ");
}

/**
 * What happened after these calls, for the row of the call before a retry: "2 called again (call 2 of 3) · 1 not reached
 * after 3 calls". round = the round of the task the decision is on (0 = the first call). null = nothing to say.
 */
export function retryNextWords(n: RetryNext, round = 0, retryShown = false): string | null {
  const parts: string[] = [];
  if (n.tooLate) return "Not reached: too late for a retry this week";
  // The call-again row right below says who is called again, and when: not repeated here.
  if (n.again && !retryShown) parts.push(`${n.again} called again (call ${round + 2} of ${MAX_CALL_TRIES})`);
  if (n.gaveUp) parts.push(`${n.gaveUp} not reached after ${MAX_CALL_TRIES} calls`);
  return parts.length ? parts.join(" · ") : null;
}

/** "2026-12-14" -> "14 Dec" ("" when not a date). A date-only Monday the Brain already chose in India time. */
export function dayMonth(isoDate: string | null | undefined): string {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(isoDate ?? "");
  return m ? `${Number(m[2])} ${MONTHS[Number(m[1]) - 1]}` : "";
}

/** "Batch 1 — week of 14 Dec". weekStart = the batch's Monday as the weekly planner wrote it (work_order.week_start). */
export function batchLabel(n: number, weekStart: string | null | undefined): string {
  const day = dayMonth(weekStart);
  return day ? `Batch ${n} — week of ${day}` : `Batch ${n}`;
}

/** Batch n -> its Monday (work_order.week_start of its W{n} tasks). Empty = an old run without weekly batches. */
export function batchStarts(tasks: Pick<BrainTaskRow, "task_id" | "work_order">[]): Map<number, string | null> {
  const starts = new Map<number, string | null>();
  for (const task of tasks) {
    const n = batchOf(task.task_id);
    if (n != null && !starts.get(n)) starts.set(n, str(obj(task.work_order).week_start) || null);
  }
  return starts;
}

/** A review's batch label, or null when the run has no W{n} tasks (old runs keep "Week {n}"). */
const reviewLabel = (week: number | null, starts: Map<number, string | null>) =>
  week != null && starts.has(week) ? batchLabel(week, starts.get(week)) : null;

/** The latest weekly_review as the manager's note card (tolerant: older reviews lack some parts). */
export function managerNoteOf(
  decisions: BrainDecisionRow[],
  starts: Map<number, string | null> = new Map()
): ManagerNote | null {
  const row = [...decisions].reverse().find((d) => d.kind === "weekly_review");
  if (!row) return null;
  const q = obj(row.question);
  const numbers = obj(q.numbers);
  const month = obj(numbers.month);
  const target = num(month.target);
  const soFar = num(month.so_far) ?? 0;
  const channels = obj(obj(q.manager).channels);
  return {
    week: num(q.week),
    label: reviewLabel(num(q.week), starts),
    at: row.answered_at ?? row.created_at,
    target,
    soFar,
    expectedByNow: num(month.expected_by_now),
    onTrack: typeof month.on_track === "boolean" ? month.on_track : null,
    percent: target ? Math.min(100, Math.round((soFar / target) * 100)) : null,
    behind: str(numbers.first_behind) || null,
    cause: str(q.cause),
    nextStep: str(q.next_step),
    stages: (["accounts", "contacts", "sent", "interested"] as const).flatMap((key) => {
      const stage = obj(obj(numbers.stages)[key]);
      const got = num(stage.got);
      return got == null ? [] : [{ key, got, target: num(stage.target) }];
    }),
    // "C1 email" (campaign plans, R3) or "email"
    channels: Object.entries(channels).map(([channel, v]) => ({
      channel: channel.split(" ").map((part) => CHANNEL_NAMES[part] ?? (/^C\d+$/.test(part) ? part : words(part))).join(" "),
      winner: str(obj(v).winner) || null,
      why: str(obj(v).why),
      nextChange: str(obj(v).next_change),
    })),
    ladder: strings(obj(q.manager).ladder),
    campaigns: list(q.campaigns).map((c) => ({
      campaign: str(obj(c).campaign),
      explanation: str(obj(c).explanation),
      change: str(obj(c).change),
      why: str(obj(c).why),
      needsPerson: obj(c).needs_person === true,
    })).filter((c) => c.campaign),
    listClean: Object.entries(obj(numbers.list_clean_dropped))
      .map(([reason, count]) => ({ reason: CLEAN_REASONS[reason] ?? words(reason), count: num(count) ?? 0 }))
      .filter((r) => r.count > 0),
  };
}

// ---------------------------------------------------------------------------
// Tolerant readers
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (v == null ? "" : typeof v === "string" ? v.trim() : String(v));
const strings = (v: unknown): string[] => list(v).map(str).filter(Boolean);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 1 });
const rupees = (v: unknown) => (num(v) == null ? "" : `₹${inr.format(num(v)!)}`);
const range = (low: string, high: string) => (low && high && low !== high ? `${low} – ${high}` : low || high);
const words = (key: string) => {
  const text = key.replace(/_/g, " ");
  return text[0].toUpperCase() + text.slice(1);
};

const TOOL_AGENTS = ["quickicp", "quickhowl", "email agent", "whatsapp agent", "linkedin agent", "pseo", "email tool"];
export const isToolAgent = (agent: string) => TOOL_AGENTS.includes(agent.trim().toLowerCase());

/** Which tool step a task is. "calls" by a person (tele-calling) and LinkedIn messages are not one of ours. */
export function stepOf(task: Pick<BrainTaskRow, "agent" | "output_type">): Step | null {
  if (!isToolAgent(task.agent)) return null;
  if (task.output_type === "messages") return /whatsapp/i.test(task.agent) ? "whatsapp" : null;
  return ({ accounts: "companies", contacts: "people", emails: "email", calls: "calls" } as Record<string, Step>)[task.output_type] ?? null;
}

/**
 * Why an outreach campaign closed without sending anything, in plain words; null when it sent (or is not closed).
 * The Brain finishes such a task "done" with 0 (result.nothing_to_send), or a person answered "skip" on its question
 * (result.skipped, the reason in last_error). Either way nothing went out, so it must never look like finished work.
 */
/**
 * The target group a companies search moved to (the Brain's runner_quickicp_accounts, 2026-12-28): `switched` = this
 * batch found the old group used up and moved by itself; else a later batch going on with an earlier batch's new group
 * (`carried_from`). "Chennai, Coimbatore · Auto Parts". null = the plan's own group.
 */
export function newGroupOf(result: Record<string, unknown>): { words: string; switched: boolean } | null {
  const rec = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : []);
  const switched = rec(result.switched);
  const group = switched ? rec(switched.to) : typeof result.carried_from === "string" ? rec(rec(result.group)?.payload) : null;
  if (!group) return null;
  // Prospeo names cities "Chennai, Tamil Nadu, India": the first part is enough for a person.
  const cities = [...new Set(list(group.locations).map((l) => l.split(",")[0].trim()))];
  const words = [cities.join(", "), list(group.industries).join(", ")].filter(Boolean).join(" · ");
  return words ? { words, switched: !!switched } : null;
}

export function nothingSentOf(
  task: Pick<BrainTaskRow, "agent" | "output_type" | "status" | "last_error" | "achieved_number">,
  result: Record<string, unknown>
): string | null {
  const step = stepOf(task);
  if (task.status !== "done" || !step || !["email", "whatsapp", "calls"].includes(step)) return null;
  const reason = typeof result.nothing_to_send === "string" ? result.nothing_to_send : "";
  const skipped = result.skipped === true;
  if (!reason && !skipped && !(task.achieved_number === 0 && result.tracking !== true)) return null;
  return nothingSentWords(reason || (/^STOPPED:/i.test(task.last_error ?? "") ? task.last_error! : ""), skipped);
}

/** The Brain's "STOPPED: …" reason as one short line. An unknown reason is shown as written. */
export function nothingSentWords(raw: string, skipped = false): string {
  const text = raw.replace(/^STOPPED:\s*/i, "").trim();
  if (/no indian mobile/i.test(text)) return "No one new with a mobile number";
  if (/no phone number/i.test(text)) return "No one new with a phone number";
  if (/reached on some channel|last \d+ days/i.test(text)) return "Everyone here was already contacted lately";
  if (/being worked in the CRM/i.test(text)) return "Everyone here is already handled in the CRM";
  if (/do-not-contact/i.test(text)) return "Everyone left is on the do-not-contact list";
  if (text) return text.replace(/\.$/, "");
  return skipped ? "Skipped" : "Nobody to contact";
}

/** Keeps the last four digits: the board is for tracking work, not for reading numbers off. */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits.length <= 4 ? phone : `${"•".repeat(Math.min(digits.length - 4, 6))}${digits.slice(-4)}`;
}

const COLUMNS: { key: ColumnKey; title: string; hint: string }[] = [
  { key: "next", title: "Up next", hint: "Not started yet" },
  { key: "running", title: "Running", hint: "The Brain is working on it" },
  { key: "person", title: "Needs a person", hint: "Waiting for an answer or for work to be done" },
  { key: "done", title: "Done", hint: "Finished" },
  { key: "stopped", title: "Stopped", hint: "Stopped or failed" },
];

const COLUMN_OF: Record<TaskStatus, ColumnKey> = {
  pending: "next",
  running: "running",
  waiting_human: "person",
  done: "done",
  failed: "stopped",
  stopped: "stopped",
};

const OUTPUT_LABELS: Record<string, string> = {
  accounts: "Companies found",
  contacts: "Contacts found",
  emails: "Emails sent",
  calls: "Calls made",
  messages: "WhatsApp messages sent",
  outreach: "People reached",
  qualified_leads: "Qualified leads",
  opportunities: "Opportunities",
};

const DECISION_TITLES: Record<string, string> = {
  plan_approval: "Approve the month plan",
  email_approve: "Approve the sample emails",
  call_start: "Approve calling",
  whatsapp_send: "Approve WhatsApp messages",
  goal_check: "Target not reached: decide what to do",
  paid_call_unknown: "A paid call may or may not have gone through",
  task_failed: "A task failed: decide what to do",
  human_task: "Task for your team",
  human_gate_task: "Task for your team",
  brain_review: "Brain check of a task",
  campaign_health: "A campaign crossed a safety limit",
  budget_over: "Over this month's lead budget",
  manager_change: "The weekly manager needs a decision",
  weekly_review: "Monday review of last week",
  run_review: "Review of the run",
};

export function decisionTitle(kind: string): string {
  if (kind.startsWith("review_action")) return "Suggested action";
  return DECISION_TITLES[kind] ?? words(kind);
}

const STAT_LABELS: [string, string][] = [
  ["reused", "Reused from earlier data"],
  ["bought", "Newly bought"],
  ["searches", "Searches run"],
  ["people_searches", "People searches run"],
  ["shortfall", "Short of target by"],
  ["with_email", "With email"],
  ["with_phone", "With phone"],
  ["mobile", "Mobile numbers"],
  ["landline", "Landlines"],
  ["unknown_phone", "Unknown phone type"],
  ["rejected_do_not_call", "Rejected: do not call"],
  ["rejected_by_quickhowl", "Rejected by Quickhowl"],
  ["campaign_status", "Campaign status"],
  ["reference", "Campaign reference"],
];

// What really happened after a launch (brain/campaign_monitor keeps result.results up to date), in this order.
const RESULT_LABELS: [string, string][] = [
  ["sent", "Sent"],
  ["delivered", "Delivered"],
  ["opened", "Opened / read"],
  ["replied", "Replied"],
  ["answered", "Calls answered"],
  ["interested", "Interested"],
  ["meetings", "Meetings"],
  ["deals", "Deals"],
  ["won", "Won"],
  ["bounced", "Bounced"],
  ["opted_out", "Opted out"],
];

/** The real results of a launched campaign task; empty until the Brain has counted any. */
export function resultsOf(result: Json): Stat[] {
  const results = obj(result.results);
  return RESULT_LABELS.filter(([key]) => typeof results[key] === "number").map(([key, label]) => ({
    label,
    value: inr.format(results[key] as number),
  }));
}

function statsOf(result: Json): Stat[] {
  const stats: Stat[] = [];
  for (const [key, label] of STAT_LABELS) {
    const value = result[key];
    if (typeof value === "number" || (typeof value === "string" && value)) {
      stats.push({ label, value: typeof value === "number" ? inr.format(value) : value });
    }
  }
  for (const [outcome, count] of Object.entries(obj(result.outcome_counts))) {
    if (typeof count === "number") stats.push({ label: `Calls: ${words(outcome).toLowerCase()}`, value: inr.format(count) });
  }
  const recipients = list(result.recipients).length;
  if (recipients) stats.push({ label: "Recipients", value: inr.format(recipients) });
  const landlines = list(result.skipped_landlines).length;
  if (landlines) stats.push({ label: "Landlines skipped", value: inr.format(landlines) });
  return stats;
}

function decisionCard(
  row: BrainDecisionRow,
  taskIdOf: Map<number, string>,
  taskOf: Map<string, DecisionTask> = new Map(),
  placeOf: Map<string, DecisionCard["place"]> = new Map()
): DecisionCard {
  const q = obj(row.question);
  const taskId = (row.task_row_id != null && taskIdOf.get(row.task_row_id)) || str(q.task_id) || null;
  return {
    id: row.id,
    kind: row.kind,
    title: decisionTitle(row.kind),
    taskId,
    task: (taskId && taskOf.get(taskId)) || null,
    place: (taskId && placeOf.get(taskId)) || { campaign: null, batch: null, step: null, version: null },
    text: str(q.action) || str(q.text),
    why: str(q.why),
    followsRule: str(q.follows_rule),
    allowed: strings(q.allowed_answers),
    leadBudget: num(q.lead_budget),
    samples: list(q.samples)
      .map(obj)
      .map((s) => ({ to: str(s.for) || str(s.email), subject: str(s.subject), preheader: str(s.preheader), text: str(s.text) }))
      .filter((s) => s.subject || s.text),
    review:
      typeof q.round === "number"
        ? {
            version: q.round,
            roundsLeft: typeof q.feedback_rounds_left === "number" ? q.feedback_rounds_left : 0,
            checks: strings(q.checks),
            status: str(q.samples_status),
            previousFeedback: strings(q.previous_feedback),
            missing: list(q.samples)
              .map(obj)
              .filter((s) => !str(s.subject) && !str(s.text))
              .map((s) => `${str(s.for) || str(s.email) || "A recipient"}${typeof s.email === "number" ? `: email ${s.email}` : ""}`),
          }
        : null,
    contacts: list(q.contacts)
      .map(obj)
      .map((c) => ({ name: str(c.name), company: str(c.company), phone: maskPhone(str(c.phone)) }))
      .filter((c) => c.name || c.company),
    open: row.status === "open",
    answer: row.answer,
    decidedBy: row.decided_by,
    reason: row.reason,
    askedAt: row.created_at,
  };
}

export function monthOfRunKey(runKey: string, customer: string): string {
  return runKey.startsWith(`${customer}-`) ? runKey.slice(customer.length + 1) : runKey;
}

export function buildExecutionView(input: {
  run: BrainRunRow;
  tasks: BrainTaskRow[];
  decisions: BrainDecisionRow[];
  toolCalls: BrainToolCallRow[];
}): ExecutionView {
  const { run, tasks, decisions, toolCalls } = input;
  const plan = obj(run.plan);
  const planTasks = new Map(list(plan.tasks).map(obj).map((t) => [str(t.task_id), t]));
  const statusOf = new Map(tasks.map((t) => [t.task_id, t.status]));
  const taskIdOf = new Map(tasks.map((t) => [t.id, t.task_id]));

  // What each task is, for the decisions asked about it.
  const taskOf = new Map<string, DecisionTask>(
    tasks.map((task) => {
      const order = obj(task.work_order);
      return [
        task.task_id,
        {
          title: str(planTasks.get(task.task_id)?.task) || str(order.task) || `${task.agent}: ${words(task.output_type).toLowerCase()}`,
          agent: task.agent,
          steps: strings(order.instructions),
          doneWhen: str(order.done_when),
          target: str(order.target),
          blocks: tasks.filter((other) => strings(other.depends_on).includes(task.task_id)).map((other) => other.task_id),
        },
      ];
    })
  );

  const callsOf = new Map<number, ToolCallView[]>();
  for (const call of toolCalls) {
    const view: ToolCallView = {
      id: call.id,
      tool: call.tool,
      step: call.step,
      paid: call.paid,
      status: call.status,
      error: call.error,
      startedAt: call.started_at,
    };
    callsOf.set(call.task_row_id, [...(callsOf.get(call.task_row_id) ?? []), view]);
  }

  // Campaign names come from the plan; a task's own work order has them too (kept as the fallback).
  const campaigns = list(plan.campaigns)
    .map(obj)
    .map((c) => {
      const angles = Object.fromEntries(
        Object.entries(obj(c.messages)).map(([version, m]) => [version, str(obj(m).angle)]).filter(([, angle]) => angle)
      );
      return { id: str(c.id), name: str(c.name) || str(c.id), ...(Object.keys(angles).length ? { angles } : {}) };
    })
    .filter((c) => c.id);
  const campaignName = new Map(campaigns.map((c) => [c.id, c.name]));
  const campaignOf = (task: BrainTaskRow): TaskCard["campaign"] => {
    const own = obj(obj(task.work_order).campaign);
    const id = taskParts(task.task_id).campaign ?? str(own.id);
    return id ? { id, name: campaignName.get(id) ?? (str(own.name) || id) } : null;
  };

  const starts = batchStarts(tasks);
  // A run with weekly batches: W{n} tasks show their batch, every other task is the month plan (never a week number).
  const weekLabelOf = (task: BrainTaskRow): { lane: string; label: string | null; sort: number } => {
    const n = batchOf(task.task_id);
    if (n != null) return { lane: batchLabel(n, starts.get(n)), label: batchLabel(n, starts.get(n)), sort: n };
    if (starts.size) {
      const note = task.status === "stopped" ? str(task.last_error) : "";
      return { lane: "Month plan", label: note ? `Month plan · ${note}` : "Month plan", sort: 1e6 };
    }
    return task.week == null
      ? { lane: "No week set", label: null, sort: 1e7 }
      : { lane: `Week ${task.week}`, label: `Week ${task.week}`, sort: task.week };
  };

  const cards: TaskCard[] = tasks.map((task) => {
    const order = obj(task.work_order);
    const result = obj(task.result);
    const achieved = task.achieved_number ?? num(result.achieved);
    const target = num(result.target) ?? task.target_number;
    return {
      rowId: task.id,
      taskId: task.task_id,
      title: str(planTasks.get(task.task_id)?.task) || str(order.task) || `${task.agent}: ${words(task.output_type).toLowerCase()}`,
      agent: task.agent,
      actor: isToolAgent(task.agent) ? "tool" : "person",
      outputType: task.output_type,
      step: stepOf(task),
      batch: batchOf(task.task_id),
      campaign: campaignOf(task),
      version: taskParts(task.task_id).version,
      replaced: starts.size > 0 && batchOf(task.task_id) == null && task.status === "stopped" && /weekly batch/i.test(str(task.last_error)),
      week: task.week,
      weekLabel: weekLabelOf(task).label,
      status: task.status,
      column: COLUMN_OF[task.status] ?? "next",
      targetText: str(order.target),
      achieved,
      fresh: num(result.bought),
      newGroup: newGroupOf(result),
      retry: retryOf(order),
      retryNext: retryNextOf(result),
      target,
      planTarget: task.target_number,
      percent: achieved != null && target ? Math.min(100, Math.round((achieved / target) * 100)) : null,
      note: str(result.note),
      blockedBy: strings(task.depends_on).filter((id) => statusOf.get(id) !== "done"),
      waitingFor: task.waiting_for,
      lastError: task.last_error,
      instructions: strings(order.instructions),
      doneWhen: str(order.done_when),
      escalateIf: str(order.escalate_if),
      revenueLink: str(order.revenue_link),
      tier: str(order.tier),
      geography: str(order.geography),
      stats: statsOf(result),
      results: resultsOf(result),
      tracking: result.tracking === true,
      nothingSent: nothingSentOf(task, result),
      calls: callsOf.get(task.id) ?? [],
    };
  });

  const byWeek = new Map<string, { sort: number; cards: TaskCard[] }>();
  tasks.forEach((task, i) => {
    const { lane, sort } = weekLabelOf(task);
    byWeek.set(lane, { sort, cards: [...(byWeek.get(lane)?.cards ?? []), cards[i]] });
  });

  const placeOf = new Map<string, DecisionCard["place"]>(
    cards.map((c) => [
      c.taskId,
      { campaign: c.campaign?.name ?? null, batch: c.batch != null ? c.weekLabel : null, step: c.step, version: c.version },
    ])
  );
  // A month-plan task that moved into the weekly batches is counted there, not twice.
  const counted = cards.filter((c) => !c.replaced);

  const kpis: Kpi[] = cards
    .filter((c) => c.actor === "tool" && c.achieved != null)
    .map((c) => ({
      label: OUTPUT_LABELS[c.outputType] ?? words(c.outputType),
      achieved: c.achieved!,
      target: c.target,
      planTarget: c.planTarget,
      percent: c.percent,
    }));

  const approvalRow = decisions.find((d) => d.kind === "plan_approval" && d.answer === "yes");
  const proof = obj(obj(approvalRow?.question).proof);
  const approval = approvalRow
    ? [str(proof.approved_by) && `Approved by ${str(proof.approved_by)}`, proof.overridden === true && "with an override"]
        .filter(Boolean)
        .join(" ") || "Approved"
    : null;

  const reviewRow = [...decisions].reverse().find((d) => d.kind === "run_review");
  const review = reviewRow ? buildReview(reviewRow, decisions) : null;

  const revenue = obj(plan.revenue_analysis);
  const revenueStats: Stat[] = [
    { label: "Order value", value: str(revenue.aov_as_written) || range(rupees(revenue.aov_low_inr), rupees(revenue.aov_high_inr)) },
    { label: "Revenue goal", value: str(revenue.revenue_goal) },
    {
      label: `Qualified opportunities${str(revenue.opportunities_period) ? ` (${str(revenue.opportunities_period)})` : ""}`,
      value: range(str(revenue.qualified_opportunities_low), str(revenue.qualified_opportunities_high)),
    },
    { label: "Expected orders", value: range(str(revenue.expected_orders_low), str(revenue.expected_orders_high)) },
    { label: "Expected revenue", value: range(rupees(revenue.expected_revenue_low_inr), rupees(revenue.expected_revenue_high_inr)) },
    { label: "Delivery capacity", value: str(revenue.capacity_per_month) },
  ].filter((s) => s.value);

  return {
    runKey: run.run_key,
    month: monthOfRunKey(run.run_key, run.customer),
    status: run.status,
    testMode: run.test_mode,
    stopReason: run.stop_reason,
    approval,
    startedAt: run.created_at,
    counts: { total: counted.length, done: counted.filter((c) => c.status === "done").length },
    kpis,
    columns: COLUMNS.map((column) => ({ ...column, cards: cards.filter((c) => c.column === column.key) })),
    weeks: [...byWeek.entries()]
      .sort(([, a], [, b]) => a.sort - b.sort)
      .map(([label, lane]) => ({ label, cards: lane.cards })),
    openDecisions: decisions.filter((d) => d.status === "open").map((d) => decisionCard(d, taskIdOf, taskOf, placeOf)),
    review,
    weeklyReviews: decisions
      .filter((d) => d.kind === "weekly_review")
      .reverse()
      .map((d) => {
        const q = obj(d.question);
        return {
          week: num(q.week),
          label: reviewLabel(num(q.week), starts),
          at: d.answered_at ?? d.created_at,
          text: str(q.text) || str(d.reason),
          behind: str(obj(q.numbers).first_behind) || null,
        };
      }),
    batches: [...starts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([n, weekStart]) => ({ n, weekStart, label: batchLabel(n, weekStart) })),
    managerNote: managerNoteOf(decisions, starts),
    plan: {
      campaigns,
      objectives: strings(plan.objectives),
      blocked: strings(plan.blocked_items),
      kpisToTrack: strings(plan.kpis_to_track),
      revenue: revenueStats,
      target: num(obj(plan.targets).target_interested),
      goalUnit: str(obj(plan.goal).unit) || "interested leads",
    },
  };
}

function buildReview(reviewRow: BrainDecisionRow, decisions: BrainDecisionRow[]): ReviewView {
  const q = obj(reviewRow.question);
  const explanation = obj(q.explanation);
  const actionIds = list(q.action_decision_ids).filter((id): id is number => typeof id === "number");
  const actionRows = decisions.filter((d) => actionIds.includes(d.id));

  const actions: ReviewView["actions"] = actionRows.length
    ? actionRows.map((row) => {
        const a = obj(row.question);
        return {
          id: row.id,
          text: str(a.action) || str(a.text),
          why: str(a.why),
          taskId: str(a.task_id),
          state: row.status === "open" ? "open" : row.answer === "accept" ? "accepted" : "rejected",
        };
      })
    : list(explanation.next_actions)
        .map(obj)
        .map((a) => ({ id: null, text: str(a.action), why: str(a.why), taskId: str(a.task_id), state: "suggested" as const }));

  return {
    reviewedAt: str(q.reviewed_at) || reviewRow.created_at,
    worked: strings(explanation.what_worked),
    short: strings(explanation.whats_short),
    actions: actions.filter((a) => a.text),
  };
}

const MONTH_NAME = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * A run's month in plain words: "2026-10-r4" is the fourth plan written for October 2026.
 * Anything that does not look like that is shown as it is.
 */
export function describeMonth(month: string): { month: string; plan: number | null } {
  const match = month.match(/^(\d{4})-(\d{2})(?:-r(\d+))?$/);
  if (!match) return { month, plan: null };
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  return { month: MONTH_NAME.format(date), plan: match[3] ? Number(match[3]) : 1 };
}
