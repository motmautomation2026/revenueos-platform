import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { TABLES } from "@/lib/supabase/tables";
import {
  CALLER_LINE_SETTINGS,
  CALLS_ACCOUNT_COLUMNS,
  buildCallerView,
  callerOptions,
  normaliseDid,
  projectWithNumber,
  sharedAccountColumns,
  type AccountRow,
  type CallerInput,
  type CallerSaveResult,
  type CallerView,
  type OwnerProject,
} from "./caller";
import { withCallSecrets, writeCallSecrets } from "./credentials-store";

// The app's side of a customer's calling account and caller line (revenueos_brain_accounts).
// Service-role client, and only after the caller has checked that the signed-in user owns the
// project (requireProject). The Vobiz auth token and an existing account's password are stored encrypted
// (credentials-store; the plain columns only when credentials are not configured) and read by the Brain; they are
// never returned to the browser.

const TABLE = "revenueos_brain_accounts";
const LINE_COLUMNS = Object.keys(CALLER_LINE_SETTINGS);
const COLUMNS = [...CALLS_ACCOUNT_COLUMNS, ...LINE_COLUMNS].join(", ");

export type CallerState = { available: boolean; view: CallerView };

const PROJECT_COLUMNS = "id, customer_name, customer_email, brain_customer_key, archived_at";
const ROW_COLUMNS = ["project_id", ...CALLS_ACCOUNT_COLUMNS, ...LINE_COLUMNS];

/**
 * Every project of the owner and its account row, call secrets merged in (store first) for the rows whose own line is
 * otherwise complete. Server only: the rows hold secrets and never leave this file except as the account columns copied
 * to another project of the same owner. workspace_password (0013) is read when the column exists.
 */
async function ownerAccounts(ownerId: string): Promise<{ projects: OwnerProject[]; rows: AccountRow[] }> {
  const admin = createAdminClient();
  const { data: projects, error } = await admin
    .from(TABLES.projects)
    .select(PROJECT_COLUMNS)
    .eq("owner_id", ownerId)
    .returns<OwnerProject[]>();
  if (error) throw error;
  const ids = (projects ?? []).map((project) => project.id);
  if (!ids.length) return { projects: [], rows: [] };
  const read = (columns: string[]) =>
    admin.from(TABLE).select(columns.join(", ")).in("project_id", ids).returns<AccountRow[]>();
  let { data: rows, error: rowsError } = await read([...ROW_COLUMNS, "workspace_password"]);
  if (rowsError) ({ data: rows, error: rowsError } = await read(ROW_COLUMNS));
  if (rowsError) throw rowsError;
  const merged = await Promise.all(
    (rows ?? []).map((row) =>
      !row.calls_client_reference?.trim() && row.calls_did?.trim() && row.calls_vobiz_auth_id?.trim()
        ? withCallSecrets(row.project_id, row)
        : row
    )
  );
  return { projects: projects ?? [], rows: merged };
}

/** `available` is false until supabase/migrations/0009_caller_line.sql is applied. */
export const loadCaller = cache(async (projectId: string, ownerId: string): Promise<CallerState> => {
  const admin = createAdminClient();
  const empty = { available: false, view: buildCallerView(null, false) };
  try {
    const { data: row, error } = await admin.from(TABLE).select(COLUMNS).eq("project_id", projectId).maybeSingle();
    if (error) return empty;
    const { projects, rows } = await ownerAccounts(ownerId);
    const own = projects.find((project) => project.id === projectId);
    return {
      available: true,
      view: buildCallerView(
        await withCallSecrets(projectId, row as Record<string, string | null> | null),
        !!own?.customer_email?.trim(),
        callerOptions(projectId, projects, rows)
      ),
    };
  } catch {
    return empty;
  }
});

export async function saveCaller(projectId: string, ownerId: string, input: CallerInput): Promise<CallerSaveResult> {
  const failed = { ok: false as const, error: "The calling account could not be saved. Try again." };
  let owner: Awaited<ReturnType<typeof ownerAccounts>>;
  try {
    owner = await ownerAccounts(ownerId);
  } catch {
    return failed;
  }
  const { projects, rows } = owner;
  const rowOf = (id: string) => rows.find((row) => row.project_id === id);

  if (input.mode === "existing") {
    // The source must be one of the accounts offered: another active project of the same person.
    const offered = callerOptions(projectId, projects, rows).find((option) => option.projectId === input.sourceProjectId);
    const source = projects.find((project) => project.id === offered?.projectId);
    const copied = source ? sharedAccountColumns(source, rowOf(source.id)) : null;
    if (!source || !copied) return { ok: false, error: "That calling account is not available." };

    const cleared = Object.fromEntries(LINE_COLUMNS.map((column) => [column, null]));
    const { error } = await writeRow(projectId, ownerId, { ...copied, ...cleared });
    if (error) return failed;
    const from = offered?.number ? `${source.customer_name}'s number (${offered.number})` : `${source.customer_name}'s calling account`;
    return { ok: true, message: `Calls will go out from ${from}.` };
  }

  // Own account: opened with the customer email, so no existing account is named. A number another project of this
  // owner already calls from is allowed (each project keeps its own calling account, both show the same caller number),
  // but only after the owner saw a warning and said so (owner's decision, 2026-12-22, QuickICP Main + Anvixa).
  const did = normaliseDid(input.did);
  const holder = did ? projectWithNumber(did, projectId, projects, rows) : undefined;
  if (holder && !input.sameNumberOk) {
    const shareable = callerOptions(projectId, projects, rows).some((option) => option.projectId === holder.id);
    return {
      ok: false,
      error:
        `${holder.customer_name} also calls from ${did}. Both projects will show this number to the people they call; ` +
        "each keeps its own calling account and results.",
      sameNumber: { projectName: holder.customer_name, ...(shareable ? { shareFrom: holder.id } : {}) },
    };
  }
  const cleared = Object.fromEntries(CALLS_ACCOUNT_COLUMNS.map((column) => [column, null]));
  const line: Record<string, string | null> = {
    calls_vobiz_auth_id: input.authId.trim(),
    calls_did: did,
  };
  if (input.authToken) line.calls_vobiz_auth_token = input.authToken; // empty keeps the saved one
  const { error } = await writeRow(projectId, ownerId, { ...cleared, ...line });
  if (error) return failed;
  return { ok: true, message: "Caller line saved. It is connected with this customer's next call campaign." };
}

/** Upsert the project's row; its two secrets go through the encrypted store (null = cleared there and here). */
async function writeRow(projectId: string, ownerId: string, values: Record<string, string | null>): Promise<{ error: unknown }> {
  const { calls_user_password, calls_vobiz_auth_token, ...plain } = values;
  const secrets = await writeCallSecrets(
    projectId,
    ownerId,
    Object.fromEntries(
      Object.entries({ calls_user_password, calls_vobiz_auth_token }).filter(([, value]) => value !== undefined)
    )
  );
  if (!secrets.ok) return { error: "secrets" };
  const { error } = await createAdminClient()
    .from(TABLE)
    .upsert({ project_id: projectId, updated_by: ownerId, ...plain, ...secrets.columns }, { onConflict: "project_id" });
  return { error };
}
