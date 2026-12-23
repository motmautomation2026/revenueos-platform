"use client";

import { useState } from "react";
import { CalendarDays, Columns3, Rows3, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ExecutionView, TaskCard } from "@/lib/brain/view";
import {
  STEPS,
  boardCards,
  plainCard,
  type BoardCard,
  type SentByTask,
  type WorkBatch,
  type WorkCell,
  type WorkState,
} from "@/lib/brain/work";
import { StateIcon } from "./work-state";
import { TaskDialog, type Rerun } from "./task-dialog";

/** How many cards a Kanban column shows before "Show all N". */
const COLLAPSED = 6;

const LANES: { key: string; title: string; states: WorkState[]; tone: string }[] = [
  { key: "next", title: "Up next", states: ["next"], tone: "bg-muted/60" },
  { key: "running", title: "In progress", states: ["running"], tone: "bg-primary/5" },
  { key: "person", title: "Needs you", states: ["person"], tone: "bg-amber-500/10" },
  { key: "done", title: "Done", states: ["done"], tone: "bg-muted/60" },
  { key: "stopped", title: "Stopped", states: ["stopped", "failed", "empty"], tone: "bg-muted/60" },
];

type Mode = "campaigns" | "board" | "weeks";

/**
 * The work, one weekly batch at a time: a row per campaign and a column per step, or the same steps as a Kanban board.
 * Old runs without weekly batches have no campaigns: a board, or the tasks week by week. Everything fits the page's
 * width; nothing here scrolls sideways.
 */
export function ExecutionBoard({
  batches,
  columns,
  weeks,
  sent,
  counts,
  currentKey,
  projectId,
  canRerun,
  rerun,
}: {
  batches: WorkBatch[];
  columns: ExecutionView["columns"];
  weeks: ExecutionView["weeks"];
  /** What every task really sent, from the CRM. */
  sent: SentByTask;
  counts: ExecutionView["counts"];
  /** The batch to open first. */
  currentKey: string | null;
  projectId: string;
  canRerun: boolean;
  rerun: Rerun;
}) {
  const byCampaign = batches.length > 0;
  const [mode, setMode] = useState<Mode>(byCampaign ? "campaigns" : "board");
  const [key, setKey] = useState(currentKey);
  const [open, setOpen] = useState<TaskCard[] | null>(null);
  const batch = batches.find((b) => b.key === key) ?? batches.at(-1);

  const views: { key: Mode; label: string; icon: LucideIcon }[] = byCampaign
    ? [
        { key: "campaigns", label: "By campaign", icon: Rows3 },
        { key: "board", label: "Kanban board", icon: Columns3 },
      ]
    : [
        { key: "board", label: "By status", icon: Columns3 },
        { key: "weeks", label: "By week", icon: CalendarDays },
      ];

  const cards = batch ? boardCards(batch, sent) : columns.flatMap((c) => c.cards).map(plainCard);

  return (
    // @container: the layout follows the room this section really has, which changes when the side menu opens.
    <section aria-labelledby="work" className="@container grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 id="work" className="text-base font-semibold">
          {byCampaign ? "Weekly work" : "The work"}
          <span className="ml-2 text-sm font-normal text-muted-foreground tabular-nums">
            {counts.done} of {counts.total} tasks done
          </span>
        </h3>
        <Choice label="Show the work" options={views} value={mode} onChange={setMode} />
      </div>

      {byCampaign && batches.length > 1 && (
        <div role="group" aria-label="Which week" className="flex flex-wrap gap-1.5">
          {batches.map((b) => (
            <button
              key={b.key}
              type="button"
              aria-pressed={b === batch}
              onClick={() => setKey(b.key)}
              className={cn(
                "rounded-full border px-3 py-1 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                b === batch ? "border-primary bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              {b.label}
            </button>
          ))}
        </div>
      )}

      {batch?.plan && (
        <p className="text-sm text-muted-foreground">
          What the whole month should reach. The work itself is done in the weekly batches.
        </p>
      )}

      {mode === "campaigns" && batch && (
        <>
          <Campaigns batch={batch} onOpen={setOpen} />
          {batch.others.length > 0 && (
            <div className="grid gap-2">
              <h4 className="text-sm font-semibold">Other tasks</h4>
              <ul className="grid gap-2 @3xl:grid-cols-2">
                {batch.others.map((task) => (
                  <li key={task.rowId} className="min-w-0">
                    <Card card={plainCard(task)} showState onOpen={() => setOpen([task])} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      {/* The month plan has no states of its own, so as a board it would only be one long column. */}
      {mode === "board" && (batch?.plan ? <Campaigns batch={batch} onOpen={setOpen} /> : <Board cards={cards} onOpen={setOpen} />)}

      {mode === "weeks" && (
        <div className="grid gap-4">
          {weeks.map((week) => (
            <div key={week.label} className="grid grid-cols-[minmax(0,1fr)] gap-2">
              <h4 className="text-sm font-semibold">{week.label}</h4>
              <ul className="grid gap-2 @xl:grid-cols-2 @4xl:grid-cols-3">
                {week.cards.map((task) => (
                  <li key={task.rowId} className="min-w-0">
                    <Card card={plainCard(task)} showState onOpen={() => setOpen([task])} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      <TaskDialog tasks={open} sent={sent} onClose={() => setOpen(null)} projectId={projectId} canRerun={canRerun} rerun={rerun} />
    </section>
  );
}

function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { key: T; label: string; icon: LucideIcon }[];
  value: T;
  onChange: (key: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex rounded-lg border p-0.5 text-sm">
      {options.map((option) => (
        <button
          key={option.key}
          type="button"
          aria-pressed={value === option.key}
          onClick={() => onChange(option.key)}
          className={cn(
            "flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            value === option.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
          )}
        >
          <option.icon className="size-3.5" aria-hidden />
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** One row per campaign, one column per step. Without the room for columns, each campaign lists its steps instead. */
function Campaigns({ batch, onOpen }: { batch: WorkBatch; onOpen: (tasks: TaskCard[]) => void }) {
  const steps = STEPS.filter((s) => batch.steps.includes(s.key));
  if (!batch.rows.length) return batch.others.length ? null : <p className="text-sm text-muted-foreground">Nothing is planned here yet.</p>;
  const columns = { "--cols": `minmax(10rem,1.5fr) repeat(${steps.length}, minmax(0,1fr))` } as React.CSSProperties;
  return (
    <div className="divide-y overflow-hidden rounded-xl border" style={columns}>
      <div className="hidden bg-muted/50 text-xs font-medium text-muted-foreground @3xl:grid @3xl:grid-cols-(--cols)" aria-hidden>
        <span className="px-4 py-2">Campaign</span>
        {steps.map((s) => (
          <span key={s.key} className="px-3 py-2">
            {s.title}
          </span>
        ))}
      </div>
      {batch.rows.map((row) => (
        <div key={row.key} className="grid @3xl:grid-cols-(--cols)">
          <h4 className="px-4 pt-4 pb-1 text-sm leading-snug font-medium @3xl:py-4">
            {row.campaign?.name ?? "All campaigns"}
            {row.campaign && row.campaign.name !== row.campaign.id && (
              <span className="ml-1.5 text-xs font-normal text-muted-foreground">{row.campaign.id}</span>
            )}
          </h4>
          {row.cells.map((cell, i) => (
            <Cell key={steps[i].key} title={steps[i].title} campaign={row.campaign?.name ?? "all campaigns"} cell={cell} plan={batch.plan} onOpen={onOpen} />
          ))}
        </div>
      ))}
    </div>
  );
}

function Cell({
  title,
  campaign,
  cell,
  plan,
  onOpen,
}: {
  title: string;
  campaign: string;
  cell: WorkCell | null;
  plan: boolean;
  onOpen: (tasks: TaskCard[]) => void;
}) {
  // On a narrow screen every cell is a line of its own and names its step; in columns the header does.
  const step = <span className="text-sm text-muted-foreground @3xl:hidden">{title}</span>;
  if (!cell) {
    return (
      <div className="flex items-center justify-between gap-3 px-4 py-2.5 @3xl:px-3 @3xl:py-4">
        {step}
        <span className="text-sm text-muted-foreground">Not planned</span>
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onOpen(cell.tasks)}
      aria-label={`${title} for ${campaign}: ${plan ? "" : `${cell.label}. `}${cell.line}`}
      className={cn(
        "flex min-w-0 items-center justify-between gap-3 px-4 py-2.5 text-left outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset @3xl:items-start @3xl:justify-start @3xl:px-3 @3xl:py-4",
        cell.state === "person" && "bg-amber-500/10 hover:bg-amber-500/15"
      )}
    >
      {step}
      {plan ? (
        <span className="text-sm tabular-nums">{cell.line.replace(/ planned$/, "")}</span>
      ) : (
        <span className="grid min-w-0 justify-items-end gap-0.5 @3xl:justify-items-start">
          <span className="flex items-center gap-1.5 text-sm font-medium">
            <StateIcon state={cell.state} />
            {cell.label}
          </span>
          {cell.line && <span className="text-xs text-muted-foreground tabular-nums">{cell.line}</span>}
        </span>
      )}
    </button>
  );
}

function Board({ cards, onOpen }: { cards: BoardCard[]; onOpen: (tasks: TaskCard[]) => void }) {
  const [expanded, setExpanded] = useState<string[]>([]);
  const lanes = LANES.map((lane) => ({ ...lane, cards: cards.filter((c) => lane.states.includes(c.state)) }))
    // An empty "Stopped" column is noise; the others always show, so the flow stays readable.
    .filter((lane) => lane.key !== "stopped" || lane.cards.length > 0);
  return (
    // Columns share the width and wrap onto the next line when there is no room; they never run off the page.
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10.5rem),1fr))] items-start gap-3">
      {lanes.map((lane) => {
        const all = expanded.includes(lane.key);
        const shown = all ? lane.cards : lane.cards.slice(0, COLLAPSED);
        return (
          <section key={lane.key} aria-label={lane.title} className={cn("grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 rounded-xl p-2", lane.tone)}>
            <h4 className="flex items-center justify-between gap-2 px-1.5 pt-1 text-sm font-semibold">
              {lane.title}
              <span className="font-normal text-muted-foreground tabular-nums">{lane.cards.length}</span>
            </h4>
            {shown.map((card) => (
              <Card key={card.key} card={card} showState={card.state === "failed" || card.state === "empty"} onOpen={() => onOpen(card.tasks)} />
            ))}
            {!lane.cards.length && <p className="px-1.5 pb-2 text-xs text-muted-foreground">Nothing here</p>}
            {lane.cards.length > COLLAPSED && (
              <button
                type="button"
                onClick={() => setExpanded((keys) => (all ? keys.filter((k) => k !== lane.key) : [...keys, lane.key]))}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {all ? "Show fewer" : `Show all ${lane.cards.length}`}
              </button>
            )}
          </section>
        );
      })}
    </div>
  );
}

function Card({ card, showState, onOpen }: { card: BoardCard; showState: boolean; onOpen: () => void }) {
  const task = card.tasks[0];
  return (
    <button
      type="button"
      onClick={onOpen}
      className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)] gap-1 rounded-lg border bg-background p-3 text-left outline-none hover:border-foreground/25 focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span className="line-clamp-3 text-sm leading-snug font-medium break-words">{card.title}</span>
      {card.campaign && <span className="line-clamp-2 text-xs leading-snug text-muted-foreground">{card.campaign}</span>}
      {(card.line || card.versions) && (
        <span className="text-xs text-muted-foreground tabular-nums">
          {[card.versions && `Version ${card.versions}`, card.line].filter(Boolean).join(" · ")}
        </span>
      )}
      {showState && (
        <span className="mt-0.5 flex items-center gap-1.5 text-xs font-medium">
          <StateIcon state={card.state} className="size-3.5" />
          {card.state === "failed" ? "Failed" : card.state === "empty" ? "Nothing to send" : task.status === "pending" ? "Up next" : LANES.find((l) => l.states.includes(card.state))!.title}
        </span>
      )}
    </button>
  );
}
