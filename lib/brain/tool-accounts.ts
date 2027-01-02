import "server-only";
import { after } from "next/server";
import { LANDING_CHANNEL, type Channel } from "@/lib/checklist-channels";
import { createAdminClient } from "@/lib/supabase/admin";
import { TABLES } from "@/lib/supabase/tables";
import { ensureEmailAccount } from "./credentials-store";
import { loadDetached } from "./detached";
import { lpEnsureAccount } from "./landingpage-tool";
import { psEnsureAccount } from "./pseo-tool";
import { brainCustomerFor } from "./read";
import { waEnsureAccount } from "./whatsapp-tool";

// The tool accounts that need nothing but the project's own email + password are made before anybody is asked to set
// something up: when the checklist is submitted, when a channel is ticked later, and when Credentials is opened.
// Not here:
//   an account the owner detached: only the owner makes that one again.
//   AI calls  the calling tool has no request that only makes an account: the first test call or campaign does.

export type ToolAccountsResult = {
  /** One line per tool that has no account now, in plain words; [] = every one is there. */
  problems: string[];
  /** The tools did not all answer within the wait; the work goes on. */
  pending: boolean;
};

/** Makes the missing accounts of the ticked channels. Safe to repeat. Never throws. */
export async function makeToolAccounts(projectId: string, channels: readonly Channel[]): Promise<string[]> {
  if (!channels.some((c) => c !== "AI calls")) return [];
  try {
    const { tools: detached } = await loadDetached(projectId);
    const whatsapp = channels.includes("WhatsApp") && !detached.whatsapp;
    const landing = channels.includes(LANDING_CHANNEL) && !detached.landing;
    const seo = channels.includes(LANDING_CHANNEL) && !detached.seo;
    const mail = channels.includes("Email") && !detached.email;
    if (!whatsapp && !landing && !seo && !mail) return [];
    const [ref, { email, password }] = await Promise.all([brainCustomerFor(projectId), readLogin(projectId)]);
    if (!ref) return ["This project has no Brain key yet. Ask the administrator."];
    if (!email?.trim() || !password) {
      return ["The client's email or password is missing. Add it on the project's Edit page: the tool accounts are made with it."];
    }

    const line = (tool: string, account: { exists: boolean; known: boolean }, problem?: string | null) =>
      account.exists ? null : `${tool}: ${account.known ? (problem ?? "The account could not be created.") : "The tool did not answer. Try again in a minute."}`;

    const [wa, shared] = await Promise.all([
      whatsapp ? waEnsureAccount(ref, email, password).then((a) => line("WhatsApp", a, a.error)) : null,
      sharedLogin(),
    ]);
    return [wa, ...shared].filter((text) => text !== null);

    // One after the other: these tools use the same login, and two at once would both try to create it.
    async function sharedLogin(): Promise<(string | null)[]> {
      const lines: (string | null)[] = [];
      if (landing) {
        const lp = await lpEnsureAccount(ref!, email, password);
        lines.push(line("Landing Page", lp, lp.problem));
      }
      if (seo) {
        const ps = await psEnsureAccount(ref!, email, password);
        lines.push(line("SEO Pages", ps, ps.problem));
      }
      if (mail) {
        const made = await ensureEmailAccount(projectId);
        lines.push(made.problem && !made.skipped ? `Email: ${made.problem}` : null);
      }
      return lines;
    }
  } catch (error) {
    console.error("[tool accounts]", projectId, error instanceof Error ? error.message : error);
    return ["The tool accounts could not be checked. Open Credentials to try again."];
  }
}

/** The project's client email + password. Throws when unreadable: that is not "missing". */
async function readLogin(projectId: string): Promise<{ email: string | null; password: string | null }> {
  const db = createAdminClient();
  const [project, account] = await Promise.all([
    db.from(TABLES.projects).select("customer_email").eq("id", projectId).maybeSingle<{ customer_email: string | null }>(),
    db.from("revenueos_brain_accounts").select("workspace_password").eq("project_id", projectId).maybeSingle<{ workspace_password: string | null }>(),
  ]);
  const error = project.error ?? account.error;
  if (error) throw new Error(error.message);
  return { email: project.data?.customer_email ?? null, password: account.data?.workspace_password ?? null };
}

/** The same, waiting at most `waitMs` for the outcome: a slow tool never holds up the person; the work still finishes. */
export async function startToolAccounts(projectId: string, channels: readonly Channel[], waitMs: number): Promise<ToolAccountsResult> {
  const work = makeToolAccounts(projectId, channels);
  after(() => work);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), waitMs);
  });
  const problems = await Promise.race([work, late]);
  clearTimeout(timer);
  return { problems: problems ?? [], pending: problems === null };
}
