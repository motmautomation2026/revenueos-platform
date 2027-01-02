"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireProject } from "@/lib/auth";
import { credentialsHref, mailboxSchema } from "@/lib/credentials";
import { SENDER_STYLE } from "@/lib/checklist-sender";
import {
  ensureEmailAccount,
  markRealismStale,
  removeMailbox,
  saveEmailStyle,
  saveSendingLimits,
  syncEmailAccountPassword,
  testAndConnectMailbox,
} from "@/lib/brain/credentials-store";
import { sendingLimitsSchema } from "@/lib/sending-limits";
import { createAdminClient } from "@/lib/supabase/admin";
import { brainCustomerFor } from "@/lib/brain/read";
import { checkLogin, passwordOpens, setLoginPassword } from "@/lib/brain/auth-admin";
import { LOGIN_NOT_YOURS } from "@/lib/brain/login-owner";
import { loadLandingCredentials } from "@/lib/brain/landingpage";
import { lpEnsureAccount } from "@/lib/brain/landingpage-tool";
import { loadPseoCredentials } from "@/lib/brain/pseo";
import { psEnsureAccount } from "@/lib/brain/pseo-tool";
import { loadWhatsApp, loadWaCredentials } from "@/lib/brain/whatsapp";
import { loadChannels } from "@/lib/brain/channels-store";
import { DETACH_TOOLS } from "@/lib/brain/detach";
import { detachAccount } from "@/lib/brain/detach-store";
import { loadDetached } from "@/lib/brain/detached";
import { startToolAccounts, type ToolAccountsResult } from "@/lib/brain/tool-accounts";
import { waEnsureAccount } from "@/lib/brain/whatsapp-tool";

// The Credentials tab: owner only. Passwords come in here and go only to the encrypted store and the email tool.

type Result = { ok: true; message: string } | { ok: false; error: string };

async function ownedProject(projectId: string) {
  const { user, project } = await requireProject(projectId);
  return project.owner_id === user.id ? { user, project } : null;
}

const NOT_OWNER: Result = { ok: false, error: "Only the project owner can change credentials." };

/** Test & connect a mailbox (new, or `id` to edit one: an empty password keeps the saved one). */
export async function connectMailbox(input: unknown): Promise<Result> {
  const id = (input as { id?: unknown } | null)?.id;
  const parsed = z
    .object({ projectId: z.uuid(), id: z.uuid().optional(), mailbox: mailboxSchema(typeof id !== "string") })
    .safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const owned = await ownedProject(parsed.data.projectId);
  if (!owned) return NOT_OWNER;
  const result = await testAndConnectMailbox(owned.project.id, owned.user.id, parsed.data.mailbox, parsed.data.id);
  if (result.ok) revalidatePath(`/projects/${owned.project.id}`, "layout");
  return result;
}

export async function disconnectMailbox(input: unknown): Promise<Result> {
  const parsed = z.object({ projectId: z.uuid(), id: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const owned = await ownedProject(parsed.data.projectId);
  if (!owned) return NOT_OWNER;
  const result = await removeMailbox(owned.project.id, owned.user.id, parsed.data.id);
  if (result.ok) revalidatePath(`/projects/${owned.project.id}`, "layout");
  return result;
}

export async function chooseEmailStyle(input: unknown): Promise<Result> {
  const parsed = z
    .object({ projectId: z.uuid(), style: z.enum(Object.values(SENDER_STYLE) as [string, ...string[]]) })
    .safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const owned = await ownedProject(parsed.data.projectId);
  if (!owned) return NOT_OWNER;
  const result = await saveEmailStyle(owned.project.id, parsed.data.style as (typeof SENDER_STYLE)[keyof typeof SENDER_STYLE]);
  if (result.ok) revalidatePath(`/projects/${owned.project.id}`, "layout");
  return result;
}

/** The owner's Sending limits (email per mailbox per day, WhatsApp per phone per day, skip warm-up). */
export async function saveLimits(input: unknown): Promise<Result> {
  const parsed = z.object({ projectId: z.uuid(), limits: sendingLimitsSchema }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Enter whole numbers within the allowed range." };
  const owned = await ownedProject(parsed.data.projectId);
  if (!owned) return NOT_OWNER;
  const result = await saveSendingLimits(owned.project.id, parsed.data.limits);
  if (result.ok) revalidatePath(`/projects/${owned.project.id}`, "layout");
  return result;
}

const changeSchema = z.object({
  projectId: z.uuid(),
  // Same rule as a project's client password (lib/validation.ts).
  newPassword: z.string().min(8, "Use at least 8 characters").max(72, "Use at most 72 characters"),
});

/**
 * Change the project's master/login password — the customer_email + workspace_password pair every tool provisions its
 * account from. Owner only. Steps, each independent and reported; only the DB write is fatal:
 *  1. workspace_password column (what the Brain and new provisions use).
 *  2. the shared Supabase auth.users login (fixes platform login + Landing + pSEO sign-in in one reset).
 *  3. best-effort re-sync to the external tools (Email, WhatsApp) with the new password.
 * Refused before anything is saved when the client email is another person's login (`checkLogin`), unless the password
 * typed is the one that login already has.
 * No secret is ever returned to the browser.
 */
export async function changeProjectPassword(input: unknown): Promise<Result> {
  const parsed = changeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the password and try again." };
  const owned = await ownedProject(parsed.data.projectId);
  if (!owned) return { ok: false, error: "Only the project owner can change the password." };
  const { user, project } = owned;
  const { newPassword } = parsed.data;

  const login = (project.customer_email ?? "").trim();
  const check = login ? await checkLogin(login, user.id) : null;
  const opens = check?.state === "someone_else" ? await passwordOpens(login, newPassword) : null;
  if (check?.state === "error" || opens === "unknown") {
    return { ok: false, error: "Could not check the login. Nothing was changed. Try again." };
  }
  if (opens === "no") return { ok: false, error: LOGIN_NOT_YOURS };

  const admin = createAdminClient();

  // 1. workspace_password — the one write that must succeed.
  const { error } = await admin
    .from("revenueos_brain_accounts")
    .upsert({ project_id: project.id, updated_by: user.id, workspace_password: newPassword }, { onConflict: "project_id" });
  if (error) {
    return {
      ok: false,
      error: error.message.includes("workspace_password")
        ? "The database update that adds the client password has not been applied (0013_workspace_password.sql)."
        : "Could not save the new password. Nothing was changed. Try again.",
    };
  }

  const ref = await brainCustomerFor(project.id);
  const steps: string[] = ["Password saved"];

  // 2. Shared login reset (platform + Landing + pSEO all sign in against this one auth user).
  if (check?.state === "none") steps.push("Login: created on first use");
  else if (check?.state === "someone_else") steps.push("Login: already has this password");
  else if (check) {
    const updated = await setLoginPassword(check, newPassword);
    steps.push(
      !updated
        ? "Login: couldn't update — retry"
        : check.state === "own"
          ? "Your own login updated (platform, Landing, pSEO)"
          : "Login updated (platform, Landing, pSEO)"
    );
  }

  // 3. Best-effort external re-sync. Each is independent; a failure never blocks the change. Every one of them would
  // make a missing account, so not for a detached one.
  const detached = (await loadDetached(project.id).catch(() => null))?.tools;
  if (!detached) steps.push("Tools: couldn't check — change the password again");
  try {
    const email = !detached || detached.email ? "skipped" : await syncEmailAccountPassword(project.id, newPassword);
    if (email !== "skipped") steps.push(`Email tool: ${email === "updated" ? "ok" : email}`);
  } catch {
    steps.push("Email tool: couldn't update");
  }

  if (ref && login && detached && !detached.landing) {
    try {
      const lp = await lpEnsureAccount(ref, login, newPassword);
      steps.push(`Landing: ${lp.exists ? "ok" : lp.known ? "not set up" : "unreachable"}`);
    } catch {
      steps.push("Landing: couldn't update");
    }
  }
  if (ref && login && detached && !detached.seo) {
    try {
      const ps = await psEnsureAccount(ref, login, newPassword);
      steps.push(`pSEO: ${ps.exists ? "ok" : ps.known ? "not set up" : "unreachable"}`);
    } catch {
      steps.push("pSEO: couldn't update");
    }
  }

  try {
    const wa = detached && !detached.whatsapp ? await loadWhatsApp(project.id) : null;
    if (wa?.clientReference) {
      const creds = await loadWaCredentials(project.id);
      const account = await waEnsureAccount(wa.clientReference, creds.email ?? login, newPassword);
      steps.push(`WhatsApp: ${account.known ? "ok" : "unreachable"}`);
    }
  } catch {
    steps.push("WhatsApp: couldn't update");
  }

  await markRealismStale(project.id);
  revalidatePath(credentialsHref(project.id));
  return { ok: true, message: steps.join(" · ") };
}

/** Credentials was opened with an Email / Landing Page / SEO account missing: make them (the page itself does WhatsApp's). Owner only. */
export async function prepareToolAccounts(input: unknown): Promise<({ ok: true } & ToolAccountsResult) | { ok: false; error: string }> {
  const parsed = z.object({ projectId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const owned = await ownedProject(parsed.data.projectId);
  if (!owned) return { ok: false, error: "Only the project owner can change credentials." };
  const { channels } = await loadChannels(owned.project.id);
  const result = await startToolAccounts(owned.project.id, channels.filter((c) => c !== "WhatsApp"), 20_000);
  return { ok: true, ...result };
}

/** End the link between the project and its own account in one tool. Owner only. */
export async function detachToolAccount(input: unknown): Promise<Result> {
  const parsed = z.object({ projectId: z.uuid(), tool: z.enum(DETACH_TOOLS) }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const owned = await ownedProject(parsed.data.projectId);
  if (!owned) return NOT_OWNER;
  const result = await detachAccount(owned.project.id, owned.user.id, parsed.data.tool);
  revalidatePath(`/projects/${owned.project.id}`, "layout");
  return result;
}

/** Make the project's email-tool account by hand, before any mailbox. Owner only. */
export async function createEmailAccount(input: unknown): Promise<Result> {
  const parsed = z.object({ projectId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const owned = await ownedProject(parsed.data.projectId);
  if (!owned) return NOT_OWNER;
  const { problem } = await ensureEmailAccount(owned.project.id);
  revalidatePath(credentialsHref(owned.project.id));
  return problem ? { ok: false, error: problem } : { ok: true, message: "Email account ready. Now add a mailbox." };
}

/** Create / connect the project's Landing Page account from its own email + password. Owner only. */
export async function ensureLandingAccount(input: unknown): Promise<Result> {
  const parsed = z.object({ projectId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const owned = await ownedProject(parsed.data.projectId);
  if (!owned) return NOT_OWNER;
  const ref = await brainCustomerFor(owned.project.id);
  if (!ref) return { ok: false, error: "This project has no Brain key yet. Ask the administrator." };
  const { email, password } = await loadLandingCredentials(owned.project.id);
  if (!email) return { ok: false, error: "Add the customer's email on the project's Edit page first." };
  const account = await lpEnsureAccount(ref, email, password);
  revalidatePath(credentialsHref(owned.project.id));
  if (account.exists) return { ok: true, message: `Landing Page account ready (${account.email ?? email}).` };
  if (!account.known) return { ok: false, error: "The Landing Page tool didn't answer. Try again." };
  return { ok: false, error: account.problem ?? "The account couldn't be created. Try again." };
}

/** Create / connect the project's pSEO account from its own email + password. Owner only. */
export async function ensurePseoAccount(input: unknown): Promise<Result> {
  const parsed = z.object({ projectId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const owned = await ownedProject(parsed.data.projectId);
  if (!owned) return NOT_OWNER;
  const ref = await brainCustomerFor(owned.project.id);
  if (!ref) return { ok: false, error: "This project has no Brain key yet. Ask the administrator." };
  const { email, password } = await loadPseoCredentials(owned.project.id);
  if (!email) return { ok: false, error: "Add the customer's email on the project's Edit page first." };
  const account = await psEnsureAccount(ref, email, password);
  revalidatePath(credentialsHref(owned.project.id));
  if (account.exists) return { ok: true, message: `pSEO account ready (${account.email ?? email}).` };
  if (!account.known) return { ok: false, error: "The pSEO tool didn't answer. Try again." };
  return { ok: false, error: account.problem ?? "The account couldn't be created. Try again." };
}
