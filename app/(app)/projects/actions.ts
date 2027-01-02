"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireProject, requireUser } from "@/lib/auth";
import { emailChangeProblem } from "@/lib/brain/client-email";
import { loadEmailLock } from "@/lib/brain/client-email-store";
import { emailAccountMade } from "@/lib/brain/credentials-store";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadExecution } from "@/lib/brain/read";
import { loadRequest } from "@/lib/brain/request-store";
import { ENGAGEMENT_TYPE, sameEmailWarning } from "@/lib/projects";
import { exactEmailPattern } from "@/lib/invite-link";
import { syncLoginAfterEdit } from "@/lib/brain/auth-admin";
import { editProjectSchema, newProjectSchema } from "@/lib/validation";
import { TABLES } from "@/lib/supabase/tables";

type DbClient = Awaited<ReturnType<typeof requireUser>>["supabase"];

/**
 * Whether this owner already has an active (non-archived) project with this name, compared without
 * case or surrounding space. `excludeId` leaves a project out of the check, so renaming to its own
 * name is allowed. Archived projects do not count, so a name can be reused after archiving the old one.
 */
async function nameTaken(supabase: DbClient, ownerId: string, name: string, excludeId?: string): Promise<boolean> {
  const target = name.trim().toLowerCase();
  if (!target) return false;
  const { data } = await supabase
    .from(TABLES.projects)
    .select("id, customer_name, archived_at")
    .eq("owner_id", ownerId)
    .is("archived_at", null)
    .returns<{ id: string; customer_name: string | null }[]>();
  return (data ?? []).some((p) => p.id !== excludeId && (p.customer_name ?? "").trim().toLowerCase() === target);
}

/**
 * Another active (not archived) project with this client email, any owner (the tool accounts clash
 * across owners too). Read with the server-side key; only the owner's own project is named.
 * `excludeId` leaves the project being edited out. Null = no other project uses it.
 */
async function emailUsedBy(ownerId: string, email: string, excludeId?: string): Promise<{ name: string | null } | null> {
  const { data } = await createAdminClient()
    .from(TABLES.projects)
    .select("id, owner_id, customer_name")
    .ilike("customer_email", exactEmailPattern(email.trim()))
    .is("archived_at", null)
    .returns<{ id: string; owner_id: string; customer_name: string | null }[]>();
  const others = (data ?? []).filter((p) => p.id !== excludeId);
  if (!others.length) return null;
  const own = others.find((p) => p.owner_id === ownerId);
  return { name: own ? own.customer_name ?? "another of your projects" : null };
}

/** The project type columns; a client project keeps no sign-up link. */
function typeColumns(projectType: "client" | "own_product", signupUrl: string | undefined) {
  return { project_type: projectType, signup_url: projectType === "own_product" ? signupUrl || null : null };
}

/** `sameEmailOk`: the person saw the "already used" warning and chose "Use it anyway". */
export async function createProject(
  input: unknown,
  sameEmailOk = false
): Promise<{ error: string } | { warning: string }> {
  const { supabase, user } = await requireUser();

  const parsed = newProjectSchema.safeParse(input);
  if (!parsed.success) return { error: "Please check the form and try again." };
  const { clientName, clientEmail, clientPassword, description, projectType, signupUrl } = parsed.data;

  // No two of this owner's active projects may share a name (case-insensitive). An archived project
  // does not block reusing its name; a different owner's project never clashes with this one.
  if (await nameTaken(supabase, user.id, clientName)) {
    return { error: `A project named “${clientName}” already exists. Choose a different name.` };
  }
  if (!sameEmailOk) {
    const other = await emailUsedBy(user.id, clientEmail);
    if (other) return { warning: sameEmailWarning(other.name) };
  }

  const { data, error } = await supabase
    .from(TABLES.projects)
    .insert({
      owner_id: user.id,
      customer_name: clientName,
      customer_email: clientEmail,
      engagement_type: ENGAGEMENT_TYPE,
      description: description || null,
      ...typeColumns(projectType, signupUrl),
    })
    .select("id")
    .single();
  if (error && /project_type|signup_url/.test(error.message)) {
    return { error: "The database update that adds the project type has not been applied (0021_project_type.sql)." };
  }
  if (error?.message?.includes("customer_email")) {
    return { error: "The database update that adds the customer email has not been applied (0005_project_customer_email.sql)." };
  }
  if (error || !data) return { error: "Could not create the project. Please try again." };

  // The password the client's tool workspaces are created with. Written with the server-side key
  // (the row has no browser policies). If it cannot be saved, the project is removed again rather
  // than left without one, so the person can simply try the form afresh.
  // email_user_email = the client email so the email tool opens the account under THIS project's own
  // email (not a connected mailbox's login); the Brain reads it via EMAIL_TOOL_USER_EMAIL.
  const { error: passwordError } = await createAdminClient()
    .from("revenueos_brain_accounts")
    .upsert(
      { project_id: data.id, updated_by: user.id, workspace_password: clientPassword, email_user_email: clientEmail },
      { onConflict: "project_id" }
    );
  if (passwordError) {
    await supabase.from(TABLES.projects).delete().eq("id", data.id);
    return {
      error: passwordError.message.includes("workspace_password")
        ? "The database update that adds the client password has not been applied (0013_workspace_password.sql)."
        : "Could not save the client password. Please try again.",
    };
  }

  redirect(`/projects/${data.id}`);
}

/**
 * Edits an existing project's client details. Owner only, like the Edit page. All fields, including
 * the password, are required; the Edit form pre-fills the current password (read back there for the
 * owner) so it is edited in place rather than retyped. The password lives in
 * revenueos_brain_accounts and is written with the server-side key, the same as on creation.
 * A changed email or password is put on the client's login too; `notice` = saved, but the login is not in step.
 */
export async function updateProject(
  projectId: unknown,
  input: unknown,
  sameEmailOk = false
): Promise<{ error: string } | { warning: string } | { ok: true; notice: string | null }> {
  if (typeof projectId !== "string") return { error: "Invalid request." };
  const { supabase, user, project } = await requireProject(projectId);
  if (project.owner_id !== user.id) return { error: "Only the project owner can edit this project." };

  const parsed = editProjectSchema.safeParse(input);
  if (!parsed.success) return { error: "Please check the form and try again." };
  const { clientName, clientEmail, clientPassword, description, projectType, signupUrl } = parsed.data;

  // Renaming must not collide with another of this owner's active projects (case-insensitive).
  if (await nameTaken(supabase, user.id, clientName, project.id)) {
    return { error: `A project named “${clientName}” already exists. Choose a different name.` };
  }
  // Only a changed email warns: re-saving the email the project already has never does.
  const emailChanged = clientEmail.trim().toLowerCase() !== (project.customer_email ?? "").trim().toLowerCase();
  if (emailChanged) {
    const lock = await loadEmailLock(project.id, true);
    if (!lock) return { error: "Could not check whether the client email may be changed. Nothing was saved. Try again." };
    const problem = emailChangeProblem(project.customer_email, clientEmail, lock);
    if (problem) return { error: problem };
  }
  if (emailChanged && !sameEmailOk) {
    const other = await emailUsedBy(user.id, clientEmail, project.id);
    if (other) return { warning: sameEmailWarning(other.name) };
  }

  const { error } = await supabase
    .from(TABLES.projects)
    .update({
      customer_name: clientName,
      customer_email: clientEmail,
      description: description || null,
      ...typeColumns(projectType, signupUrl),
    })
    .eq("id", project.id);
  if (error) {
    return {
      error: /project_type|signup_url/.test(error.message)
        ? "The database update that adds the project type has not been applied (0021_project_type.sql)."
        : error.message.includes("customer_email")
        ? "The database update that adds the customer email has not been applied (0005_project_customer_email.sql)."
        : "Could not save the changes. Please try again.",
    };
  }

  const { data: before } = await createAdminClient()
    .from("revenueos_brain_accounts")
    .select("workspace_password")
    .eq("project_id", project.id)
    .maybeSingle<{ workspace_password: string | null }>();
  // The email tool fixes an account's login when it is made and refuses any other: keep the one it was made with.
  const loginFixed = await emailAccountMade(project.id);
  const { error: passwordError } = await createAdminClient()
    .from("revenueos_brain_accounts")
    .upsert(
      {
        project_id: project.id,
        updated_by: user.id,
        workspace_password: clientPassword,
        ...(loginFixed ? {} : { email_user_email: clientEmail }),
      },
      { onConflict: "project_id" }
    );
  if (passwordError) {
    return {
      error: passwordError.message.includes("workspace_password")
        ? "The database update that adds the client password has not been applied (0013_workspace_password.sql)."
        : "Could not save the client password. Please try again.",
    };
  }

  // Only on a real change: renaming a project must not undo a password the client has set on the login since.
  const passwordChanged = before?.workspace_password !== clientPassword;
  const notice = emailChanged || passwordChanged ? await syncLoginAfterEdit(clientEmail, clientPassword, user.id) : null;

  revalidatePath("/projects");
  revalidatePath(`/projects/${project.id}`, "layout");
  return { ok: true, notice };
}

type ArchiveResult = { ok: true } | { ok: false; error: string };

const NOT_APPLIED =
  "The database update that adds archiving has not been applied (supabase/migrations/0006_project_archive.sql).";

/**
 * Moves a project out of the main list. Nothing is deleted. Refused while the Brain is working on
 * it: an archived project would keep running out of sight.
 */
export async function archiveProject(projectId: unknown): Promise<ArchiveResult> {
  if (typeof projectId !== "string") return { ok: false, error: "Invalid request." };
  const { supabase, project } = await requireProject(projectId);

  if (project.status === "plan_ready") {
    const [execution, request] = await Promise.all([loadExecution(project.id), loadRequest(project.id)]);
    const running = execution.state === "ok" && ["planning", "running", "waiting_human"].includes(execution.runs[0]?.status ?? "");
    if (running || request.view.active) {
      return { ok: false, error: "Execution is in progress for this customer. It must finish or be closed before archiving." };
    }
  }

  const { error } = await supabase
    .from(TABLES.projects)
    .update({ archived_at: new Date().toISOString() })
    .eq("id", project.id);
  if (error) return { ok: false, error: error.message.includes("archived_at") ? NOT_APPLIED : "Could not archive the project. Try again." };

  revalidatePath("/projects");
  revalidatePath(`/projects/${project.id}`, "layout");
  return { ok: true };
}

export async function restoreProject(projectId: unknown): Promise<ArchiveResult> {
  if (typeof projectId !== "string") return { ok: false, error: "Invalid request." };
  const { supabase, project } = await requireProject(projectId);

  const { error } = await supabase.from(TABLES.projects).update({ archived_at: null }).eq("id", project.id);
  if (error) return { ok: false, error: error.message.includes("archived_at") ? NOT_APPLIED : "Could not restore the project. Try again." };

  revalidatePath("/projects");
  revalidatePath(`/projects/${project.id}`, "layout");
  return { ok: true };
}
