// "Start execution" requests: the mailbox between the app and the Brain
// (public.revenueos_brain_requests, supabase/migrations/0003_project_brain_key.sql).
//
// Pure logic only, so it can be tested and used on both sides of the server boundary. The reads
// and writes live in request-store.ts.

export const REQUEST_STATUSES = [
  "requested",
  "planning",
  "awaiting_approval",
  "finishing",
  "loaded",
  "failed",
  "cancelled",
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** A request the Brain is still working on. At most one per project. */
export const ACTIVE_STATUSES: readonly RequestStatus[] = ["requested", "planning", "awaiting_approval", "finishing"];

export type PlanAnswer = "yes" | "override" | "changes";
export const MAX_ANSWER_TEXT = 2000;
/** The Brain's proof keeps at most this much of the approver's name (plan_approval.APPROVER_MAX). */
export const APPROVER_MAX = 80;
/** A request nobody picked up for this long means the Brain's worker is not running. */
export const PICKUP_GRACE_MS = 2 * 60 * 1000;

export type BrainRequestRow = {
  id: string;
  project_id: string;
  customer_key: string;
  status: RequestStatus;
  month: string | null;
  test_mode: boolean | null;
  requested_by_name: string | null;
  plan: unknown;
  revenue_analysis: unknown;
  plan_errors: unknown;
  brain_message: string | null;
  answer: PlanAnswer | null;
  approved_by: string | null;
  approved_at: string | null;
  failed_step: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
};

export type PlanTask = {
  id: string;
  week: number | null;
  agent: string;
  outputType: string;
  task: string;
  target: string;
  dependsOn: string[];
};

/** One campaign of a campaign plan (brain/campaigns.py), as the approval screen shows it. */
export type CampaignView = {
  id: string;
  name: string;
  /** Who: industries · size · places · titles, in one line. */
  who: string;
  accounts: number | null;
  contacts: number | null;
  weeklyContacts: number[];
  channels: { channel: string; weeklySends: number[]; maxPerDay: number | null }[];
  messages: { version: string; angle: string; cta: string }[];
  goal: number | null;
  changeRule: string;
  /** Build 2: a ticked channel with 0 capacity, e.g. "waiting for a mailbox" (its tasks start once it is connected). */
  waiting: string[];
};

export type Realism = "fits" | "stretch" | "wont_fit";

/** A month plan in the campaign format (plan.format = "campaigns"): the campaigns + what code added. */
export type CampaignPlanView = {
  projectType: "client" | "own_product";
  signupUrl: string;
  goal: { unit: string; target: number | null; countedAs: string };
  campaigns: CampaignView[];
  realism: { verdict: Realism | null; why: string; options: string[] };
  humanSteps: { who: string; step: string; when: string }[];
  weekStarts: string[];
  reasoning: string;
  /** Build 2 (brain derive_needs): only what the plan still needs, e.g. "2 more mailboxes". Advice, never a block. */
  needs: string[];
  /** A credential was added / removed since: realism and needs are being recalculated (jobs_tick). */
  stale: boolean;
};

export type MonthPlanView = {
  month: string;
  objectives: string[];
  tasks: PlanTask[];
  blocked: string[];
  kpis: string[];
  reviewNotes: string[];
  revenue: { label: string; value: string }[];
  /** Weekly mode: the Brain's suggestion (realism check). Null when the plan carries none (WEEKLY_MODE off). */
  suggestedTarget: number | null;
  leadBudget: number | null;
  /**
   * The outreach channels ticked on the checklist (email / whatsapp / call), which the compulsory check requires.
   * Null: no answer (channels_source "default") or an older plan = the old rule, email + calls.
   */
  channels: string[] | null;
  /** The campaign plan (R2); null for an older task-list plan. */
  campaignPlan: CampaignPlanView | null;
  /** Sends this month per ticked channel at full capacity (brain channel_capacity); null = an older plan. */
  channelCapacity: Record<string, number> | null;
};

/** The largest month target / lead budget the screen accepts. */
export const MAX_MONTH_NUMBER = 1_000_000;

const wholeNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_MONTH_NUMBER ? value : null;

/** Why the month numbers cannot be saved, or null if they can. The server checks again (brain_targets). */
export function monthNumbersProblem(target: unknown, leadBudget: unknown): string | null {
  if (wholeNumber(target) === null) return `The target must be a whole number from 0 to ${MAX_MONTH_NUMBER}.`;
  if (wholeNumber(leadBudget) === null) return `The lead budget must be a whole number from 0 to ${MAX_MONTH_NUMBER}.`;
  return null;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(text).filter(Boolean) : []);
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const numbers = (value: unknown): number[] => (Array.isArray(value) ? value.map((n) => wholeNumber(n) ?? 0) : []);
const REALISM: readonly Realism[] = ["fits", "stretch", "wont_fit"];

/** A campaign plan (brain/campaigns.publish), read tolerantly; null when the plan is not in that format. */
export function readCampaignPlan(source: Record<string, unknown>): CampaignPlanView | null {
  if (source.format !== "campaigns") return null;
  const goal = record(source.goal);
  const realism = record(source.realism);
  const campaigns = Array.isArray(source.campaigns) ? source.campaigns : [];
  const tasks = (Array.isArray(source.tasks) ? source.tasks : []).map(record);
  return {
    projectType: source.project_type === "own_product" ? "own_product" : "client",
    signupUrl: text(source.signup_url),
    goal: { unit: text(goal.unit), target: wholeNumber(goal.target), countedAs: text(goal.counted_as) },
    campaigns: campaigns.map((item, index) => {
      const c = record(item);
      const segment = record(c.segment);
      const leads = record(c.leads);
      const messages = record(c.messages);
      const perCompany = wholeNumber(segment.people_per_company);
      return {
        id: text(c.id) || `C${index + 1}`,
        name: text(c.name),
        who: [
          list(segment.industries).join(", "),
          text(segment.size) && `size ${text(segment.size)}`,
          list(segment.cities).join(", "),
          list(segment.titles).join(", "),
          perCompany ? `${perCompany} per company` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        accounts: wholeNumber(leads.accounts),
        contacts: wholeNumber(leads.contacts),
        weeklyContacts: numbers(leads.weekly_contacts),
        channels: (Array.isArray(c.channels) ? c.channels : []).map((ch) => {
          const row = record(ch);
          return { channel: text(row.channel), weeklySends: numbers(row.weekly_sends), maxPerDay: wholeNumber(row.max_per_day) };
        }),
        messages: ["A", "B"].map((version) => {
          const m = record(messages[version]);
          return { version, angle: text(m.angle), cta: text(m.cta) };
        }),
        goal: wholeNumber(c.goal),
        changeRule: text(c.change_rule),
        waiting: [
          ...new Set(
            tasks.filter((t) => text(record(t.campaign).id) === (text(c.id) || `C${index + 1}`)).map((t) => text(t.waiting))
          ),
        ].filter(Boolean),
      };
    }),
    realism: {
      verdict: REALISM.find((v) => v === realism.verdict) ?? null,
      why: text(realism.why),
      options: list(realism.options),
    },
    humanSteps: (Array.isArray(source.human_steps) ? source.human_steps : []).map((s) => {
      const step = record(s);
      return { who: text(step.who), step: text(step.step), when: text(step.when) };
    }),
    weekStarts: list(source.week_starts),
    reasoning: text(source.reasoning),
    needs: list(record(source.needs).lines),
    stale: source.realism_stale === true,
  };
}

function readChannelCapacity(value: unknown): Record<string, number> | null {
  const source = record(value);
  const entries = Object.entries(source).filter(([channel]) => channel in CONNECT);
  return entries.length ? Object.fromEntries(entries.map(([channel, n]) => [channel, wholeNumber(n) ?? 0])) : null;
}

/** The month plan the Brain published (master_agent.MonthPlan), read tolerantly: it is another codebase's JSON. */
export function readMonthPlan(plan: unknown, revenueAnalysis: unknown): MonthPlanView | null {
  const source = record(plan);
  const tasks = Array.isArray(source.tasks) ? source.tasks : [];
  if (!tasks.length && !list(source.objectives).length) return null;

  const revenue = record(revenueAnalysis);
  const inputs = record(revenue.inputs ?? revenue);
  const revenueFacts = [
    { label: "Revenue goal", value: text(inputs.revenue_goal) },
    { label: "Average order value", value: text(inputs.aov_as_written) },
    { label: "Capacity per month", value: text(inputs.capacity_per_month) },
    { label: "Forecast", value: text(revenue.forecast_note) },
  ].filter((fact) => fact.value && fact.value.toLowerCase() !== "not stated");

  return {
    month: text(source.month),
    objectives: list(source.objectives),
    tasks: tasks.map((item, index) => {
      const task = record(item);
      const week = Number(task.week);
      return {
        id: text(task.task_id) || `T${index + 1}`,
        week: Number.isInteger(week) && week > 0 ? week : null,
        agent: text(task.agent),
        outputType: text(task.output_type),
        task: text(task.task),
        target: text(task.target),
        dependsOn: list(task.depends_on),
      };
    }),
    blocked: list(source.blocked_items),
    kpis: list(source.kpis_to_track),
    reviewNotes: list(source.review_notes),
    revenue: revenueFacts,
    suggestedTarget: wholeNumber(source.suggested_target),
    leadBudget: wholeNumber(source.suggested_target) === null ? null : wholeNumber(source.lead_budget),
    channels: source.channels_source === "checklist" && Array.isArray(source.channels) ? list(source.channels) : null,
    campaignPlan: readCampaignPlan(source),
    channelCapacity: readChannelCapacity(source.channel_capacity),
  };
}

export type RequestStage =
  | "none"
  | "waiting_for_brain"
  | "worker_missing"
  | "planning"
  | "needs_approval"
  | "answer_sent"
  | "finishing"
  | "loaded"
  | "failed"
  | "cancelled";

export type RequestView = {
  id: string | null;
  stage: RequestStage;
  month: string | null;
  testMode: boolean | null;
  requestedBy: string | null;
  plan: MonthPlanView | null;
  /** Plan rules the month plan still breaks. A plain approval is refused while there are any. */
  planErrors: string[];
  /** Problems that stop the plan from being approved at all (compulsoryProblems). Admin view only. */
  compulsory: string[];
  /** The plan cannot simply be approved (compulsory problems or broken rules). Shown to everyone, without the why. */
  needsRetry: boolean;
  /** "Nothing can send yet: connect ..." when no ticked channel can send at all (never-block, Build 2); shown to
   * everyone: connecting a sender fixes it, a retry does not. */
  noSender: string | null;
  /** What the Brain last said, e.g. why an answer was refused. */
  brainMessage: string | null;
  approvedBy: string | null;
  failedStep: string | null;
  error: string | null;
  /** True while the Brain is working and this request blocks a new one. */
  active: boolean;
};

const EMPTY: RequestView = {
  id: null,
  stage: "none",
  month: null,
  testMode: null,
  requestedBy: null,
  plan: null,
  planErrors: [],
  compulsory: [],
  needsRetry: false,
  noSender: null,
  brainMessage: null,
  approvedBy: null,
  failedStep: null,
  error: null,
  active: false,
};

/**
 * What the Dashboard shows for a project's latest request. `admin` (the project's owner) also gets the plan's
 * broken rules and compulsory problems; everyone else only learns that the plan needs another try.
 */
export function buildRequestView(row: BrainRequestRow | null, now: number = Date.now(), admin = false): RequestView {
  if (!row) return EMPTY;

  let stage: RequestStage;
  switch (row.status) {
    case "requested":
      // updated_at, not created_at: "Try again" hands an old request back to the Brain.
      stage = now - Date.parse(row.updated_at) > PICKUP_GRACE_MS ? "worker_missing" : "waiting_for_brain";
      break;
    case "planning":
      stage = "planning";
      break;
    case "awaiting_approval":
      stage = row.answer ? "answer_sent" : "needs_approval";
      break;
    case "finishing":
      stage = "finishing";
      break;
    case "loaded":
      stage = "loaded";
      break;
    case "failed":
      stage = "failed";
      break;
    default:
      stage = "cancelled";
  }

  const waiting = row.status === "awaiting_approval";
  const plan = waiting ? readMonthPlan(row.plan, row.revenue_analysis) : null;
  const planErrors = waiting ? list(row.plan_errors) : [];
  const compulsory = plan ? compulsoryProblems(plan.tasks, planErrors, plan.channels) : [];
  const needsRetry = planErrors.length > 0 || compulsory.length > 0;
  return {
    id: row.id,
    stage,
    month: row.month,
    testMode: row.test_mode,
    requestedBy: row.requested_by_name,
    plan,
    planErrors: admin ? planErrors : [],
    compulsory: admin ? compulsory : [],
    needsRetry,
    noSender: plan ? (noSenderProblem(plan.channelCapacity)[0] ?? null) : null,
    // The Brain's refusal message names the problems too.
    brainMessage: admin || !needsRetry ? text(row.brain_message) || null : null,
    approvedBy: row.approved_by,
    failedStep: row.failed_step,
    error: row.error,
    active: ACTIVE_STATUSES.includes(row.status),
  };
}

/**
 * Why an answer to the month plan cannot be sent, or null if it can. The same rules as the
 * Brain's own plan_approval.decide(), which checks the answer again when it reads it:
 *   yes        refused while plan rules are broken
 *   override   only when rules are broken, and only with a reason
 *   changes    needs the changes in words
 */
// ----- Compulsory steps -----
//
// Every month plan must, in this order:
//   find companies (QuickICP accounts) -> find people with email and phone (QuickICP contacts)
//   -> one outreach step per ticked channel (Email Agent / Quickhowl / WhatsApp Agent; the plan's `channels`)
// and must not contain a task that could never run (a tool task with no number to aim for, a task
// waiting on one that does not exist). Such a plan cannot be approved, not even "anyway"; only
// changed. The Brain's worker applies the same rule (brain/platform_approval.py, compulsory_problems).

/** The two data steps every month plan must have, in this order. */
export const REQUIRED_STEPS = [
  { agent: "QuickICP", outputType: "accounts", words: "find companies (QuickICP)" },
  { agent: "QuickICP", outputType: "contacts", words: "find people with email and phone (QuickICP contacts)" },
] as const;
/** One outreach step per ticked channel (the Brain's channel names). */
export const OUTREACH_STEPS = {
  email: { agent: "Email Agent", outputType: "emails", words: "an email campaign (Email Agent)" },
  call: { agent: "Quickhowl", outputType: "calls", words: "AI calls (Quickhowl)" },
  whatsapp: { agent: "WhatsApp Agent", outputType: "messages", words: "WhatsApp messages (WhatsApp Agent)" },
} as const;
/** No channel ticked on the checklist (or an older plan): the old rule (email + AI calls). */
export const LEGACY_CHANNELS = ["email", "call"] as const;

/** accounts + contacts + one outreach step per ticked channel; no known channel = the old rule. */
export function requiredSteps(channels?: readonly string[] | null) {
  const known = Object.keys(OUTREACH_STEPS) as (keyof typeof OUTREACH_STEPS)[];
  const chosen = known.filter((c) => channels?.includes(c));
  return [...REQUIRED_STEPS, ...(chosen.length ? chosen : LEGACY_CHANNELS).map((c) => OUTREACH_STEPS[c])];
}

/** Tools that email, call or message people, so they need a list of people found before them. */
export const NEEDS_PEOPLE = ["Quickhowl", "Email Agent", "WhatsApp Agent"];
const NEEDS_PEOPLE_WORDS: Record<string, string> = {
  "Email Agent": "email campaign",
  Quickhowl: "AI calls",
  "WhatsApp Agent": "WhatsApp messages",
};
/** Rule errors from the Brain's own check that mean a task can never run. */
export const COMPULSORY_ERRORS =
  /has no number\. Tool tasks run by a count|which does not exist|is not enabled for this customer|only has:/;

// Never-block (Build 2): a ticked channel with 0 capacity only waits ("waiting for a mailbox"); a plan (or a start) is
// blocked only when NO ticked channel can send at all. The same words as brain/platform_approval.py (CONNECT).
export const CONNECT = {
  email: "connect a mailbox (Credentials > Email)",
  whatsapp: "link a WhatsApp phone (Credentials > WhatsApp)",
  call: "set up the call account (Credentials > AI calls)",
} as const;

/** ["Nothing can send yet: connect ..."] when every ticked channel has 0 capacity; [] otherwise (or unknown). */
export function noSenderProblem(capacity?: Record<string, number> | null): string[] {
  const ticked = (Object.keys(CONNECT) as (keyof typeof CONNECT)[]).filter((c) => capacity && c in capacity);
  if (!capacity || !ticked.length || ticked.some((c) => capacity[c] > 0)) return [];
  return [`Nothing can send yet: ${ticked.map((c) => CONNECT[c]).join(" or ")}.`];
}

/** Plain sentences, one per compulsory problem. Empty: the plan can be approved (perhaps "anyway"). */
export function compulsoryProblems(
  tasks: Pick<PlanTask, "id" | "agent" | "outputType" | "dependsOn">[],
  planErrors: string[],
  channels?: readonly string[] | null
): string[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  /** True when a task matching `test` comes earlier in this task's chain of "after". */
  const comesAfter = (task: (typeof tasks)[number], test: (before: (typeof tasks)[number]) => boolean): boolean => {
    const seen = new Set<string>();
    const stack = [...task.dependsOn];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const before = byId.get(id);
      if (!before) continue;
      if (test(before)) return true;
      stack.push(...before.dependsOn);
    }
    return false;
  };
  const findsPeopleBefore = (task: (typeof tasks)[number]) =>
    comesAfter(task, (before) => before.agent === "QuickICP" && before.outputType === "contacts");

  const missingSteps = requiredSteps(channels).filter(
    (step) => !tasks.some((task) => task.agent === step.agent && task.outputType === step.outputType)
  ).map((step) => `The plan has no step to ${step.words}. Every month plan must have it.`);
  const peopleBeforeCompanies = tasks
    .filter(
      (task) =>
        task.agent === "QuickICP" &&
        task.outputType === "contacts" &&
        tasks.some((t) => t.agent === "QuickICP" && t.outputType === "accounts") &&
        !comesAfter(task, (before) => before.agent === "QuickICP" && before.outputType === "accounts")
    )
    .map((task) => `${task.id} (find people) must come after the step that finds companies.`);
  const missingPeople = tasks
    .filter((task) => NEEDS_PEOPLE.includes(task.agent) && !findsPeopleBefore(task))
    .map(
      (task) =>
        `${task.id} (${NEEDS_PEOPLE_WORDS[task.agent]}) has no earlier step that finds people's ` +
        "email and phone. A QuickICP contacts task must come before it."
    );
  return [
    ...missingSteps,
    ...peopleBeforeCompanies,
    ...missingPeople,
    ...planErrors.filter((error) => COMPULSORY_ERRORS.test(error)),
  ];
}

/** A change request the person can send as it is, when compulsory steps are missing. */
export function suggestedChange(
  tasks: Pick<PlanTask, "id" | "agent" | "outputType" | "dependsOn">[],
  channels?: readonly string[] | null
): string {
  const outreach = requiredSteps(channels).slice(REQUIRED_STEPS.length);
  const names = outreach.map((step) => `${/^[AEIOU]/.test(step.agent) ? "an" : "a"} ${step.agent} ${step.outputType} task`);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return (
    "plan: Every month plan must have these tools in this order: 1) a QuickICP accounts task that finds " +
    "companies, 2) a QuickICP contacts task after it that finds decision makers with email and phone, " +
    `3) ${list}, after the contacts task. ` +
    // Same rule as the Brain's planner check (master_agent.contacts_dependency_errors).
    "Every outreach task and any CAM data approval task list the contacts task directly in depends_on. " +
    "Give every tool task a number target: from the document, or for outreach a share of the " +
    "contacts found, written like '100% of T2 contacts'." +
    (tasks.length ? ` Keep the other tasks (${tasks.map((task) => task.id).join(", ")}) where they fit.` : "")
  );
}

/**
 * The change request "Retry" sends for someone who cannot see the plan's problems: built on the server from the
 * plan's own compulsory problems and broken rules, so the Brain gets the exact fixes.
 */
export function retryNote(plan: MonthPlanView, compulsory: string[], planErrors: string[]): string {
  const fixes = [...new Set([...compulsory, ...planErrors])];
  const head = compulsory.length ? suggestedChange(plan.tasks, plan.channels) : "plan: Fix every problem below.";
  return `${head} Fix: ${fixes.join(" ")}`.slice(0, MAX_ANSWER_TEXT);
}

export function planAnswerProblem(answer: string, note: string, brokenRules: number, compulsory = 0): string | null {
  const words = note.trim();
  if (words.length > MAX_ANSWER_TEXT) return `Keep it under ${MAX_ANSWER_TEXT} characters.`;
  if (compulsory > 0 && (answer === "yes" || answer === "override")) {
    return "This plan is missing a compulsory step, so some tasks could never run. It cannot be approved: ask for changes.";
  }
  if (answer === "yes") {
    return brokenRules > 0
      ? `${brokenRules} plan rule${brokenRules === 1 ? " is" : "s are"} still broken. Ask for changes, or approve anyway with a reason.`
      : null;
  }
  if (answer === "override") {
    if (brokenRules === 0) return "The plan breaks no rules, so it can simply be approved.";
    return words ? null : "Give the reason for approving a plan that breaks rules.";
  }
  if (answer === "changes") {
    if (!words) return "Describe the changes you want.";
    // These words alone mean something else to the Brain; as "changes" they would be misread.
    return ["yes", "y", "approve", "approved", "override"].includes(words.toLowerCase())
      ? "Describe the changes in a sentence."
      : null;
  }
  return "Choose approve, approve anyway, or request changes.";
}

/** The steps a request goes through, in plain words, for the progress line. */
export const REQUEST_STEPS: { key: string; label: string }[] = [
  { key: "requested", label: "Requested" },
  { key: "planning", label: "Brain writes the month plan" },
  { key: "approval", label: "You approve it" },
  { key: "finishing", label: "Run is prepared" },
  { key: "running", label: "Execution starts" },
];

/** How far along a request is, as an index into REQUEST_STEPS. */
export function requestStepIndex(stage: RequestStage): number {
  switch (stage) {
    case "waiting_for_brain":
    case "worker_missing":
      return 0;
    case "planning":
      return 1;
    case "needs_approval":
    case "answer_sent":
      return 2;
    case "finishing":
      return 3;
    case "loaded":
      return 4;
    default:
      return -1;
  }
}

const STEP_WORDS: Record<string, string> = {
  start: "starting",
  intake: "reading the GTM plan",
  plan: "writing the month plan",
  check: "checking the Brain's setup",
  load: "preparing the run",
};

/** "The Brain stopped while checking its setup." */
export function failedWhile(step: string | null): string {
  return `The Brain stopped while ${STEP_WORDS[step ?? ""] ?? "working on this"}.`;
}
