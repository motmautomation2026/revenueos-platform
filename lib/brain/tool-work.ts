// The Tools pages' work list: one tool's tasks as weekly batches (newest first) -> campaigns -> versions A and B, and
// what this month's results say about its channel. Same words and states as the Dashboard (work.ts, overview.ts).
// Pure functions, no React.

import { describeDecision } from "./decision-words";
import { channelRows, plannedBy, type ChannelKey, type ChannelRow } from "./overview";
import type { Counts, Results } from "./results";
import { buildFunnel, type RunRows } from "./tools";
import type { CustomerTotals } from "./totals";
import { retryNextWords, retryStartsAt, retryWhen, retryWords, type ExecutionView, type Step, type TaskCard } from "./view";
import { lineOf, stateLabel, stateOf, type SentByTask, type WorkState } from "./work";

export type ToolRow<T> = {
  card: TaskCard;
  item: T | null;
  state: WorkState;
  label: string;
  line: string;
  /** What this version's message says, from the plan ("Verified decision-makers in auto clusters..."); null = unknown. */
  idea: string | null;
  /** A same-week call retry: "2nd call for people who did not answer · Tue 22 Dec, 4–7 pm"; null for any other row. */
  retry: string | null;
  /** After these calls: "2 called again (call 2 of 3) · 1 not reached after 3 calls"; null = nothing decided yet. */
  next: string | null;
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
 * What a campaign achieved, short, in the words of its channel: "18 sent · 12 delivered · 0 replied", "6 called · 5
 * answered", + "1 interested" when there is any. Bounces are the email page's own amber flag, so not repeated here.
 * null = nothing sent yet.
 */
export function outcomeOf(step: Step, counts: Partial<Counts> | null | undefined): string | null {
  const c: Counts = { ...ZERO, ...(counts ?? {}) };
  if (c.sent === 0 || !OUTREACH.includes(step)) return null;
  const parts =
    step === "calls"
      ? [`${fmt.format(c.sent)} called`, `${fmt.format(c.delivered)} answered`]
      : // Email counts people (their first email); follow-ups are the email tool's, said once at the top of the page.
        [`${fmt.format(c.sent)} ${step === "email" ? "emailed" : "sent"}`, `${fmt.format(c.delivered)} delivered`, `${fmt.format(c.replied)} replied`];
  if (c.interested > 0) parts.push(`${fmt.format(c.interested)} interested`);
  return parts.join(" · ");
}

/** A message idea in a few words for a heading: the first `words` words, then "…". */
export function shortIdea(idea: string, words = 7): string {
  const all = idea.trim().split(/\s+/);
  return all.length <= words ? idea.trim() : `${all.slice(0, words).join(" ").replace(/[,;:.]$/, "")}…`;
}

/** A call retry calls people its first call already counted: only what happened now (answered ...) is added. */
const countsOf = (cards: TaskCard[], sent: SentByTask): Counts =>
  cards.reduce<Counts>(
    (total, c) => plus(total, { ...ZERO, ...(sent?.[c.taskId] ?? {}), ...(c.retry ? { sent: 0 } : {}) }),
    { ...ZERO }
  );

/**
 * The tasks of one step (or several), newest batch first. Month-plan tasks whose work moved into the weekly batches are left out: they
 * never ran themselves. An old run without batches has its plan weeks instead ("Week 2"), or one group without a name.
 */
export function toolBatches<T>(
  view: Pick<ExecutionView, "columns"> & { plan?: Pick<ExecutionView["plan"], "campaigns"> },
  steps: Step | Step[],
  items: Map<number, T> = new Map(),
  /** Each task's counts from the CRM (results.tasks): what went out, and how it went. */
  sent: Record<string, Partial<Counts> & Pick<Counts, "sent">> | null = null,
  now: Date = new Date()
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
    const idea = (card.version && angles.get(card.campaign?.id ?? "")?.[card.version]) || null;
    // A call-again whose window has not opened yet is booked, not calling: nobody has been rung so far.
    const booked = !!card.retry && !(sent?.[card.taskId]?.sent ?? 0) && (retryStartsAt(card.retry)?.getTime() ?? 0) > now.getTime();
    const state: WorkState = booked ? "next" : stateOf(card, sent);
    campaign.rows.push({
      card,
      item: items.get(card.rowId) ?? null,
      state,
      label: booked ? "Booked" : stateLabel(state, step),
      line: booked ? `${retryWhen(card.retry!)} · ${people(retryPeople(card))}` : rowLine(step, card, state, sent),
      idea,
      retry: card.retry ? retryWords(card.retry, booked) : null,
      next: null,
    });
  }
  // After a call: what came of the people it did not reach. Who is called again is the call-again row's to say.
  const shown = new Set(cards.filter((c) => c.retry).map((c) => c.taskId));
  for (const batch of batches.values())
    for (const campaign of batch.campaigns)
      for (const row of campaign.rows) {
        const n = row.card.retryNext;
        if (n) row.next = retryNextWords(n, row.card.retry?.round ?? 0, !!n.next && shown.has(n.next));
      }
  // A call retry sits right under the version it retries (it is made days later, so its row id is the newest).
  for (const batch of batches.values())
    for (const campaign of batch.campaigns)
      if (campaign.rows.some((r) => r.card.retry))
        campaign.rows.sort(
          (a, b) => (a.card.version ?? "").localeCompare(b.card.version ?? "") || (a.card.retry?.round ?? 0) - (b.card.retry?.round ?? 0)
        );
  return [...batches.values()]
    .sort((a, b) => b.sort - a.sort)
    .map(({ key, label, campaigns, cards: inBatch }) => ({ key, label, campaigns, summary: batchSummary(inBatch, sent) }));
}

/** The people a call-again rings: those the calling tool took, else those the Brain picked. */
const retryPeople = (card: TaskCard) => card.achieved ?? card.retry?.people ?? 0;
const people = (n: number) => `${fmt.format(n)} ${n === 1 ? "person" : "people"}`;

/** A version's line: its results once anything went out (still sending: how far first), else the plain state line. */
function rowLine(step: Step, card: TaskCard, state: WorkState, sent: SentByTask): string {
  const outcome = outcomeOf(step, sent?.[card.taskId]);
  // Stopped before anything went out: say so, never the plan's number as if it were coming.
  if (!outcome && OUTREACH.includes(step) && (state === "stopped" || state === "failed") && !card.achieved) return "Nothing sent";
  if (!outcome) return lineOf(step, [card], sent);
  if (state !== "running") return outcome;
  const progress = lineOf(step, [card], sent).replace(/ sent$/, step === "email" ? " people emailed" : " sent");
  return `${progress} so far · ${outcome.split(" · ").slice(1).join(" · ")}`;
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
  // The batch's own state comes from its first calls / sends; call-agains are their own sentence below.
  const has = (state: WorkState) => rows.some((r) => r.state === state && !r.card.retry);
  const name = (b: ToolBatch<unknown>) => b.label.split(" — ")[0];          // "Batch 2"
  const said = (summary: string) => summary.replaceAll(" · ", ", ");     // a sentence, not a row of figures
  const sentSomething = (b: ToolBatch<unknown>) => !!b.summary && !b.summary.startsWith("Nothing sent");
  const lines: string[] = [];
  if (has("person")) lines.push(`${name(latest)} is waiting for your answer before anything is sent.`);
  else if (has("running")) lines.push(`${name(latest)} is ${step === "calls" ? "calling" : "sending"}${latest.summary ? `: ${said(latest.summary)} so far` : ""}.`);
  else if (has("next")) lines.push(`${name(latest)} is being prepared.`);
  else if (latest.summary.startsWith("Nothing sent")) lines.push(`${name(latest)} sent nothing: ${latest.summary.replace(/^Nothing sent:\s*/, "")}.`);
  else if (latest.summary)
    lines.push(
      rows.some((r) => r.card.retry && (r.state === "next" || r.state === "running"))
        ? `${name(latest)}'s first calls are done: ${said(latest.summary)}.`
        : `${name(latest)} is finished: ${said(latest.summary)}.`
    );
  else if (has("failed")) lines.push(`${name(latest)} stopped with a problem; open it below to see why.`);
  else lines.push(`${name(latest)} stopped; nothing was sent.`);
  // Who is rung again for not answering, and when: said once here, so the rows below need not add it up.
  const again = rows.filter((r) => r.card.retry && (r.state === "next" || r.state === "running"));
  const slots = new Map<string, number>();
  for (const r of again) slots.set(retryWhen(r.card.retry!), (slots.get(retryWhen(r.card.retry!)) ?? 0) + retryPeople(r.card));
  for (const [when, n] of slots)
    lines.push(`Calling again: ${people(n)} who did not answer${when ? `, ${when}` : ""} (up to 3 calls each).`);
  const earlier = older.find(sentSomething);
  if (earlier && !sentSomething(latest)) lines.push(`${name(earlier)}: ${said(earlier.summary)}.`);
  if (!(has("person") || has("running") || has("next"))) lines.push(`Next batch: Monday ${nextMonday(now)}.`);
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

/**
 * The email tool's follow-ups in one sentence: each person gets a sequence, so emails keep going out after everyone had
 * their first one. null when nothing more is scheduled (the page's own numbers then say it all).
 */
export function followUpsLine(stats: { sent: number; waiting: number; lastSentAt: string | null }[]): string | null {
  const sent = stats.reduce((n, s) => n + s.sent, 0);
  const waiting = stats.reduce((n, s) => n + s.waiting, 0);
  if (!waiting) return null;
  const last = stats.map((s) => s.lastSentAt).filter(Boolean).sort().at(-1);
  const when = last ? new Date(last).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" }) : null;
  return `Follow-up emails are going out: ${fmt.format(sent)} emails sent in all${when ? ` (latest ${when})` : ""}, ${fmt.format(waiting)} more scheduled.`;
}

/**
 * People in the email campaigns who have not had a first email (the email tool's recipients minus the CRM's people
 * emailed), so "18 of 19 people emailed" is explained once. emailed null = not counted this month: left out, never
 * read as nobody. null when everyone had one.
 */
export function notEmailedLine(campaigns: { recipients: number; emailed: number | null }[]): string | null {
  const counted = campaigns.filter((c) => c.emailed != null);
  const people = counted.reduce((n, c) => n + c.recipients, 0);
  const missing = counted.reduce((n, c) => n + Math.max(0, c.recipients - c.emailed!), 0);
  if (!missing) return null;
  return `${fmt.format(missing)} of the ${fmt.format(people)} people in these campaigns have not had a first email yet (still queued, held back by the email tool, or not confirmed as sent).`;
}
