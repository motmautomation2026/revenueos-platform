import "server-only";
import { loadAccounts } from "./account-store";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadSender } from "./sender-store";
import { loadChannels } from "./channels-store";
import { hasStoredMailbox, withCallSecrets } from "./credentials-store";
import { brainCustomerFor } from "./read";
import { noSenderProblem } from "./requests";
import { CHANNEL_CODES, OUTREACH_CHANNELS } from "@/lib/checklist-channels";

/**
 * What a customer still needs before the Brain can run it. The Brain's own setup check demands
 * an email account and a calling account for every customer.
 *   email   ready when the sender details are complete (a new account is created with the first
 *           campaign), or when an existing account is given under Tool accounts
 *   calls   ready when an existing calling account is used, or the project has a customer email
 *           (its own account is opened with it) AND its own caller line (the number calls are made
 *           from), set on the Calls page
 * A channel the customer has not ticked (checklist item CHANNELS) is never a gap: Email unticked skips the
 * sender check, AI calls unticked the calling-account check.
 * nothingCanSend (never-block, Build 2): "Nothing can send yet: connect ..." only when NO ticked channel has a sender
 * (email ready, a WhatsApp phone linked, calls ready); one ticked channel without one only waits.
 */
export async function loadSetupGaps(
  projectId: string
): Promise<{ email: boolean; calls: boolean; known: boolean; nothingCanSend: string | null }> {
  const [accounts, sender, { channels }] = await Promise.all([
    loadAccounts(projectId),
    loadSender(projectId),
    loadChannels(projectId),
  ]);
  if (!accounts.available) return { email: false, calls: false, known: false, nothingCanSend: null };
  const existingEmailAccount = !accounts.view.missing.some((label) => label.startsWith("Email:"));
  // A mailbox on the Credentials tab, or the old checklist sender details (fallback), with the customer email.
  const senderReady =
    sender.available && (sender.view.missing.length === 0 || (!!sender.view.loginEmail && (await hasStoredMailbox(projectId))));
  const email = channels.includes("Email") && !(existingEmailAccount || senderReady);
  const calls =
    channels.includes("AI calls") &&
    accounts.view.missing.some((label) => label.startsWith("Calls:")) &&
    !(sender.available && sender.view.loginEmail && (await hasCallerLine(projectId)));
  // Only an all-zero answer blocks, so the WhatsApp phones are read only when nothing else can send.
  const ticked = OUTREACH_CHANNELS.filter((label) => channels.includes(label));
  const ready: Record<string, boolean> = { Email: !email, "AI calls": !calls };
  if (ticked.includes("WhatsApp") && !ticked.some((label) => ready[label])) ready.WhatsApp = await hasPhone(projectId);
  const capacity = Object.fromEntries(ticked.map((label) => [CHANNEL_CODES[label], ready[label] ? 1 : 0]));
  return { email, calls, known: true, nothingCanSend: noSenderProblem(capacity)[0] ?? null };
}

/** True when the project has a linked (or linking) WhatsApp phone, as the Brain counts them. Unreadable = true. */
async function hasPhone(projectId: string): Promise<boolean> {
  const customer = await brainCustomerFor(projectId);
  if (!customer) return false;
  const { data, error } = await createAdminClient()
    .from("whatsapp_devices")
    .select("status")
    .eq("client_reference", customer)
    .returns<{ status: string | null }[]>();
  if (error) return true;
  return (data ?? []).some((device) => ["connected", "pending", "connecting"].includes(device.status ?? ""));
}

/** True when the project's own caller line is complete. Also true before 0009_caller_line.sql is applied, so nothing is blocked by it. */
async function hasCallerLine(projectId: string): Promise<boolean> {
  const { data: row, error } = await createAdminClient()
    .from("revenueos_brain_accounts")
    .select("calls_vobiz_auth_id, calls_vobiz_auth_token, calls_did")
    .eq("project_id", projectId)
    .maybeSingle<Record<string, string | null>>();
  if (error) return true;
  const data = await withCallSecrets(projectId, row);
  return !!(data?.calls_vobiz_auth_id?.trim() && data.calls_vobiz_auth_token?.trim() && data.calls_did?.trim());
}
