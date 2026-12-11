// The outreach channels the customer chose: one fixed checklist question, ticked as checkboxes.
//
// Only the three TOOL channels are listed (email tool, WhatsApp tool, Quickhowl AI calls). Human
// tele-calling of hot leads always stays, and non-tool channels (field visits, LinkedIn, the
// customer's own calling) are not part of this choice. The Brain reads the answer by CHANNELS_CODE.
//
// Stored as the checked labels joined by ", " (e.g. "Email, WhatsApp"). An empty, unknown or missing
// answer means ALL channels, so older checklists and projects behave exactly as before.

import { SENDER_CODES, withFixedSenderQuestions } from "./checklist-sender";

export const CHANNELS_CODE = "CHANNELS";
export const CHANNELS_CATEGORY = "Outreach channels";
export const CHANNEL_OPTIONS = ["Email", "WhatsApp", "AI calls"] as const;
export type Channel = (typeof CHANNEL_OPTIONS)[number];

export const CHANNELS_ITEM = {
  code: CHANNELS_CODE,
  category: CHANNELS_CATEGORY,
  question: "Which outreach channels should MOTM run for you? Tick at least one.",
  options: [...CHANNEL_OPTIONS] as string[],
  reason: "Decides which tool channels the plan and the Brain use.",
};

export const CHANNELS_HINT =
  "Applies from the next weekly batch; running campaigns continue. A newly ticked channel may start next month. " +
  "Unticking may lower what this month's target can reach.";

type Question = Parameters<typeof withFixedSenderQuestions>[0][number];

/** Every question to store: the channels question first (always asked), then the agent's and the sender ones. */
export function withFixedQuestions<T extends Question>(questions: T[]) {
  // The agent is told not to ask about channels; a stray question of its own in this section is dropped.
  const own = questions.filter((q) => q.category.trim().toLowerCase() !== CHANNELS_CATEGORY.toLowerCase());
  return [{ ...CHANNELS_ITEM, options: [...CHANNELS_ITEM.options], prefilled_answer: null }, ...withFixedSenderQuestions(own)];
}

/** Only the channels really ticked, in option order; [] when none (used to validate). */
export function pickedChannels(answer: string | null | undefined): Channel[] {
  // An Excel import may say "Email and WhatsApp" or use ; or new lines.
  const words = (answer ?? "").split(/[,;/\n]|\band\b|&/i).map((part) => part.trim().toLowerCase());
  return CHANNEL_OPTIONS.filter((option) => words.includes(option.toLowerCase()));
}

/** The channels to use: the ticked ones, or all three when nothing valid is ticked (old checklists). */
export function parseChannels(answer: string | null | undefined): Channel[] {
  const picked = pickedChannels(answer);
  return picked.length ? picked : [...CHANNEL_OPTIONS];
}

/** Why a channels answer cannot be submitted or saved, or null. At least one channel is required. */
export function channelsAnswerProblem(answer: string | null | undefined): string | null {
  return pickedChannels(answer).length ? null : "Tick at least one outreach channel (Email, WhatsApp or AI calls).";
}

/** The stored form of a set of ticked channels. */
export function formatChannels(channels: readonly string[]): string {
  return CHANNEL_OPTIONS.filter((option) => channels.includes(option)).join(", ");
}

/** The questions to show: the email sender ones are hidden while Email is not ticked. */
export function visibleItems<T extends { id: string; code: string }>(items: T[], answers: Record<string, string>): T[] {
  const channels = items.find((item) => item.code === CHANNELS_CODE);
  if (!channels || parseChannels(answers[channels.id]).includes("Email")) return items;
  return items.filter((item) => !SENDER_CODES.includes(item.code));
}

/** The line pinned above the filled checklist for the plan agents. */
export function selectedChannelsLine(answer: string | null | undefined): string {
  const picked = parseChannels(answer);
  const off = CHANNEL_OPTIONS.filter((option) => !picked.includes(option));
  return (
    `SELECTED OUTREACH CHANNELS: ${picked.join(", ")}` +
    (off.length ? ` (NOT selected, do not plan them: ${off.join(", ")})` : "") +
    ". Human tele-calling of hot leads always stays."
  );
}

// How a plan names a tool channel. "AI calls" is Quickhowl only: plain tele-calling is human and stays.
const MENTIONS: Record<Channel, RegExp> = {
  Email: /\be-?mail/i,
  WhatsApp: /whats\s*app/i,
  "AI calls": /quickhowl|\b(ai|automated|voice[- ]?bot|robo)[- ]?(call|calling|caller|voice)/i,
};
const TEAM_LABEL = /done by your team/i;

/**
 * The unticked tool channels the GTM plan's execution still names in its channels list, so the page
 * can ask "regenerate?". A channel labelled "done by your team" is the customer's own and is skipped.
 */
export function unpickedInPlan(execution: unknown, answer: string | null | undefined): Channel[] {
  const picked = parseChannels(answer);
  const channels = (execution as { channels?: unknown } | null)?.channels;
  if (!Array.isArray(channels)) return [];
  const texts = channels
    .map((entry) => {
      const c = (entry ?? {}) as Record<string, unknown>;
      return [c.channel, c.scope_item].filter((v): v is string => typeof v === "string").join(" ");
    })
    .filter((text) => !TEAM_LABEL.test(text));
  return CHANNEL_OPTIONS.filter((option) => !picked.includes(option) && texts.some((text) => MENTIONS[option].test(text)));
}

/** The plan note, or null when the plan matches the choice. */
export function channelsMismatchNote(execution: unknown, answer: string | null | undefined): string | null {
  const found = unpickedInPlan(execution, answer);
  return found.length ? `Plan mentions channels you've unticked (${found.join(", ")}) — regenerate?` : null;
}
