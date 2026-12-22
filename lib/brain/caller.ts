import { z } from "zod";

// The calling account a customer's AI calls go out from (supabase/migrations/0009_caller_line.sql).
// Two ways to have one:
//   own       the customer's own account, opened with the customer email, with its own caller
//             line: three values from the telephony provider (Vobiz)
//   existing  another project's calling account, which already has a line connected
// The Brain's worker reads the result from revenueos_brain_accounts (brain/run_for.py).

/** Column -> the setting the Brain's calling step reads it under (run_for.py CALLER_LINE_SETTINGS). */
export const CALLER_LINE_SETTINGS = {
  calls_vobiz_auth_id: "QUICKHOWL_VOBIZ_AUTH_ID",
  calls_vobiz_auth_token: "QUICKHOWL_VOBIZ_AUTH_TOKEN",
  calls_did: "QUICKHOWL_DID",
} as const;

/** The columns that say WHICH calling account is used. Empty: the customer's own, opened with its email. */
export const CALLS_ACCOUNT_COLUMNS = [
  "calls_client_reference",
  "calls_user_email",
  "calls_user_password",
  "calls_user_full_name",
  "calls_user_company",
] as const;

/**
 * An Indian caller number (DID) in international form, e.g. +918065382389, or null if the value is
 * not one. A valid Indian number is +91 and a 10-digit national number (mobile or landline) that
 * never starts with 0. It may be written with +91, 91, a trunk 0, or nothing; separators are ignored.
 * The old rule accepted any 8-to-15 digit string and would fabricate a "+" on a bare number with no
 * country code, so clearly invalid numbers (wrong length, a leading 0, no country code) got through.
 */
export function normaliseDid(value: string): string | null {
  const digits = value.replace(/[\s\-().]/g, "");
  const match = digits.match(/^(?:\+?91|0)?([1-9]\d{9})$/);
  return match ? `+91${match[1]}` : null;
}

export const callerSchema = z
  .object({
    mode: z.enum(["own", "existing"]),
    authId: z.string().trim().max(200),
    /** Empty keeps the saved token. */
    authToken: z.string().max(500),
    did: z.string().trim().max(30),
    /** The project whose calling account is used, in "existing" mode. */
    sourceProjectId: z.string(),
    /** True when a token is already saved, so an empty one is allowed. */
    tokenSaved: z.boolean().default(false),
    /** The owner saw that another project already calls from this number and wants it anyway (each keeps its own account). */
    sameNumberOk: z.boolean().default(false),
  })
  .superRefine((value, context) => {
    if (value.mode === "existing") {
      if (!z.uuid().safeParse(value.sourceProjectId).success) {
        context.addIssue({ code: "custom", path: ["sourceProjectId"], message: "Choose which calling account to use." });
      }
      return;
    }
    if (!value.authId) context.addIssue({ code: "custom", path: ["authId"], message: "Enter the Vobiz account ID." });
    if (!value.authToken && !value.tokenSaved) {
      context.addIssue({ code: "custom", path: ["authToken"], message: "Enter the Vobiz auth token." });
    }
    if (!normaliseDid(value.did)) {
      context.addIssue({
        code: "custom",
        path: ["did"],
        message: "Enter a valid Indian caller number with its country code, e.g. +918065382389.",
      });
    }
  });
export type CallerInput = z.infer<typeof callerSchema>;

export type CallerView = {
  /** own: its own account and line. existing: another account. none: nothing usable yet. */
  mode: "own" | "existing" | "none";
  authId: string;
  did: string;
  tokenSaved: boolean;
  /** In "existing" mode: the account's reference, and the project it was taken from when known. */
  existingReference: string;
  /** In "existing" mode: the account's login email, when known. */
  existingEmail: string;
  /** In "existing" mode: the account's phone number and the project it belongs to, when known. */
  existingNumber: string;
  existingName: string;
  sourceProjectId: string;
  /**
   * The distinct calling accounts this user already has, one per account (not per project): many
   * projects share one account, so each account is listed once, by its own reference + login email.
   */
  options: CallerOption[];
  /** True when calls can go out: an existing account, or an own account with a complete line. */
  ready: boolean;
};

type Row = Partial<Record<string, string | null>>;

/** What the Calls page shows. The auth token never leaves the server. */
export function buildCallerView(
  row: Row | null,
  hasCustomerEmail: boolean,
  options: CallerOption[] = []
): CallerView {
  const text = (column: string) => (row?.[column] ?? "").trim();
  const reference = text("calls_client_reference");
  const authId = text("calls_vobiz_auth_id");
  const did = text("calls_did");
  const tokenSaved = !!text("calls_vobiz_auth_token");
  const lineComplete = !!(authId && did && tokenSaved);
  const mode = reference ? "existing" : lineComplete ? "own" : "none";
  // One row per distinct calling account (its reference), not per project: many projects share the
  // same account, so listing every project made one account look like several. Keep the first project
  // seen for each account as the one to copy from — any project on the same reference is identical.
  const distinct: CallerView["options"] = [];
  const seen = new Set<string>();
  for (const option of options) {
    if (seen.has(option.reference)) continue;
    seen.add(option.reference);
    distinct.push(option);
  }
  return {
    mode,
    authId,
    did,
    tokenSaved,
    existingReference: reference,
    existingEmail: options.find((option) => option.reference === reference)?.email ?? "",
    existingNumber: distinct.find((option) => option.reference === reference)?.number ?? "",
    existingName: distinct.find((option) => option.reference === reference)?.name ?? "",
    sourceProjectId: distinct.find((option) => option.reference === reference)?.projectId ?? "",
    options: distinct,
    ready: mode === "existing" || (mode === "own" && hasCustomerEmail),
  };
}

/**
 * One calling account another project can share. `projectId` is the project it is copied from; `number` is the
 * account's own caller number when known ("" = unknown: the account was named by hand or its project is gone).
 */
export type CallerOption = { projectId: string; name: string; reference: string; email: string; number: string };

/** A project of the owner, as the calling-account choice needs it. */
export type OwnerProject = {
  id: string;
  customer_name: string;
  customer_email: string | null;
  brain_customer_key: string | null;
  archived_at: string | null;
};

/** A revenueos_brain_accounts row with its call secrets already merged in (server only, never sent to the browser). */
export type AccountRow = Partial<Record<string, string | null>> & { project_id: string };

const clean = (value: string | null | undefined) => (value ?? "").trim();

/** Its own complete line: no shared account named, and a caller number, Vobiz ID and token. */
export function hasOwnLine(row: AccountRow | undefined): boolean {
  if (!row || clean(row.calls_client_reference)) return false;
  return !!(clean(row.calls_did) && clean(row.calls_vobiz_auth_id) && clean(row.calls_vobiz_auth_token));
}

/**
 * The account columns a project gets when it shares `source`'s calling account, or null when `source` has none.
 * A source that shares an account itself: that account's columns, as they are. A source with its own line: the account
 * the Brain opens for it (brain/run_for.py): reference = its brain key, email = its customer email (lower case),
 * password = its workspace_password or else that email, name + company = its customer name.
 */
export function sharedAccountColumns(source: OwnerProject, row: AccountRow | undefined): Record<string, string | null> | null {
  if (clean(row?.calls_client_reference)) {
    return Object.fromEntries(CALLS_ACCOUNT_COLUMNS.map((column) => [column, row?.[column] ?? null]));
  }
  const key = clean(source.brain_customer_key);
  const email = clean(source.customer_email).toLowerCase();
  if (!hasOwnLine(row) || !key || !email) return null;
  return {
    calls_client_reference: key,
    calls_user_email: email,
    calls_user_password: clean(row?.workspace_password) || email,
    calls_user_full_name: source.customer_name,
    calls_user_company: source.customer_name,
  };
}

/**
 * The calling accounts `currentId` can share: the owner's other active (not archived) projects that name an account,
 * or have their own complete line (+ customer email + brain key, so the account can be opened). One per account
 * (its reference); an account with a known number shows it. Never the current project's own account.
 */
export function callerOptions(currentId: string, projects: OwnerProject[], rows: AccountRow[]): CallerOption[] {
  const rowOf = new Map(rows.map((row) => [row.project_id, row]));
  const currentKey = clean(projects.find((project) => project.id === currentId)?.brain_customer_key);
  const live = projects.filter((project) => project.id !== currentId && !project.archived_at);
  const byReference = new Map<string, CallerOption>();
  // Own lines first: they know the account's number.
  for (const project of live) {
    const row = rowOf.get(project.id);
    const columns = hasOwnLine(row) ? sharedAccountColumns(project, row) : null;
    if (!columns) continue;
    const reference = columns.calls_client_reference!;
    if (reference === currentKey || byReference.has(reference)) continue;
    byReference.set(reference, {
      projectId: project.id,
      name: project.customer_name,
      reference,
      email: columns.calls_user_email ?? "",
      number: clean(row?.calls_did),
    });
  }
  for (const project of live) {
    const row = rowOf.get(project.id);
    const reference = clean(row?.calls_client_reference);
    if (!reference || reference === currentKey || byReference.has(reference)) continue;
    byReference.set(reference, { projectId: project.id, name: project.customer_name, reference, email: clean(row?.calls_user_email), number: "" });
  }
  return [...byReference.values()];
}

/** How an account reads in the list: "+917965861049 · Anvixa Ai Version2", else "reference · email". */
export function callerOptionLabel(option: Pick<CallerOption, "number" | "name" | "reference" | "email">): string {
  if (option.number) return `${option.number} · ${option.name}`;
  return option.email ? `${option.reference} · ${option.email}` : option.reference;
}

/**
 * Another active project of the owner whose own line already uses this caller number, or undefined. A number the
 * current project's own line already has is kept (undefined): two projects that got the same number before this check
 * existed can still change their token (live 2026-12-22: Anvixa Ai Version2 + QuickICP Main, +917965861049).
 */
export function projectWithNumber(did: string, currentId: string, projects: OwnerProject[], rows: AccountRow[]): OwnerProject | undefined {
  const number = normaliseDid(did);
  if (!number) return undefined;
  const current = rows.find((row) => row.project_id === currentId);
  if (current && !clean(current.calls_client_reference) && normaliseDid(clean(current.calls_did)) === number) return undefined;
  const owners = new Map(projects.filter((project) => project.id !== currentId && !project.archived_at).map((p) => [p.id, p]));
  const row = rows.find(
    (row) => owners.has(row.project_id) && !clean(row.calls_client_reference) && normaliseDid(clean(row.calls_did)) === number
  );
  return row ? owners.get(row.project_id) : undefined;
}

/**
 * What saving the calling account answers. `sameNumber`: another project already calls from this number; nothing was
 * saved, the owner may save anyway (`sameNumberOk`) or share that project's account (`shareFrom`, when it can be shared).
 */
export type CallerSaveResult =
  | { ok: true; message: string }
  | { ok: false; error: string; sameNumber?: { projectName: string; shareFrom?: string } };
