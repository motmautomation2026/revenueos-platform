// What a waiting question says to someone who has never heard of the Brain: a short title and the reason, in plain
// words. The Brain's own sentence ("W2-C1-CALL-A failed: STOPPED: … retry = run it again, skip = …") is kept for
// "Technical details". A text we do not recognise is shown as the Brain wrote it, minus its list of answers: the
// buttons already say what each answer does. Pure functions, no React.

import { decisionIntro } from "./answers";
import { knownCallProblem } from "./call-errors";
import type { DecisionCard, Step } from "./view";

export type DecisionWords = { title: string; reason: string };

const number = new Intl.NumberFormat("en-IN");
const people = (n: number) => `${number.format(n)} ${n === 1 ? "person" : "people"}`;
const digits = (text: string) => Number(text.replace(/,/g, ""));

const STEP_STOPPED: Record<Step, string> = {
  companies: "The company search stopped",
  people: "The people search stopped",
  email: "The emails could not start",
  whatsapp: "The WhatsApp messages could not start",
  calls: "The calls could not start",
};

type Known = { match: RegExp; short: string; reason: string | ((m: RegExpExecArray) => string) };

/** Why a tool task stopped. First match wins, so the exact causes come before the general ones. */
const FAILURES: Known[] = [
  {
    match: /no phone number among .*?(\d+) people/i,
    short: "no phone numbers",
    reason: (m) =>
      `None of the ${m[1]} people in this group has a phone number. Add numbers under Data research and retry, or skip these calls.`,
  },
  {
    match: /no connected mailbox/i,
    short: "no mailbox is connected",
    reason: "There is no mailbox to send from. Connect one under Credentials, then retry.",
  },
  {
    match: /daily limit for sample generation/i,
    short: "today's limit is reached",
    reason: "The email tool has written as many samples as it may write in one day. Retry tomorrow.",
  },
  {
    match: /no credits remaining|insufficient_quota|exceeded your current quota/i,
    short: "the AI account is out of credits",
    reason: "The AI account that writes this content has no credits left. Add credits to it, then retry.",
  },
  {
    match: /already being worked in the CRM/i,
    short: "nobody new to contact",
    reason: "Everyone in this group is already being followed up in the CRM, so there is nobody left to contact.",
  },
  {
    match: /needs the (people|company) ids of a done/i,
    short: "an earlier step has no results",
    reason: (m) => `This step needs the ${m[1] === "people" ? "people" : "companies"} an earlier step finds, and that step has none.`,
  },
  {
    match: /no valid industries or locations/i,
    short: "nothing to search for",
    reason: "The search tool does not know any of the industries or places in the plan.",
  },
  {
    match: /_KEY is not set/i,
    short: "the tool is not set up",
    reason: "The key for this tool is missing in the Brain's settings. Ask whoever runs the Brain to add it, then retry.",
  },
];

const NO_ANSWER: Known = {
  match: /empty reply|did not answer|timed out|timeout|ConnectError|getaddrinfo|\b50[234]\b/i,
  short: "a tool did not answer",
  reason: "The tool could not be reached. This is often only temporary, so retry first.",
};

/** "T4: no phone number … . retry = run it again, skip = …" -> without the task id and the list of answers. */
export function withoutAnswers(text: string): string {
  return text
    .replace(/\s*(?:Choose one:\s*)?\b(?:yes|no|retry|rerun|skip|stop|continue|more|keep|trim|allow|budget|done|accept|reject) = [\s\S]*$/, "")
    .replace(/\.{2,}$/, ".")
    .trim();
}

/** Why a task stopped, in plain words; null when we do not recognise the error. */
export function explainFailure(raw: string, step: Step | null): { short: string; reason: string } | null {
  for (const known of FAILURES) {
    const m = known.match.exec(raw);
    if (m) return { short: known.short, reason: typeof known.reason === "string" ? known.reason : known.reason(m) };
  }
  const call = step === "calls" ? knownCallProblem(raw) : null;
  if (call) return { short: "", reason: `${call.what} ${call.next.replace(/ on the Dashboard/g, "")}` };
  return NO_ANSWER.match.test(raw) ? { short: NO_ANSWER.short, reason: NO_ANSWER.reason as string } : null;
}

/** The title of a stopped task: "The calls could not start: no phone numbers". */
export const stoppedTitle = (step: Step | null, short = "") =>
  `${step ? STEP_STOPPED[step] : "A step stopped"}${short ? `: ${short}` : ""}`;

export function describeDecision(d: Pick<DecisionCard, "kind" | "title" | "text" | "why" | "task" | "place" | "review">): DecisionWords {
  const text = withoutAnswers(d.text);
  const intro = decisionIntro(d.kind);

  if (d.kind === "human_task" || d.kind === "human_gate_task") {
    return { title: d.task?.title || d.title, reason: d.task ? intro : text || intro };
  }

  if (d.kind === "task_failed") {
    // "W2-C1-CALL-A failed: STOPPED: <why>"
    const raw = text.replace(/^\S+ failed:\s*/i, "").replace(/^STOPPED:\s*/i, "");
    const known = explainFailure(raw, d.place.step);
    if (known) return { title: stoppedTitle(d.place.step, known.short), reason: known.reason };
    return {
      title: stoppedTitle(d.place.step),
      reason: raw && raw.length <= 180 ? `It reported: “${raw}”` : "The exact message is under Technical details.",
    };
  }

  if (d.kind === "paid_call_unknown") {
    const what = /emails? call/i.test(text) ? "email lookup" : /compan/i.test(text) ? "company search" : "people search";
    return {
      title: `A paid ${what} was cut off`,
      reason: "It stopped halfway, so we cannot tell whether it finished or was charged. Nothing more happens here until you choose.",
    };
  }

  if (d.kind === "goal_check" || d.kind === "goal_check_final") {
    // A later week whose campaign search found nothing new (the Brain's `goal_text`, `used_up`).
    const out = /no new companies found for (.+?)\. This campaign's search has run out: the (\d[\d,]*) companies/i.exec(text);
    if (out) {
      return {
        title: `No new companies left for ${out[1]}`,
        reason:
          `Earlier weeks already found every company this search can find. The ${number.format(digits(out[2]))} ` +
          "companies we have were mostly contacted already, so little will be sent from them. Try a wider search, " +
          "go on with what we have, or skip this week.",
      };
    }
    const m = /(\d[\d,]*) of (\d[\d,]*)/.exec(text);
    const what = d.place.step === "companies" || /\bcompanies\b/i.test(text) ? "companies" : "people";
    if (m) {
      return {
        title: `Found ${number.format(digits(m[1]))} of ${number.format(digits(m[2]))} ${what}`,
        reason: "The search found fewer than planned. Everything found so far is saved.",
      };
    }
  }

  if (d.kind === "call_start") {
    const m = /(\d+) contact/.exec(text);
    const hours = /Calls run (\d\d):00-(\d\d):00/.exec(text);
    const clock = (h: string) => `${((Number(h) + 11) % 12) + 1} ${Number(h) < 12 ? "am" : "pm"}`;
    const test = /TEST MODE/.test(text) ? " This is test mode: only your own test numbers ring." : "";
    return {
      title: m ? `Start calling ${people(Number(m[1]))}?` : "Start the calls?",
      reason: `The AI calls them one at a time${hours ? `, ${clock(hours[1])} to ${clock(hours[2])}, Monday to Saturday` : ""}. No call is made until you approve.${test}`,
    };
  }

  if (d.kind === "whatsapp_send") {
    const m = /(\d+) contact/.exec(text);
    return { title: m ? `Send WhatsApp messages to ${people(Number(m[1]))}?` : "Send the WhatsApp messages?", reason: intro };
  }

  if (d.kind === "email_approve") {
    if (d.review?.status === "failed") return { title: "Some sample emails could not be written", reason: "" };
    if (d.review?.status === "stale") return { title: "The sample emails are out of date", reason: "" };
    const m = /(\d+) recipient/.exec(text);
    const test = /TEST MODE/.test(text) ? " This is test mode: only team inboxes get them." : "";
    return { title: m ? `Send these emails to ${people(Number(m[1]))}?` : "Approve the sample emails", reason: `${intro}${test}` };
  }

  if (d.kind === "campaign_health") {
    // "T9 email campaign MOTM-…: 77 of 225 emails bounced (34%, limit 5%)."
    const what = text.replace(/^[^:]*campaign[^:]*:\s*/i, "").replace(/\.$/, "");
    if (what) return { title: what[0].toUpperCase() + what.slice(1), reason: intro };
  }

  if (d.kind === "budget_over") {
    const m = /buying (\d[\d,]*) more people would bring this month to (\d[\d,]*) of its lead budget of (\d[\d,]*)/i.exec(text);
    if (m) {
      return {
        title: "This goes over the month's budget for people",
        reason: `Buying ${number.format(digits(m[1]))} more people brings the month to ${number.format(digits(m[2]))}. The budget is ${number.format(digits(m[3]))}. Nothing is bought until you choose.`,
      };
    }
  }

  if (d.kind === "manager_change") {
    const m = /forecast is ([\d.]+) interested of the target (\d+)/i.exec(text);
    if (m) {
      const about = Math.round(Number(m[1]));
      return {
        title: "This month may miss its goal",
        reason: `At this pace about ${people(about)} will be interested by the end of the month, and the goal is ${m[2]}. Everything keeps running while you decide.`,
      };
    }
    return { title: d.title, reason: text || intro };
  }

  if (d.kind.startsWith("review_action")) return { title: text || d.title, reason: d.why || intro };

  return { title: d.title, reason: text || intro || "The Brain is waiting for an answer." };
}
