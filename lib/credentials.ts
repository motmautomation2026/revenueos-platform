import { z } from "zod";
import { SENDER_SECURITY, SENDER_STYLE, makeSenderSchema } from "./checklist-sender";

// The project's sending credentials (Credentials tab; table revenueos_project_credentials, 0023). Pure parts only:
// the store is lib/brain/credentials-store.ts. Secrets are encrypted (lib/credentials-crypto.ts) and never reach the
// browser or any AI input.

/** The Credentials tab: app/(app)/projects/[id]/credentials. Every link to it uses this. */
export const credentialsHref = (projectId: string) => `/projects/${projectId}/credentials`;

/** The mailbox form: the sender fields of the old Sender card. An empty password on edit keeps the saved one. */
export const mailboxSchema = (passwordRequired: boolean) =>
  makeSenderSchema(passwordRequired).omit({ loginEmail: true, style: true });
export type MailboxInput = z.infer<ReturnType<typeof mailboxSchema>>;

/** What a mailbox row keeps in the clear (`public`). The email tool's ids come from "Test & connect". */
export type MailboxPublic = {
  name: string;
  email: string;
  host: string;
  security: string;
  imapHost: string;
  workspaceId?: string;
  mailboxId?: string;
  /** The workspace_name the account was provisioned with (the email tool refuses any other for its reference). */
  workspaceName?: string;
  /** Only on the account's own row: the identity of the account that was detached, to get the same one back. */
  previous?: { email: string; workspaceName: string };
};

export type CredentialStatus = "saved" | "connected" | "failed";

/** What the browser is given for one mailbox: never the password. */
export type MailboxView = MailboxPublic & {
  id: string;
  status: CredentialStatus;
  lastError: string | null;
  testedAt: string | null;
  /** The email tool's own state when it differs from plain "connected": safety hold, warming up (day N)... */
  toolState: string | null;
  /** Why the email tool paused it, in its own words (0029); null when it is not paused or that could not be read. */
  hold: MailboxHold | null;
};

/** `resumeAt` null = it stays paused until a person releases it in the email tool. */
export type MailboxHold = { reason: string; since: string; resumeAt: string | null };

export type CallSecrets = { calls_user_password?: string; calls_vobiz_auth_token?: string };
export const CALL_SECRET_COLUMNS = ["calls_user_password", "calls_vobiz_auth_token"] as const;
export const CALL_ADDRESS = "calls";

export const EMAIL_STYLES = SENDER_STYLE; // label -> HYPER_PERSONALIZED | STANDARD
export type EmailStyle = (typeof SENDER_STYLE)[keyof typeof SENDER_STYLE];

/** The `smtp` block the email tool's provisioning takes (as brain/email_tool.py smtp_settings builds it). */
export function smtpBlock(mailbox: Pick<MailboxPublic, "name" | "email" | "host" | "security" | "imapHost">, password: string) {
  const { mode, port } = SENDER_SECURITY[mailbox.security as keyof typeof SENDER_SECURITY];
  const email = mailbox.email.trim().toLowerCase();
  return {
    host: mailbox.host.trim(),
    port,
    security_mode: mode,
    username: email,
    password,
    email_address: email,
    sender_display_name: mailbox.name.trim(),
    ...(mailbox.imapHost.trim()
      ? { imap_host: mailbox.imapHost.trim(), imap_port: 993, imap_security_mode: "IMPLICIT_TLS" }
      : {}),
  };
}

/**
 * The secrets after an update: a string sets, null clears, a missing key keeps. Empty = nothing left to store.
 */
export function mergeCallSecrets(saved: CallSecrets, update: Partial<Record<keyof CallSecrets, string | null>>): CallSecrets {
  const next: CallSecrets = { ...saved };
  for (const column of CALL_SECRET_COLUMNS) {
    const value = update[column];
    if (value === null) delete next[column];
    else if (typeof value === "string" && value) next[column] = value;
  }
  return next;
}

/** The old row with the stored secrets put over its plain-text columns (the store wins; the old field is the fallback). */
export function withStoredSecrets<T extends Record<string, unknown> | null>(row: T, secrets: CallSecrets | null): T {
  if (!secrets || !Object.keys(secrets).length) return row;
  return { ...(row ?? {}), ...secrets } as T;
}

/**
 * Checklist questions about sending accounts are never asked: credentials live on the Credentials tab and the email
 * style on its email card. Matched on the category and the question (the AI made "SMTP password" questions on
 * QuickICP's checklist, 14 Dec, outside the fixed SENDER-* items).
 */
const CREDENTIAL_WORDS =
  /\b(smtp|imap|passwords?|pass ?codes?|app passwords?|credentials?|log ?in details|sender|sending (mail)?box|mailbox(es)?|personali[sz](ed|ation|e)|api keys?|auth(entication)? tokens?)\b|email sender/i;

export function isCredentialQuestion(question: { category: string; question: string }): boolean {
  return CREDENTIAL_WORDS.test(question.category) || CREDENTIAL_WORDS.test(question.question);
}

/**
 * The email-tool link a connected mailbox leaves on revenueos_brain_accounts: the reference the tool knows the account
 * by (the brain key) and its login, so the Brain and brain_email_mailboxes find the project's account. Only filled
 * when empty: an existing reference (the project's own, or another project's it reuses) and login are never changed.
 * null = nothing to write.
 */
/**
 * The email-tool account identity: the tool hashes email + role + workspace_name per reference and answers 409 to
 * any other value (revenueos_email revenueos_provisioning._payload_hash). Test & connect sends exactly this, and the
 * Brain's launch builds the same (brain/run_for.py email_identity, mirrored rule): stored values first, then the
 * project's. A reused account (reference not this project's key) with no stored name gets "" = the launch's own
 * legacy default, so accounts made before this rule keep the name they were made with.
 */
export function emailAccountIdentity(
  project: { customer_name: string; customer_email: string | null; brain_customer_key: string | null },
  account: { email_client_reference?: string | null; email_user_email?: string | null } | null,
  mailboxes: { public: Partial<MailboxPublic> | null }[]
): { reference: string; email: string; workspace_name: string; role: "ADMIN" } {
  const key = (project.brain_customer_key ?? "").trim();
  const reference = (account?.email_client_reference ?? "").trim() || key;
  const email = ((account?.email_user_email ?? "").trim() || (project.customer_email ?? "").trim()).toLowerCase();
  const stored =
    mailboxes.map((m) => (m.public?.workspaceName ?? "").trim()).find(Boolean) ||
    mailboxes.map((m) => m.public?.previous).find((was) => was?.email === email)?.workspaceName;
  return {
    reference,
    email,
    workspace_name: stored || (reference && reference === key ? project.customer_name.trim() : ""),
    role: "ADMIN",
  };
}

export function emailAccountLink(
  account: { email_client_reference?: string | null; email_user_email?: string | null } | null,
  reference: string,
  login: string
): { email_client_reference: string; email_user_email: string } | null {
  const current = (account?.email_client_reference ?? "").trim();
  if (!reference || !login || (current && current !== reference)) return null;
  if (current && (account?.email_user_email ?? "").trim()) return null;
  return { email_client_reference: reference, email_user_email: (account?.email_user_email ?? "").trim() || login };
}
