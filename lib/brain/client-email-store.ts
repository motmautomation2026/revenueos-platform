import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { TABLES } from "@/lib/supabase/tables";
import { loadAccountStatus } from "./account-status";
import { emailLock, type EmailLock, type MadeAccount } from "./client-email";
import { emailAccountMade } from "./credentials-store";
import { waAccount } from "./whatsapp-tool";

/**
 * Which of the project's OWN tool accounts exist, and with which login. null = could not be read: never "none".
 * `askWhatsApp`: also ask the WhatsApp tool (a live call, so only when a change is really being saved).
 */
export async function loadEmailLock(projectId: string, askWhatsApp = false): Promise<EmailLock | null> {
  const db = createAdminClient();
  const [project, account] = await Promise.all([
    db.from(TABLES.projects).select("customer_email, brain_customer_key").eq("id", projectId).maybeSingle<{ customer_email: string | null; brain_customer_key: string | null }>(),
    db.from("revenueos_brain_accounts").select("email_client_reference, email_user_email, calls_client_reference").eq("project_id", projectId).maybeSingle<{
      email_client_reference: string | null;
      email_user_email: string | null;
      calls_client_reference: string | null;
    }>(),
  ]);
  if (project.error || account.error || !project.data) return null;
  const key = project.data.brain_customer_key?.trim();
  if (!key) return emailLock(project.data.customer_email, []);

  const login = (table: string) => db.from(table).select("email").eq("client_reference", key).maybeSingle<{ email: string | null }>();
  const [status, emailMade, landing, seo, wa] = await Promise.all([
    loadAccountStatus(projectId),
    emailAccountMade(projectId),
    login("landingpage_accounts"),
    login("pseo_accounts"),
    askWhatsApp ? waAccount(key) : null,
  ]);
  if (!status.available || landing.error || seo.error) return null;

  // An account shared from another project has its own login: this project's email says nothing about it.
  const own = (reference: string | null | undefined) => !reference?.trim() || reference.trim() === key;
  const used = (tool: "email" | "calls") => status[tool].status === "created" || status[tool].status === "reused";
  const accounts: MadeAccount[] = [];
  if (own(account.data?.email_client_reference) && (emailMade || used("email"))) {
    accounts.push({ tool: "Email", email: account.data?.email_user_email ?? null });
  }
  if (own(account.data?.calls_client_reference) && used("calls")) accounts.push({ tool: "AI calls", email: null });
  if (wa?.exists) accounts.push({ tool: "WhatsApp", email: wa.email });
  if (landing.data) accounts.push({ tool: "Landing Page", email: landing.data.email });
  if (seo.data) accounts.push({ tool: "SEO Pages", email: seo.data.email });
  return emailLock(project.data.customer_email, accounts);
}
