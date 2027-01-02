import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { callScriptOf, emailPlanOf, type CallScript, type EmailPlan, type RunRows } from "./tools";
import { summariseTotals, type CallRow, type CustomerTotals, type LeadRow } from "./totals";
import {
  buildExecutionView,
  monthOfRunKey,
  type BrainDecisionRow,
  type BrainRunRow,
  type BrainTaskRow,
  type BrainToolCallRow,
  type ExecutionView,
  type RunStatus,
} from "./view";

// READ-ONLY. The brain_* and quickicp_revenueos_client_* tables belong to the Brain (brain/, a
// separate Python codebase). This file must only ever SELECT. The app's single write, answering
// an open decision, lives in write.ts.
//
// They have row level security with no policies, so the signed-in user's client cannot read
// them. We use the service-role client, and only after the caller has checked that the user
// owns the project (requireProject).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const CUSTOMER_KEY_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * Fallback pairing from settings, used only where the database has no key for a project
 * (before supabase/migrations/0003_project_brain_key.sql is applied):
 *   BRAIN_PROJECTS=<project id>=<customer key>,<project id>=<customer key>
 * The single pair REVENUEOS_PROJECT_ID + CUSTOMER_KEY is also honoured.
 */
function settingsPairs(): Map<string, string> {
  const pairs = new Map<string, string>();
  const add = (projectId?: string, customer?: string) => {
    const id = projectId?.trim().toLowerCase();
    const key = customer?.trim();
    if (id && key && UUID_RE.test(id) && CUSTOMER_KEY_RE.test(key)) pairs.set(id, key);
  };
  for (const pair of (process.env.BRAIN_PROJECTS ?? "").split(",")) {
    const [projectId, customer] = pair.split("=");
    add(projectId, customer);
  }
  add(process.env.REVENUEOS_PROJECT_ID, process.env.CUSTOMER_KEY);
  return pairs;
}

export function settingsCustomerFor(projectId: string): string | null {
  return settingsPairs().get(projectId.toLowerCase()) ?? null;
}

/**
 * The Brain's customer key for this project, or null if it has none.
 *
 * Every project carries its own key in the database (revenueos_projects.brain_customer_key),
 * set automatically when the project is created and never changed. The Brain files a customer's
 * runs and data under that key, so this is all that is needed to find a project's execution.
 */
export const brainCustomerFor = cache(async (projectId: string): Promise<string | null> => {
  if (!UUID_RE.test(projectId)) return null;
  try {
    const { data, error } = await createAdminClient()
      .from("revenueos_projects")
      .select("brain_customer_key")
      .eq("id", projectId)
      .maybeSingle<{ brain_customer_key: string | null }>();
    const key = data?.brain_customer_key?.trim();
    if (!error && key && CUSTOMER_KEY_RE.test(key)) return key;
  } catch {
    // The column may not exist yet; fall through to the settings pairing.
  }
  return settingsCustomerFor(projectId);
});

export type RunOption = { runKey: string; month: string; status: RunStatus };

export type ExecutionData =
  | { state: "not_configured" }
  | { state: "other_project" }
  | { state: "no_runs" }
  | { state: "error"; message: string }
  | { state: "ok"; customer: string; runs: RunOption[]; view: ExecutionView; rows: RunRows };

/** One run with its tasks, decisions and tool calls. Cached per request, so tabs and layout share it. */
export const loadExecution = cache(async (projectId: string, runKey?: string): Promise<ExecutionData> => {
  const customer = await brainCustomerFor(projectId);
  if (!customer) return { state: "not_configured" };
  const config = { customer };

  try {
    const admin = createAdminClient();

    const { data: runs, error: runsError } = await admin
      .from("brain_customer_runs")
      .select("id, run_key, customer, status, test_mode, stop_reason, plan, created_at, updated_at")
      .eq("customer", config.customer)
      .order("id", { ascending: false })
      .returns<BrainRunRow[]>();
    if (runsError) return { state: "error", message: "The Brain's tables could not be read." };
    if (!runs?.length) return { state: "no_runs" };

    const run = runs.find((r) => r.run_key === runKey) ?? runs[0];

    const [tasks, decisions] = await Promise.all([
      admin
        .from("brain_plan_tasks")
        .select(
          "id, run_id, task_id, agent, output_type, depends_on, week, work_order, target_number, achieved_number, status, waiting_for, result, last_error, started_at, finished_at"
        )
        .eq("run_id", run.id)
        .order("id", { ascending: true })
        .returns<BrainTaskRow[]>(),
      admin
        .from("brain_decisions")
        .select("id, run_id, task_row_id, kind, status, question, answer, decided_by, reason, created_at, answered_at")
        .eq("run_id", run.id)
        .order("id", { ascending: true })
        .returns<BrainDecisionRow[]>(),
    ]);
    if (tasks.error || decisions.error) {
      return { state: "error", message: "The Brain's tasks could not be read." };
    }

    // The request/response/output columns are deliberately not selected: they can hold full
    // contact lists and message bodies. What the pages need is on the task and decision rows.
    const taskRowIds = (tasks.data ?? []).map((t) => t.id);
    const { data: toolCalls } = taskRowIds.length
      ? await admin
          .from("brain_tool_calls")
          .select("id, task_row_id, step, tool, paid, status, error, started_at, finished_at")
          .in("task_row_id", taskRowIds)
          .order("id", { ascending: true })
          .returns<BrainToolCallRow[]>()
      : { data: [] as BrainToolCallRow[] };

    const rows: RunRows = {
      tasks: tasks.data ?? [],
      decisions: decisions.data ?? [],
      toolCalls: toolCalls ?? [],
    };
    return {
      state: "ok",
      customer: config.customer,
      runs: runs.map((r) => ({
        runKey: r.run_key,
        month: monthOfRunKey(r.run_key, r.customer),
        status: r.status,
      })),
      view: buildExecutionView({ run, ...rows }),
      rows,
    };
  } catch {
    return { state: "error", message: "The Brain's data could not be loaded." };
  }
});

// What a page shows out of a stored 'request' call, remembered in this server's memory. The stored output is big and is
// written once, together with finished_at (brain/state_store.py finish_step), so the same id + finished_at is the same
// output: the live refresh asks only for the calls it has not read yet.
const REMEMBERED = 300;
const emailPlans = new Map<string, EmailPlan | null>();
const callScripts = new Map<string, CallScript | null>();

/** Per task, what `read` finds in its latest 'request' call to `tool` that has something to show. */
async function loadRequests<T>(tool: string, taskRowIds: number[], remembered: Map<string, T | null>, read: (output: unknown) => T | null) {
  const result = new Map<number, T>();
  if (!taskRowIds.length) return result;
  try {
    const admin = createAdminClient();
    const { data: calls } = await admin
      .from("brain_tool_calls")
      .select("id, task_row_id, finished_at")
      .in("task_row_id", taskRowIds)
      .eq("tool", tool)
      .eq("step", "request")
      .not("finished_at", "is", null)
      .order("id", { ascending: false })
      .returns<{ id: number; task_row_id: number; finished_at: string }[]>();
    const keyOf = (call: { id: number; finished_at: string }) => `${call.id} ${call.finished_at}`;
    const found = new Map<string, T | null>();
    const unread: number[] = [];
    for (const call of calls ?? []) {
      const known = remembered.get(keyOf(call));
      if (known === undefined) unread.push(call.id);
      else found.set(keyOf(call), known);
    }
    if (unread.length) {
      const { data } = await admin
        .from("brain_tool_calls")
        .select("id, finished_at, output")
        .in("id", unread)
        .returns<{ id: number; finished_at: string; output: unknown }[]>();
      if (remembered.size + unread.length > REMEMBERED) remembered.clear();
      for (const call of data ?? []) {
        const value = read(call.output);
        found.set(keyOf(call), value);
        remembered.set(keyOf(call), value);
      }
    }
    for (const call of calls ?? []) {
      const value = found.get(keyOf(call));
      if (value && !result.has(call.task_row_id)) result.set(call.task_row_id, value); // newest first
    }
  } catch {
    // Optional extra detail: without it the page shows what the Brain recorded on the task.
  }
  return result;
}

/** The campaign each email task handed to the email tool. Only the Email page reads this (it holds the recipients). */
export const loadEmailPlans = (taskRowIds: number[]) => loadRequests("email_tool", taskRowIds, emailPlans, emailPlanOf);

/**
 * The calling agent's script for each call task: the Calls page shows it so the person can confirm how the agent talks
 * before approving, the way they review the sample emails.
 */
export const loadCallScripts = (taskRowIds: number[]) => loadRequests("quickhowl", taskRowIds, callScripts, callScriptOf);

// ---------------------------------------------------------------------------
// QuickICP records (the companies and contacts found for this customer)
// ---------------------------------------------------------------------------

export type CompanyRow = {
  id: number;
  company_name: string | null;
  website: string | null;
  location: string | null;
  industry: string | null;
  headcount: number | null;
  linkedin: string | null;
  created_at: string;
};

export type PersonRow = {
  id: number;
  full_name: string | null;
  job_position: string | null;
  location: string | null;
  company_id: number | null;
  email: string | null;
  phone_number: string | null;
  user_social: string | null;
  created_at: string;
};

export const RECORDS_PAGE_SIZE = 25;

export type ResearchRecords = {
  /** Everything found for this customer, whatever is searched for. */
  totals: { companies: number; people: number; withEmail: number; withPhone: number };
  /** The page asked for, of the list asked for; the other list is empty. */
  companies: CompanyRow[];
  people: (PersonRow & { company_name: string | null })[];
  page: number;
  pageCount: number;
};

export async function loadResearchRecords(
  customer: string,
  options: { list: "people" | "companies"; search?: string; page?: number }
): Promise<ResearchRecords | null> {
  try {
    const admin = createAdminClient();
    // Keep only characters that are safe inside a PostgREST pattern.
    const search = (options.search ?? "").replace(/[^\p{L}\p{N} .&'-]/gu, "").trim().slice(0, 60);
    const page = Math.max(1, Math.floor(options.page ?? 1));
    const from = (page - 1) * RECORDS_PAGE_SIZE;
    const COMPANIES = "quickicp_revenueos_client_company_data";
    const PEOPLE = "quickicp_revenueos_client_people_data";
    const count = (table: string) => admin.from(table).select("*", { count: "exact", head: true }).eq("customer", customer);

    const companyPage = async () => {
      let query = admin
        .from(COMPANIES)
        .select("id, company_name, website, location, industry, headcount, linkedin, created_at", { count: "exact" })
        .eq("customer", customer);
      if (search) query = query.ilike("company_name", `%${search}%`);
      return query.order("company_name", { ascending: true }).order("id").range(from, from + RECORDS_PAGE_SIZE - 1).returns<CompanyRow[]>();
    };
    const peoplePage = async () => {
      let query = admin
        .from(PEOPLE)
        .select("id, full_name, job_position, location, company_id, email, phone_number, user_social, created_at", { count: "exact" })
        .eq("customer", customer);
      if (search) query = query.ilike("full_name", `%${search}%`);
      return query.order("id", { ascending: true }).range(from, from + RECORDS_PAGE_SIZE - 1).returns<PersonRow[]>();
    };

    const [companyTotal, peopleTotal, withEmail, withPhone, companies, people] = await Promise.all([
      count(COMPANIES),
      count(PEOPLE),
      count(PEOPLE).not("email", "is", null).neq("email", ""),
      count(PEOPLE).not("phone_number", "is", null).neq("phone_number", ""),
      options.list === "companies" ? companyPage() : null,
      options.list === "people" ? peoplePage() : null,
    ]);
    if (companies?.error || people?.error || companyTotal.error || peopleTotal.error || withEmail.error || withPhone.error) return null;

    const companyIds = [...new Set((people?.data ?? []).map((p) => p.company_id).filter((id): id is number => id != null))];
    const { data: employers } = companyIds.length
      ? await admin.from(COMPANIES).select("id, company_name").in("id", companyIds).returns<{ id: number; company_name: string | null }[]>()
      : { data: [] as { id: number; company_name: string | null }[] };
    const nameOf = new Map((employers ?? []).map((c) => [c.id, c.company_name]));

    return {
      totals: {
        companies: companyTotal.count ?? 0,
        people: peopleTotal.count ?? 0,
        withEmail: withEmail.count ?? 0,
        withPhone: withPhone.count ?? 0,
      },
      companies: companies?.data ?? [],
      people: (people?.data ?? []).map((p) => ({
        ...p,
        company_name: p.company_id != null ? (nameOf.get(p.company_id) ?? null) : null,
      })),
      page,
      pageCount: Math.max(1, Math.ceil(((companies ?? people)?.count ?? 0) / RECORDS_PAGE_SIZE)),
    };
  } catch {
    return null;
  }
}


/** Industry, address and size of every company on file, for the "who is on the list" analysis. */
export async function loadCompanyFacts(
  customer: string
): Promise<{ industry: string | null; location: string | null; headcount: number | null }[]> {
  try {
    const { data } = await createAdminClient()
      .from("quickicp_revenueos_client_company_data")
      .select("industry, location, headcount")
      .eq("customer", customer)
      .limit(5000)
      .returns<{ industry: string | null; location: string | null; headcount: number | null }[]>();
    return data ?? [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Quickhowl's own records (the calling tool's tables in the same database)
// ---------------------------------------------------------------------------
//
// The Brain stores a summary of each call. The calling tool stores the full record: when the
// phone rang and was answered, the transcript, and what the prospect asked for. The link is the
// campaign reference the Brain generated:  brain reference -> revenueos_launches.reference ->
// campaign_id -> voice_campaigns / campaign_contacts / calls / call_transcripts.
// Phone numbers and recordings are deliberately not selected.

export type CallRecord = {
  id: string;
  contactName: string;
  company: string;
  role: string;
  status: string;
  outcome: string;
  startedAt: string | null;
  /** Seconds the phone rang before it was answered. */
  ringSeconds: number | null;
  durationSeconds: number | null;
  costInr: number | null;
  summary: string;
  error: string;
  /** What the prospect said they need, and anything else the tool pulled out of the call. */
  extracted: { label: string; value: string }[];
  transcript: { speaker: "agent" | "prospect"; text: string }[];
};

export type CallCampaignRecord = {
  reference: string;
  name: string;
  status: string;
  totalContacts: number | null;
  completedCalls: number | null;
  interested: number | null;
  failed: number | null;
  startedAt: string | null;
  completedAt: string | null;
  maxRetries: number | null;
  calls: CallRecord[];
};

const text = (value: unknown) => (typeof value === "string" ? value.trim() : value == null ? "" : String(value));
const label = (key: string) => {
  const words = key.replace(/_/g, " ");
  return words ? words[0].toUpperCase() + words.slice(1) : "";
};

/** The calling tool's records for the Brain's campaign references. Empty when nothing matches. */
export async function loadCallRecords(references: string[]): Promise<Map<string, CallCampaignRecord>> {
  const result = new Map<string, CallCampaignRecord>();
  const wanted = [...new Set(references.filter(Boolean))];
  if (!wanted.length) return result;

  try {
    const admin = createAdminClient();
    const { data: launches } = await admin
      .from("revenueos_launches")
      .select("reference, campaign_id")
      .in("reference", wanted)
      .returns<{ reference: string; campaign_id: string }[]>();
    const campaignIds = (launches ?? []).map((l) => l.campaign_id).filter(Boolean);
    if (!campaignIds.length) return result;

    const [campaigns, calls, contacts] = await Promise.all([
      admin
        .from("voice_campaigns")
        .select("id, name, status, total_contacts, completed_calls, interested_count, failed_count, started_at, completed_at, max_retries")
        .in("id", campaignIds)
        .returns<Record<string, unknown>[]>(),
      admin
        .from("calls")
        .select("id, campaign_id, contact_id, status, outcome, duration_seconds, cost_inr, extracted_data, summary, started_at, answered_at, error_message")
        .in("campaign_id", campaignIds)
        .order("started_at", { ascending: true })
        .returns<Record<string, unknown>[]>(),
      admin
        .from("campaign_contacts")
        .select("id, name, company, custom_fields")
        .in("campaign_id", campaignIds)
        .returns<{ id: string; name: string | null; company: string | null; custom_fields: Record<string, unknown> | null }[]>(),
    ]);

    const callIds = (calls.data ?? []).map((c) => text(c.id));
    const { data: transcripts } = callIds.length
      ? await admin
          .from("call_transcripts")
          .select("call_id, segments")
          .in("call_id", callIds)
          .returns<{ call_id: string; segments: unknown }[]>()
      : { data: [] as { call_id: string; segments: unknown }[] };

    const contactOf = new Map((contacts.data ?? []).map((c) => [c.id, c]));
    const transcriptOf = new Map((transcripts ?? []).map((t) => [t.call_id, t.segments]));
    const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
    const seconds = (from: unknown, to: unknown) => {
      const a = Date.parse(text(from));
      const b = Date.parse(text(to));
      return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 1000) : null;
    };

    for (const launch of launches ?? []) {
      const campaign = (campaigns.data ?? []).find((c) => c.id === launch.campaign_id);
      if (!campaign) continue;
      result.set(launch.reference, {
        reference: launch.reference,
        name: text(campaign.name),
        status: label(text(campaign.status)),
        totalContacts: num(campaign.total_contacts),
        completedCalls: num(campaign.completed_calls),
        interested: num(campaign.interested_count),
        failed: num(campaign.failed_count),
        startedAt: text(campaign.started_at) || null,
        completedAt: text(campaign.completed_at) || null,
        maxRetries: num(campaign.max_retries),
        calls: (calls.data ?? [])
          .filter((call) => call.campaign_id === launch.campaign_id)
          .map((call): CallRecord => {
            const contact = contactOf.get(text(call.contact_id));
            const extracted = call.extracted_data;
            const segments = transcriptOf.get(text(call.id));
            return {
              id: text(call.id),
              contactName: text(contact?.name),
              company: text(contact?.company),
              role: text(contact?.custom_fields?.designation),
              status: label(text(call.status)),
              outcome: label(text(call.outcome)),
              startedAt: text(call.started_at) || null,
              ringSeconds: seconds(call.started_at, call.answered_at),
              durationSeconds: num(call.duration_seconds),
              costInr: num(call.cost_inr) ?? (typeof call.cost_inr === "string" && call.cost_inr ? Number(call.cost_inr) : null),
              summary: text(call.summary),
              error: text(call.error_message),
              extracted:
                extracted && typeof extracted === "object" && !Array.isArray(extracted)
                  ? Object.entries(extracted)
                      .filter(([, value]) => typeof value === "string" || typeof value === "number")
                      .map(([key, value]) => ({ label: label(key), value: text(value) }))
                      .filter((entry) => entry.value)
                  : [],
              transcript: Array.isArray(segments)
                ? segments
                    .filter((s): s is { speaker?: unknown; text?: unknown } => !!s && typeof s === "object")
                    .map((s) => ({
                      speaker: s.speaker === "agent" ? ("agent" as const) : ("prospect" as const),
                      text: text(s.text),
                    }))
                    .filter((s) => s.text)
                : [],
            };
          }),
      });
    }
  } catch {
    // The calling tool's tables are optional extra detail: without them the page shows the Brain's summary.
  }
  return result;
}

// ---------------------------------------------------------------------------
// Live call progress (the Brain's latest poll — the only live source)
// ---------------------------------------------------------------------------

export type LiveCall = {
  id: string;
  name: string;
  company: string;
  phone: string;
  /** The tool's status for this call, e.g. "completed", "in_progress". */
  status: string;
  /** The result once the call finishes, e.g. "interested", "no_answer" ("" while in progress). */
  outcome: string;
  durationSeconds: number | null;
  summary: string;
};

export type CallProgress = {
  /** The campaign status the last poll saw, e.g. "running" / "completed". */
  campaignStatus: string;
  calls: LiveCall[];
};

function callProgressOf(output: unknown): CallProgress | null {
  if (!output || typeof output !== "object") return null;
  const o = output as Record<string, unknown>;
  const callsObj = o.calls;
  if (!callsObj || typeof callsObj !== "object") return null;
  const calls: LiveCall[] = Object.values(callsObj as Record<string, unknown>)
    .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
    .map((c) => {
      const contact = (c.contact && typeof c.contact === "object" ? c.contact : {}) as Record<string, unknown>;
      return {
        id: text(c.call_id) || text(c.id),
        name: text(contact.name),
        company: text(contact.company),
        phone: text(contact.phone),
        status: text(c.status),
        outcome: text(c.outcome),
        durationSeconds: typeof c.duration_seconds === "number" ? c.duration_seconds : null,
        summary: text(c.summary),
      };
    });
  if (!calls.length) return null;
  return { campaignStatus: text(o.status), calls };
}

/**
 * Live per-call progress from the Brain's most recent `poll` of a calls task. This is the only live
 * source while a campaign is dialing: the voice platform's own tables (loadCallRecords) stopped syncing
 * to this database, but the Brain writes a fresh snapshot of every call into the poll step's output each
 * minute. Reads only the latest poll per task (newest first, one per task_row_id), so the big snapshot is
 * pulled just for the calls that are running. Empty when a task has not polled yet.
 */
export async function loadCallProgress(taskRowIds: number[]): Promise<Map<number, CallProgress>> {
  const result = new Map<number, CallProgress>();
  const wanted = [...new Set(taskRowIds.filter((id) => Number.isFinite(id)))];
  if (!wanted.length) return result;
  try {
    const { data } = await createAdminClient()
      .from("brain_tool_calls")
      .select("task_row_id, output")
      .in("task_row_id", wanted)
      .eq("tool", "quickhowl")
      .eq("step", "poll")
      .eq("status", "done")
      .order("id", { ascending: false })
      .returns<{ task_row_id: number; output: unknown }[]>();
    for (const row of data ?? []) {
      if (result.has(row.task_row_id)) continue; // newest first: the latest poll snapshot wins
      const progress = callProgressOf(row.output);
      if (progress) result.set(row.task_row_id, progress);
    }
  } catch {
    // Live progress is optional: without it the Calls page shows the Brain's summary once calls finish.
  }
  return result;
}


// ---------------------------------------------------------------------------
// The email tool's own records, as counts only
// ---------------------------------------------------------------------------
//
// The email tool keeps its tables closed to this app on purpose. What the app may call is one
// database function, revenueos_email_campaign_stats (supabase/migrations/0002), which returns
// numbers for the campaigns asked for and nothing else: no addresses, subjects or message text.

export type EmailStats = {
  campaignId: string;
  status: string;
  recipients: number;
  messages: number;
  /** Handed to the mail provider and accepted. */
  sent: number;
  /** Still to go out: PLANNED + SCHEDULED. */
  waiting: number;
  /** UNKNOWN_OUTCOME: handed over, but the tool never confirmed it went out. */
  unconfirmed: number;
  /** SKIPPED: follow-ups the tool cancelled (bounce, reply, opt-out), never sent. */
  skipped: number;
  /** FAILED only. */
  failed: number;
  firstSentAt: string | null;
  lastSentAt: string | null;
  nextDueAt: string | null;
  failureReasons: { label: string; count: number }[];
  /** Opens, clicks, bounces and so on, by the email tool's own names for them. */
  events: { label: string; count: number }[];
  outcomes: { label: string; count: number }[];
  replies: number;
  // Full analytics (email tool parity). Present once migration 0020 is applied; 0 before that.
  bounced: number;
  hardBounced: number;
  softBounced: number;
  /** Delivered estimate = accepted − bounced (no provider delivery receipts exist). */
  deliveredEstimated: number;
  /** Distinct messages opened (qualified, not bounced). 0 when open tracking is off (e.g. Gmail SMTP). */
  opened: number;
  totalOpens: number;
  complained: number;
  unsubscribed: number;
  /** Rejected send attempts grouped by provider error category. */
  failureCategories: { label: string; count: number }[];
};

/** Per-mailbox deliverability for a project's sending mailboxes (migration 0020). */
export type Deliverability = {
  mailboxId: string;
  emailAddress: string;
  provider: string;
  connectionState: string;
  healthState: string;
  policyState: string;
  sent: number;
  bounced: number;
  failed: number;
  activeHolds: number;
  bounceRate: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function countsOf(value: unknown): { label: string; count: number }[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>)
    .filter((entry): entry is [string, number] => typeof entry[1] === "number")
    .map(([key, count]) => ({ label: label(key.toLowerCase().replace(/[:]/g, ": ")), count }))
    .sort((a, b) => b.count - a.count);
}

/** Counts for the given email campaigns, keyed by campaign id. Empty if the function is unavailable. */
export async function loadEmailStats(campaignIds: string[]): Promise<Map<string, EmailStats>> {
  const result = new Map<string, EmailStats>();
  const ids = [...new Set(campaignIds.filter((id) => UUID.test(id)))];
  if (!ids.length) return result;

  try {
    const { data, error } = await createAdminClient().rpc("revenueos_email_campaign_stats", { p_campaign_ids: ids });
    if (error || !Array.isArray(data)) return result;

    for (const row of data as Record<string, unknown>[]) {
      const int = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
      const byStatus = (row.messages_by_status ?? {}) as Record<string, unknown>;
      // A follow-up the email tool did NOT send because the recipient replied is a reply, not a failure.
      // The stats function reports it under failure_reasons, so pull it out: count it as a reply, and keep
      // it out of "failed" and "still to send" — otherwise "Replies received" (0) disagreed with the
      // "Recipient replied" note, and a stopped-on-reply follow-up looked like a send failure.
      const allFailureReasons = countsOf(row.failure_reasons);
      const repliedFromFailures = allFailureReasons
        .filter((r) => /replied/i.test(r.label))
        .reduce((sum, r) => sum + r.count, 0);
      const failureReasons = allFailureReasons.filter((r) => !/replied/i.test(r.label));
      const sent = int(row.accepted);
      const failed = int(byStatus.FAILED);
      const replies = Math.max(int(row.replies), repliedFromFailures);
      result.set(text(row.campaign_id), {
        campaignId: text(row.campaign_id),
        status: label(text(row.campaign_status).toLowerCase()),
        recipients: int(row.recipients),
        messages: int(row.messages),
        sent,
        waiting: int(byStatus.PLANNED) + int(byStatus.SCHEDULED),
        unconfirmed: int(byStatus.UNKNOWN_OUTCOME),
        skipped: int(byStatus.SKIPPED),
        failed,
        firstSentAt: text(row.first_accepted_at) || null,
        lastSentAt: text(row.last_accepted_at) || null,
        nextDueAt: text(row.next_due_at) || null,
        failureReasons,
        events: countsOf(row.events_by_kind),
        outcomes: countsOf(row.outcomes_by_kind),
        replies,
        bounced: int(row.bounced),
        hardBounced: int(row.hard_bounced),
        softBounced: int(row.soft_bounced),
        deliveredEstimated: Math.max(0, sent - int(row.bounced)),
        opened: int(row.opened),
        totalOpens: int(row.total_opens),
        complained: int(row.complained),
        unsubscribed: int(row.unsubscribed),
        failureCategories: countsOf(row.failure_categories),
      });
    }
  } catch {
    // Optional extra detail: without it the page shows what the Brain recorded.
  }
  return result;
}

/** Per-mailbox deliverability for the given campaigns. Empty if migration 0020 is not applied. */
export async function loadDeliverability(campaignIds: string[]): Promise<Deliverability[]> {
  const ids = [...new Set(campaignIds.filter((id) => UUID.test(id)))];
  if (!ids.length) return [];
  try {
    const { data, error } = await createAdminClient().rpc("revenueos_email_deliverability", { p_campaign_ids: ids });
    if (error || !Array.isArray(data)) return [];
    const int = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
    return (data as Record<string, unknown>[]).map((row) => {
      const sent = int(row.sent);
      const bounced = int(row.bounced);
      return {
        mailboxId: text(row.mailbox_id),
        emailAddress: text(row.email_address),
        provider: text(row.provider),
        connectionState: label(text(row.connection_state).toLowerCase()),
        healthState: label(text(row.health_state).toLowerCase()),
        policyState: label(text(row.policy_state).toLowerCase()),
        sent,
        bounced,
        failed: int(row.failed),
        activeHolds: int(row.active_holds),
        bounceRate: sent > 0 ? Math.round((bounced / sent) * 1000) / 10 : 0,
      };
    });
  } catch {
    return [];
  }
}

/** True when any of the customer's email-tool mailboxes has an ACTIVE safety hold (CRM 028's view). */
export const loadEmailSafetyHold = cache(async (customer: string): Promise<boolean> => {
  try {
    const { count } = await createAdminClient()
      .from("brain_email_mailboxes")
      .select("*", { count: "exact", head: true })
      .eq("customer", customer)
      .eq("safety_hold", true);
    return (count ?? 0) > 0;
  } catch {
    return false;
  }
});

/**
 * The customer's numbers across ALL its runs, from one source each (see lib/brain/totals.ts).
 * Null when nothing could be read; a source that fails counts as empty rather than hiding the rest.
 */
export const loadCustomerTotals = cache(async (customer: string): Promise<CustomerTotals | null> => {
  try {
    const admin = createAdminClient();
    // shortcut: pages of 1000 (the Data API's row cap), fine for thousands of rows; move the counting into a view past that
    const all = async <T,>(query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>) => {
      const rows: T[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await query(from, from + 999);
        // A failed page means the count is unknown: "Could not be read", never a total that is too low.
        if (error || !data) throw new Error("totals: a page could not be read");
        rows.push(...data);
        if (data.length < 1000) return rows;
      }
    };
    const head = { count: "exact" as const, head: true };

    const [companies, people, campaigns, leads, calls, whatsappSent] = await Promise.all([
      admin.from("quickicp_revenueos_client_company_data").select("*", head).eq("customer", customer),
      admin.from("quickicp_revenueos_client_people_data").select("*", head).eq("customer", customer),
      admin.from("brain_results_campaigns").select("campaign_ref").eq("customer", customer).eq("channel", "email")
        .returns<{ campaign_ref: string }[]>(),
      all<LeadRow>((from, to) =>
        admin.from("brain_results_lead").select("channel, contact_id, replied, interested").eq("customer", customer)
          // unique order so pages never overlap
          .order("contact_id").order("task_row_id").order("channel").order("campaign_ref").range(from, to).returns<LeadRow[]>()),
      all<CallRow>((from, to) =>
        admin.from("brain_results_call").select("status").eq("customer", customer)
          .order("call_id").range(from, to).returns<CallRow[]>()),
      admin.from("whatsapp_messages").select("*", head).eq("client_reference", customer).in("status", ["sent", "delivered", "read"]),
    ]);

    if (companies.error || people.error || whatsappSent.error) return null; // unknown, never 0
    const emailIds = [...new Set((campaigns.data ?? []).map((c) => c.campaign_ref).filter((id) => UUID.test(id)))];
    const { data: emailStats } = emailIds.length
      ? await admin.rpc("revenueos_email_campaign_stats", { p_campaign_ids: emailIds })
      : { data: [] };

    return summariseTotals({
      companies: companies.count ?? 0,
      people: people.count ?? 0,
      leads,
      calls,
      emailStatus: (Array.isArray(emailStats) ? emailStats : []).map(
        (row: Record<string, unknown>) => (row.messages_by_status ?? {}) as Record<string, unknown>
      ),
      whatsappSent: whatsappSent.count ?? 0,
    });
  } catch {
    return null;
  }
});
