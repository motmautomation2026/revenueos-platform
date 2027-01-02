import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { TABLES } from "@/lib/supabase/tables";
import { SENDER_SECURITY } from "@/lib/checklist-sender";
import { credentialsKey, decryptSecret, encryptSecret } from "@/lib/credentials-crypto";
import { setDetached } from "./detached";
import { emailCeiling, readLimits, whatsappCeiling, type Ceiling, type SendingLimits } from "@/lib/sending-limits";
import {
  CALL_ADDRESS,
  emailAccountIdentity,
  emailAccountLink,
  CALL_SECRET_COLUMNS,
  mergeCallSecrets,
  smtpBlock,
  withStoredSecrets,
  type CallSecrets,
  type CredentialStatus,
  type EmailStyle,
  type MailboxHold,
  type MailboxInput,
  type MailboxPublic,
  type MailboxView,
} from "@/lib/credentials";

// The project's sending credentials (revenueos_project_credentials, 0023). Service-role client, and only after the
// caller has checked that the signed-in user OWNS the project. Secrets are encrypted with CREDENTIALS_KEY before they
// are written and decrypted only to hand them to the email tool; they are never returned to the browser.
// Missing key or table = "not configured": every reader falls back to the old fields, nothing crashes.

const TABLE = "revenueos_project_credentials";

type Row = {
  id: string;
  channel: "email" | "call";
  address: string;
  public: Partial<MailboxPublic>;
  secret: string;
  status: CredentialStatus;
  last_error: string | null;
  tested_at: string | null;
  removed_at: string | null;
  created_at: string;
};

type Result = { ok: true; message: string } | { ok: false; error: string };

const NOT_CONFIGURED = "Credentials are not configured on this server (CREDENTIALS_KEY). Ask the administrator.";

/** The rows of one project and channel, oldest first; null when the table is not there yet (0023 not applied). */
async function rows(projectId: string, channel: "email" | "call"): Promise<Row[] | null> {
  const { data, error } = await createAdminClient()
    .from(TABLE)
    .select("id, channel, address, public, secret, status, last_error, tested_at, removed_at, created_at")
    .eq("project_id", projectId)
    .eq("channel", channel)
    .order("created_at")
    .returns<Row[]>();
  return error ? null : (data ?? []);
}

function openSecret<T>(row: Row, key: Buffer): T | null {
  try {
    return JSON.parse(decryptSecret(row.secret, key)) as T;
  } catch {
    return null;
  }
}

/** The email tool's base URL and key (the Brain's EMAIL_TOOL_URL / EMAIL_TOOL_KEY), or null when not set here. */
function emailTool(): { base: string; key: string } | null {
  const url = process.env.EMAIL_TOOL_URL?.trim();
  const key = process.env.EMAIL_TOOL_KEY?.trim();
  return url && key ? { base: url.split("/api/")[0].replace(/\/+$/, ""), key } : null;
}

async function callEmailTool(method: "POST" | "DELETE", path: string, body?: unknown) {
  const tool = emailTool();
  if (!tool) return { status: 0, reply: { error: { message: "The email tool is not configured on this server." } } };
  try {
    const response = await fetch(`${tool.base}/api/v1${path}`, {
      method,
      headers: { "X-RevenueOS-Key": tool.key, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(90_000),
      cache: "no-store",
    });
    const reply = await response.json().catch(() => ({}));
    return { status: response.status, reply: reply as Record<string, unknown> };
  } catch {
    return { status: 0, reply: { error: { message: "The email tool did not answer. Try again." } } };
  }
}

const toolError = (reply: Record<string, unknown>) =>
  ((reply.error as { message?: string } | undefined)?.message ?? "The email tool refused it.").slice(0, 300);

export type CredentialsState = {
  /** CREDENTIALS_KEY is set (else the tab says "Credentials not configured"). */
  configured: boolean;
  /** 0023 is applied. */
  available: boolean;
  /** EMAIL_TOOL_URL / EMAIL_TOOL_KEY are set on the platform, so "Test & connect" can reach the email tool. */
  emailTool: boolean;
  mailboxes: MailboxView[];
  emailStyle: EmailStyle | null;
  /** The account's login: the project's customer email (set on the Edit page). */
  login: string;
  /** Set when this project reuses another project's email account: mailboxes are added there. */
  reusedReference: string | null;
  /** The old checklist sender (SENDER-EMAIL) while no mailbox is in this store yet: shown, used by the Brain. */
  legacySender: string | null;
  /** The project's own email-tool account is there (with or without a mailbox). */
  accountMade: boolean;
  calls: { passwordSaved: boolean; tokenSaved: boolean };
};

/** Everything the Credentials tab shows. Never a secret. */
export const loadCredentials = cache(async (projectId: string): Promise<CredentialsState> => {
  const admin = createAdminClient();
  const [emailRows, callRows, project, account] = await Promise.all([
    rows(projectId, "email"),
    rows(projectId, "call"),
    admin.from(TABLES.projects).select("customer_email, brain_customer_key, email_style").eq("id", projectId).maybeSingle(),
    admin.from("revenueos_brain_accounts").select("email_client_reference").eq("project_id", projectId).maybeSingle(),
  ]);
  // email_style comes with 0023; before it the select fails, so read the rest again without it.
  const projectRow = (project.error
    ? (await admin.from(TABLES.projects).select("customer_email, brain_customer_key").eq("id", projectId).maybeSingle()).data
    : project.data) as { customer_email?: string | null; brain_customer_key?: string | null; email_style?: EmailStyle | null } | null;
  const reference = ((account.data as { email_client_reference?: string | null } | null)?.email_client_reference ?? "").trim();
  const key = credentialsKey();
  const callSecrets = key && callRows?.[0] ? openSecret<CallSecrets>(callRows[0], key) : null;

  let legacySender: string | null = null;
  if (!emailRows?.length) {
    const { data: checklist } = await admin.from(TABLES.checklists).select("id").eq("project_id", projectId).eq("is_active", true).maybeSingle<{ id: string }>();
    if (checklist) {
      const { data: item } = await admin
        .from(TABLES.checklistItems)
        .select("answer")
        .eq("checklist_id", checklist.id)
        .eq("code", "SENDER-EMAIL")
        .maybeSingle<{ answer: string | null }>();
      legacySender = item?.answer?.trim() || null;
    }
  }

  const mailboxes = (emailRows ?? []).filter((row) => !row.removed_at);
  const live = await mailboxStates(mailboxes.map((row) => row.public.mailboxId).filter((id): id is string => !!id));
  const holds = await mailboxHolds([...live].filter(([, state]) => state === "Safety hold").map(([id]) => id));

  return {
    configured: !!key,
    available: emailRows !== null,
    emailTool: !!emailTool(),
    mailboxes: mailboxes.map((row) => ({
        id: row.id,
        name: row.public.name ?? "",
        email: row.public.email ?? row.address,
        host: row.public.host ?? "",
        security: row.public.security ?? "",
        imapHost: row.public.imapHost ?? "",
        workspaceId: row.public.workspaceId,
        mailboxId: row.public.mailboxId,
        status: row.status,
        lastError: row.last_error,
        testedAt: row.tested_at,
        toolState: (row.public.mailboxId && live.get(row.public.mailboxId)) || null,
        hold: holds.get(row.public.mailboxId ?? "") ?? null,
      })),
    emailStyle: projectRow?.email_style ?? null,
    login: (projectRow?.customer_email ?? "").trim(),
    reusedReference: reference && reference !== (projectRow?.brain_customer_key ?? "").trim() ? reference : null,
    legacySender,
    accountMade: !!reference || hasAccount(emailRows),
    calls: { passwordSaved: !!callSecrets?.calls_user_password, tokenSaved: !!callSecrets?.calls_vobiz_auth_token },
  };
});

/**
 * What the email tool says of each mailbox now (CRM 028 view brain_email_mailboxes, service role): "Safety hold",
 * "Not connected (…)", "Warming up (day N)" for its first 21 days (the Brain's warm-up ramp), else nothing. Unreadable
 * = nothing (the row's own status still shows).
 */
async function mailboxStates(ids: string[]): Promise<Map<string, string>> {
  const states = new Map<string, string>();
  if (!ids.length) return states;
  const { data } = await createAdminClient()
    .from("brain_email_mailboxes")
    .select("mailbox_id, connection_state, created_at, safety_hold")
    .in("mailbox_id", ids)
    .returns<{ mailbox_id: string; connection_state: string | null; created_at: string | null; safety_hold: boolean | null }[]>();
  for (const m of data ?? []) {
    const day = m.created_at ? Math.floor((Date.now() - Date.parse(m.created_at)) / 86_400_000) + 1 : null;
    states.set(
      m.mailbox_id,
      m.safety_hold
        ? "Safety hold"
        : m.connection_state && m.connection_state !== "CONNECTED"
          ? `Not connected (${m.connection_state.toLowerCase()})`
          : day !== null && day <= 21
            ? `Warming up (day ${day})`
            : ""
    );
  }
  return states;
}

/** Why each paused mailbox is paused (0029). Unreadable or not applied = nothing: the "Safety hold" mark still shows. */
async function mailboxHolds(ids: string[]): Promise<Map<string, MailboxHold>> {
  if (!ids.length) return new Map();
  const { data } = await createAdminClient().rpc("revenueos_mailbox_holds", { p_mailbox_ids: ids });
  const rows = (Array.isArray(data) ? data : []) as { mailbox_id: string; reason: string; held_at: string; resume_at: string | null }[];
  return new Map(rows.map((h) => [h.mailbox_id, { reason: h.reason, since: h.held_at, resumeAt: h.resume_at }]));
}

/** A row (a mailbox, a removed one, or ACCOUNT_ROW) says the email tool has this project's account. */
const hasAccount = (emailRows: Row[] | null) => !!emailRows?.some((row) => row.public.workspaceId);

/**
 * The address of the row that remembers an account made before any mailbox. It is never a mailbox (always "removed",
 * no secret): it only keeps workspaceName, which the tool fixes at creation, where Test & connect and the Brain
 * (run_for.stored_workspace_name) already look for it.
 */
const ACCOUNT_ROW = "account";

/** True when the email tool already has this project's account: its login can then not change any more. */
export async function emailAccountMade(projectId: string): Promise<boolean> {
  const [emailRows, { data }] = await Promise.all([
    rows(projectId, "email"),
    createAdminClient().from("revenueos_brain_accounts").select("email_client_reference").eq("project_id", projectId).maybeSingle<{ email_client_reference: string | null }>(),
  ]);
  return hasAccount(emailRows) || !!data?.email_client_reference?.trim();
}

/**
 * The project's email-tool account without a mailbox yet, under the same identity as Test & connect. Returns null when
 * it is there, else why not. Safe to repeat. `skipped`: a project still sending from its old checklist sender, or from
 * another project's account; a row here would switch the Brain away from the first, and the second needs none.
 */
export async function ensureEmailAccount(projectId: string): Promise<{ skipped?: boolean; problem: string | null }> {
  const key = credentialsKey();
  if (!key) return { skipped: true, problem: NOT_CONFIGURED };
  const state = await loadCredentials(projectId);
  if (!state.available) return { skipped: true, problem: "The email account could not be checked. Try again." };
  if (state.accountMade) {
    await setDetached(projectId, "email", null);
    return { problem: null };
  }
  if (state.legacySender) return { skipped: true, problem: "Add the mailbox with Test & connect: the account is made with it." };

  const admin = createAdminClient();
  const [project, account] = await Promise.all([
    admin.from(TABLES.projects).select("customer_name, customer_email, brain_customer_key").eq("id", projectId).maybeSingle<{
      customer_name: string;
      customer_email: string | null;
      brain_customer_key: string | null;
    }>(),
    admin.from("revenueos_brain_accounts").select("email_client_reference, email_user_email, workspace_password").eq("project_id", projectId).maybeSingle<{
      email_client_reference: string | null;
      email_user_email: string | null;
      workspace_password: string | null;
    }>(),
  ]);
  if (project.error || account.error || !project.data) return { problem: "The project could not be read. Try again." };
  const identity = emailAccountIdentity(project.data, account.data, (await rows(projectId, "email")) ?? []);
  if (!identity.reference) return { problem: "This project has no Brain key yet. Ask the administrator." };
  if (!identity.email) return { problem: "Add the client's email on the project's Edit page first." };
  const password = (account.data?.workspace_password ?? "").trim();
  const { status, reply } = await callEmailTool("POST", "/integrations/revenueos/users", { ...identity, ...(password ? { password } : {}) });
  if (status < 200 || status >= 300 || !reply.workspace_id) return { problem: toolError(reply) };

  const { error } = await admin.from(TABLE).upsert(
    {
      project_id: projectId,
      channel: "email",
      address: ACCOUNT_ROW,
      public: { workspaceId: String(reply.workspace_id), workspaceName: identity.workspace_name },
      secret: encryptSecret("{}", key),
      status: "saved",
      removed_at: new Date().toISOString(),
    },
    { onConflict: "project_id,channel,address" }
  );
  if (error) return { problem: "The account was made, but it could not be saved here. Try again." };
  await setDetached(projectId, "email", null);
  return { problem: null };
}

/**
 * Detach the project's own email-tool account (the caller checked that nothing is running): the tool disconnects its
 * mailboxes and frees the project's reference; here its mailboxes become removed rows without the account's ids, and
 * the account's identity stays on ACCOUNT_ROW, because the tool gives the same account back only for the same identity.
 * Safe to repeat after a part of it failed.
 */
export async function detachEmailAccount(projectId: string, userId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const key = credentialsKey();
  if (!key) return { ok: false, error: NOT_CONFIGURED };
  const admin = createAdminClient();
  const [emailRows, project, account] = await Promise.all([
    rows(projectId, "email"),
    admin.from(TABLES.projects).select("customer_name, customer_email, brain_customer_key").eq("id", projectId).maybeSingle<{
      customer_name: string;
      customer_email: string | null;
      brain_customer_key: string | null;
    }>(),
    admin.from("revenueos_brain_accounts").select("email_client_reference, email_user_email").eq("project_id", projectId).maybeSingle<{
      email_client_reference: string | null;
      email_user_email: string | null;
    }>(),
  ]);
  if (!emailRows || project.error || account.error || !project.data) return { ok: false, error: "The project could not be read. Nothing was changed. Try again." };
  const identity = emailAccountIdentity(project.data, account.data, emailRows);
  if (!identity.reference || identity.reference !== project.data.brain_customer_key?.trim()) {
    return { ok: false, error: "This project uses another project's email account. There is nothing of its own to detach." };
  }

  let workspaceId = emailRows.map((row) => row.public.workspaceId).find(Boolean);
  if (!workspaceId) {
    // An older account, made by a campaign: the tool answers the same identity with the account it already has.
    const { status, reply } = await callEmailTool("POST", "/integrations/revenueos/users", identity);
    if (status < 200 || status >= 300 || !reply.workspace_id) return { ok: false, error: toolError(reply) };
    workspaceId = String(reply.workspace_id);
  }
  const { status, reply } = await callEmailTool("POST", `/workspaces/${encodeURIComponent(workspaceId)}/integrations/revenueos/detach`);
  if (status < 200 || status >= 300) return { ok: false, error: toolError(reply) };

  const now = new Date().toISOString();
  const gone = { secret: encryptSecret("{}", key), status: "saved", updated_by: userId };
  const previous = { email: identity.email, workspaceName: identity.workspace_name };
  const saves = [
    () => admin.from(TABLE).upsert(
      { project_id: projectId, channel: "email", address: ACCOUNT_ROW, public: { previous }, removed_at: now, ...gone },
      { onConflict: "project_id,channel,address" }
    ),
    ...emailRows.filter((row) => row.address !== ACCOUNT_ROW).map((row) => () => {
      const pub = { ...row.public };
      delete pub.workspaceId;
      delete pub.mailboxId;
      delete pub.workspaceName;
      return admin.from(TABLE).update({ public: pub, removed_at: row.removed_at ?? now, ...gone }).eq("id", row.id).eq("project_id", projectId);
    }),
    () => admin.from("revenueos_brain_accounts").update({ email_client_reference: null, email_user_email: null }).eq("project_id", projectId),
  ];
  for (const save of saves) {
    if ((await save()).error) return { ok: false, error: "The tool detached it, but it could not be saved here. Press Detach account again." };
  }
  return { ok: true };
}

/**
 * "Test & connect": hand the mailbox to the email tool's provisioning (POST /integrations/revenueos/users with an
 * `smtp` block). A project with no email-tool account yet gets it created first, in the same call, under exactly
 * the identity the Brain uses for a new account (run_for.environment_for: reference = the brain key, user = the
 * customer email, workspace = the customer name, first password = workspace_password; lib/credentials.ts
 * emailAccountIdentity, stored values first), so the Brain's later launch finds the same account. Saved only when the tool says connected / updated.
 */
export async function testAndConnectMailbox(projectId: string, userId: string, input: MailboxInput, id?: string): Promise<Result> {
  const key = credentialsKey();
  if (!key) return { ok: false, error: NOT_CONFIGURED };
  const mailboxes = (await rows(projectId, "email")) ?? [];
  const existing = id ? mailboxes.find((row) => row.id === id && !row.removed_at) : undefined;
  if (id && !existing) return { ok: false, error: "That mailbox is not there any more. Reload the page." };
  const address = input.email.trim().toLowerCase();
  if (existing && existing.address !== address) {
    return { ok: false, error: "The address of a mailbox cannot change: add a new mailbox and remove this one." };
  }
  const password = input.password || (existing ? openSecret<{ password?: string }>(existing, key)?.password : "") || "";
  if (!password) return { ok: false, error: "Enter the SMTP password." };

  const admin = createAdminClient();
  const [{ data: project }, { data: account }] = await Promise.all([
    admin.from(TABLES.projects).select("customer_name, customer_email, brain_customer_key").eq("id", projectId).maybeSingle<{
      customer_name: string;
      customer_email: string | null;
      brain_customer_key: string | null;
    }>(),
    admin.from("revenueos_brain_accounts").select("email_client_reference, email_user_email, workspace_password").eq("project_id", projectId).maybeSingle<{
      email_client_reference: string | null;
      email_user_email: string | null;
      workspace_password: string | null;
    }>(),
  ]);
  if (!project) return { ok: false, error: "That project is not there any more." };
  const brainKey = (project.brain_customer_key ?? "").trim();
  const identity = emailAccountIdentity(project, account, mailboxes);
  if (identity.reference && identity.reference !== brainKey) {
    return { ok: false, error: `This project uses an existing email account (${identity.reference}). Add mailboxes on the project that owns it.` };
  }
  if (!brainKey) return { ok: false, error: "This project has no Brain key yet. Ask the administrator." };
  if (!identity.email) return { ok: false, error: "Add the client's email on the project's Edit page first: it is the email account's login." };

  const pub: MailboxPublic = { name: input.name.trim(), email: address, host: input.host.trim(), security: input.security, imapHost: input.imapHost.trim() };
  const workspacePassword = (account?.workspace_password ?? "").trim();
  const { status, reply } = await callEmailTool("POST", "/integrations/revenueos/users", {
    ...identity,
    ...(workspacePassword ? { password: workspacePassword } : {}),
    smtp: smtpBlock(pub, password),
  });
  if (status < 200 || status >= 300) return { ok: false, error: toolError(reply) };
  const mailboxStatus = reply.mailbox_status as string | undefined;
  if (mailboxStatus !== "connected" && mailboxStatus !== "updated") {
    // A refused update leaves the tool's mailbox on its old, working details: nothing here changes either.
    return { ok: false, error: `The mailbox did not connect: ${String(reply.mailbox_error ?? "no reason given")}`.slice(0, 300) };
  }

  const { error } = await admin.from(TABLE).upsert(
    {
      project_id: projectId,
      channel: "email",
      address,
      // workspaceName: the identity sent, so later calls (and the Brain's launch) repeat it even if the project is renamed.
      public: { ...pub, workspaceId: String(reply.workspace_id ?? ""), mailboxId: String(reply.mailbox_id ?? ""), workspaceName: identity.workspace_name },
      secret: encryptSecret(JSON.stringify({ password }), key),
      status: "connected",
      last_error: null,
      tested_at: new Date().toISOString(),
      removed_at: null,
      updated_by: userId,
      ...(existing ? {} : { created_by: userId }),
    },
    { onConflict: "project_id,channel,address" }
  );
  if (error) return { ok: false, error: "The mailbox connected, but it could not be saved here. Try again." };
  // The account now exists in the email tool under `reference`: save that link (only when missing) so the Brain and
  // brain_email_mailboxes find it. A failure only leaves the old state: scripts/backfill-email-link.mts repairs it.
  const link = emailAccountLink(account, identity.reference, identity.email);
  if (link) {
    await admin.from("revenueos_brain_accounts").upsert({ project_id: projectId, updated_by: userId, ...link }, { onConflict: "project_id" });
  }
  await setDetached(projectId, "email", null);
  await markRealismStale(projectId);
  return { ok: true, message: `${address} is connected.` };
}

/**
 * Re-provision the email-tool account's LOGIN password (the workspace password; no mailbox change), for the
 * Credentials "Change password" action. Best-effort and non-fatal: returns "updated" | "skipped" (reused
 * account or not set up here) | "unreachable" | "error". Never throws. The per-mailbox SMTP passwords are
 * separate and untouched.
 */
export async function syncEmailAccountPassword(
  projectId: string,
  newPassword: string
): Promise<"updated" | "skipped" | "unreachable" | "error"> {
  if (!emailTool()) return "unreachable";
  const admin = createAdminClient();
  const mailboxes = (await rows(projectId, "email")) ?? [];
  const [{ data: project }, { data: account }] = await Promise.all([
    admin.from(TABLES.projects).select("customer_name, customer_email, brain_customer_key").eq("id", projectId).maybeSingle<{
      customer_name: string;
      customer_email: string | null;
      brain_customer_key: string | null;
    }>(),
    admin.from("revenueos_brain_accounts").select("email_client_reference, email_user_email").eq("project_id", projectId).maybeSingle<{
      email_client_reference: string | null;
      email_user_email: string | null;
    }>(),
  ]);
  if (!project) return "skipped";
  const brainKey = (project.brain_customer_key ?? "").trim();
  const identity = emailAccountIdentity(project, account, mailboxes);
  // No login to open under, or this project reuses another project's account: leave it alone.
  if (!identity.email || !brainKey || identity.reference !== brainKey) return "skipped";
  const { status } = await callEmailTool("POST", "/integrations/revenueos/users", { ...identity, password: newPassword });
  if (status === 0) return "unreachable";
  return status >= 200 && status < 300 ? "updated" : "error";
}

/**
 * Remove a mailbox: disconnect it in the email tool, then mark it removed here (the secret is emptied). The row stays
 * so the Brain keeps reading this store, not the old checklist answers.
 */
export async function removeMailbox(projectId: string, userId: string, id: string): Promise<Result> {
  const key = credentialsKey();
  if (!key) return { ok: false, error: NOT_CONFIGURED };
  const row = (await rows(projectId, "email"))?.find((r) => r.id === id && !r.removed_at);
  if (!row) return { ok: true, message: "Removed." };
  let note = "";
  if (row.public.mailboxId && row.public.workspaceId) {
    const { status, reply } = await callEmailTool(
      "DELETE",
      `/workspaces/${encodeURIComponent(row.public.workspaceId)}/integrations/revenueos/mailboxes/${encodeURIComponent(row.public.mailboxId)}`
    );
    // 404: the tool has no such mailbox (any more): nothing left to disconnect.
    if (status !== 404 && (status < 200 || status >= 300)) return { ok: false, error: `Not removed: ${toolError(reply)}` };
  } else {
    note = " It was never connected from this page: if the email tool has it, disconnect it there too.";
  }
  const { error } = await createAdminClient()
    .from(TABLE)
    .update({ removed_at: new Date().toISOString(), secret: encryptSecret("{}", key), status: "saved", updated_by: userId })
    .eq("id", row.id)
    .eq("project_id", projectId);
  if (error) return { ok: false, error: "It could not be removed here. Try again." };
  await markRealismStale(projectId);
  return { ok: true, message: `${row.address} removed.${note}` };
}

/**
 * After a credential is added or removed: the project's latest campaign month plan is marked `realism_stale`, and the
 * Brain's jobs_tick recalculates its realism, needs and channel capacity from fresh facts (code only, no LLM;
 * campaigns.refresh_stale). Best effort: a failure only leaves the old numbers on screen.
 * shortcut: read-then-write on the plan JSON; a Brain write in the same instant can drop the mark (the next credential
 * change sets it again). A column would avoid it, but needs SQL.
 */
export async function markRealismStale(projectId: string): Promise<void> {
  try {
    const db = createAdminClient();
    const { data } = await db
      .from("revenueos_brain_requests")
      .select("id, plan")
      .eq("project_id", projectId)
      .not("plan", "is", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<{ id: string; plan: Record<string, unknown> | null }>();
    if (!data?.plan || data.plan.format !== "campaigns" || data.plan.realism_stale === true) return;
    await db.from("revenueos_brain_requests").update({ plan: { ...data.plan, realism_stale: true } }).eq("id", data.id);
  } catch {
    // the numbers stay as they were until the next change
  }
}

export type SendingLimitsState = {
  /** 0024 is applied (the column exists). */
  available: boolean;
  limits: SendingLimits;
  email: Ceiling;
  whatsapp: Ceiling;
};

/**
 * The owner's Sending limits + each tool's ceiling, read from the tool's mirrored data: the email tool's per-mailbox
 * policy (brain_email_mailboxes.daily_cap, 0024) and the WhatsApp devices' own daily limit (whatsapp_devices). Not
 * readable = the config fallback, marked so the card says it.
 */
export async function loadSendingLimits(projectId: string, waReference: string | null): Promise<SendingLimitsState> {
  const admin = createAdminClient();
  const [project, emailRows] = await Promise.all([
    admin.from(TABLES.projects).select("sending_limits").eq("id", projectId).maybeSingle<{ sending_limits: unknown }>(),
    rows(projectId, "email"),
  ]);
  const ids = (emailRows ?? []).filter((r) => !r.removed_at && r.public.mailboxId).map((r) => r.public.mailboxId!);
  const [mailboxCaps, devices] = await Promise.all([
    ids.length
      ? admin.from("brain_email_mailboxes").select("daily_cap").in("mailbox_id", ids).returns<{ daily_cap: number | null }[]>()
      : Promise.resolve({ data: null, error: null }),
    waReference
      ? admin.from("whatsapp_devices").select("daily_limit, status").eq("client_reference", waReference).returns<{ daily_limit: number | null; status: string | null }[]>()
      : Promise.resolve({ data: null, error: null }),
  ]);
  return {
    available: !project.error,
    limits: readLimits(project.data?.sending_limits),
    email: emailCeiling(mailboxCaps.error ? null : (mailboxCaps.data ?? []).map((r) => r.daily_cap)),
    whatsapp: whatsappCeiling(devices.error ? null : (devices.data ?? []).filter((d) => d.status === "connected").map((d) => d.daily_limit)),
  };
}

/** Save the owner's Sending limits; the latest campaign plan is then recalculated by the Brain (realism + budget). */
export async function saveSendingLimits(projectId: string, limits: SendingLimits): Promise<Result> {
  const { error } = await createAdminClient().from(TABLES.projects).update({ sending_limits: limits }).eq("id", projectId);
  if (error) return { ok: false, error: "The sending limits could not be saved. Is 0024_sending_limits.sql applied?" };
  await markRealismStale(projectId);
  return { ok: true, message: "Sending limits saved. The plan's numbers are being recalculated." };
}

export async function saveEmailStyle(projectId: string, style: EmailStyle): Promise<Result> {
  const { error } = await createAdminClient().from(TABLES.projects).update({ email_style: style }).eq("id", projectId);
  if (error) return { ok: false, error: "The email style could not be saved. Is 0023_project_credentials.sql applied?" };
  return { ok: true, message: "Email style saved." };
}

/** True when the project has a mailbox in this store the Brain can use (not removed). */
export async function hasStoredMailbox(projectId: string): Promise<boolean> {
  return !!(await rows(projectId, "email"))?.some((row) => !row.removed_at && row.status !== "failed");
}

/**
 * The first usable mailbox of this store (oldest; connected before saved) as direct SMTP settings for the sender test,
 * or null. The same mailbox the Brain hands the email tool (run_for.read_sender).
 */
export async function storedMailboxSmtp(
  projectId: string
): Promise<{ name: string; email: string; host: string; port: number; secure: boolean; password: string } | null> {
  const key = credentialsKey();
  const usable = key ? ((await rows(projectId, "email")) ?? []).filter((row) => !row.removed_at && row.status !== "failed") : [];
  const row = usable.find((r) => r.status === "connected") ?? usable[0];
  const password = row && key ? openSecret<{ password?: string }>(row, key)?.password : undefined;
  if (!row || !password || !((row.public.security ?? "") in SENDER_SECURITY)) return null;
  const smtp = smtpBlock({ name: "", email: row.address, host: "", imapHost: "", ...row.public } as MailboxPublic, password);
  return { name: row.public.name || "RevenueOS", email: smtp.email_address, host: smtp.host, port: smtp.port, secure: smtp.security_mode === "IMPLICIT_TLS", password };
}

/** When a stored mailbox with an IMAP host was first saved (null: none). Replies are read only from then on. */
export async function storedImapAddedAt(projectId: string): Promise<string | null> {
  const usable = ((await rows(projectId, "email")) ?? []).filter((row) => !row.removed_at && row.public.imapHost);
  return usable[0]?.created_at ?? null;
}

/** This project's stored call secrets, or null (no key, no table, no row). */
export async function readCallSecrets(projectId: string): Promise<CallSecrets | null> {
  const key = credentialsKey();
  const row = key ? (await rows(projectId, "call"))?.[0] : undefined;
  return key && row ? openSecret<CallSecrets>(row, key) : null;
}

/** An old revenueos_brain_accounts row with the stored call secrets over its plain-text columns (store first). */
export async function withCallSecrets<T extends Record<string, unknown> | null>(projectId: string, row: T): Promise<T> {
  return withStoredSecrets(row, await readCallSecrets(projectId));
}

/**
 * Save call secrets encrypted: a string sets, null clears, a missing key keeps. Returns the columns the caller must
 * still write in revenueos_brain_accounts: none of the secrets when they were stored here; all of them (the old way)
 * when credentials are not configured. A clear (null) is always written to the old column too, so the old field can
 * never bring a cleared secret back as the fallback.
 */
export async function writeCallSecrets(
  projectId: string,
  userId: string,
  update: Partial<Record<(typeof CALL_SECRET_COLUMNS)[number], string | null>>
): Promise<{ ok: true; columns: Record<string, string | null> } | { ok: false }> {
  const key = credentialsKey();
  const existing = key ? await rows(projectId, "call") : null;
  if (!key || existing === null) return { ok: true, columns: Object.fromEntries(Object.entries(update)) };
  const saved = existing[0] ? (openSecret<CallSecrets>(existing[0], key) ?? {}) : {};
  const next = mergeCallSecrets(saved, update);
  const { error } = await createAdminClient()
    .from(TABLE)
    .upsert(
      {
        project_id: projectId,
        channel: "call",
        address: CALL_ADDRESS,
        secret: encryptSecret(JSON.stringify(next), key),
        updated_by: userId,
        ...(existing[0] ? {} : { created_by: userId }),
      },
      { onConflict: "project_id,channel,address" }
    );
  if (error) return { ok: false };
  await markRealismStale(projectId);
  return { ok: true, columns: Object.fromEntries(Object.entries(update).filter(([, value]) => value === null)) };
}
