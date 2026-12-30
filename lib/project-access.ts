import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { TABLES } from "@/lib/supabase/tables";
import { acceptInviteUrl, exactEmailPattern } from "@/lib/invite-link";

// Who may work on a project besides its owner: the salespeople the admin has given access to
// (revenueos_project_members, migration 0014). A member has the same full access as the owner.
// Reads and writes use the service-role client, AFTER the caller has checked the signed-in user is
// the project's owner (the admin). revenueos_profiles is own-row under RLS, so looking up a person
// by email also needs the service-role client.

/** A salesperson has full access (platform + CRM); a client has CRM read-only access only. */
export type ProjectRole = "salesperson" | "client";

export type ProjectMember = {
  userId: string;
  name: string;
  email: string;
  role: ProjectRole;
  addedAt: string;
};

type Result = { ok: true } | { ok: false; error: string };

const NOT_APPLIED =
  "The database update that adds project members has not been applied (supabase/migrations/0014_project_members.sql).";

/** The project's members (not the owner), oldest first, with their name and email. */
export async function loadProjectMembers(projectId: string): Promise<ProjectMember[]> {
  const admin = createAdminClient();
  const { data: rows } = await admin
    .from(TABLES.projectMembers)
    .select("user_id, role, added_at")
    .eq("project_id", projectId)
    .order("added_at", { ascending: true })
    .returns<{ user_id: string; role: ProjectRole; added_at: string }[]>();
  if (!rows?.length) return [];

  const { data: profiles } = await admin
    .from(TABLES.profiles)
    .select("id, full_name, email")
    .in(
      "id",
      rows.map((r) => r.user_id)
    )
    .returns<{ id: string; full_name: string | null; email: string | null }[]>();
  const byId = new Map((profiles ?? []).map((p) => [p.id, p]));

  return rows.map((r) => {
    const profile = byId.get(r.user_id);
    const email = (profile?.email ?? "").trim();
    return {
      userId: r.user_id,
      name: (profile?.full_name ?? "").trim() || email,
      email,
      role: r.role === "client" ? "client" : "salesperson",
      addedAt: r.added_at,
    };
  });
}

/**
 * What happened to the invitation email when access was given: `sent` (new account, Supabase emailed the invitation),
 * `resent` (they had been invited before and never accepted: a new invitation), `forgot` (they have an account, never
 * logged in, and Supabase will not invite a confirmed address again: they use "Forgot password" on the login page).
 * No `invite` = they have logged in before; access alone is enough.
 */
export type InviteOutcome = "sent" | "resent" | "forgot";

/**
 * What giving access did: `already` = they were a member with this same role, so nothing was saved (the owner is told
 * they already have access); `changedFrom` = they were a member with another role, now changed; neither = newly added.
 */
export type AccessResult = { ok: true; invite?: InviteOutcome; already?: ProjectRole; changedFrom?: ProjectRole };

/**
 * Gives a person access to the project by email. Sign-up is by invitation only: a person with no RevenueOS
 * account gets one now and Supabase emails them an invitation (custom SMTP); clicking it verifies the email and lets
 * them set a password (/accept-invite). `role` decides what kind of access: a salesperson gets the project + its CRM
 * workspace (full), a client gets the CRM workspace only, read-only.
 */
export async function addProjectMemberByEmail(
  projectId: string,
  ownerId: string,
  email: string,
  role: ProjectRole,
  origin: string
): Promise<AccessResult | { ok: false; error: string }> {
  const clean = email.trim().toLowerCase();
  if (!clean) return { ok: false, error: "Enter an email address." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return { ok: false, error: "Enter a valid email address." };

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from(TABLES.profiles)
    .select("id")
    .ilike("email", exactEmailPattern(clean))
    .maybeSingle<{ id: string }>();
  if (profile?.id === ownerId) return { ok: false, error: "That is the project owner, who already has access." };

  // Already a member? The same role again is refused (nothing saved, the owner is told); another role is a change.
  const { data: current } = profile
    ? await admin
        .from(TABLES.projectMembers)
        .select("role")
        .eq("project_id", projectId)
        .eq("user_id", profile.id)
        .maybeSingle<{ role: ProjectRole }>()
    : { data: null };
  const was: ProjectRole | undefined = current ? (current.role === "client" ? "client" : "salesperson") : undefined;

  const redirectTo = acceptInviteUrl(origin);
  let userId = profile?.id;
  let invite: InviteOutcome | undefined;
  if (!userId) {
    // New person: Supabase makes the account and emails the invitation (works with public sign-up switched off).
    const { data, error } = await admin.auth.admin.inviteUserByEmail(clean, { redirectTo });
    if (error || !data.user) return { ok: false, error: inviteProblem(error?.message) };
    userId = data.user.id;
    invite = "sent";
  } else {
    const { data } = await admin.auth.admin.getUserById(userId);
    if (data.user && !data.user.last_sign_in_at) {
      // Invited before and never accepted: Supabase sends a new invitation. A confirmed address cannot be invited
      // again: then they set a password with "Forgot password".
      const { error } = await admin.auth.admin.inviteUserByEmail(clean, { redirectTo });
      invite = error ? "forgot" : "resent";
    }
  }
  if (was === role) return invite ? { ok: true, already: was, invite } : { ok: true, already: was };

  const { error } = await admin
    .from(TABLES.projectMembers)
    .upsert({ project_id: projectId, user_id: userId, added_by: ownerId, role }, { onConflict: "project_id,user_id" });
  if (error) return { ok: false, error: error.message.includes(TABLES.projectMembers) ? NOT_APPLIED : "Could not give access. Try again." };
  return { ok: true, ...(invite && { invite }), ...(was && { changedFrom: was }) };
}

/** Why the invitation could not be sent, in words the owner can act on (Supabase's own words kept at the end). */
function inviteProblem(message: string | undefined): string {
  const said = (message ?? "").trim();
  if (/rate limit/i.test(said)) return "Too many emails were sent in a short time. Wait a few minutes and try again.";
  if (/sending|smtp|email/i.test(said))
    return `The invitation email could not be sent. Check the email (SMTP) settings in Supabase.${said ? ` (${said})` : ""}`;
  return `Could not create their account. Try again.${said ? ` (${said})` : ""}`;
}

/** Removes one member's access to the project. */
export async function removeProjectMember(projectId: string, userId: string): Promise<Result> {
  const { error } = await createAdminClient()
    .from(TABLES.projectMembers)
    .delete()
    .eq("project_id", projectId)
    .eq("user_id", userId);
  if (error) return { ok: false, error: "Could not remove access. Try again." };
  return { ok: true };
}
