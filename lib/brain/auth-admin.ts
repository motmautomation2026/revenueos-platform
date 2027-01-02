import "server-only";
import type { User } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { TABLES } from "@/lib/supabase/tables";
import { exactEmailPattern } from "@/lib/invite-link";
import { isSignUp, loginOwner, type LoginOwner } from "@/lib/brain/login-owner";

// Service-role helpers for a project's client login. The platform, the Landing Page tool and the pSEO tool all sign in
// against this SAME shared auth.users, so setting the one login for a project's customer_email re-aligns all three at
// once (the external Email / WhatsApp / Calls tools are separate and re-synced by their own APIs).
//
// The client email is typed in by the project's owner and can be ANYONE's address, so a password is only ever set
// through `checkLogin`, which tells a client's tool login from a person's own account. Callers must already have
// checked that the signed-in user owns the project.

export type LoginCheck = { state: "none" } | { state: "error" } | { state: LoginOwner; id: string };

/** Find the auth user by email (case-insensitive), one page at a time. The user base is small. */
async function findUser(email: string): Promise<User | null> {
  const admin = createAdminClient();
  const target = email.trim().toLowerCase();
  if (!target) return null;
  // Cap the scan so a large base can never loop forever; 50 pages x 200 = 10k users.
  for (let page = 1; page <= 50; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const users = data?.users ?? [];
    const match = users.find((u) => (u.email ?? "").trim().toLowerCase() === target);
    if (match) return match;
    if (users.length < 200) break; // last page
  }
  return null;
}

/** The rows of a query; a failed read throws, so a check that could not be made never counts as "nobody's". */
async function rows<T>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as T[];
}

/** Whose login this email is, seen from a project of `ownerId`. "none" = no login yet. Never throws. */
export async function checkLogin(email: string, ownerId: string): Promise<LoginCheck> {
  try {
    const login = await findUser(email);
    if (!login) return { state: "none" };
    const db = createAdminClient();
    const [owned, member, sameEmail, landing, pseo] = await Promise.all([
      rows(db.from(TABLES.projects).select("id").eq("owner_id", login.id).limit(1)),
      rows(db.from(TABLES.projectMembers).select("project_id").eq("user_id", login.id).limit(1)),
      rows<{ owner_id: string }>(
        db
          .from(TABLES.projects)
          .select("owner_id")
          .ilike("customer_email", exactEmailPattern(email.trim()))
          .is("archived_at", null)
      ),
      rows<{ client_reference: string }>(db.from("landingpage_accounts").select("client_reference").eq("user_id", login.id)),
      rows<{ client_reference: string }>(db.from("pseo_accounts").select("client_reference").eq("user_id", login.id)),
    ]);
    const refs = [...new Set([...landing, ...pseo].map((r) => r.client_reference))];
    const linked = refs.length
      ? await rows<{ owner_id: string; brain_customer_key: string }>(
          db.from(TABLES.projects).select("owner_id, brain_customer_key").in("brain_customer_key", refs)
        )
      : [];
    const state = loginOwner({
      loginId: login.id,
      ownerId,
      ownsProject: owned.length > 0,
      isMember: member.length > 0,
      invited: Boolean(login.invited_at),
      signedUp: isSignUp(login.user_metadata),
      clientOfOwners: sameEmail.map((p) => p.owner_id),
      linkedOwners: refs.map((ref) => linked.find((p) => p.brain_customer_key === ref)?.owner_id ?? null),
    });
    return { state, id: login.id };
  } catch (error) {
    console.error("[login] could not check whose login a client email is:", (error as { message?: string })?.message ?? error);
    return { state: "error" };
  }
}

/**
 * Whether this password already opens the login. "unknown" = the login service did not say (down, busy): never to be
 * read as a wrong password. Uses a client of its own, and ends the session it made.
 */
export async function passwordOpens(email: string, password: string): Promise<"yes" | "no" | "unknown"> {
  try {
    const client = createAdminClient();
    const { data, error } = await client.auth.signInWithPassword({ email: email.trim(), password });
    if (error?.code === "invalid_credentials") return "no";
    if (error || !data.session) return "unknown";
    await client.auth.signOut({ scope: "local" }).catch(() => undefined);
    return "yes";
  } catch {
    return "unknown";
  }
}

/** Set the password of a login `checkLogin` found to be the client's (or the owner's own). Never throws. */
export async function setLoginPassword(check: LoginCheck, newPassword: string): Promise<boolean> {
  if (check.state !== "client" && check.state !== "own") return false;
  try {
    const { error } = await createAdminClient().auth.admin.updateUserById(check.id, { password: newPassword });
    if (error) console.error("[login] could not set a client login's password:", error.message);
    return !error;
  } catch {
    return false;
  }
}

/**
 * After the Edit page saved a new client email or password: put the password on the client's login too. Returns what
 * the owner must know, or null when all is in step. The owner's OWN login is never changed from here (the Edit page
 * does not say it would): only "Change password" does that.
 */
export async function syncLoginAfterEdit(email: string, password: string, ownerId: string): Promise<string | null> {
  const check = await checkLogin(email, ownerId);
  if (check.state === "none") return null; // the tool makes it with this password on first use
  const opens = check.state === "error" ? "unknown" : await passwordOpens(email, password);
  if (opens === "yes") return null;
  if (check.state !== "client" && opens === "unknown") {
    return "The client's login could not be checked just now. If Landing Page or SEO Pages can't open it, set the password again in Credentials > Login and password.";
  }
  if (check.state === "someone_else") {
    return "This client email is another person's login with a different password, so Landing Page and SEO Pages can't open it. Enter that login's password, or use a different client email.";
  }
  if (check.state === "own") {
    return "This client email is your own login, and its password was not changed. To use the new password for it, go to Credentials > Login and password.";
  }
  if (await setLoginPassword(check, password)) return null;
  return "The client's login could not be updated. Set the password again in Credentials > Login and password.";
}
