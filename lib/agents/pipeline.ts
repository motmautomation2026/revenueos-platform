import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  buildDocumentBlock,
  buildFilledChecklistBlock,
  type InputChecklistItem,
  type InputFile,
  type InputProject,
  laterStepFiles,
} from "@/lib/agents/build-inputs";
import { CHANNELS_CODE, channelsRepairMessage } from "@/lib/checklist-channels";
import { scrubSecrets, secretValues } from "@/lib/checklist-secrets";
import { buildPlanDocument, type PlanInternal } from "@/lib/plan/document";
import { renderPlanHtml } from "@/lib/plan/render-html";
import {
  CANCELLED_ERROR,
  PLAN_STEPS,
  isCancelled,
  RUNNING_STATUSES,
  STALE_RUN_MS,
  type Blocker,
  type PlanProgress,
  type PlanStatus,
  type PlanStep,
} from "@/lib/plan/types";
import type { Project } from "@/lib/projects";
import { createAdminClient } from "@/lib/supabase/admin";
import { TABLES } from "@/lib/supabase/tables";
import { OPENAI_MODEL } from "./config";
import { withFactSheets } from "./fact-sheet";
import { AgentError, runAgent } from "./run-agent";

export type PlanRow = {
  id: string;
  project_id: string;
  version: number;
  status: PlanStatus;
  diagnosis: Record<string, unknown> | null;
  strategy: Record<string, unknown> | null;
  execution: Record<string, unknown> | null;
  blockers: Blocker[] | null;
  override_reason: string | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
};
const PLAN_COLUMNS =
  "id, project_id, version, status, diagnosis, strategy, execution, blockers, override_reason, error, started_at, finished_at, updated_at";

const isRunning = (status: PlanStatus) => RUNNING_STATUSES.includes(status);
const isStale = (plan: Pick<PlanRow, "status" | "updated_at">) =>
  isRunning(plan.status) && Date.now() - Date.parse(plan.updated_at) > STALE_RUN_MS;

export function planFooter(plan: Pick<PlanRow, "version" | "finished_at">, model: string) {
  const date = new Intl.DateTimeFormat("en-IN", { dateStyle: "long" }).format(
    plan.finished_at ? new Date(plan.finished_at) : new Date()
  );
  return `Generated on ${date} · model ${model} · version ${plan.version}`;
}

// ---------------------------------------------------------------------------
// Starting, resuming and unblocking (runs as the signed-in user, under RLS)
// ---------------------------------------------------------------------------

export const planActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("resume") }),
  z.object({
    action: z.literal("answer_blockers"),
    answers: z
      .array(z.object({ question: z.string().trim().min(1).max(2000), answer: z.string().trim().max(10_000) }))
      .min(1)
      .max(30),
  }),
  z.object({
    action: z.literal("override"),
    reason: z.string().trim().min(10, "Give a reason of at least 10 characters.").max(2000),
  }),
  z.object({ action: z.literal("cancel") }),
]);
export type PlanAction = z.infer<typeof planActionSchema>;

type ActionResult = { ok: true; planId: string } | { ok: false; error: string; status: number };
const refuse = (error: string, status = 409): ActionResult => ({ ok: false, error, status });
const ALREADY_RUNNING = "A plan is already being written for this project.";

async function latestPlan(supabase: SupabaseClient, projectId: string) {
  const { data } = await supabase
    .from(TABLES.plans)
    .select(PLAN_COLUMNS)
    .eq("project_id", projectId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle<PlanRow>();
  return data;
}

/**
 * Applies a user action and leaves the plan `queued` for runPipeline to pick up.
 * The partial unique index on running plans is what enforces one job per project.
 */
export async function applyPlanAction(
  supabase: SupabaseClient,
  project: Project,
  userId: string,
  action: PlanAction
): Promise<ActionResult> {
  const { data: checklist } = await supabase
    .from(TABLES.checklists)
    .select("id, status")
    .eq("project_id", project.id)
    .eq("is_active", true)
    .maybeSingle<{ id: string; status: string }>();
  if (!checklist || checklist.status !== "submitted") {
    return refuse("Submit the checklist before generating the plan.");
  }

  const latest = await latestPlan(supabase, project.id);
  const markProjectRunning = () =>
    supabase.from(TABLES.projects).update({ status: "plan_running" }).eq("id", project.id);

  /** Moves the latest plan back to `queued`, only if it is still in the state we looked at. */
  const requeue = async (plan: PlanRow, changes: Record<string, unknown>): Promise<ActionResult> => {
    const { data, error } = await supabase
      .from(TABLES.plans)
      .update({ ...changes, status: "queued", error: null, finished_at: null })
      .eq("id", plan.id)
      .eq("status", plan.status)
      .select("id");
    if (error || !data?.length) return refuse(ALREADY_RUNNING);
    await markProjectRunning();
    return { ok: true, planId: plan.id };
  };

  switch (action.action) {
    case "start": {
      if (latest && isRunning(latest.status)) {
        if (!isStale(latest)) return refuse(ALREADY_RUNNING);
        // Retire the crashed run so a new version can start.
        await supabase
          .from(TABLES.plans)
          .update({ status: "failed", error: "The run stopped unexpectedly.", finished_at: new Date().toISOString() })
          .eq("id", latest.id);
      }
      const { data: plan, error } = await supabase
        .from(TABLES.plans)
        .insert({
          project_id: project.id,
          version: (latest?.version ?? 0) + 1,
          status: "queued",
          started_at: new Date().toISOString(),
        })
        .select("id")
        .single<{ id: string }>();
      if (error || !plan) return refuse(ALREADY_RUNNING);
      await markProjectRunning();
      return { ok: true, planId: plan.id };
    }

    case "resume": {
      if (!latest || !(latest.status === "failed" || isStale(latest))) {
        return refuse("There is no failed run to resume.");
      }
      if (isCancelled(latest)) return refuse("This version was cancelled. Start a new version instead.");
      return requeue(latest, {});
    }

    case "answer_blockers": {
      if (!latest || latest.status !== "blocked") return refuse("This plan is not waiting for answers.");
      const answered = action.answers.filter((a) => a.answer);
      if (!answered.length) return refuse("Answer at least one question first.", 400);

      const { data: last } = await supabase
        .from(TABLES.checklistItems)
        .select("position")
        .eq("checklist_id", checklist.id)
        .order("position", { ascending: false })
        .limit(1)
        .maybeSingle<{ position: number }>();
      const base = last?.position ?? 0;
      const now = new Date().toISOString();

      const { error } = await supabase.from(TABLES.checklistItems).insert(
        answered.map((a, i) => ({
          checklist_id: checklist.id,
          position: base + i + 1,
          code: `Q-${base + i + 1}`,
          category: "Follow-up",
          question: a.question,
          options: [],
          answer: a.answer,
          reason: "Asked by the Diagnosis Agent to resolve a blocker.",
          answered_by: userId,
          answered_at: now,
        }))
      );
      if (error) return refuse("Could not save the answers.", 500);
      // Clearing the diagnosis makes the pipeline run Step A again with the new answers.
      return requeue(latest, { diagnosis: null, blockers: null });
    }

    case "override": {
      if (!latest || latest.status !== "blocked") return refuse("This plan is not blocked.");
      return requeue(latest, { override_reason: action.reason });
    }

    case "cancel": {
      // Stops the version being written (or waiting for blocker answers). The running pipeline notices at its next
      // write (they are all conditional on its own running status) and stops without saving anything more.
      if (!latest || !(isRunning(latest.status) || latest.status === "blocked")) {
        return refuse("There is no plan being written to cancel.");
      }
      const { data, error } = await supabase
        .from(TABLES.plans)
        .update({ status: "failed", error: CANCELLED_ERROR, finished_at: new Date().toISOString() })
        .eq("id", latest.id)
        .in("status", [...RUNNING_STATUSES, "blocked"])
        .select("id");
      if (error || !data?.length) return refuse("This version has just finished or stopped. Reload the page.");
      // Back to where the project was: its previous finished plan, or no plan yet.
      const { data: earlier } = await supabase
        .from(TABLES.plans)
        .select("id")
        .eq("project_id", project.id)
        .eq("status", "ready")
        .limit(1)
        .maybeSingle<{ id: string }>();
      await supabase
        .from(TABLES.projects)
        .update({ status: earlier ? "plan_ready" : "checklist_submitted" })
        .eq("id", project.id);
      return { ok: true, planId: latest.id };
    }
  }
}

// ---------------------------------------------------------------------------
// AI-assisted edit: change one section of a ready plan from a plain-language
// request, saved as a new version (runs synchronously as the signed-in owner).
// ---------------------------------------------------------------------------

export const planEditSchema = z.object({
  section: z.enum(["diagnosis", "strategy", "execution"]),
  instruction: z.string().trim().min(3, "Describe the change you want.").max(2000),
});
export type PlanEdit = z.infer<typeof planEditSchema>;

function editMessage(section: PlanStep, current: Record<string, unknown>, instruction: string): string {
  return [
    `You previously wrote the ${section.toUpperCase()} section of this customer's GTM plan, given below as JSON.`,
    `Apply the following change requested by the customer — and nothing else:`,
    ``,
    instruction.trim(),
    ``,
    `Rules:`,
    `- Return the COMPLETE ${section} JSON with the change applied; keep every other field exactly as it is.`,
    `- Do not invent numbers or facts beyond what the change states or the section already contains.`,
    `- Keep the same structure; the output must still match the JSON Schema.`,
    ``,
    `Current ${section} JSON:`,
    JSON.stringify(current),
  ].join("\n");
}

/**
 * Applies a plain-language change to one section of the project's latest READY plan and saves the
 * result as a new ready version (the old version stays in the version list). The edit is produced by
 * the same schema-validated agent that writes that section, so it cannot break how the Brain parses
 * the plan into tasks. Owner-only; runs synchronously (one LLM call). The new version is what makes the
 * dashboard's "Re-run execution with the updated plan" card appear.
 */
export async function editPlanSection(
  supabase: SupabaseClient,
  project: Project,
  userId: string,
  input: PlanEdit
): Promise<ActionResult> {
  if (project.owner_id !== userId) return refuse("Only the project owner can edit the plan.", 403);

  const latest = await latestPlan(supabase, project.id);
  if (!latest) return refuse("There is no plan to edit yet.", 404);
  if (latest.status !== "ready") return refuse("Wait for the current plan to finish before editing it.");
  const current = latest[input.section];
  if (!current) return refuse(`This plan has no ${input.section} section to edit.`);

  const admin = createAdminClient();
  let revised: Record<string, unknown>;
  try {
    const { data } = await runAgent<Record<string, unknown>>({
      agent: input.section,
      projectId: project.id,
      planId: latest.id,
      userMessage: editMessage(input.section, current, input.instruction),
      supabase: admin,
    });
    revised = data;
  } catch (error) {
    return refuse(error instanceof AgentError ? error.message : "The AI could not apply the change. Try again.", 502);
  }

  const sections = {
    diagnosis: input.section === "diagnosis" ? revised : latest.diagnosis,
    strategy: input.section === "strategy" ? revised : latest.strategy,
    execution: input.section === "execution" ? revised : latest.execution,
  };
  const finishedAt = new Date().toISOString();
  const html = renderPlanHtml(
    buildPlanDocument({ customerName: project.customer_name, ...sections }),
    planFooter({ version: latest.version + 1, finished_at: finishedAt }, OPENAI_MODEL)
  );

  const { data: created, error } = await admin
    .from(TABLES.plans)
    .insert({
      project_id: project.id,
      version: latest.version + 1,
      status: "ready",
      diagnosis: sections.diagnosis,
      strategy: sections.strategy,
      execution: sections.execution,
      override_reason: latest.override_reason,
      started_at: finishedAt,
      finished_at: finishedAt,
      html,
    })
    .select("id")
    .single<{ id: string }>();
  if (error || !created) return refuse("Could not save the edited plan.", 500);
  return { ok: true, planId: created.id };
}

// ---------------------------------------------------------------------------
// The pipeline (runs in the background with the service-role client)
// ---------------------------------------------------------------------------

async function loadInputs(admin: SupabaseClient, projectId: string) {
  const [{ data: project }, { data: files }, { data: checklist }] = await Promise.all([
    admin
      .from(TABLES.projects)
      .select("customer_name, engagement_type")
      .eq("id", projectId)
      .single<InputProject>(),
    admin
      .from(TABLES.projectFiles)
      .select("id, doc_type, file_name, extracted_text")
      .eq("project_id", projectId)
      .eq("extraction_status", "done")
      .order("created_at", { ascending: true })
      .returns<(InputFile & { id: string })[]>(),
    admin
      .from(TABLES.checklists)
      .select("id")
      .eq("project_id", projectId)
      .eq("is_active", true)
      .maybeSingle<{ id: string }>(),
  ]);
  if (!project || !checklist) throw new AgentError("The project or its checklist could not be loaded.");

  const { data: items } = await admin
    .from(TABLES.checklistItems)
    .select("code, category, question, answer")
    .eq("checklist_id", checklist.id)
    .order("position", { ascending: true })
    .returns<InputChecklistItem[]>();

  const secrets = secretValues(items ?? []);
  return {
    project,
    channelsAnswer: items?.find((item) => item.code === CHANNELS_CODE)?.answer ?? null,
    secrets,
    // Diagnosis reads every document (large customer documents as fact sheets); Strategy and
    // Execution read the agreed documents again, but not the customer's material (laterStepFiles).
    base: {
      diagnosis: `${buildDocumentBlock(project, await withFactSheets(admin, files ?? [], secrets))}\n\n${buildFilledChecklistBlock(items ?? [])}`,
      later: `${buildDocumentBlock(project, laterStepFiles(files ?? []))}\n\n${buildFilledChecklistBlock(items ?? [])}`,
    },
  };
}

/** The step's input, with every stored secret value (the mailbox password) scrubbed from it. */
export function userMessage(
  step: PlanStep,
  inputs: { diagnosis: string; later: string },
  plan: Pick<PlanRow, "diagnosis" | "strategy">,
  secrets: readonly string[] = []
) {
  return scrubSecrets(stepMessage(step, inputs, plan), secrets);
}

function stepMessage(step: PlanStep, inputs: { diagnosis: string; later: string }, plan: Pick<PlanRow, "diagnosis" | "strategy">) {
  const diagnosis = `=== DIAGNOSIS (Part 1, JSON) ===\n${JSON.stringify(plan.diagnosis)}`;
  const strategy = `=== STRATEGY (Part 2, JSON) ===\n${JSON.stringify(plan.strategy)}`;
  switch (step) {
    case "diagnosis":
      return `${inputs.diagnosis}\n\nWrite the diagnosis now.`;
    case "strategy":
      return `${inputs.later}\n\n${diagnosis}\n\nWrite the strategy now.`;
    case "execution":
      return `${inputs.later}\n\n${diagnosis}\n\n${strategy}\n\nWrite the execution plan now.`;
  }
}

/**
 * Runs whatever steps a queued plan still needs. Each step is saved before the next starts,
 * so a failed run resumes from the failed step. Never throws: failures land on the plan row.
 */
export async function runPipeline(planId: string): Promise<void> {
  const admin = createAdminClient();
  /**
   * Every write is conditional on the run still being in the status this worker set, so a version the user cancelled
   * (now `failed`) is never written to again: false = cancelled (or taken over), stop quietly.
   */
  const write = async (from: PlanStatus, changes: Record<string, unknown>) => {
    const { data, error } = await admin.from(TABLES.plans).update(changes).eq("id", planId).eq("status", from).select("id");
    if (error) throw new AgentError("Could not save the plan's progress.");
    return !!data?.length;
  };

  const { data: plan } = await admin
    .from(TABLES.plans)
    .select(PLAN_COLUMNS)
    .eq("id", planId)
    .maybeSingle<PlanRow>();
  if (!plan || plan.status !== "queued") return;

  const setProject = (status: Project["status"]) =>
    admin.from(TABLES.projects).update({ status }).eq("id", plan.project_id);

  try {
    const firstStep = PLAN_STEPS.find((step) => !plan[step]);
    if (firstStep) {
      // Claim the run: only one worker can move it out of `queued`.
      const { data: claimed } = await admin
        .from(TABLES.plans)
        .update({ status: `${firstStep}_running` })
        .eq("id", planId)
        .eq("status", "queued")
        .select("id");
      if (!claimed?.length) return;
    }

    const { project, base, channelsAnswer, secrets } = await loadInputs(admin, plan.project_id);

    // The status this worker holds: the first step it claimed, or still `queued` when every step was already saved.
    let current: PlanStatus = firstStep ? (`${firstStep}_running` as PlanStatus) : "queued";
    for (const step of PLAN_STEPS) {
      if (plan[step]) continue;
      if (step !== firstStep) {
        if (!(await write(current, { status: `${step}_running` }))) return;
        current = `${step}_running` as PlanStatus;
      }

      const input = { agent: step, projectId: plan.project_id, planId, userMessage: userMessage(step, base, plan, secrets), supabase: admin };
      let { data, raw } = await runAgent<Record<string, unknown>>(input);
      if (step === "execution") {
        // Hard check: a plan that names an unticked tool channel, or misses a ticked one, is never saved.
        const problem = channelsRepairMessage(data, channelsAnswer);
        if (problem) {
          ({ data, raw } = await runAgent<Record<string, unknown>>({ ...input, followUp: { previousOutput: raw, message: problem } }));
          if (channelsRepairMessage(data, channelsAnswer)) {
            throw new AgentError(
              `The execution plan did not match the selected channels (${problem}), even after one correction. Try again.`
            );
          }
        }
      }
      plan[step] = data;
      if (!(await write(current, { [step]: data }))) return;

      if (step === "diagnosis" && !plan.override_reason) {
        const readiness = (data.readiness ?? {}) as { can_proceed_to_strategy?: boolean; blockers?: Blocker[] };
        if (readiness.can_proceed_to_strategy === false) {
          const blocked = await write(current, {
            status: "blocked",
            blockers: readiness.blockers ?? [],
            finished_at: new Date().toISOString(),
          });
          if (blocked) await setProject("plan_blocked");
          return;
        }
      }
    }

    // plans.html is the customer-facing file: it never contains the internal section.
    const finishedAt = new Date().toISOString();
    const html = renderPlanHtml(
      buildPlanDocument({ customerName: project.customer_name, ...plan }),
      planFooter({ version: plan.version, finished_at: finishedAt }, OPENAI_MODEL)
    );
    if (await write(current, { status: "ready", html, error: null, finished_at: finishedAt })) await setProject("plan_ready");
  } catch (error) {
    console.error(`[plan ${planId}] pipeline failed:`, error instanceof Error ? error.message : error);
    // Only a run that is still running fails: a cancelled one keeps its "Cancelled" note and the project its status.
    const { data: failed } = await admin
      .from(TABLES.plans)
      .update({
        status: "failed",
        error:
          error instanceof AgentError
            ? error.message
            : "Something went wrong while writing the plan. You can resume from the failed step.",
        finished_at: new Date().toISOString(),
      })
      .eq("id", planId)
      .in("status", RUNNING_STATUSES)
      .select("id");
    if (failed?.length) await setProject("failed");
  }
}

// ---------------------------------------------------------------------------
// Reading progress and the internal section
// ---------------------------------------------------------------------------

export async function getPlan(supabase: SupabaseClient, planId: string) {
  const { data } = await supabase
    .from(TABLES.plans)
    .select(PLAN_COLUMNS)
    .eq("id", planId)
    .maybeSingle<PlanRow>();
  return data;
}

type RunRow = { agent: string; duration_ms: number | null; status: string; model: string | null; repairs: unknown };

async function planRuns(supabase: SupabaseClient, planId: string) {
  const { data } = await supabase
    .from(TABLES.agentRuns)
    .select("agent, duration_ms, status, model, repairs")
    .eq("plan_id", planId)
    .order("created_at", { ascending: true })
    .returns<RunRow[]>();
  return data ?? [];
}

export async function getPlanProgress(supabase: SupabaseClient, plan: PlanRow): Promise<PlanProgress> {
  const runs = await planRuns(supabase, plan.id);
  const failedStep = plan.status === "failed" ? PLAN_STEPS.find((step) => !plan[step]) : undefined;

  return {
    id: plan.id,
    version: plan.version,
    status: plan.status,
    error: plan.error,
    blockers: Array.isArray(plan.blockers) ? plan.blockers : [],
    stale: isStale(plan),
    serverTime: new Date().toISOString(),
    steps: PLAN_STEPS.map((step) => {
      const running = plan.status === `${step}_running`;
      return {
        step,
        state: plan[step] ? "done" : running ? "running" : step === failedStep ? "failed" : "pending",
        runningSince: running ? plan.updated_at : null,
        durationMs: runs
          .filter((run) => run.agent === step)
          .reduce((sum, run) => sum + (run.duration_ms ?? 0), 0),
      };
    }),
  };
}

/** Everything the "Internal (MOTM only)" part needs, plus the model that wrote the plan. */
export async function loadPlanInternal(
  supabase: SupabaseClient,
  plan: PlanRow
): Promise<{ internal: PlanInternal; model: string }> {
  const [runs, { data: checklist }] = await Promise.all([
    planRuns(supabase, plan.id),
    supabase
      .from(TABLES.checklists)
      .select("cam_notes, flags")
      .eq("project_id", plan.project_id)
      .eq("is_active", true)
      .maybeSingle<{ cam_notes: unknown; flags: unknown }>(),
  ]);

  const repairs = runs
    .filter((run) => run.status === "repaired" && Array.isArray(run.repairs))
    .flatMap((run) =>
      (run.repairs as { path?: unknown; fix?: unknown }[]).map((r) => ({
        agent: run.agent,
        path: String(r.path ?? ""),
        fix: String(r.fix ?? ""),
      }))
    );

  return {
    internal: {
      camNotes: checklist?.cam_notes ?? [],
      flags: checklist?.flags ?? [],
      overrideReason: plan.override_reason,
      repairs,
    },
    model: runs.find((run) => run.model)?.model ?? OPENAI_MODEL,
  };
}
