// The rules for answering one of the Brain's decisions. These mirror the Brain's own code
// (brain/state_store.py ALLOWED_ANSWERS and brain/orchestrator.py NOTE_REQUIRED_KINDS) so that
// an answer given in the app is exactly what the Brain's `answer` command would have recorded.
// If the Brain adds a decision kind or an answer, add it here too: unknown kinds are refused.

export const ALLOWED_ANSWERS: Record<string, readonly string[]> = {
  plan_approval: ["yes", "no"],
  goal_check: ["continue", "more", "stop"],
  goal_check_final: ["continue", "stop"],
  // feedback = a note the email tool rewrites the samples with (brain/runner_email.py, feedback rounds)
  email_approve: ["yes", "no", "feedback"],
  call_start: ["yes", "no"],
  whatsapp_send: ["yes", "no", "feedback"],
  paid_call_unknown: ["rerun", "skip", "stop"],
  task_failed: ["retry", "skip", "stop"],
  human_task: ["done", "skip", "stop"],
  human_gate_task: ["done", "stop"],
  review_action_1: ["accept", "reject"],
  review_action_2: ["accept", "reject"],
  review_action_3: ["accept", "reject"],
  // Brain-internal signals the Brain records itself: a memory it kept (approved), a campaign that
  // stalled and a job that gave up (raised). Listed so the app does not treat them as unknown.
  memory: ["approved"],
  campaign_stalled: ["raised"],
  job_dead: ["raised"],
  // A running campaign tripped a guard (bounces, opt-outs, failing calls, WhatsApp paused, no results):
  // keep = let it run; stop = the Brain stops it once (email: pause it in the email tool).
  campaign_health: ["keep", "stop"],
  // A paid contacts buy would pass the month's lead budget: trim = buy only what the budget has left,
  // allow = buy them all (over budget), stop = stop the task.
  budget_over: ["trim", "allow", "stop"],
  // The weekly manager asks (forecast below 80% of the target, or a change of audience / offer after many sends
  // with no interest): every answer but keep needs a note (the number or the change). Never a stop option.
  manager_change: ["budget", "audience", "offer", "capacity", "extend", "lower_target", "keep"],
};

// Answers that need a note for one kind (brain/orch/answer.py NOTE_REQUIRED_ANSWERS).
const NOTE_ANSWERS: Record<string, readonly string[]> = {
  manager_change: ["audience", "offer", "capacity", "extend"],
};

// Answers that need a number in its own field (brain/weekly/manager.py NUMBER_ANSWERS, number_problem); the note is
// optional context. A lead budget above 5x the current one is refused: the person is asked again.
const NUMBER_ANSWERS: Record<string, readonly string[]> = {
  manager_change: ["budget", "lower_target"],
};
export const MAX_BUDGET_FACTOR = 5;
export const numberRequired = (kind: string, answer: string) => NUMBER_ANSWERS[kind]?.includes(answer) ?? false;

/** Problem with the number of a number answer, or null. leadBudget: the current budget (the question's). */
export function numberProblem(kind: string, answer: string, value: number | null | undefined, leadBudget?: number | null): string | null {
  if (!numberRequired(kind, answer)) return null;
  if (value == null || !Number.isInteger(value) || value <= 0) {
    return `Enter the new ${answer === "budget" ? "lead budget" : "target"} as a whole number above 0.`;
  }
  if (answer === "budget" && leadBudget && value > MAX_BUDGET_FACTOR * leadBudget) {
    return `That is more than ${MAX_BUDGET_FACTOR}x the current budget (${leadBudget}). Enter at most ${MAX_BUDGET_FACTOR * leadBudget}.`;
  }
  return null;
}

const NOTE_REQUIRED = new Set(["human_task", "human_gate_task", "review_action_1", "review_action_2", "review_action_3"]);
export const noteRequired = (kind: string) => NOTE_REQUIRED.has(kind);
/** This very answer needs a note: the kind always does, or the change itself has to be written down. */
export const noteNeeded = (kind: string, answer: string) =>
  noteRequired(kind) || answer === "feedback" || (NOTE_ANSWERS[kind]?.includes(answer) ?? false);

export const MAX_NOTE_LENGTH = 1000;

/** Returns a readable problem, or null when the answer may be recorded. */
export function answerProblem(
  kind: string,
  answer: string,
  note: string,
  number?: number | null,
  leadBudget?: number | null,
): string | null {
  const allowed = ALLOWED_ANSWERS[kind];
  if (!allowed) return "This kind of decision cannot be answered from the app.";
  if (!allowed.includes(answer)) return `Choose one of: ${allowed.join(", ")}.`;
  if (noteRequired(kind) && !note.trim()) return "Add a short note saying what was done or why.";
  if (answer === "feedback" && !note.trim()) return "Write what should change in the emails.";
  if (NOTE_ANSWERS[kind]?.includes(answer) && !note.trim()) return "Write the change in the note.";
  const badNumber = numberProblem(kind, answer, number, leadBudget);
  if (badNumber) return badNumber;
  if (note.length > MAX_NOTE_LENGTH) return `Keep the note under ${MAX_NOTE_LENGTH} characters.`;
  return null;
}

export type AnswerOption = {
  answer: string;
  label: string;
  tone: "primary" | "neutral" | "danger";
  /** Shown in a confirmation step before recording; set for answers that repeat work, contact people or stop work. */
  confirm?: string;
};

const OPTIONS: Record<string, Omit<AnswerOption, "answer">> = {
  yes: { label: "Approve", tone: "primary" },
  no: { label: "Do not approve", tone: "neutral" },
  done: { label: "Mark as done", tone: "primary" },
  skip: { label: "Skip", tone: "neutral" },
  stop: { label: "Stop", tone: "danger", confirm: "This stops the task. Tasks that depend on it cannot start." },
  accept: { label: "Accept", tone: "primary" },
  reject: { label: "Reject", tone: "neutral" },
  continue: { label: "Continue as is", tone: "primary" },
  more: {
    label: "Try for more",
    tone: "neutral",
    confirm: "The Brain will run another round to get closer to the target.",
  },
  rerun: {
    label: "Run it again",
    tone: "neutral",
    confirm: "The earlier attempt may already have gone through, so running it again could do the same thing twice.",
  },
  retry: { label: "Retry", tone: "primary", confirm: "The Brain will run this task again." },
  feedback: { label: "Ask for changes", tone: "neutral" },
  approved: { label: "Approved", tone: "neutral" },
  raised: { label: "Acknowledge", tone: "neutral" },
  keep: { label: "Keep it running", tone: "primary" },
  trim: { label: "Buy only what the budget allows", tone: "primary" },
  allow: {
    label: "Buy them all",
    tone: "neutral",
    confirm: "The Brain will buy more people than this month's lead budget. This uses more paid credits.",
  },
  budget: { label: "Raise the lead budget", tone: "neutral", confirm: "Next Monday's batches use the new budget. This uses more paid credits." },
  audience: { label: "Try a different audience", tone: "neutral" },
  offer: { label: "Try a different offer", tone: "neutral" },
  capacity: { label: "Add capacity", tone: "neutral" },
  extend: { label: "Carry on next month", tone: "neutral" },
  lower_target: { label: "Lower the target", tone: "neutral" },
};

// Answers whose effect differs for one kind of decision.
const KIND_LABELS: Record<string, Partial<Record<string, string>>> = {
  manager_change: { keep: "Change nothing" },
};

const KIND_CONFIRM: Record<string, Partial<Record<string, string>>> = {
  campaign_health: {
    stop: "The Brain stops this campaign at its next check: calls are paused, WhatsApp is cancelled. An email campaign must be paused in the email tool.",
  },
};

const APPROVAL_CONFIRM: Record<string, string> = {
  email_approve: "The Brain will start sending this campaign the next time it runs.",
  call_start: "The Brain will start calling these contacts the next time it runs.",
  whatsapp_send: "The Brain will start sending these WhatsApp messages the next time it runs.",
  plan_approval: "The Brain will treat this month plan as approved.",
};

const HUMAN_INTRO =
  "This is work for a person, not for the Brain. When your team has done it, write a short note and mark it done.";

/** One or two plain sentences on what a decision is and what is being asked. */
export function decisionIntro(kind: string): string {
  if (kind === "human_task" || kind === "human_gate_task") return HUMAN_INTRO;
  if (kind === "task_failed") return "A tool task stopped with an error. Nothing more happens on it until you choose.";
  if (kind === "goal_check" || kind === "goal_check_final") {
    return "The tool found fewer results than the target. Everything found so far is saved.";
  }
  if (kind === "email_approve") {
    return "Nothing is sent until you approve. Read the sample emails below; ask for changes to have them rewritten.";
  }
  if (kind === "call_start") return "No call is made until you approve. Check who will be called first.";
  if (kind === "whatsapp_send") {
    return "Nothing is sent until you approve. Read the sample messages below; ask for changes to have them rewritten.";
  }
  if (kind === "paid_call_unknown") {
    return "The Brain was interrupted during a paid call and cannot tell whether it went through.";
  }
  if (kind.startsWith("review_action")) return "A suggestion from the Brain's review of this month. Accepting only records your choice.";
  if (kind === "campaign_health") {
    return "A running campaign crossed a safety limit. It keeps running until you choose.";
  }
  if (kind === "budget_over") {
    return "Buying these contacts would go over this month's lead budget. Nothing is bought until you choose.";
  }
  if (kind === "manager_change") {
    return "The weekly manager needs a decision. Every channel keeps running meanwhile. A new budget or target goes in the number field; any other change in the note.";
  }
  return "";
}

/** What pressing a button does, in plain words. Shown under the buttons. */
export function answerHelp(kind: string, answer: string): string {
  const human = kind === "human_task" || kind === "human_gate_task";
  switch (answer) {
    case "done":
      return "The work is finished. Tasks waiting on it can start.";
    case "skip":
      return human
        ? "Not doing this one this month. Tasks waiting on it still go ahead."
        : kind === "paid_call_unknown"
          ? "Go on without this part of the list. Nothing more is bought for it."
          : "Leave this step without a result and move on.";
    case "stop":
      return kind === "campaign_health"
        ? "Stop the campaign. Results already in keep counting."
        : "Stop this step. The steps that depend on it will not start.";
    case "keep":
      return kind === "manager_change"
        ? "Change nothing. The channels keep running as planned."
        : "Let the campaign run. The Brain will not ask again about this limit.";
    case "budget":
      return "A bigger lead budget (the new number), used from the next Monday batch.";
    case "audience":
      return "Version B tries this audience (who, in the note) from the next Monday batch.";
    case "offer":
      return "Version B tries this offer (what, in the note) from the next Monday batch.";
    case "capacity":
      return "Your team adds mailboxes, phones or calling hours (say which in the note).";
    case "extend":
      return "Carry the target on into next month (say how in the note).";
    case "lower_target":
      return "A lower target (the new number), used from the next Monday batch.";
    case "trim":
      return "Buy only as many people as the lead budget has left.";
    case "allow":
      return "Buy the full number, over the lead budget.";
    case "retry":
      return "Run this step again.";
    case "rerun":
      return "Do it again. It may then be charged twice.";
    case "continue":
      return "Go on with what was found.";
    case "more":
      return "Search again for more. This uses more paid credits.";
    case "yes":
      return kind === "email_approve" || kind === "whatsapp_send"
        ? "Start sending."
        : kind === "call_start"
          ? "Start calling."
          : "Approve.";
    case "no":
      return "Do not go ahead. Nothing is sent or called.";
    case "feedback":
      return "The Brain rewrites the samples using your note; you then review the new version.";
    case "accept":
      return "Record that you agree. Nothing runs by itself.";
    case "reject":
      return "Record that you disagree.";
    default:
      return "";
  }
}

/** The buttons to offer for a decision, in the order the Brain lists its answers. */
export function answerOptions(kind: string, offered: string[]): AnswerOption[] {
  const allowed = ALLOWED_ANSWERS[kind] ?? [];
  // Positive answer first; only answers the Brain itself offered for this question.
  const order = allowed.filter((a) => !offered.length || offered.includes(a));
  return order
    .map((answer) => {
      const found = OPTIONS[answer] ?? { label: answer, tone: "neutral" as const };
      const base = { ...found, label: KIND_LABELS[kind]?.[answer] ?? found.label };
      const confirm = KIND_CONFIRM[kind]?.[answer] ?? (answer === "yes" ? APPROVAL_CONFIRM[kind] : base.confirm);
      return { answer, ...base, confirm };
    })
    .sort((a, b) => Number(b.tone === "primary") - Number(a.tone === "primary"));
}

/** What happens after an answer is recorded. Nothing runs from the app itself. */
export function afterAnswer(kind: string): string {
  return kind.startsWith("review_action")
    ? "Recorded. Accepting only records the choice; nothing runs automatically."
    : "Recorded. The Brain applies it the next time it runs.";
}
