// The Tools pages' work list: one tool's tasks as weekly batches (newest first) -> campaigns -> versions A and B, and
// what this month's results say about its channel. Same words and states as the Dashboard (work.ts, overview.ts).
// Pure functions, no React.

import { describeDecision } from "./decision-words";
import { channelRows, plannedBy, type ChannelKey, type ChannelRow } from "./overview";
import type { Counts, Results } from "./results";
import { buildFunnel, type RunRows } from "./tools";
import type { CustomerTotals } from "./totals";
import type { ExecutionView, Step, TaskCard } from "./view";
import { lineOf, stateLabel, stateOf, type SentByTask, type WorkState } from "./work";

export type ToolRow<T> = {
  card: TaskCard;
  item: T | null;
  state: WorkState;
  label: string;
  line: string;
  /** What this version's message says, from the plan ("Verified decision-makers in auto clusters..."); null = unknown. */
  idea: string | null;
};
export type ToolBatch<T> = {
  key: string;
  label: string;
  campaigns: { key: string; name: string | null; rows: ToolRow<T>[] }[];
  /** The batch in one line: what all its versions together achieved ("31 sent · 28 delivered · 0 replied"). */
  summary: string;
};

type Outreach = "email" | "whatsapp" | "calls";
const OUTREACH: Step[] = ["email", "whatsapp", "calls"];
const fmt = new Intl.NumberFormat("en-IN");
const ZERO: Counts = { sent: 0, delivered: 0, bounced: 0, opened: 0, replied: 0, interested: 0, optedOut: 0 };

function plus(a: Counts, b: Counts): Counts {
  return Object.fromEntries(Object.keys(ZERO).map((k) => [k, a[k as keyof Counts] + b[k as keyof Counts]])) as Counts;
}

/**
 * What a campaign achieved, in the words of its channel: "18 sent · 12 delivered · 8 opened · 0 replied · 6 bounced",
 * "6 called · 5 answered". Interested and opt-outs only when there are any. null = nothing sent yet.
 */
export function outcomeOf(step: Step, counts: Partial<Counts> | null | undefined): string | null {
  const c: Counts = { ...ZERO, ...(counts ?? {}) };
  if (c.sent === 0 || !OUTREACH.includes(step)) return null;
  const parts =
    step === "calls"
      ? [`${fmt.format(c.sent)} called`, `${fmt.format(c.delivered)} answered`]
      : [
          `${fmt.format(c.sent)} sent`,
          `${fmt.format(c.delivered)} delivered`,
          ...(step === "email" ? [`${fmt.format(c.opened)} opened`] : []),
          `${fmt.format(c.replied)} replied`,
        ];
  if (step === "email" && c.bounced > 0) parts.push(`${fmt.format(c.bounced)} bounced`);
  if (c.interested > 0) parts.push(`${fmt.format(c.interested)} interested`);
  if (c.optedOut > 0) parts.push(`${fmt.format(c.optedOut)} asked to stop`);
  return parts.join(" · ");
}

const countsOf = (cards: TaskCard[], sent: SentByTask): Counts =>
  cards.reduce<Counts>((total, c) => plus(total, { ...ZERO, ...(sent?.[c.taskId] ?? {}) }), { ...ZERO });

/**
 * The tasks of one step (or several), newest batch first. Month-plan tasks whose work moved into the weekly batches are left out: they
 * never ran themselves. An old run without batches has its plan weeks instead ("Week 2"), or one group without a name.
 */
export function toolBatches<T>(
  view: Pick<ExecutionView, "columns"> & { plan?: Pick<ExecutionView["plan"], "campaigns"> },
  steps: Step | Step[],
  items: Map<number, T> = new Map(),
  /** Each task's counts from the CRM (results.tasks): what went out, and how it went. */
  sent: Record<string, Partial<Counts> & Pick<Counts, "sent">> | null = null
): ToolBatch<T>[] {
  const cards = view.columns
    .flatMap((c) => c.cards)
    .filter((c) => c.step != null && [steps].flat().includes(c.step) && !c.replaced)
    .sort((a, b) => a.rowId - b.rowId);
  const angles = new Map((view.plan?.campaigns ?? []).map((c) => [c.id, c.angles ?? {}]));
  const batches = new Map<string, Omit<ToolBatch<T>, "summary"> & { sort: number; cards: TaskCard[] }>();
  for (const card of cards) {
    const label = card.weekLabel ?? "";
    const batch = batches.get(label) ?? { key: label || "all", label, campaigns: [], sort: card.batch ?? card.week ?? 0, cards: [] };
    batch.cards.push(card);
    batches.set(label, batch);
    const key = card.campaign?.id ?? "all";
    let campaign = batch.campaigns.find((c) => c.key === key);
    if (!campaign) batch.campaigns.push((campaign = { key, name: card.campaign?.name ?? null, rows: [] }));
    const step = card.step!;
    const state = stateOf(card, sent);
    const idea = (card.version && angles.get(card.campaign?.id ?? "")?.[card.version]) || null;
    campaign.rows.push({ card, item: items.get(card.rowId) ?? null, state, label: stateLabel(state, step), line: rowLine(step, card, state, sent), idea });
  }
  return [...batches.values()]
    .sort((a, b) => b.sort - a.sort)
    .map(({ key, label, campaigns, cards: inBatch }) => ({ key, label, campaigns, summary: batchSummary(inBatch, sent) }));
}

/** A version's line: its results once anything went out (still sending: how far first), else the plain state line. */
function rowLine(step: Step, card: TaskCard, state: WorkState, sent: SentByTask): string {
  const outcome = outcomeOf(step, sent?.[card.taskId]);
  // Stopped before anything went out: say so, never the plan's number as if it were coming.
  if (!outcome && OUTREACH.includes(step) && (state === "stopped" || state === "failed") && !card.achieved) return "Nothing sent";
  if (!outcome) return lineOf(step, [card], sent);
  return state === "running" ? `${lineOf(step, [card], sent)} so far · ${outcome.split(" · ").slice(1).join(" · ")}` : outcome;
}

/** All of a batch's outreach in one line; a batch that sent nothing says so, with the reason when there is one. */
function batchSummary(cards: TaskCard[], sent: SentByTask): string {
  const outreach = cards.filter((c) => c.step && OUTREACH.includes(c.step));
  if (!outreach.length) return "";
  const steps = [...new Set(outreach.map((c) => c.step!))];
  const total = countsOf(outreach, sent);
  if (total.sent > 0) return outcomeOf(steps.length === 1 ? steps[0] : "whatsapp", total) ?? "";
  const empty = outreach.filter((c) => c.nothingSent);
  if (empty.length === outreach.length) {
    const reasons = [...new Set(empty.map((c) => c.nothingSent!))];
    return `Nothing sent: ${reasons.length === 1 ? reasons[0].charAt(0).toLowerCase() + reasons[0].slice(1) : "nobody to contact"}`;
  }
  return "";
}

/** The Monday after `now`, in India time, as "28 Dec" (the Brain plans a new batch every Monday). */
export function nextMonday(now: Date = new Date()): string {
  const india = new Date(now.getTime() + 5.5 * 3600_000);
  const days = ((8 - india.getUTCDay()) % 7) || 7;
  const monday = new Date(Date.UTC(india.getUTCFullYear(), india.getUTCMonth(), india.getUTCDate() + days));
  return monday.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
}

/**
 * What is happening on one channel, in two or three plain sentences for the top of its page: the newest batch, the
 * one before it when that is where the results are, and what comes next. [] = nothing planned on this channel.
 */
export function channelStory(step: Outreach, batches: ToolBatch<unknown>[], now: Date = new Date()): string[] {
  const weekly = batches.filter((b) => b.label && !b.label.startsWith("Month plan"));
  if (!weekly.length) return [];
  const [latest, ...older] = weekly;
  const rows = latest.campaigns.flatMap((c) => c.rows);
  const has = (state: WorkState) => rows.some((r) => r.state === state);
  const word = step === "calls" ? "calls" : step === "email" ? "emails" : "messages";
  const lines: string[] = [];
  if (has("person")) lines.push(`${latest.label}: waiting for your answer before anything is sent.`);
  else if (has("running")) lines.push(`${latest.label}: ${step === "calls" ? "calling" : "sending"} now${latest.summary ? ` (${latest.summary})` : ""}.`);
  else if (has("next")) lines.push(`${latest.label}: the ${word} are being prepared${latest.summary ? `; so far ${latest.summary}` : ""}.`);
  else if (latest.summary.startsWith("Nothing sent")) lines.push(`${latest.label}: nothing was sent — ${latest.summary.replace(/^Nothing sent:\s*/, "")}.`);
  else if (latest.summary) lines.push(`${latest.label}: finished. ${latest.summary.charAt(0).toUpperCase() + latest.summary.slice(1)}.`);
  else if (has("failed")) lines.push(`${latest.label}: stopped with a problem. Open the campaign below to see why.`);
  else lines.push(`${latest.label}: stopped, nothing was sent.`);
  const earlier = older.find((b) => b.summary && !b.summary.startsWith("Nothing sent"));
  if (earlier && !(latest.summary && !latest.summary.startsWith("Nothing sent"))) lines.push(`${earlier.label}: ${earlier.summary}.`);
  const busy = has("person") || has("running") || has("next");
  if (!busy) lines.push(`A new batch is planned on Monday ${nextMonday(now)}.`);
  return lines;
}

/** Data research: the company search and the people search of a campaign are its two rows. */
export const searchBatches = (view: Pick<ExecutionView, "columns">) => toolBatches<never>(view, ["companies", "people"]);

export type OpenQuestion = { id: number; title: string; place: string };

/** Everything that waits for an answer on the Dashboard, in plain words, with where it comes from. */
export function openQuestions(view: Pick<ExecutionView, "openDecisions">): OpenQuestion[] {
  return view.openDecisions.map((d) => ({
    id: d.id,
    title: describeDecision(d).title,
    place: [d.place.campaign, d.place.version && `Version ${d.place.version}`, d.place.batch].filter(Boolean).join(" · "),
  }));
}

/** Only the questions about these steps. */
export const toolQuestions = (view: Pick<ExecutionView, "openDecisions">, steps: Step[]) =>
  openQuestions({ openDecisions: view.openDecisions.filter((d) => d.place.step != null && steps.includes(d.place.step)) });

/** This month's numbers of one channel, the same line the Dashboard shows; null when the results could not be read. */
export function channelThisMonth(
  key: ChannelKey,
  results: Pick<Results, "lines"> | null,
  tasks: RunRows["tasks"],
  calls: Pick<CustomerTotals["calls"], "total" | "byStatus"> | null = null
): ChannelRow | null {
  if (!results) return null;
  return channelRows({ lines: results.lines, planned: plannedBy(buildFunnel(tasks)), ticked: [key], calls }).find((r) => r.key === key) ?? null;
}
