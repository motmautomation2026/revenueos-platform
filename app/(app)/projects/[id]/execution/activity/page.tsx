import type { Metadata } from "next";
import Link from "next/link";
import {
  BrainCircuit,
  CircleHelp,
  Database,
  Loader,
  Mail,
  MessageCircle,
  Phone,
  PlugZap,
  Search,
  UserCheck,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { EmptyTool, ExecutionEmpty, ExecutionHeader, number } from "@/components/brain/parts";
import { Fold, FoldList, NeedsAnswer, Notice } from "@/components/brain/tool-page";
import { ToolHealthPanel } from "@/components/brain/tool-health-panel";
import { buttonVariants } from "@/components/ui/button";
import { explainFailure, stoppedTitle } from "@/lib/brain/decision-words";
import { openQuestions } from "@/lib/brain/tool-work";
import {
  buildActivity,
  filterActivity,
  stepLabel,
  type ActivityEvent,
  type ActivityFilter,
  type ActivitySource,
} from "@/lib/brain/tools";
import type { TaskCard } from "@/lib/brain/view";
import { STEPS } from "@/lib/brain/work";
import { loadWorkerStatus } from "@/lib/brain/worker-status";
import { cn } from "@/lib/utils";
import { loadExecutionPage, type ExecutionPageProps } from "../load";
import { checkToolHealth } from "../diagnostics/actions";

export const metadata: Metadata = { title: "Activity log" };

const PAGE_SIZE = 40;

const dayLabel = new Intl.DateTimeFormat("en-IN", { dateStyle: "full", timeZone: "Asia/Kolkata" });
const dayKey = new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeZone: "Asia/Kolkata" });
const clock = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const when = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

const SOURCE_ICON: Record<ActivitySource, LucideIcon> = {
  QuickICP: Search,
  Quickhowl: Phone,
  "Email tool": Mail,
  "WhatsApp tool": MessageCircle,
  "Saved data": Database,
  Person: UserCheck,
  Brain: BrainCircuit,
  Automatic: Zap,
};

const FILTERS: { key: ActivityFilter; label: string }[] = [
  { key: "all", label: "Everything" },
  { key: "tools", label: "Work done" },
  { key: "decisions", label: "Questions and answers" },
  { key: "problems", label: "Problems" },
];

const TOOLS: { key: string; label: string; icon: LucideIcon; match: (tool: string) => boolean }[] = [
  { key: "data", label: "Data research", icon: Search, match: (t) => t.startsWith("quickicp") },
  { key: "email", label: "Email", icon: Mail, match: (t) => t === "email_tool" },
  { key: "whatsapp", label: "WhatsApp", icon: MessageCircle, match: (t) => t === "whatsapp" },
  { key: "calls", label: "AI calls", icon: Phone, match: (t) => t === "quickhowl" },
];

/** "Find people · Auto Components in Pune · Version A · Batch 2 — week of 21 Dec" */
const placeOfCard = (card: TaskCard) =>
  [card.campaign?.name, card.version && `Version ${card.version}`, card.batch != null ? card.weekLabel : null].filter(Boolean).join(" · ");
const nameOfCard = (card: TaskCard) => STEPS.find((s) => s.key === card.step)?.does ?? card.title;

export default async function ActivityPage(props: ExecutionPageProps) {
  const [{ data, base, query }, worker] = await Promise.all([loadExecutionPage(props), loadWorkerStatus()]);
  if (data.state !== "ok") return <ExecutionEmpty data={data} />;
  const { view, runs, rows } = data;

  const cards = view.columns.flatMap((c) => c.cards);
  const cardOf = new Map(cards.map((c) => [c.taskId, c]));
  // What the Brain is working on this moment: the run's task state, so it shows before a task's first step is recorded.
  const working = cards.filter((c) => c.column === "running");
  const failed = cards.filter((c) => c.status === "failed");

  // The latest step of each tool, and whether it went wrong.
  const tools = TOOLS.map((tool) => {
    const calls = rows.toolCalls.filter((c) => tool.match(c.tool));
    const last = calls.length ? calls.reduce((a, b) => (b.id > a.id ? b : a)) : null;
    return { ...tool, last, problem: !!last && (!!last.error || ["failed", "error", "unknown"].includes(last.status)) };
  });
  const troubled = tools.filter((t) => t.problem);

  const dashboard = `${base}${query.run ? `?run=${encodeURIComponent(query.run)}` : ""}#decisions`;
  const over = view.status === "done" || view.status === "stopped";

  const all = buildActivity(rows);
  const filter = FILTERS.some((f) => f.key === query.show) ? (query.show as ActivityFilter) : "all";
  const matching = filterActivity(all, filter);
  const pageCount = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const page = Math.min(pageCount, Math.max(1, Math.floor(Number(query.page) || 1)));
  const events = matching.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const days: { key: string; label: string; events: ActivityEvent[] }[] = [];
  for (const event of events) {
    const at = new Date(event.at);
    const key = dayKey.format(at);
    const day = days.at(-1)?.key === key ? days.at(-1)! : days[days.push({ key, label: dayLabel.format(at), events: [] }) - 1];
    day.events.push(event);
  }

  const href = (show: ActivityFilter, to = 1) => {
    const params = new URLSearchParams();
    if (query.run) params.set("run", query.run);
    if (show !== "all") params.set("show", show);
    if (to > 1) params.set("page", String(to));
    const text = params.toString();
    return `${base}/activity${text ? `?${text}` : ""}#history`;
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
      <ExecutionHeader title="Activity log" view={view} runs={runs} basePath={`${base}/activity`} />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 empty:hidden">
        {!over && worker.state === "offline" && (
          <Notice tone="problem" title="Nothing moves: the Brain is not running">
            {worker.lastSeen ? `It was last seen ${when.format(new Date(worker.lastSeen))}. ` : ""}
            Whoever runs the server can start it again (docker compose up -d worker).
          </Notice>
        )}
        {worker.state === "several" && (
          <Notice title={`The Brain is running ${number.format(worker.workers.length)} times at once`}>
            A step could then be done twice. Ask whoever runs the Brain to stop the extra ones.
          </Notice>
        )}
        <NeedsAnswer questions={openQuestions(view)} href={dashboard} />
        {failed.map((card) => {
          const known = card.lastError ? explainFailure(card.lastError, card.step) : null;
          return (
            <Notice key={card.rowId} tone="problem" title={stoppedTitle(card.step, known?.short)}>
              {known?.reason ?? card.lastError}
              <span className="block text-muted-foreground">{placeOfCard(card)}</span>
            </Notice>
          );
        })}
      </div>

      <section aria-labelledby="now" className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <h3 id="now" className="text-base font-semibold">
          Right now
        </h3>
        <ul className="divide-y rounded-xl border text-sm">
          {working.length === 0 && (
            <li className="px-4 py-3 text-muted-foreground">
              {over
                ? "This plan is over, so nothing is being worked on."
                : view.openDecisions.length
                  ? "Nothing is being worked on. Some steps wait for your answer."
                  : "Nothing is being worked on this minute. The next step starts by itself."}
            </li>
          )}
          {working.map((card) => {
            const step = card.calls.at(-1);
            return (
              <li key={card.rowId} className="flex items-start gap-3 px-4 py-3">
                <Loader className="mt-0.5 size-4 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden />
                <div className="min-w-0">
                  <p className="font-medium">{nameOfCard(card)}</p>
                  <p className="text-muted-foreground">{placeOfCard(card)}</p>
                  {step && <p className="text-muted-foreground">Last step: {stepLabel(step.tool, step.step).toLowerCase()}</p>}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section id="history" aria-labelledby="history-title" className="grid scroll-mt-20 grid-cols-[minmax(0,1fr)] gap-3">
        <h3 id="history-title" className="text-base font-semibold">
          What has happened
        </h3>

        {all.length === 0 ? (
          <EmptyTool>Nothing has happened in this month&apos;s plan yet.</EmptyTool>
        ) : (
          <>
            <nav aria-label="Show" className="flex flex-wrap gap-1.5">
              {FILTERS.map((option) => {
                const active = option.key === filter;
                return (
                  <Link
                    key={option.key}
                    href={href(option.key)}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "rounded-full border px-3 py-1 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                      active
                        ? "border-primary bg-primary/10 font-medium text-primary"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground"
                    )}
                  >
                    {option.label} <span className="tabular-nums">{number.format(filterActivity(all, option.key).length)}</span>
                  </Link>
                );
              })}
            </nav>

            {events.length === 0 && <EmptyTool>{filter === "problems" ? "No problems." : "Nothing here yet."}</EmptyTool>}

            {days.map((day) => (
              <section key={day.key} aria-label={day.label} className="grid grid-cols-[minmax(0,1fr)] gap-2">
                <h4 className="text-sm font-medium text-muted-foreground">{day.label}</h4>
                <ol className="divide-y rounded-xl border">
                  {day.events.map((event) => (
                    <EventRow key={event.key} event={event} card={event.taskId ? (cardOf.get(event.taskId) ?? null) : null} />
                  ))}
                </ol>
              </section>
            ))}

            {pageCount > 1 && (
              <nav aria-label="Pages of the history" className="flex items-center justify-between gap-3 text-sm">
                {page > 1 ? (
                  <Link href={href(filter, page - 1)} className={buttonVariants({ variant: "outline" })}>
                    Newer
                  </Link>
                ) : (
                  <span />
                )}
                <span className="text-muted-foreground tabular-nums">
                  Page {page} of {pageCount}
                </span>
                {page < pageCount ? (
                  <Link href={href(filter, page + 1)} className={buttonVariants({ variant: "outline" })}>
                    Older
                  </Link>
                ) : (
                  <span />
                )}
              </nav>
            )}
          </>
        )}
      </section>

      <FoldList title="Are the tools working?">
        <Fold
          icon={BrainCircuit}
          title="The Brain"
          hint={
            worker.state === "online"
              ? "Running"
              : worker.state === "several"
                ? "Running more than once"
                : worker.state === "offline"
                  ? "Not running"
                  : "Could not be checked"
          }
        >
          <p className="text-sm text-muted-foreground">
            The Brain plans the month and works the tools one after the other.
            {"lastSeen" in worker && worker.lastSeen ? ` Last seen ${when.format(new Date(worker.lastSeen))}.` : ""}
          </p>
        </Fold>
        <Fold
          icon={PlugZap}
          title="The tools"
          hint={troubled.length ? `Last step went wrong: ${troubled.map((t) => t.label).join(", ")}` : "No problems in their last step"}
        >
          <ul className="grid gap-3 text-sm">
            {tools.map((tool) => (
              <li key={tool.key} className="flex items-start gap-3">
                <tool.icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0">
                  <p className="font-medium">{tool.label}</p>
                  <p className="text-muted-foreground">
                    {tool.last
                      ? `${stepLabel(tool.last.tool, tool.last.step)}, ${when.format(new Date(tool.last.finished_at ?? tool.last.started_at))}`
                      : "Has not run yet"}
                  </p>
                  {tool.problem && <p className="break-words text-destructive">{tool.last?.error ?? "It is not known whether this went through."}</p>}
                </div>
              </li>
            ))}
          </ul>
          <ToolHealthPanel check={checkToolHealth} />
        </Fold>
      </FoldList>
    </div>
  );
}

const ANSWERED_BY: Partial<Record<ActivitySource, string>> = { Person: "by a person", Brain: "by the Brain", Automatic: "automatically" };

function EventRow({ event, card }: { event: ActivityEvent; card: TaskCard | null }) {
  const Icon = event.kind === "question" ? CircleHelp : SOURCE_ICON[event.source];
  const place = card ? placeOfCard(card) : "";
  // A stop reported by a tool is explained; anything else is shown as it was recorded.
  const detail = event.tone === "problem" ? (explainFailure(event.detail, card?.step ?? null)?.reason ?? event.detail) : event.detail;
  return (
    <li className="flex gap-3 px-4 py-2.5 text-sm">
      <Icon
        className={cn(
          "mt-0.5 size-4 shrink-0",
          event.tone === "problem" ? "text-destructive" : event.tone === "attention" ? "text-amber-700" : "text-muted-foreground"
        )}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <p>
          <span className="font-medium">{event.title}</span>
          {event.answer && (
            <span>
              : {event.answer.toLowerCase()} <span className="text-muted-foreground">{ANSWERED_BY[event.source]}</span>
            </span>
          )}
          {event.times > 1 && <span className="text-muted-foreground"> ({number.format(event.times)} times)</span>}
        </p>
        {place && <p className="text-xs text-muted-foreground">{place}</p>}
        {detail && (
          <p className={cn("mt-0.5 line-clamp-3 max-w-[75ch] text-xs break-words", event.tone === "problem" ? "text-destructive" : "text-muted-foreground")}>
            {detail}
          </p>
        )}
      </div>
      <time dateTime={event.at} className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {clock.format(new Date(event.at))}
      </time>
    </li>
  );
}
