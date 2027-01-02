"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { requireProject } from "@/lib/auth";
import { MAX_NOTE_LENGTH } from "@/lib/brain/answers";
import { saveAccounts } from "@/lib/brain/account-store";
import { refreshAccountStatus } from "@/lib/brain/account-status";
import { callerSchema, type CallerSaveResult } from "@/lib/brain/caller";
import { saveCaller } from "@/lib/brain/caller-store";
import { loadVoice, saveVoice } from "@/lib/brain/voice-store";
import { resetScript, saveScript } from "@/lib/brain/script-store";
import { approvePaidStep } from "@/lib/brain/paid-steps";
import { saveSender, reuseEmailAccount, ownEmailAccount } from "@/lib/brain/sender-store";
import { placeTestCall, sendTestEmail, type TestResult } from "@/lib/tools/test-tools";
import { brainCustomerFor } from "@/lib/brain/read";
import { contactColumns, contactSchema, stagingColumns, stagingSchema } from "@/lib/brain/staging";
import { autoApproveColumns, autoApproveSchema } from "@/lib/brain/auto-approve";
import { createAdminClient } from "@/lib/supabase/admin";
import { TABLES } from "@/lib/supabase/tables";
import { senderSchema } from "@/lib/checklist-sender";
import { CHANNEL_OPTIONS } from "@/lib/checklist-channels";
import { saveChannels } from "@/lib/brain/channels-store";
import { makeToolAccounts } from "@/lib/brain/tool-accounts";
import { accountsSchema } from "@/lib/brain/accounts";
import {
  answerRequest,
  cancelRequest,
  createRequest,
  replanExecution,
  retryRequest,
  type RequestResult,
} from "@/lib/brain/request-store";
import { MAX_ANSWER_TEXT, MAX_MONTH_NUMBER } from "@/lib/brain/requests";
import { recordAnswer, type AnswerResult } from "@/lib/brain/write";
import { rerunFrom, type RerunResult } from "@/lib/brain/rerun";
import { MAX_SIGNUPS, periods } from "@/lib/brain/results";
import { saveSignups } from "@/lib/brain/results-store";

/**
 * Re-run a step and everything downstream of it. Owner only. Resets the task + its dependents to
 * pending so the Brain worker re-runs them; email/call steps re-ask for approval, so nothing is re-sent.
 */
export async function rerunTask(input: unknown): Promise<RerunResult> {
  const { projectId, taskId } = (input ?? {}) as { projectId?: string; taskId?: string };
  if (typeof projectId !== "string" || typeof taskId !== "string") return { ok: false, error: "Invalid request." };
  const { user, project } = await requireProject(projectId);
  if (project.owner_id !== user.id) return { ok: false, error: "Only the project owner can re-run steps." };
  const result = await rerunFrom(projectId, taskId);
  if (result.ok) revalidatePath(`/projects/${projectId}`, "layout");
  return result;
}

/**
 * Set the AI calling voice for this project. Owner only. Applies to the next call campaign (the voice
 * platform makes a new agent when the voice changes; a running campaign is not affected).
 */
export async function saveAgentVoice(input: unknown): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const { projectId, voiceId } = (input ?? {}) as { projectId?: string; voiceId?: string };
  if (typeof projectId !== "string" || typeof voiceId !== "string") return { ok: false, error: "Invalid request." };
  const { user, project } = await requireProject(projectId);
  if (project.owner_id !== user.id) return { ok: false, error: "Only the project owner can change the voice." };
  const result = await saveVoice(project.id, user.id, voiceId);
  if (result.ok) revalidatePath(`/projects/${project.id}`, "layout");
  return result;
}

/**
 * Save an edited AI calling script (opening line + what the agent says). Owner only. Stored with the
 * project's current voice language, so the Brain uses it only while that language matches. Applies to the
 * next campaign. The Brain still runs its "no internal words" safety check before any call.
 */
export async function saveAgentScript(input: unknown): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const { projectId, welcomeMessage, systemPrompt } = (input ?? {}) as {
    projectId?: string; welcomeMessage?: string; systemPrompt?: string;
  };
  if (typeof projectId !== "string" || typeof welcomeMessage !== "string" || typeof systemPrompt !== "string") {
    return { ok: false, error: "Invalid request." };
  }
  const { user, project } = await requireProject(projectId);
  if (project.owner_id !== user.id) return { ok: false, error: "Only the project owner can edit the script." };
  const voice = await loadVoice(project.id);
  const result = await saveScript(project.id, user.id, welcomeMessage, systemPrompt, voice.chosen.language);
  if (result.ok) revalidatePath(`/projects/${project.id}`, "layout");
  return result;
}

/** Clear the edited script so the agent writes its own again. Owner only. */
export async function resetAgentScript(input: unknown): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const { projectId } = (input ?? {}) as { projectId?: string };
  if (typeof projectId !== "string") return { ok: false, error: "Invalid request." };
  const { user, project } = await requireProject(projectId);
  if (project.owner_id !== user.id) return { ok: false, error: "Only the project owner can reset the script." };
  const result = await resetScript(project.id, user.id);
  if (result.ok) revalidatePath(`/projects/${project.id}`, "layout");
  return result;
}

/**
 * Re-run execution from the updated GTM plan (Level 2). Owner only, and destructive: it stops the current
 * run and starts a fresh one planned from the edited plan. Progress on the current run is closed.
 */
export async function replanExecutionWithPlan(input: unknown): Promise<RequestResult> {
  const { projectId } = (input ?? {}) as { projectId?: string };
  if (typeof projectId !== "string") return { ok: false, error: "Invalid request." };
  const { user, project } = await requireProject(projectId);
  if (project.owner_id !== user.id) return { ok: false, error: "Only the project owner can re-plan execution." };
  const name = (user.user_metadata?.full_name as string | undefined)?.trim() || user.email || user.id;
  const result = await replanExecution({ projectId, userId: user.id, userName: name });
  if (result.ok) revalidatePath(`/projects/${project.id}`, "layout");
  return result;
}

const schema = z.object({
  projectId: z.uuid(),
  decisionId: z.number().int().positive(),
  answer: z.string().min(1).max(20),
  note: z.string().max(MAX_NOTE_LENGTH),
  number: z.number().int().positive().nullable().optional(),
});

/** Answers one of the Brain's open decisions for a project the signed-in user owns. */
export async function answerDecision(input: unknown): Promise<AnswerResult> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };

  const { user, project } = await requireProject(parsed.data.projectId);
  if (project.status !== "plan_ready") return { ok: false, error: "Execution has not started for this project." };

  const name = (user.user_metadata?.full_name as string | undefined)?.trim();
  const result = await recordAnswer({
    projectId: project.id,
    decisionId: parsed.data.decisionId,
    answer: parsed.data.answer,
    note: parsed.data.note,
    number: parsed.data.number ?? null,
    answeredBy: name ? `${name} (${user.email})` : (user.email ?? user.id),
  });

  if (result.ok) revalidatePath(`/projects/${project.id}`, "layout");
  return result;
}

// ----- Starting execution: requests to the Brain (lib/brain/request-store.ts) -----

const requestSchema = z.object({ projectId: z.uuid(), requestId: z.uuid() });
const monthNumber = z.number().int().min(0).max(MAX_MONTH_NUMBER);
const planAnswerSchema = requestSchema.extend({
  answer: z.enum(["yes", "override", "changes"]),
  note: z.string().max(MAX_ANSWER_TEXT),
  numbers: z.object({ target: monthNumber, leadBudget: monthNumber }).optional(),
  retry: z.boolean().optional(),
});

/** A ready project the signed-in user owns, and the name the Brain records for what they do. */
async function readyProject(projectId: string) {
  const { supabase, user, project } = await requireProject(projectId);
  const name = (user.user_metadata?.full_name as string | undefined)?.trim();
  return { supabase, user, project, ready: project.status === "plan_ready", name: name || user.email || user.id };
}

const NOT_READY: RequestResult = { ok: false, error: "The GTM plan must be ready before execution starts." };

async function finish(projectId: string, result: RequestResult): Promise<RequestResult> {
  if (result.ok) revalidatePath(`/projects/${projectId}`, "layout");
  return result;
}

/** "Start execution": asks the Brain to write this month's plan. Nothing is sent or bought by this. */
export async function requestExecution(input: unknown): Promise<RequestResult> {
  const parsed = z.object({ projectId: z.uuid(), run: stagingSchema.optional() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid request." };
  const { supabase, user, project, ready, name } = await readyProject(parsed.data.projectId);
  if (!ready) return NOT_READY;
  if (project.archived_at) return { ok: false, error: "This project is archived. Restore it before starting execution." };

  // Staging or production is saved on the project first: the Brain's worker reads it from there.
  if (parsed.data.run) {
    const { error } = await supabase.from(TABLES.projects).update(stagingColumns(parsed.data.run)).eq("id", project.id);
    if (error) return { ok: false, error: "The staging settings could not be saved. Try again." };
  }
  return finish(project.id, await createRequest({ projectId: project.id, userId: user.id, userName: name }));
}

/** Approve the published month plan, approve it despite broken rules (with a reason), or ask for changes. */
export async function answerMonthPlan(input: unknown): Promise<RequestResult> {
  const parsed = planAnswerSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const { project, ready, name } = await readyProject(parsed.data.projectId);
  if (!ready) return NOT_READY;
  return finish(
    project.id,
    await answerRequest({
      projectId: project.id,
      requestId: parsed.data.requestId,
      answer: parsed.data.answer,
      note: parsed.data.note,
      numbers: parsed.data.numbers,
      retry: parsed.data.retry,
      answeredBy: name,
    })
  );
}

export async function cancelExecutionRequest(input: unknown): Promise<RequestResult> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const { project } = await readyProject(parsed.data.projectId);
  return finish(project.id, await cancelRequest(project.id, parsed.data.requestId));
}

export async function retryExecutionRequest(input: unknown): Promise<RequestResult> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const { project, ready } = await readyProject(parsed.data.projectId);
  if (!ready) return NOT_READY;
  return finish(project.id, await retryRequest(project.id, parsed.data.requestId));
}

/** Saves this customer's own email and calling accounts. The password is never sent back to the browser. */
export async function saveToolAccounts(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = z.object({ projectId: z.uuid(), accounts: accountsSchema }).safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const { user, project } = await requireProject(parsed.data.projectId);
  const result = await saveAccounts(project.id, user.id, parsed.data.accounts);
  if (result.ok) revalidatePath(`/projects/${project.id}`, "layout");
  return result;
}

/** Saves the outreach channels (kept in the checklist). Applies from the Brain's next weekly batch. */
export async function saveChannelsAction(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = z.object({ projectId: z.uuid(), channels: z.array(z.enum(CHANNEL_OPTIONS)).max(CHANNEL_OPTIONS.length) }).safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const { user, project } = await requireProject(parsed.data.projectId);
  const result = await saveChannels(project.id, user.id, parsed.data.channels);
  if (result.ok) {
    after(() => makeToolAccounts(project.id, parsed.data.channels));
    revalidatePath(`/projects/${project.id}`, "layout");
  }
  return result;
}

/** Saves the customer's email and sender details (kept in the checklist). The password is never sent back. */
export async function saveSenderAccount(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = z.object({ projectId: z.uuid(), sender: senderSchema }).safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const { user, project } = await requireProject(parsed.data.projectId);
  const result = await saveSender(project.id, user.id, parsed.data.sender);
  if (result.ok) revalidatePath(`/projects/${project.id}`, "layout");
  return result;
}

/** Reuse another of the owner's email accounts for this project (its account + connected mailbox). Owner only. */
export async function chooseEmailAccount(
  input: unknown
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const parsed = z
    .object({ projectId: z.uuid(), mode: z.enum(["own", "existing"]), sourceProjectId: z.uuid().optional() })
    .safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const { user, project } = await requireProject(parsed.data.projectId);
  if (project.owner_id !== user.id) return { ok: false, error: "Only the project owner can change the email account." };
  const result =
    parsed.data.mode === "existing"
      ? parsed.data.sourceProjectId
        ? await reuseEmailAccount(project.id, user.id, parsed.data.sourceProjectId)
        : ({ ok: false, error: "Choose which email account to use." } as const)
      : await ownEmailAccount(project.id, user.id);
  if (result.ok) revalidatePath(`/projects/${project.id}`, "layout");
  return result;
}

/** A person starts the task that buys data. The Brain's worker runs it; nothing is bought from here. */
export async function startPaidStep(input: unknown): Promise<RequestResult> {
  const parsed = z.object({ projectId: z.uuid(), stepId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const { project, ready, name } = await readyProject(parsed.data.projectId);
  if (!ready) return NOT_READY;
  if (project.archived_at) return { ok: false, error: "This project is archived. Restore it first." };
  return finish(project.id, await approvePaidStep({ projectId: project.id, stepId: parsed.data.stepId, approvedBy: name }));
}

/** Staging or production for the steps of the current run that have not started yet. */
export async function saveRunMode(input: unknown): Promise<RequestResult> {
  const parsed = z.object({ projectId: z.uuid(), run: stagingSchema }).safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const { supabase, project, ready } = await readyProject(parsed.data.projectId);
  if (!ready) return NOT_READY;
  const { error } = await supabase.from(TABLES.projects).update(stagingColumns(parsed.data.run)).eq("id", project.id);
  if (error) return { ok: false, error: "The run mode could not be saved. Try again." };
  return finish(project.id, {
    ok: true,
    message:
      parsed.data.run.mode === "staging"
        ? "Staging is on: the next steps fetch no more than your limits."
        : "Production is on for the next steps.",
  });
}

/** Timed auto-approval: auto-answer routine gates after N seconds, or off. Read by the Brain's run loop. */
export async function saveAutoApprove(input: unknown): Promise<RequestResult> {
  const parsed = z.object({ projectId: z.uuid(), settings: autoApproveSchema }).safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const { supabase, project, ready } = await readyProject(parsed.data.projectId);
  if (!ready) return NOT_READY;
  const { error } = await supabase.from(TABLES.projects).update(autoApproveColumns(parsed.data.settings)).eq("id", project.id);
  if (error) {
    return {
      ok: false,
      error: error.message.includes("auto_approve_seconds")
        ? "The database update for auto-approval has not been applied (0017_auto_approve.sql)."
        : "The auto-approval setting could not be saved. Try again.",
    };
  }
  return finish(project.id, {
    ok: true,
    message: parsed.data.settings.enabled
      ? `Auto-approval is on: routine gates proceed after ${parsed.data.settings.seconds}s.`
      : "Auto-approval is off: every gate waits for a person.",
  });
}

/**
 * Changes the email and phone on one profile the Brain found. The Brain's calling and email
 * steps read these, so this decides who is actually contacted. Only a profile filed under this
 * project's own customer key can be changed.
 */
export async function updateContact(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = z
    .object({ projectId: z.uuid(), personId: z.number().int().positive(), contact: contactSchema })
    .safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const { project } = await requireProject(parsed.data.projectId);
  // Editable in both modes: Staging to point a trial at your own number/inbox, Production to correct a
  // wrong number or email before the Brain contacts the lead. The customer check below still scopes it
  // to this project's own profiles.
  const customer = await brainCustomerFor(project.id);
  if (!customer) return { ok: false, error: "This project has no Brain key yet." };

  const { data, error } = await createAdminClient()
    .from("quickicp_revenueos_client_people_data")
    .update(contactColumns(parsed.data.contact))
    .eq("id", parsed.data.personId)
    .eq("customer", customer) // never another customer's profile
    .select("id");
  if (error) return { ok: false, error: "The profile could not be saved. Try again." };
  if (!data?.length) return { ok: false, error: "This profile no longer exists." };

  revalidatePath(`/projects/${project.id}/execution`, "layout");
  return { ok: true };
}

/** Which calling account and caller line this customer's AI calls go out from. Secrets are never sent back. */
export async function saveCallerAccount(input: unknown): Promise<CallerSaveResult> {
  const parsed = z.object({ projectId: z.uuid(), caller: callerSchema }).safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const { user, project } = await requireProject(parsed.data.projectId);
  const result = await saveCaller(project.id, user.id, parsed.data.caller);
  await finish(project.id, result);
  return result; // shareFrom included: the project that already has this number
}

/**
 * Make one real test call to the signed-in person's own number, using THIS project's calling line.
 * No run, no task, no approval — a direct line check so they can set up and verify in one place.
 */
export async function testCallerLine(input: unknown): Promise<TestResult> {
  const parsed = z
    .object({
      projectId: z.uuid(),
      target: z.string(),
      name: z.string().max(80).optional(),
      useRealScript: z.boolean().optional(),
    })
    .safeParse(input);
  if (!parsed.success) return { ok: false, detail: "Enter your number in full international form, e.g. +9198XXXXXXXX." };
  await requireProject(parsed.data.projectId);
  return placeTestCall(parsed.data.projectId, parsed.data.target.trim(), {
    name: parsed.data.name,
    useRealScript: parsed.data.useRealScript,
  });
}

/** Send one test email from THIS project's sender account. (Email send path is not wired yet.) */
export async function testSenderEmail(input: unknown): Promise<TestResult> {
  const parsed = z.object({ projectId: z.uuid(), target: z.string() }).safeParse(input);
  if (!parsed.success) return { ok: false, detail: "Enter a valid email address." };
  await requireProject(parsed.data.projectId);
  return sendTestEmail(parsed.data.projectId, parsed.data.target.trim());
}

/**
 * Re-read whether each tool account was created / reused / failed from the Brain's ledger and save the
 * result, for the "Tool accounts" acknowledgement card. No external tool is called and nothing is sent.
 */
export async function refreshToolAccountStatus(
  input: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = z.object({ projectId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const { user, project } = await requireProject(parsed.data.projectId);
  const result = await refreshAccountStatus(project.id, user.id);
  if (!result.ok) return result;
  revalidatePath(`/projects/${project.id}/execution`, "layout");
  return { ok: true };
}

/**
 * The owner types this week's sign-ups (an own product's app counts them; the Brain cannot read it yet). Saved for
 * this week's Monday (India time, decided here, not by the browser); typing again replaces it. Owner only.
 */
export async function saveWeeklySignups(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = z
    .object({ projectId: z.uuid(), signups: z.number().int().min(0).max(MAX_SIGNUPS) })
    .safeParse(input);
  if (!parsed.success) return { ok: false, error: `Enter a whole number from 0 to ${MAX_SIGNUPS}.` };
  const { user, project } = await requireProject(parsed.data.projectId);
  if (project.owner_id !== user.id) return { ok: false, error: "Only the project owner can enter sign-ups." };
  if (!(await saveSignups(project.id, user.id, periods().monday, parsed.data.signups))) {
    return { ok: false, error: "That could not be saved. Ask an admin to run migration 0022, then try again." };
  }
  revalidatePath(`/projects/${project.id}/execution`, "layout");
  return { ok: true };
}
