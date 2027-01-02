"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { generateChecklist, type GenerateChecklistResult } from "@/lib/agents/checklist";
import { requireProject } from "@/lib/auth";
import { CHANNELS_CODE, channelsAnswerProblem, formatChannels, parseChannels, pickedChannels } from "@/lib/checklist-channels";
import { startToolAccounts } from "@/lib/brain/tool-accounts";
import { SECRET_PROVIDED } from "@/lib/checklist-secrets";
import { ExcelFormatError, parseChecklistWorkbook } from "@/lib/files/excel";
import { TABLES } from "@/lib/supabase/tables";

type Result<T = unknown> = ({ ok: true } & T) | { ok: false; error: string };

const INVALID = { ok: false, error: "Invalid request." } as const;
const LOCKED = {
  ok: false,
  error: "This checklist has been submitted. Reopen it to change answers.",
} as const;
const id = z.uuid();
const MAX_EXCEL_BYTES = 4 * 1024 * 1024;

type ActiveChecklist = { id: string; status: "draft" | "submitted" };

async function activeChecklist(supabase: SupabaseClient, projectId: string) {
  const { data } = await supabase
    .from(TABLES.checklists)
    .select("id, status")
    .eq("project_id", projectId)
    .eq("is_active", true)
    .maybeSingle<ActiveChecklist>();
  return data;
}

export async function generateChecklistAction(projectId: unknown): Promise<GenerateChecklistResult> {
  const parsed = id.safeParse(projectId);
  if (!parsed.success) return INVALID;
  return generateChecklist(parsed.data);
}

const answerSchema = z.object({ projectId: id, itemId: id, answer: z.string().max(10_000) });

export async function saveAnswer(input: unknown): Promise<Result> {
  const parsed = answerSchema.safeParse(input);
  if (!parsed.success) return INVALID;
  const { supabase, user, project } = await requireProject(parsed.data.projectId);

  const checklist = await activeChecklist(supabase, project.id);
  if (!checklist) return { ok: false, error: "Checklist not found." };
  if (checklist.status !== "draft") return LOCKED;

  let answer = parsed.data.answer.trim();
  const { data: item } = await supabase
    .from(TABLES.checklistItems)
    .select("code")
    .eq("id", parsed.data.itemId)
    .eq("checklist_id", checklist.id)
    .maybeSingle<{ code: string }>();
  // The channels answer is stored only in its fixed form; none ticked is saved as empty (submit refuses it).
  if (item?.code === CHANNELS_CODE) answer = formatChannels(pickedChannels(answer));
  const { data, error } = await supabase
    .from(TABLES.checklistItems)
    .update({
      answer: answer || null,
      answered_by: user.id,
      answered_at: new Date().toISOString(),
    })
    .eq("id", parsed.data.itemId)
    .eq("checklist_id", checklist.id)
    .select("id");
  if (error || !data?.length) return { ok: false, error: "Could not save the answer." };
  return { ok: true };
}

export async function submitChecklist(projectId: unknown): Promise<Result<{ accountProblems: string[] }>> {
  const parsed = id.safeParse(projectId);
  if (!parsed.success) return INVALID;
  const { supabase, project } = await requireProject(parsed.data);

  const checklist = await activeChecklist(supabase, project.id);
  if (!checklist || project.status !== "checklist_ready") {
    return { ok: false, error: "This checklist cannot be submitted right now." };
  }

  const { data: channels } = await supabase
    .from(TABLES.checklistItems)
    .select("answer")
    .eq("checklist_id", checklist.id)
    .eq("code", CHANNELS_CODE)
    .maybeSingle<{ answer: string | null }>();
  const channelsProblem = channels ? channelsAnswerProblem(channels.answer) : null;
  if (channelsProblem) return { ok: false, error: channelsProblem };

  const { error } = await supabase
    .from(TABLES.checklists)
    .update({ status: "submitted", submitted_at: new Date().toISOString() })
    .eq("id", checklist.id);
  if (error) return { ok: false, error: "Could not submit the checklist." };

  await supabase.from(TABLES.projects).update({ status: "checklist_submitted" }).eq("id", project.id);
  // The submit stands whatever the tools say: a problem is only shown, and Credentials tries again.
  const { problems } = await startToolAccounts(project.id, parseChannels(channels?.answer), 10_000);
  return { ok: true, accountProblems: problems };
}

/**
 * Lets the user fix answers after submitting — including after the GTM plan is built (plan_ready /
 * plan_blocked). Reopening sends the project back to the checklist stage; re-submitting then rebuilds
 * the plan from the edited answers. Any plan or execution based on the old answers is superseded by that
 * re-plan, which is why the UI confirms before reopening a project that already has a plan.
 */
const REOPENABLE_STATUSES = ["checklist_submitted", "plan_ready", "plan_blocked"];

export async function reopenChecklist(projectId: unknown): Promise<Result> {
  const parsed = id.safeParse(projectId);
  if (!parsed.success) return INVALID;
  const { supabase, project } = await requireProject(parsed.data);

  const checklist = await activeChecklist(supabase, project.id);
  if (!checklist || !REOPENABLE_STATUSES.includes(project.status)) {
    return { ok: false, error: "This checklist cannot be reopened right now." };
  }

  const { error } = await supabase
    .from(TABLES.checklists)
    .update({ status: "draft", submitted_at: null })
    .eq("id", checklist.id);
  if (error) return { ok: false, error: "Could not reopen the checklist." };

  await supabase.from(TABLES.projects).update({ status: "checklist_ready" }).eq("id", project.id);
  return { ok: true };
}

export async function importChecklistExcel(
  formData: FormData
): Promise<Result<{ updated: number; unchanged: number; notMatched: number; answers: Record<string, string> }>> {
  const parsedId = id.safeParse(formData.get("projectId"));
  const file = formData.get("file");
  if (!parsedId.success || !(file instanceof File)) return INVALID;
  const { supabase, user, project } = await requireProject(parsedId.data);

  if (!file.name.toLowerCase().endsWith(".xlsx")) {
    return { ok: false, error: "Upload the checklist as an .xlsx file." };
  }
  if (file.size === 0 || file.size > MAX_EXCEL_BYTES) {
    return { ok: false, error: "The file is empty or larger than 4 MB." };
  }

  const checklist = await activeChecklist(supabase, project.id);
  if (!checklist) return { ok: false, error: "Checklist not found." };
  if (checklist.status !== "draft") return LOCKED;

  let rows;
  try {
    rows = await parseChecklistWorkbook(Buffer.from(await file.arrayBuffer()));
  } catch (error) {
    return {
      ok: false,
      error: error instanceof ExcelFormatError ? error.message : "Could not read this file.",
    };
  }

  const { data: items } = await supabase
    .from(TABLES.checklistItems)
    .select("id, position, answer")
    .eq("checklist_id", checklist.id)
    .returns<{ id: string; position: number; answer: string | null }[]>();
  const byNumber = new Map((items ?? []).map((item) => [item.position, item]));

  const answers: Record<string, string> = {};
  let unchanged = 0;
  let notMatched = 0;
  const seen = new Set<number>();
  const now = new Date().toISOString();
  const writes: PromiseLike<{ error: unknown }>[] = [];

  for (const row of rows) {
    const item = row.number == null ? undefined : byNumber.get(row.number);
    if (!item || seen.has(item.position)) {
      notMatched++;
      continue;
    }
    seen.add(item.position);
    const answer = row.answer.slice(0, 10_000);
    // The placeholder written in place of a secret means "leave it as it is".
    if (answer === SECRET_PROVIDED || answer === (item.answer ?? "")) {
      unchanged++;
      continue;
    }
    answers[item.id] = answer;
    writes.push(
      supabase
        .from(TABLES.checklistItems)
        .update({ answer: answer || null, answered_by: user.id, answered_at: now })
        .eq("id", item.id)
        .eq("checklist_id", checklist.id)
    );
  }

  const results = await Promise.all(writes);
  if (results.some((r) => r.error)) {
    return { ok: false, error: "Some answers could not be saved. Refresh the page and try again." };
  }
  return { ok: true, updated: writes.length, unchanged, notMatched, answers };
}
