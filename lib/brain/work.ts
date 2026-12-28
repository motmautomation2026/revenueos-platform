// The Dashboard's "Weekly work": every weekly batch as campaigns (rows) by steps (find companies, find people, email,
// WhatsApp, AI calls), with versions A and B of a message together in one cell. Pure functions, no React.

import type { Counts } from "./results";
import type { ColumnKey, ExecutionView, Step, TaskCard } from "./view";

export const STEPS: { key: Step; title: string; does: string }[] = [
  { key: "companies", title: "Find companies", does: "Find companies" },
  { key: "people", title: "Find people", does: "Find people" },
  { key: "email", title: "Email", does: "Send emails" },
  { key: "whatsapp", title: "WhatsApp", does: "Send WhatsApp messages" },
  { key: "calls", title: "AI calls", does: "Make AI calls" },
];

/**
 * What a step is doing now. "failed" is a stopped step that broke, as opposed to one closed on purpose; "empty" is an
 * outreach campaign that closed without sending anything (nobody to contact), never shown as "Done".
 */
export type WorkState = ColumnKey | "failed" | "empty";

export type WorkCell = { step: Step; state: WorkState; label: string; line: string; tasks: TaskCard[] };
export type WorkRow = { key: string; campaign: { id: string; name: string } | null; cells: (WorkCell | null)[] };
export type WorkBatch = {
  key: string;
  label: string;
  /** The whole month's plan: its numbers are what was planned, the work itself is in the weekly batches. */
  plan: boolean;
  steps: Step[];
  rows: WorkRow[];
  /** Tasks that are not one of the five steps, such as a person's work. */
  others: TaskCard[];
};

export type SentByTask = Record<string, Pick<Counts, "sent">> | null;

const number = new Intl.NumberFormat("en-IN");
const OUTREACH: Step[] = ["email", "whatsapp", "calls"];
const SENT_WORD: Partial<Record<Step, string>> = { email: "sent", whatsapp: "sent", calls: "called" };
const PLANNED_WORD: Record<Step, string> = {
  companies: "companies",
  people: "people",
  email: "emails",
  whatsapp: "messages",
  calls: "calls",
};
const WORKING: Record<Step, string> = {
  companies: "Searching",
  people: "Searching",
  email: "Sending",
  whatsapp: "Sending",
  calls: "Calling",
};

/** How many a launched task really sent: the CRM's count, else what the Brain last counted. */
function sentOf(task: TaskCard, sent: SentByTask): number {
  const own = Number(task.results.find((r) => r.label === "Sent")?.value.replace(/\D/g, "") ?? 0);
  return Math.max(sent?.[task.taskId]?.sent ?? 0, own);
}

const isOutreach = (task: TaskCard) => task.step != null && OUTREACH.includes(task.step);

/** The state people see. The Brain calls a campaign "done" once it is launched; until everything is out it is still sending. */
export function stateOf(task: TaskCard, sent: SentByTask = null): WorkState {
  if (task.status === "failed") return "failed";
  if (task.nothingSent) return "empty";
  if (task.status === "done" && task.tracking && isOutreach(task) && sentOf(task, sent) < (task.achieved ?? 0)) return "running";
  return task.column;
}

/** Several tasks in one cell show the state that matters most: what needs someone, then what broke, then what moves. */
const PRIORITY: WorkState[] = ["person", "failed", "running", "next", "done", "empty", "stopped"];

export function stateLabel(state: WorkState, step: Step | null): string {
  if (state === "running") return step ? WORKING[step] : "Working";
  return { next: "Up next", person: "Needs you", done: "Done", stopped: "Stopped", failed: "Failed", empty: "Nothing to send" }[state];
}

const sum = (values: (number | null)[]) => values.reduce<number>((total, v) => total + (v ?? 0), 0);

/** "95 of 150 found", "20 of 37 sent", "354 calls planned". */
export function lineOf(step: Step, all: TaskCard[], sent: SentByTask = null): string {
  // Closed with nobody to contact: say why and that nothing went out, never the plan's number as if it were done.
  const empty = all.filter((t) => t.nothingSent);
  if (empty.length && empty.length === all.length) {
    const reasons = [...new Set(empty.map((t) => t.nothingSent!))];
    return `${reasons.length === 1 ? reasons[0] : "Nobody to contact"} · 0 ${SENT_WORD[step] ?? "sent"}`;
  }
  const tasks = all.filter((t) => !t.nothingSent);
  const counted = tasks.filter((t) => t.achieved != null);
  if (counted.length && OUTREACH.includes(step)) {
    // A same-week call retry calls people the first call already counted: the people come from the first calls only.
    const firsts = counted.filter((t) => !t.retry);
    const again = firsts.length ? sum(counted.filter((t) => t.retry).map((t) => t.achieved)) : 0;
    const base = firsts.length ? firsts : counted;
    const queued = sum(base.map((t) => t.achieved));
    // An old campaign nobody counted: how many were in it is known, how many went out is not. Never "0 sent".
    const known = base.some((t) => t.tracking || t.results.length > 0 || sent?.[t.taskId]);
    if (!known) return `${number.format(queued)} ${queued === 1 ? "person" : "people"} in it`;
    const line = `${number.format(Math.min(queued, sum(base.map((t) => sentOf(t, sent)))))} of ${number.format(queued)} ${SENT_WORD[step]}`;
    return again ? `${line} · ${number.format(again)} called again` : line;
  }
  if (counted.length) {
    const target = sum(counted.map((t) => t.target ?? t.planTarget));
    const found = sum(counted.map((t) => t.achieved));
    const line = `${number.format(found)}${target ? ` of ${number.format(target)}` : ""} found`;
    // A later batch may find an earlier batch's companies again: say how many are new, so batches never add up to more
    // than the totals (which count each company / person once).
    // The Brain moved the campaign to a new target group because the old one ran out: say where it searches now.
    const moved = counted.find((t) => t.newGroup)?.newGroup;
    const group = moved ? ` · ${moved.switched ? "old group used up, now" : "now"}: ${moved.words}` : "";
    if (!counted.every((t) => t.fresh != null)) return line + group;
    const fresh = sum(counted.map((t) => t.fresh));
    return (fresh < found ? `${line} · ${number.format(fresh)} new, ${number.format(found - fresh)} found before` : line) + group;
  }
  const planned = sum(tasks.map((t) => t.planTarget));
  return planned ? `${number.format(planned)} ${PLANNED_WORD[step]} planned` : "";
}

export function cellOf(step: Step, tasks: TaskCard[], sent: SentByTask = null): WorkCell | null {
  if (!tasks.length) return null;
  const states = tasks.map((t) => stateOf(t, sent));
  const state = PRIORITY.find((s) => states.includes(s)) ?? "next";
  return { step, state, label: stateLabel(state, step), line: lineOf(step, tasks, sent), tasks };
}

function batchOfTasks(key: string, label: string, plan: boolean, tasks: TaskCard[], campaigns: { id: string; name: string }[], sent: SentByTask): WorkBatch {
  const inSteps = tasks.filter((t) => t.step != null);
  const rows = new Map<string, WorkRow["campaign"]>();
  // The plan's own order first, then any campaign only the tasks know, then work that covers every campaign.
  for (const c of campaigns) if (inSteps.some((t) => t.campaign?.id === c.id)) rows.set(c.id, c);
  for (const t of inSteps) rows.set(t.campaign?.id ?? "all", rows.get(t.campaign?.id ?? "all") ?? t.campaign);
  const steps = STEPS.map((s) => s.key).filter((s) => inSteps.some((t) => t.step === s));
  return {
    key,
    label,
    plan,
    steps,
    rows: [...rows].map(([id, campaign]) => ({
      key: id,
      campaign,
      cells: steps.map((step) => cellOf(step, inSteps.filter((t) => t.step === step && (t.campaign?.id ?? "all") === id), sent)),
    })),
    others: tasks.filter((t) => t.step == null),
  };
}

/** Every weekly batch, oldest first, then the month plan. Empty for old runs without weekly batches or campaigns. */
export function workBatches(view: Pick<ExecutionView, "batches" | "columns"> & { plan: Pick<ExecutionView["plan"], "campaigns"> }, sent: SentByTask = null): WorkBatch[] {
  const cards = view.columns.flatMap((c) => c.cards).sort((a, b) => a.rowId - b.rowId);
  if (!view.batches.length && !cards.some((c) => c.campaign)) return [];
  const weekly = view.batches.map((b) =>
    batchOfTasks(`W${b.n}`, b.label, false, cards.filter((c) => c.batch === b.n), view.plan.campaigns, sent)
  );
  const rest = cards.filter((c) => c.batch == null);
  return rest.length
    ? [...weekly, batchOfTasks("plan", "Month plan", weekly.length > 0, rest, view.plan.campaigns, sent)]
    : weekly;
}

export type BoardCard = { key: string; state: WorkState; title: string; campaign: string | null; versions: string; line: string; tasks: TaskCard[] };

/** One batch as Kanban cards: a card per campaign and step; versions A and B share it unless they are in different states. */
export function boardCards(batch: WorkBatch, sent: SentByTask = null): BoardCard[] {
  const cards = batch.rows.flatMap((row) =>
    row.cells.flatMap((cell) => {
      if (!cell) return [];
      const groups = new Map<WorkState, TaskCard[]>();
      for (const t of cell.tasks) groups.set(stateOf(t, sent), [...(groups.get(stateOf(t, sent)) ?? []), t]);
      return [...groups].map(([state, tasks]) => ({
        key: `${row.key}-${cell.step}-${state}`,
        state,
        title: STEPS.find((s) => s.key === cell.step)!.does,
        campaign: row.campaign?.name ?? null,
        // Only worth saying when the two versions are not in the same place.
        versions: groups.size > 1 ? tasks.map((t) => t.version).filter(Boolean).join(" and ") : "",
        line: lineOf(cell.step, tasks, sent),
        tasks,
      }));
    })
  );
  return [...cards, ...batch.others.map((t) => plainCard(t))];
}

/** A task as a card in its own words (old runs, and people's tasks). */
export function plainCard(task: TaskCard): BoardCard {
  return {
    key: String(task.rowId),
    state: stateOf(task),
    title: task.title,
    campaign: task.actor === "person" ? task.agent : null,
    versions: "",
    line: task.step ? lineOf(task.step, [task]) : task.achieved != null ? `${number.format(task.achieved)}${task.target ? ` of ${number.format(task.target)}` : ""}` : "",
    tasks: [task],
  };
}
