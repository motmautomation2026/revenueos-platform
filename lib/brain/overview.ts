// The Dashboard's two "how is it going" blocks: the month (goal + how far people got) and one line per channel.
// Every number is one the tools confirm (lib/brain/totals.ts, results.ts); this file only decides what to say about it.

import type { ResultLine } from "./results";
import type { FunnelStage } from "./tools";
import type { CustomerTotals } from "./totals";

const number = new Intl.NumberFormat("en-IN");

export type MonthStep = { key: string; label: string; value: number | null; note: string; percent: number | null };

const share = (part: number, whole: number | null) => (whole ? Math.min(100, Math.round((part / whole) * 100)) : null);

/** The month plan's target per stage ("accounts", "contacts", "emails", "messages", "calls"). */
export const plannedBy = (funnel: FunnelStage[]) => new Map(funnel.map((s) => [s.key, s.planTarget ?? s.target]));

/**
 * How far people got, left to right: companies -> people -> contacted -> replied. Companies and people are everything
 * found for this customer, so they are measured against the plan only while this is their only month; with earlier
 * months in the total a "of 900 planned" would be wrong and is left out.
 */
export function monthSteps(input: {
  totals: Pick<CustomerTotals, "leads"> | null;
  people: { contacted: number; replied: number } | null;
  planned: Map<string, number | null>;
  onlyMonth: boolean;
}): MonthStep[] {
  const { totals, people, planned, onlyMonth } = input;
  const found = (key: string, label: string, value: number | null): MonthStep => {
    const plan = onlyMonth ? (planned.get(key) ?? null) : null;
    return {
      key,
      label,
      value,
      note: value == null ? "Could not be read just now" : plan ? `of ${number.format(plan)} planned` : onlyMonth ? "" : "in total so far",
      percent: value == null ? null : share(value, plan),
    };
  };
  const all = totals?.leads.people ?? null;
  const contacted = people?.contacted ?? null;
  // Contacted and replied are this month's; companies and people are every month's. Compared only while they are the same.
  const ofFound = onlyMonth && contacted != null && all != null && all > 0 && contacted <= all;
  return [
    found("accounts", "Companies found", totals?.leads.companies ?? null),
    found("contacts", "People found", all),
    {
      key: "contacted",
      label: "People contacted",
      value: contacted,
      note: contacted == null ? "Could not be read just now" : ofFound ? `of ${number.format(all!)} found` : "this month",
      percent: ofFound ? share(contacted!, all) : null,
    },
    {
      key: "replied",
      label: "People who replied",
      value: people?.replied ?? null,
      note: people == null ? "Could not be read just now" : people.contacted > 0 ? `of ${number.format(people.contacted)} contacted` : "Nobody contacted yet",
      percent: people ? share(people.replied, people.contacted) : null,
    },
  ];
}

export type ChannelKey = "email" | "call" | "whatsapp";

export type ChannelRow = {
  key: ChannelKey;
  label: string;
  /** People this channel reached this month, and how many the month plan asked for. */
  people: number;
  planned: number | null;
  peopleWord: string;
  /** Delivered messages, or answered calls. */
  through: number;
  throughWord: string;
  replied: number;
  interested: number;
  /** Something that needs a look, in one sentence. */
  warning: string | null;
};

const CHANNELS: { key: ChannelKey; label: string; stage: string; peopleWord: string; throughWord: string }[] = [
  { key: "email", label: "Email", stage: "emails", peopleWord: "emailed", throughWord: "delivered" },
  { key: "call", label: "AI calls", stage: "calls", peopleWord: "called", throughWord: "answered" },
  { key: "whatsapp", label: "WhatsApp", stage: "messages", peopleWord: "messaged", throughWord: "delivered" },
];

/** The Brain's own limits: a campaign above 5% bounces is flagged; calls that never connect are a fault, not a "no". */
const BOUNCE_LIMIT = 0.05;
const FAILED_CALLS_LIMIT = 0.2;

/** One line per channel the customer uses (ticked, or with sends this month), summed over campaigns and versions. */
export function channelRows(input: {
  lines: ResultLine[];
  planned: Map<string, number | null>;
  ticked: ChannelKey[];
  /** Every call of this customer by outcome, as the calling tool reports it. */
  calls: Pick<CustomerTotals["calls"], "total" | "byStatus"> | null;
}): ChannelRow[] {
  return CHANNELS.flatMap(({ key, label, stage, peopleWord, throughWord }) => {
    const months = input.lines.filter((l) => l.channel === key).map((l) => l.month);
    const total = (pick: (c: ResultLine["month"]) => number) => months.reduce((s, c) => s + pick(c), 0);
    const people = total((c) => c.sent);
    if (!people && !input.ticked.includes(key)) return [];

    let warning: string | null = null;
    const bounced = total((c) => c.bounced);
    if (key !== "call" && people >= 10 && bounced / people > BOUNCE_LIMIT) {
      warning = `${number.format(bounced)} of ${number.format(people)} could not be delivered: wrong or closed ${key === "email" ? "addresses" : "numbers"}.`;
    }
    if (key === "call" && input.calls) {
      const failed = input.calls.byStatus.find((s) => s.status.toLowerCase() === "failed")?.count ?? 0;
      if (failed >= 3 && failed / input.calls.total > FAILED_CALLS_LIMIT) {
        // Attempts, not people: a number may be dialled more than once, so this total is not the "called" count.
        warning = `${number.format(failed)} of ${number.format(input.calls.total)} call attempts failed before they reached anyone. This is a calling problem, not people saying no.`;
      }
    }
    return [
      {
        key,
        label,
        people,
        planned: input.planned.get(stage) ?? null,
        peopleWord,
        through: total((c) => c.delivered),
        throughWord,
        replied: total((c) => c.replied),
        interested: total((c) => c.interested),
        warning,
      },
    ];
  });
}

/** Is the month going well? The last weekly check decides, unless the live number has already caught up. */
export function onTrackNow(note: { onTrack: boolean | null; expectedByNow: number | null } | null, interested: number | null): boolean | null {
  if (!note || note.onTrack == null) return null;
  if (note.onTrack) return true;
  return interested != null && note.expectedByNow != null && note.expectedByNow > 0 && interested >= note.expectedByNow;
}
