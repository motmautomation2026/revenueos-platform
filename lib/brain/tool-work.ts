// The Tools pages' work list: one tool's tasks as weekly batches (newest first) -> campaigns -> versions A and B, and
// what this month's results say about its channel. Same words and states as the Dashboard (work.ts, overview.ts).
// Pure functions, no React.

import { describeDecision } from "./decision-words";
import { channelRows, plannedBy, type ChannelKey, type ChannelRow } from "./overview";
import type { Results } from "./results";
import { buildFunnel, type RunRows } from "./tools";
import type { CustomerTotals } from "./totals";
import type { ExecutionView, Step, TaskCard } from "./view";
import { lineOf, stateLabel, stateOf, type SentByTask, type WorkState } from "./work";

export type ToolRow<T> = { card: TaskCard; item: T | null; state: WorkState; label: string; line: string };
export type ToolBatch<T> = { key: string; label: string; campaigns: { key: string; name: string | null; rows: ToolRow<T>[] }[] };

/**
 * The tasks of one step (or several), newest batch first. Month-plan tasks whose work moved into the weekly batches are left out: they
 * never ran themselves. An old run without batches has its plan weeks instead ("Week 2"), or one group without a name.
 */
export function toolBatches<T>(
  view: Pick<ExecutionView, "columns">,
  steps: Step | Step[],
  items: Map<number, T> = new Map(),
  sent: SentByTask = null
): ToolBatch<T>[] {
  const cards = view.columns
    .flatMap((c) => c.cards)
    .filter((c) => c.step != null && [steps].flat().includes(c.step) && !c.replaced)
    .sort((a, b) => a.rowId - b.rowId);
  const batches = new Map<string, ToolBatch<T> & { sort: number }>();
  for (const card of cards) {
    const label = card.weekLabel ?? "";
    const batch = batches.get(label) ?? { key: label || "all", label, campaigns: [], sort: card.batch ?? card.week ?? 0 };
    batches.set(label, batch);
    const key = card.campaign?.id ?? "all";
    let campaign = batch.campaigns.find((c) => c.key === key);
    if (!campaign) batch.campaigns.push((campaign = { key, name: card.campaign?.name ?? null, rows: [] }));
    const step = card.step!;
    const state = stateOf(card, sent);
    campaign.rows.push({ card, item: items.get(card.rowId) ?? null, state, label: stateLabel(state, step), line: lineOf(step, [card], sent) });
  }
  return [...batches.values()].sort((a, b) => b.sort - a.sort).map(({ key, label, campaigns }) => ({ key, label, campaigns }));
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
