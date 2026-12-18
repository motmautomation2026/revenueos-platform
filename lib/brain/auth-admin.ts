import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

// Service-role helper for the one thing the Credentials "Change password" action needs that PostgREST
// cannot do: reset a Supabase auth.users login password. The platform, the Landing Page tool and the
// pSEO tool all sign in against this SAME shared auth.users, so resetting the one login for a project's
// customer_email re-aligns all three at once (the external Email / WhatsApp / Calls tools are separate
// and re-synced by their own APIs). Callers must already have checked the signed-in user owns the project.

export type LoginResetResult = "updated" | "not_found" | "error";

/** Find the auth user by email (case-insensitive), one page at a time. The user base is small. */
async function findUserId(email: string): Promise<string | null> {
  const admin = createAdminClient();
  const target = email.trim().toLowerCase();
  if (!target) return null;
  // Cap the scan so a large base can never loop forever; 50 pages x 200 = 10k users.
  for (let page = 1; page <= 50; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const users = data?.users ?? [];
    const match = users.find((u) => (u.email ?? "").trim().toLowerCase() === target);
    if (match) return match.id;
    if (users.length < 200) break; // last page
  }
  return null;
}

/**
 * Reset the login password for the account whose email is `email`. Returns "not_found" when no such
 * login exists yet (then the tool creates it with the new workspace_password on first provision — no
 * error), "updated" on success, "error" on failure. Never throws to the caller.
 */
export async function resetLoginPassword(email: string, newPassword: string): Promise<LoginResetResult> {
  try {
    const id = await findUserId(email);
    if (!id) return "not_found";
    const { error } = await createAdminClient().auth.admin.updateUserById(id, { password: newPassword });
    return error ? "error" : "updated";
  } catch {
    return "error";
  }
}
