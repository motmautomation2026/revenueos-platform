// The channels the customer chose: one fixed checklist question, ticked as checkboxes.
//
// Three OUTREACH tool channels (email tool, WhatsApp tool, Quickhowl AI calls) plus the Landing page +
// pSEO channel (in development; its tool is the landing page tool). Human tele-calling of hot leads
// always stays, and non-tool channels (field visits, LinkedIn, the customer's own calling) are not part
// of this choice. The Brain reads the answer by CHANNELS_CODE and maps labels with CHANNEL_CODES.
//
// Stored as the checked labels joined by ", " (e.g. "Email, WhatsApp"). An answer with no outreach
// channel ticked (empty, unknown, an older checklist) means Email + WhatsApp + AI calls, never the
// landing page, so existing projects behave exactly as before.

import { SENDER_CODES } from "./checklist-sender";
import { isCredentialQuestion } from "./credentials";

export const CHANNELS_CODE = "CHANNELS";
export const CHANNELS_CATEGORY = "Outreach channels";
export const LANDING_CHANNEL = "Landing page + pSEO (in development)";
export const OUTREACH_CHANNELS = ["Email", "WhatsApp", "AI calls"] as const;
export const CHANNEL_OPTIONS = [...OUTREACH_CHANNELS, LANDING_CHANNEL] as const;
export type Channel = (typeof CHANNEL_OPTIONS)[number];

/** Label -> the channel name the Brain uses (its weekly planner says email / whatsapp / call). Read in round 2. */
export const CHANNEL_CODES: Record<Channel, string> = {
  Email: "email",
  WhatsApp: "whatsapp",
  "AI calls": "call",
  [LANDING_CHANNEL]: "landing_pseo",
};

export const CHANNELS_ITEM = {
  code: CHANNELS_CODE,
  category: CHANNELS_CATEGORY,
  question: "Which channels should MOTM run for you? Tick at least one.",
  options: [...CHANNEL_OPTIONS] as string[],
  reason: "Decides which tool channels the plan and the Brain use.",
};

export const CHANNELS_HINT =
  "Changes apply from the next weekly batch; running campaigns continue. A newly ticked channel may start next " +
  "month. Unticking may lower what the month target can reach.";

type Question = { category: string; question: string; options: string[]; prefilled_answer?: string | null; reason?: string | null };

/**
 * Every question to store: the channels question first (always asked), then the agent's own, numbered Q-1...
 * The agent is told not to ask about channels or credentials; a stray question of its own about either is dropped
 * (credentials, senders and the email style live on the Credentials tab).
 */
export function withFixedQuestions<T extends Question>(questions: T[]): (Question & { code: string })[] {
  const own = questions.filter(
    (q) => q.category.trim().toLowerCase() !== CHANNELS_CATEGORY.toLowerCase() && !isCredentialQuestion(q)
  );
  return [
    { ...CHANNELS_ITEM, options: [...CHANNELS_ITEM.options], prefilled_answer: null },
    ...own.map((q, index) => ({ ...q, code: `Q-${index + 1}` })),
  ];
}

/** Only the channels really ticked, in option order; [] when none (used to validate). */
export function pickedChannels(answer: string | null | undefined): Channel[] {
  // An Excel import may say "Email and WhatsApp" or use ; or new lines.
  const words = (answer ?? "").split(/[,;/\n]|\band\b|&/i).map((part) => part.trim().toLowerCase());
  return CHANNEL_OPTIONS.filter((option) =>
    option === LANDING_CHANNEL
      ? words.some((word) => word.startsWith("landing page"))
      : words.includes(option.toLowerCase())
  );
}

const hasOutreach = (channels: readonly Channel[]) => channels.some((c) => c !== LANDING_CHANNEL);

/** True when the ONLY channel chosen is the landing page + pSEO (an inbound-only project). */
export function isLandingOnlyChannels(channels: readonly Channel[]): boolean {
  return channels.length > 0 && channels.every((c) => c === LANDING_CHANNEL);
}

/**
 * The channels to use:
 *   an outreach channel ticked  -> exactly the ticked ones (landing page kept only if also ticked)
 *   ONLY the landing page ticked -> just the landing page (an inbound-only project). This case cannot be
 *     reached today: channelsAnswerProblem still blocks landing-only at submit and save, so no landing-only
 *     answer is ever persisted. It is groundwork for a future standalone landing+pSEO channel; when that gate
 *     opens the Brain's intake_adapter.channel_codes() must mirror this (today it still expands to all three).
 *   nothing recognised ticked (empty, unknown, an older checklist) -> the three outreach channels, never the
 *     landing page, so existing projects behave exactly as before.
 */
export function parseChannels(answer: string | null | undefined): Channel[] {
  const picked = pickedChannels(answer);
  if (hasOutreach(picked)) return picked;
  if (picked.includes(LANDING_CHANNEL)) return [LANDING_CHANNEL];
  return [...OUTREACH_CHANNELS];
}

/**
 * Why a channels answer cannot be submitted or saved, or null. At least one channel must be ticked; a
 * landing-page-only (inbound) project is allowed — its landing page + SEO pages are built from the
 * Execution page's Auto-build card, and it is kept out of the Brain's campaign run (createRequest).
 */
export function channelsAnswerProblem(answer: string | null | undefined): string | null {
  return pickedChannels(answer).length > 0 ? null : "Tick at least one channel.";
}

/** The stored form of a set of ticked channels. */
export function formatChannels(channels: readonly string[]): string {
  return CHANNEL_OPTIONS.filter((option) => channels.includes(option)).join(", ");
}

/**
 * The questions to show. Credential questions of older checklists (the SENDER-* items, and the agent's own ones
 * about SMTP, passwords...) are never shown: they are set on the Credentials tab. Their answers are kept (fallback).
 */
export function visibleItems<T extends { id: string; code: string; category?: string; question?: string }>(
  items: T[]
): T[] {
  return items.filter(
    (item) =>
      !SENDER_CODES.includes(item.code) &&
      !(item.code !== CHANNELS_CODE && isCredentialQuestion({ category: item.category ?? "", question: item.question ?? "" }))
  );
}

/**
 * The line pinned above the filled checklist for the plan agents. It names only the ticked channels:
 * a list of unticked ones was read by the model as channels to use.
 */
export function selectedChannelsLine(answer: string | null | undefined): string {
  const picked = parseChannels(answer).map((c) => (c === LANDING_CHANNEL ? "Landing page + pSEO" : c));
  return `SELECTED OUTREACH CHANNELS: ${picked.join(", ")}. Human tele-calling of hot leads always stays.`;
}

// How a plan names a tool channel. "AI calls" is Quickhowl only: plain tele-calling is human and stays.
const MENTIONS: Record<Channel, RegExp> = {
  Email: /\be-?mail/i,
  WhatsApp: /whats\s*app/i,
  "AI calls": /quickhowl|\b(ai|automated|voice[- ]?bot|robo)[- ]?(call|calling|caller|voice)/i,
  [LANDING_CHANNEL]: /landing[- ]page|\bpseo\b|programmatic seo/i,
};
// Outside the channels list (roadmap, next_steps, prerequisites) only an OUTREACH use of a tool counts:
// "send the link by email" or "human tele-calling" is not the Email or AI calls channel.
const OUTREACH_MENTIONS: Record<Channel, RegExp> = {
  Email: /e-?mail (outreach|campaign|sequence)|cold e-?mail|e-?mail agent|mailbox|sending domain/i,
  WhatsApp: MENTIONS.WhatsApp,
  "AI calls": /\bai[- ]?call|quickhowl|voice[- ]?agent|caller line/i,
  [LANDING_CHANNEL]: MENTIONS[LANDING_CHANNEL],
};
const TEAM_LABEL = /done by your team/i;

export type PlanMismatch = { unticked: Channel[]; missing: Channel[] };

/** Every string inside a JSON value. */
const strings = (value: unknown): string[] =>
  typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];

/**
 * How the GTM plan differs from the choice: unticked tool channels it still names (in channels,
 * roadmap, next_steps or prerequisites; outside channels only an outreach use counts), and ticked ones its channels list does not name. Text
 * labelled "done by your team" is the customer's own and is skipped. Only checked once a channel is
 * really ticked: an old checklist (nothing ticked) never mismatches.
 */
export function planMismatch(execution: unknown, answer: string | null | undefined): PlanMismatch {
  const none = { unticked: [], missing: [] };
  const plan = (execution ?? {}) as Record<string, unknown>;
  if (!Array.isArray(plan.channels) || !hasOutreach(pickedChannels(answer))) return none;
  const picked = parseChannels(answer);
  const channelTexts = plan.channels
    .map((entry) => {
      const c = (entry ?? {}) as Record<string, unknown>;
      return [c.channel, c.scope_item].filter((v): v is string => typeof v === "string").join(" ");
    })
    .filter((text) => !TEAM_LABEL.test(text));
  const otherTexts = strings([plan.roadmap, plan.next_steps, plan.prerequisites]).filter((text) => !TEAM_LABEL.test(text));
  const named = (option: Channel, texts: string[], mentions = MENTIONS) => texts.some((text) => mentions[option].test(text));
  return {
    unticked: CHANNEL_OPTIONS.filter(
      (option) => !picked.includes(option) && (named(option, channelTexts) || named(option, otherTexts, OUTREACH_MENTIONS))
    ),
    missing: picked.filter((option) => !named(option, channelTexts)),
  };
}

/** What the Execution agent is told when its plan does not match the choice, or null when it does. */
export function channelsRepairMessage(execution: unknown, answer: string | null | undefined): string | null {
  const { unticked, missing } = planMismatch(execution, answer);
  if (!unticked.length && !missing.length) return null;
  return [
    `The customer selected ONLY these outreach channels: ${parseChannels(answer).join(", ")}.`,
    ...(unticked.length
      ? [`Your plan still names ${unticked.join(", ")}: remove every mention from channels, roadmap, next_steps and prerequisites (including numbers, lines or tools for them), whatever the signed scope or CAM notes say.`]
      : []),
    ...(missing.length ? [`Your channels list has no entry for ${missing.join(", ")}: add one.`] : []),
    "Return the corrected full JSON.",
  ].join(" ");
}

/** The plan note, or null when the plan matches the choice. */
export function channelsMismatchNote(execution: unknown, answer: string | null | undefined): string | null {
  const { unticked, missing } = planMismatch(execution, answer);
  if (!unticked.length && !missing.length) return null;
  const parts = [
    ...(unticked.length ? [`It still has ${unticked.join(", ")}.`] : []),
    ...(missing.length ? [`It has no ${missing.join(", ")}.`] : []),
  ];
  return `Plan doesn't match your channels — regenerate? ${parts.join(" ")}`;
}
