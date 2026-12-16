import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadSetupGaps } from "./setup";
import { loadChannels } from "./channels-store";
import { brainCustomerFor } from "./read";
import { isLandingOnlyChannels } from "@/lib/checklist-channels";
import {
  ACTIVE_STATUSES,
  APPROVER_MAX,
  buildRequestView,
  compulsoryProblems,
  monthNumbersProblem,
  noSenderProblem,
  planAnswerProblem,
  readCampaignPlan,
  readMonthPlan,
  retryNote,
  type BrainRequestRow,
  type PlanAnswer,
  type RequestView,
} from "./requests";

// The app's side of public.revenueos_brain_requests. The table has row level security with no
// policies, so it is reached only with the service-role client, and only after the caller has
// checked that the signed-in user owns the project (requireProject).
//
// Nothing here runs the Brain. A request is a row; the Brain's worker picks it up.

const TABLE = "revenueos_brain_requests";
const COLUMNS =
  "id, project_id, customer_key, status, month, test_mode, requested_by_name, plan, revenue_analysis, plan_errors, brain_message, answer, approved_by, approved_at, failed_step, error, created_at, updated_at";
const ACTIVE_RUNS = ["planning", "running", "waiting_human"];

export type RequestResult = { ok: true; message: string } | { ok: false; error: string };
export type RequestState = { available: boolean; view: RequestView };

/** The project's latest request. `available` is false until the database update that adds the table is applied. */
/** `admin` (the project's owner) also gets the plan's problems; see buildRequestView. */
export const loadRequest = cache(async (projectId: string, admin = false): Promise<RequestState> => {
  try {
    const { data, error } = await createAdminClient()
      .from(TABLE)
      .select(COLUMNS)
      .eq("project_id", projectId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<BrainRequestRow>();
    if (error) return { available: false, view: buildRequestView(null) };
    return { available: true, view: buildRequestView(data ?? null, Date.now(), admin) };
  } catch {
    return { available: false, view: buildRequestView(null) };
  }
});

/**
 * "Your plan needs…" on the Credentials tab: the latest campaign month plan's derive_needs lines (only what is still
 * missing; advice, never a block) and whether they are being recalculated after a credential change. Null: no plan.
 */
export async function loadPlanNeeds(projectId: string): Promise<{ lines: string[]; stale: boolean } | null> {
  try {
    const { data } = await createAdminClient()
      .from(TABLE)
      .select("plan")
      .eq("project_id", projectId)
      .not("plan", "is", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<{ plan: unknown }>();
    const plan = data?.plan && typeof data.plan === "object" ? readCampaignPlan(data.plan as Record<string, unknown>) : null;
    return plan ? { lines: plan.needs, stale: plan.stale } : null;
  } catch {
    return null;
  }
}

/** "Start execution": asks the Brain to plan a month for this project. */
export async function createRequest(input: {
  projectId: string;
  userId: string;
  userName: string;
}): Promise<RequestResult> {
  const customer = await brainCustomerFor(input.projectId);
  if (!customer) return { ok: false, error: "This project has no Brain key yet." };

  // Landing-page-only (inbound) projects have no outreach campaign for the Brain to run — they are built
  // from the Execution page's "Landing page + SEO" Auto-build card. Keep them out of the campaign run (the
  // Brain's campaign planner has no inbound-only path yet).
  const { channels } = await loadChannels(input.projectId);
  if (isLandingOnlyChannels(channels)) {
    return {
      ok: false,
      error:
        "This project uses Landing page + pSEO only — there's no outreach campaign to run. Build it from the " +
        "Landing page + SEO card on this page (Auto-build).",
    };
  }

  // Never-block (Build 2): a ticked channel without a sender only waits (its tasks start once it is connected); only
  // "no ticked channel can send at all" stops the start, with the exact "connect ..." message.
  const gaps = await loadSetupGaps(input.projectId);
  if (gaps.nothingCanSend) return { ok: false, error: gaps.nothingCanSend };

  const admin = createAdminClient();
  const { data: runs, error: runsError } = await admin
    .from("brain_customer_runs")
    .select("run_key")
    .eq("customer", customer)
    .in("status", ACTIVE_RUNS)
    .limit(1);
  if (runsError) return { ok: false, error: "The Brain's data could not be read. Try again." };
  if (runs?.length) return { ok: false, error: "Execution is already running for this customer." };

  const { error } = await admin.from(TABLE).insert({
    project_id: input.projectId,
    customer_key: customer,
    requested_by: input.userId,
    requested_by_name: input.userName.slice(0, APPROVER_MAX),
  });
  // 23505: the one-active-request-per-project index.
  if (error?.code === "23505") return { ok: false, error: "A request for this project is already in progress." };
  if (error) return { ok: false, error: "The request could not be saved. Try again." };
  return { ok: true, message: "Sent to the Brain. It will write the month plan and ask for your approval here." };
}

/**
 * Whether the project's GTM plan has been re-finalised since the given run was planned, so the running
 * execution is based on an older plan version and re-running with the updated plan is meaningful. A run
 * is planned from the latest `ready` plan, so that plan's finished_at is normally just before the run's
 * created_at; editing or regenerating the plan produces a newer ready version whose finished_at is later.
 * Read-only; any failure is treated as "no change" so the re-run card simply stays hidden.
 */
export async function planChangedSince(projectId: string, runStartedAt: string | null): Promise<boolean> {
  if (!runStartedAt || !Number.isFinite(Date.parse(runStartedAt))) return false;
  try {
    const { data } = await createAdminClient()
      .from("revenueos_plans")
      .select("finished_at")
      .eq("project_id", projectId)
      .eq("status", "ready")
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle<{ finished_at: string | null }>();
    const finishedAt = data?.finished_at;
    return !!finishedAt && Number.isFinite(Date.parse(finishedAt)) && Date.parse(finishedAt) > Date.parse(runStartedAt);
  } catch {
    return false;
  }
}

/**
 * Level 2 re-run: re-plan execution from the current (edited) GTM plan. Stops the active run — cancels
 * its open decisions, stops its unfinished tasks, marks the run stopped — then starts a fresh execution
 * request, which re-plans the month and loads a new run from the updated plan. Destructive: the current
 * run's progress is closed (kept as history). The new run does not know who the old run already emailed
 * or called, so for real prospects an "already contacted" filter is still needed (not built).
 */
export async function replanExecution(input: {
  projectId: string;
  userId: string;
  userName: string;
}): Promise<RequestResult> {
  const customer = await brainCustomerFor(input.projectId);
  if (!customer) return { ok: false, error: "This project has no Brain key yet." };

  const admin = createAdminClient();
  const now = new Date().toISOString();
  const { data: runs, error: runsError } = await admin
    .from("brain_customer_runs")
    .select("id")
    .eq("customer", customer)
    .in("status", ACTIVE_RUNS)
    .returns<{ id: number }[]>();
  if (runsError) return { ok: false, error: "The Brain's data could not be read. Try again." };

  for (const run of runs ?? []) {
    await admin
      .from("brain_decisions")
      .update({ status: "answered", answer: "stop", decided_by: "user", reason: "re-planned with the updated plan", answered_at: now })
      .eq("run_id", run.id)
      .eq("status", "open");
    await admin
      .from("brain_plan_tasks")
      .update({ status: "stopped", finished_at: now, last_error: "stopped: re-planned with the updated plan" })
      .eq("run_id", run.id)
      .in("status", ["pending", "running", "waiting_human"]);
    await admin
      .from("brain_customer_runs")
      .update({ status: "stopped", stop_reason: "Closed to re-run execution with the updated GTM plan." })
      .eq("id", run.id);
  }

  // Fresh start: drop the previous run's companies and people so the new run searches anew and the Data
  // research page shows only the current run's results (not stale contacts from the run just closed).
  await admin.from("quickicp_revenueos_client_company_data").delete().eq("customer", customer);
  await admin.from("quickicp_revenueos_client_people_data").delete().eq("customer", customer);

  // The old run is no longer active, so a fresh request plans the month again from the updated plan.
  return createRequest(input);
}

/** Records the person's answer to the published month plan. The Brain reads it and checks it again. */
export async function answerRequest(input: {
  projectId: string;
  requestId: string;
  answer: PlanAnswer;
  note: string;
  answeredBy: string;
  /** The month numbers as the person left them (weekly mode); absent = the Brain's suggestion unchanged. */
  numbers?: { target: number; leadBudget: number };
  /** "The plan needs another try": a change request whose note is built here from the plan's own problems. */
  retry?: boolean;
}): Promise<RequestResult> {
  const admin = createAdminClient();
  const { data: row } = await admin
    .from(TABLE)
    .select("id, status, answer, plan_errors, plan, revenue_analysis, customer_key, month")
    .eq("id", input.requestId)
    .eq("project_id", input.projectId) // never another project's request
    .maybeSingle<{
      id: string;
      status: string;
      answer: string | null;
      plan_errors: unknown;
      plan: unknown;
      revenue_analysis: unknown;
      customer_key: string | null;
      month: string | null;
    }>();
  if (!row) return { ok: false, error: "This request no longer exists." };
  if (row.status !== "awaiting_approval") return { ok: false, error: "The month plan is not waiting for approval any more." };
  if (row.answer) return { ok: false, error: "An answer was already sent. The Brain is reading it." };

  const broken = Array.isArray(row.plan_errors) ? row.plan_errors.length : 0;
  const errors = Array.isArray(row.plan_errors) ? row.plan_errors.filter((e): e is string => typeof e === "string") : [];
  const plan = readMonthPlan(row.plan, row.revenue_analysis);
  const compulsory = compulsoryProblems(plan?.tasks ?? [], errors, plan?.channels);
  // Never-block: only "nothing can send at all" stops an approval here (the Brain checks it again).
  const noSender = noSenderProblem(plan?.channelCapacity)[0];
  if (noSender && !input.retry && input.answer !== "changes") return { ok: false, error: noSender };
  if (input.retry && !(plan && (compulsory.length || errors.length))) {
    return { ok: false, error: "This plan has nothing to retry. Approve it or ask for changes." };
  }
  const answer: PlanAnswer = input.retry ? "changes" : input.answer;
  const note = input.retry && plan ? retryNote(plan, compulsory, errors) : input.note.trim();
  const problem = planAnswerProblem(answer, note, broken, compulsory.length);
  if (problem) return { ok: false, error: problem };

  // Weekly mode: the approved month numbers are saved BEFORE the approval, so the Brain finds them when it loads the
  // run; if they cannot be saved, nothing is approved. shortcut: two people approving at once may leave the second
  // person's numbers (the first answer wins); fine while one person approves a plan.
  if (answer !== "changes" && plan?.suggestedTarget != null) {
    const target = input.numbers?.target ?? plan.suggestedTarget;
    const leadBudget = input.numbers?.leadBudget ?? plan.leadBudget ?? 0;
    const numbersProblem = monthNumbersProblem(target, leadBudget);
    if (numbersProblem) return { ok: false, error: numbersProblem };
    if (!row.customer_key || !row.month) return { ok: false, error: "This request has no month yet. Try again shortly." };
    const { error: saveError } = await admin.from("brain_targets").upsert(
      {
        run_key: `${row.customer_key}-${row.month}`,
        customer: row.customer_key,
        month: row.month,
        target_interested: target,
        lead_budget: leadBudget,
        suggested_target: plan.suggestedTarget,
        suggested_lead_budget: plan.leadBudget,
        approved_by: input.answeredBy.slice(0, APPROVER_MAX),
        approved_at: new Date().toISOString(),
      },
      { onConflict: "run_key" }
    );
    if (saveError) return { ok: false, error: "The month numbers could not be saved, so nothing was approved. Try again." };
  }

  const { data: updated, error } = await admin
    .from(TABLE)
    .update({
      answer,
      answer_text: answer === "yes" ? null : note,
      answered_by: input.answeredBy.slice(0, APPROVER_MAX),
      answered_at: new Date().toISOString(),
    })
    .eq("id", row.id)
    .eq("status", "awaiting_approval")
    .is("answer", null) // only the first answer counts
    .select("id");
  if (error) return { ok: false, error: "The answer could not be saved. Try again." };
  if (!updated?.length) return { ok: false, error: "Someone else answered just now." };

  return {
    ok: true,
    message:
      input.retry
        ? "Sent back to the Brain. It will write the plan again and ask once more."
        : answer === "changes"
        ? "Changes sent. The Brain will write the plan again and ask once more."
        : "Approval sent. The Brain will prepare the run and start.",
  };
}

/** Stops a request that is still in progress. The Brain stops at its next check; nothing is approved. */
export async function cancelRequest(projectId: string, requestId: string): Promise<RequestResult> {
  const { data, error } = await createAdminClient()
    .from(TABLE)
    .update({ status: "cancelled" })
    .eq("id", requestId)
    .eq("project_id", projectId)
    .in("status", [...ACTIVE_STATUSES].filter((status) => status !== "finishing")) // an approved plan is not cancelled here
    .select("id");
  if (error) return { ok: false, error: "The request could not be cancelled. Try again." };
  if (!data?.length) return { ok: false, error: "This request can no longer be cancelled." };
  return { ok: true, message: "Cancelled. Nothing was approved or started." };
}

/**
 * "Try again" on a failed request: hands the same request back to the Brain. A request that
 * failed after its plan was approved resumes there, so the plan is not written a second time.
 */
export async function retryRequest(projectId: string, requestId: string): Promise<RequestResult> {
  const { data, error } = await createAdminClient()
    .from(TABLE)
    .update({ status: "requested", error: null, brain_message: null, answer: null, answer_text: null })
    .eq("id", requestId)
    .eq("project_id", projectId)
    .eq("status", "failed")
    .select("id");
  if (error?.code === "23505") return { ok: false, error: "A request for this project is already in progress." };
  if (error) return { ok: false, error: "The request could not be sent again. Try again." };
  if (!data?.length) return { ok: false, error: "This request can no longer be tried again." };
  return { ok: true, message: "Sent to the Brain again." };
}
