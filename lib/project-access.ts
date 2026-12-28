import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { TABLES } from "@/lib/supabase/tables";
import { inviteLink } from "@/lib/invite-link";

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
 * Gives a person access to the project by email. Sign-up is by invitation only: a person with no
 * RevenueOS account gets one now, and `inviteLink` is the one-time link the owner sends them to set a
 * password. A person who has an account but never logged in gets a fresh link (the old one may have expired).
 * `role` decides what kind of access: a salesperson gets the project + its CRM workspace (full),
 * a client gets the CRM workspace only, read-only.
 */
export async function addProjectMemberByEmail(
  projectId: string,
  ownerId: string,
  email: string,
  role: ProjectRole,
  origin: string
): Promise<{ ok: true; inviteLink?: string } | { ok: false; error: string }> {
  const clean = email.trim().toLowerCase();
  if (!clean) return { ok: false, error: "Enter an email address." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return { ok: false, error: "Enter a valid email address." };

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from(TABLES.profiles)
    .select("id")
    .ilike("email", clean)
    .maybeSingle<{ id: string }>();
  if (profile?.id === ownerId) return { ok: false, error: "That is the project owner, who already has access." };

  let userId = profile?.id;
  let link: string | undefined;
  if (!userId) {
    // New person: the account is made here (works with public sign-up switched off).
    const { data, error } = await admin.auth.admin.generateLink({ type: "invite", email: clean });
    if (error || !data.user) return { ok: false, error: "Could not create their account. Try again." };
    userId = data.user.id;
    link = inviteLink(origin, data.properties.hashed_token, "invite");
  } else {
    const { data } = await admin.auth.admin.getUserById(userId);
    if (data.user && !data.user.last_sign_in_at) {
      const { data: again } = await admin.auth.admin.generateLink({ type: "recovery", email: clean });
      if (again?.properties?.hashed_token) link = inviteLink(origin, again.properties.hashed_token, "recovery");
    }
  }

  const { error } = await admin
    .from(TABLES.projectMembers)
    .upsert({ project_id: projectId, user_id: userId, added_by: ownerId, role }, { onConflict: "project_id,user_id" });
  if (error) return { ok: false, error: error.message.includes(TABLES.projectMembers) ? NOT_APPLIED : "Could not give access. Try again." };
  return link ? { ok: true, inviteLink: link } : { ok: true };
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
