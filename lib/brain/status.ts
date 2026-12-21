import "server-only";
import { describeDecision } from "./decision-words";
import { loadCustomerTotals, loadExecution } from "./read";
import { loadPaidStep } from "./paid-steps";
import { loadRequest } from "./request-store";
import { lastActivityOf } from "./tools";
import { describeMonth, type RunStatus } from "./view";

export type ExecutionStatus = { label: string; tone: string };

/**
 * Where a project stands once its plan is ready, from the Brain's latest month plan.
 * Returns null when the Brain has not started for this project, so the caller falls back to
 * the planning status ("Plan ready").
 */
export async function executionStatus(projectId: string): Promise<ExecutionStatus | null> {
  const data = await loadExecution(projectId);

  // A month being started from the app comes first: it is what needs attention now.
  const { view: request } = await loadRequest(projectId);
  if (request.stage === "needs_approval") return { label: "Month plan needs approval", tone: "bg-amber-500/20 text-amber-900" };
  if (request.active) return { label: "Brain is planning the month", tone: "bg-primary/10 text-primary" };
  if (data.state !== "ok") {
    return request.stage === "failed" ? { label: "Start failed", tone: "bg-destructive/10 text-destructive" } : null;
  }

  const paid = await loadPaidStep(projectId);
  if (paid?.status === "waiting" || paid?.status === "failed") {
    return { label: "A step is waiting for you to start", tone: "bg-amber-500/20 text-amber-900" };
  }

  const waiting = data.view.openDecisions.length;
  if (waiting > 0) {
    return {
      label: waiting === 1 ? "1 question needs your answer" : `${waiting} questions need your answer`,
      tone: "bg-amber-500/20 text-amber-900",
    };
  }
  switch (data.view.status) {
    case "done":
      return { label: "Execution finished", tone: "bg-emerald-500/15 text-emerald-800" };
    case "running":
      return { label: "Execution running", tone: "bg-primary/10 text-primary" };
    case "waiting_human":
      return { label: "Waiting for a person", tone: "bg-amber-500/20 text-amber-900" };
    case "stopped":
      return { label: "Execution stopped", tone: "bg-muted text-muted-foreground" };
    default:
      return { label: "Execution being set up", tone: "bg-primary/10 text-primary" };
  }
}

export type ExecutionSummary = {
  status: RunStatus;
  /** The month plan in plain words, e.g. "October 2026". */
  month: string;
  /** Every task planned so far is done (a weekly month then waits for its next Monday). */
  allDone: boolean;
  /** Everything so far, the numbers the client's Dashboard and side menu show. Null: could not be read. */
  totals: { companies: number; people: number; contacted: number; interested: number } | null;
  /** When the Brain last did anything for this client (ISO), or null. */
  lastActivity: string | null;
};

/** One thing a person has to do on a project in execution, for the overview's "Needs you" list. */
export type AttentionItem = {
  key: string;
  /** What to do or decide, in plain words, e.g. "Start calling 6 people?". */
  title: string;
  /** When it started waiting (ISO), for "waiting 2 h". */
  since: string | null;
  /** Page inside the project, e.g. "execution". */
  path: string;
};

/**
 * Everything waiting for a person on one project once its plan is ready: a month plan to approve,
 * a step that buys data to start, and the Brain's open questions. Empty when nothing is waiting.
 */
export async function attentionItems(projectId: string): Promise<AttentionItem[]> {
  const [{ view: request }, data, paid] = await Promise.all([
    loadRequest(projectId),
    loadExecution(projectId),
    loadPaidStep(projectId),
  ]);
  const items: AttentionItem[] = [];
  if (request.stage === "needs_approval") {
    items.push({ key: "month-plan", title: "Approve the month plan", since: null, path: "execution" });
  }
  if (request.stage === "failed" && data.state !== "ok") {
    items.push({ key: "start-failed", title: "Start the month again: the last try failed", since: null, path: "execution" });
  }
  if (paid?.status === "waiting" || paid?.status === "failed") {
    const step = data.state === "ok" ? data.view.columns.flatMap((c) => c.cards).find((c) => c.taskId === paid.taskId)?.step : null;
    const what = step === "companies" ? "the company search" : step === "people" ? "the people search" : "the next step";
    items.push({
      key: `paid-${paid.taskId}`,
      title: `Start ${what}${paid.status === "failed" ? " again" : ""} (it buys data)`,
      since: null,
      path: "execution",
    });
  }
  if (data.state === "ok") {
    for (const decision of data.view.openDecisions) {
      items.push({
        key: `decision-${decision.id}`,
        title: describeDecision(decision).title,
        since: decision.askedAt,
        path: "execution",
      });
    }
  }
  return items;
}

/** A month was started from the app and the Brain is still planning it (nothing for a person to do). */
export async function monthBeingPlanned(projectId: string): Promise<boolean> {
  const { view } = await loadRequest(projectId);
  return view.active && view.stage !== "needs_approval";
}

/** What the Projects page shows about execution. Null when the Brain has not started for this project. */
export async function executionSummary(projectId: string): Promise<ExecutionSummary | null> {
  const data = await loadExecution(projectId);
  if (data.state !== "ok") return null;
  const totals = await loadCustomerTotals(data.customer);
  return {
    status: data.view.status,
    month: describeMonth(data.view.month).month,
    allDone: data.view.counts.done >= data.view.counts.total,
    totals: totals && { ...totals.leads, contacted: totals.reached, interested: totals.interested },
    lastActivity: lastActivityOf(data.rows),
  };
}
