"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUp, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Stat, TaskCard } from "@/lib/brain/view";
import { explainFailure } from "@/lib/brain/decision-words";
import { stepLabel, toolLabel } from "@/lib/brain/tools";
import { STEPS, lineOf, stateLabel, stateOf, type SentByTask } from "@/lib/brain/work";
import type { RerunResult } from "@/lib/brain/rerun";
import { StateIcon } from "./work-state";

export type Rerun = (input: { projectId: string; taskId: string }) => Promise<RerunResult>;

const number = new Intl.NumberFormat("en-IN");
// A fixed time zone keeps server and browser rendering identical.
const dateTime = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

/** One step of the work, opened: how it stands, its real results, what it involves. Versions A and B are tabs. */
export function TaskDialog({
  tasks,
  sent,
  onClose,
  projectId,
  canRerun,
  rerun,
}: {
  tasks: TaskCard[] | null;
  sent: SentByTask;
  onClose: () => void;
  projectId: string;
  canRerun: boolean;
  rerun: Rerun;
}) {
  const [at, setAt] = useState(0);
  // Focus starts at the top; otherwise it lands on the first link, far down a long step, and scrolls there.
  const top = useRef<HTMLDivElement>(null);
  const task = tasks?.[Math.min(at, tasks.length - 1)];
  const close = () => {
    setAt(0);
    onClose();
  };
  return (
    <Dialog open={!!task} onOpenChange={(open) => !open && close()}>
      {task && tasks && (
        <DialogContent initialFocus={top} className="max-h-[88svh] grid-cols-[minmax(0,1fr)] gap-5 overflow-y-auto p-5 sm:max-w-2xl sm:p-6">
          <div ref={top} tabIndex={-1} className="outline-none">
            <TaskHeader task={task} sent={sent} />
          </div>
          {tasks.length > 1 && (
            <div role="group" aria-label="Message version" className="flex w-fit rounded-lg border p-0.5 text-sm">
              {tasks.map((t, i) => (
                <button
                  key={t.rowId}
                  type="button"
                  aria-pressed={t === task}
                  onClick={() => setAt(i)}
                  className={cn(
                    "rounded-md px-3 py-1 font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                    t === task ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {t.version ? `Version ${t.version}` : t.taskId}
                </button>
              ))}
            </div>
          )}
          <TaskBody key={task.rowId} task={task} onClose={close} />
          {canRerun && <RerunControl key={`rerun-${task.rowId}`} projectId={projectId} taskId={task.taskId} rerun={rerun} />}
        </DialogContent>
      )}
    </Dialog>
  );
}

function TaskHeader({ task, sent }: { task: TaskCard; sent: SentByTask }) {
  const state = stateOf(task, sent);
  const step = STEPS.find((s) => s.key === task.step);
  // The plan's own sentence is the title for a person's task; for a tool step the step is, with the campaign under it.
  const where = [task.campaign?.name, task.weekLabel].filter(Boolean).join(" · ");
  const line = task.step ? lineOf(task.step, [task], sent) : "";
  return (
    <DialogHeader className="pr-8">
      <DialogTitle className="text-lg leading-snug font-semibold">{step ? step.does : task.title}</DialogTitle>
      {where && <DialogDescription>{where}</DialogDescription>}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-sm">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <StateIcon state={state} />
          {stateLabel(state, task.step)}
        </span>
        {line && <span className="text-muted-foreground">· {line}</span>}
      </p>
    </DialogHeader>
  );
}

function TaskBody({ task, onClose }: { task: TaskCard; onClose: () => void }) {
  const failure = task.lastError ? explainFailure(task.lastError, task.step) : null;
  const waiting = task.status === "waiting_human";
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5 text-sm">
      {(waiting || (task.lastError && !task.replaced)) && (
        <div className={cn("grid justify-items-start gap-2 rounded-lg p-3 leading-relaxed", waiting ? "bg-amber-500/10" : "bg-muted")}>
          {task.lastError && <p className="break-words">{failure?.reason ?? task.lastError}</p>}
          {waiting && (
            <>
              {!task.lastError && <p>This step is waiting for your answer.</p>}
              <a href="#decisions" onClick={onClose} className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                <ArrowUp className="size-3.5" aria-hidden /> Go to the question
              </a>
            </>
          )}
        </div>
      )}
      {task.replaced && <p className="text-muted-foreground">This is the month&apos;s plan for this step. The work itself is done in the weekly batches.</p>}
      {task.status === "pending" && task.blockedBy.length > 0 && (
        <p className="text-muted-foreground">Starts when the step before it is finished ({task.blockedBy.join(", ")}).</p>
      )}

      {(task.results.length > 0 || task.tracking) && (
        <Section title={task.tracking ? "Results so far" : "Results"}>
          {task.results.length ? (
            <Stats stats={task.results} />
          ) : (
            <p className="text-muted-foreground">Launched. Replies and interest are added as they come in.</p>
          )}
        </Section>
      )}

      {(task.stats.length > 0 || task.note) && (
        <Section title="What was done">
          {task.stats.length > 0 && <Stats stats={task.stats} />}
          {task.note && <p className="mt-2 text-muted-foreground">{task.note}</p>}
        </Section>
      )}

      <Section title="What this step involves">
        {task.step && <p>{task.title}</p>}
        {task.targetText && <p className="text-muted-foreground">Target: {task.targetText}</p>}
        {task.instructions.length > 0 && (
          <ol className="mt-2 grid list-decimal gap-1.5 pl-5">
            {task.instructions.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ol>
        )}
        {task.doneWhen && (
          <p className="mt-2">
            <span className="font-medium">Done when:</span> {task.doneWhen}
          </p>
        )}
        {task.escalateIf && (
          <p className="mt-2">
            <span className="font-medium">Ask for help if:</span> {task.escalateIf}
          </p>
        )}
        {task.revenueLink && (
          <p className="mt-2">
            <span className="font-medium">Why it matters:</span> {task.revenueLink}
          </p>
        )}
        {task.geography && task.geography !== "All" && (
          <p className="mt-2">
            <span className="font-medium">Where:</span> {task.geography}
          </p>
        )}
      </Section>

      <details>
        <summary className="w-fit text-xs text-muted-foreground">Technical details</summary>
        <div className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2">
          <p className="text-xs text-muted-foreground">
            Task {task.taskId} · {task.agent}
            {task.tier && ` · ${task.tier}`}
          </p>
          {task.lastError && <p className="text-xs break-words text-muted-foreground">{task.lastError}</p>}
          {task.calls.length > 0 && (
            <ul className="divide-y rounded-lg border">
              {task.calls.map((call) => (
                <li key={call.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2">
                  <span className="font-medium">{stepLabel(call.tool, call.step)}</span>
                  <span className="text-xs text-muted-foreground">
                    {toolLabel(call.tool)}
                    {call.paid ? " · paid" : ""}
                  </span>
                  <span
                    className={cn(
                      "text-xs",
                      call.status === "done" ? "text-muted-foreground" : call.status === "running" ? "text-amber-700" : "font-medium text-destructive"
                    )}
                  >
                    {call.status === "running" ? "in progress" : call.status}
                  </span>
                  <span className="ml-auto text-xs text-muted-foreground">{dateTime.format(new Date(call.startedAt))}</span>
                  {call.error && <p className="w-full text-xs break-words text-destructive">{call.error}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>
    </div>
  );
}

function Stats({ stats }: { stats: Stat[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
      {stats.map((stat) => (
        <div key={stat.label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{stat.label}</dt>
          <dd className="font-semibold break-words tabular-nums">{stat.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function RerunControl({ projectId, taskId, rerun }: { projectId: string; taskId: string; rerun: Rerun }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [loading, setLoading] = useState(false);

  const run = async () => {
    setLoading(true);
    try {
      const result = await rerun({ projectId, taskId });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(
        `Re-run queued: ${number.format(result.reset.length)} step${result.reset.length === 1 ? "" : "s"} start again (${result.reset.join(", ")}). ` +
          (result.paid.length ? `Paid data steps: ${result.paid.join(", ")}. ` : "") +
          "Email and calls will pause for your approval."
      );
      setConfirming(false);
      router.refresh();
    } catch {
      toast.error("Could not start the re-run. Try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid gap-2 border-t pt-4 text-sm">
      <p className="text-muted-foreground">
        Do this step again, with every step that depends on it. Emails and calls wait for your approval, so nothing is
        sent twice by itself; finding data may cost credits.
      </p>
      {!confirming ? (
        <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => setConfirming(true)}>
          <RotateCcw aria-hidden /> Re-run from here
        </Button>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={run} disabled={loading}>
            {loading && <Loader2 className="animate-spin" aria-hidden />} Confirm re-run
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)} disabled={loading}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
      <h3 className="font-semibold">{title}</h3>
      <div className="leading-relaxed">{children}</div>
    </section>
  );
}
