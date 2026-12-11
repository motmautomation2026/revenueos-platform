/**
 * One set of numbers for a customer, across ALL its runs (not only the latest month plan). Every
 * execution screen reads these, so the sidebar, dashboard and tool pages can never disagree:
 *   leads found    = QuickICP totals for the customer (companies, people)
 *   sent           = what the tool confirms it sent (email SENT, WhatsApp sent/delivered/read, calls placed);
 *                    email UNKNOWN_OUTCOME and SKIPPED are counted on their own, never as sent
 *   people reached = distinct CRM contacts in brain_results_lead (CRM 027), per channel and overall
 *   interested     = distinct contacts brain_results_lead marks interested, on any channel
 *   calls          = brain_results_call (CRM 032), one row per call, counted by status
 */

import type { FunnelStage } from "./tools";

export type LeadRow = { channel: string; contact_id: string; replied: boolean | null; interested: boolean | null };
export type CallRow = { status: string | null };

export type ChannelPeople = { people: number; replied: number; interested: number };

export type CustomerTotals = {
  leads: { companies: number; people: number };
  email: ChannelPeople & { sent: number; unconfirmed: number; skipped: number };
  calls: ChannelPeople & { total: number; byStatus: { status: string; count: number }[] };
  whatsapp: ChannelPeople & { sent: number };
  /** Distinct contacts reached on any channel. */
  reached: number;
  /** Distinct contacts interested on any channel (one person interested on two channels counts once). */
  interested: number;
};

function people(rows: LeadRow[]): ChannelPeople {
  const all = new Set<string>();
  const replied = new Set<string>();
  const interested = new Set<string>();
  for (const r of rows) {
    all.add(r.contact_id);
    if (r.replied) replied.add(r.contact_id);
    if (r.interested) interested.add(r.contact_id);
  }
  return { people: all.size, replied: replied.size, interested: interested.size };
}

export function summariseTotals(input: {
  companies: number;
  people: number;
  leads: LeadRow[];
  calls: CallRow[];
  /** messages_by_status of every brain email campaign, as the email tool reports it. */
  emailStatus: Record<string, unknown>[];
  whatsappSent: number;
}): CustomerTotals {
  const byChannel = (channel: string) => input.leads.filter((r) => r.channel === channel);
  const status = (key: string) =>
    input.emailStatus.reduce((sum, s) => sum + (typeof s[key] === "number" ? (s[key] as number) : 0), 0);

  const callCounts = new Map<string, number>();
  for (const c of input.calls) {
    const key = c.status?.trim() || "unknown";
    callCounts.set(key, (callCounts.get(key) ?? 0) + 1);
  }

  return {
    leads: { companies: input.companies, people: input.people },
    email: { ...people(byChannel("email")), sent: status("SENT"), unconfirmed: status("UNKNOWN_OUTCOME"), skipped: status("SKIPPED") },
    calls: {
      ...people(byChannel("call")),
      total: input.calls.length,
      byStatus: [...callCounts].map(([s, count]) => ({ status: s, count })).sort((a, b) => b.count - a.count),
    },
    whatsapp: { ...people(byChannel("whatsapp")), sent: input.whatsappSent },
    reached: new Set(input.leads.map((r) => r.contact_id)).size,
    interested: new Set(input.leads.filter((r) => r.interested).map((r) => r.contact_id)).size,
  };
}

const number = new Intl.NumberFormat("en-IN");
const plural = (n: number, one: string, many: string) => `${number.format(n)} ${n === 1 ? one : many}`;

/** "465 emails to 225 people · 54 unconfirmed · 49 skipped" */
export function emailLine(e: CustomerTotals["email"]) {
  return [
    `${plural(e.sent, "email", "emails")} to ${plural(e.people, "person", "people")}`,
    e.unconfirmed ? `${number.format(e.unconfirmed)} unconfirmed` : "",
    e.skipped ? `${number.format(e.skipped)} skipped` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "1 call · 1 WhatsApp": interested people per channel (a person on two channels is in both). */
export function interestedLine(t: CustomerTotals) {
  return (
    [
      [t.email.interested, "email"],
      [t.calls.interested, "call"],
      [t.whatsapp.interested, "WhatsApp"],
    ] as const
  )
    .filter(([n]) => n > 0)
    .map(([n, channel]) => `${number.format(n)} ${channel}`)
    .join(" · ");
}

/** "143 completed · 139 no answer · 40 failed" */
export function callOutcomeLine(c: CustomerTotals["calls"]) {
  return c.byStatus.map((s) => `${number.format(s.count)} ${s.status.replace(/_/g, " ").toLowerCase()}`).join(" · ");
}

/**
 * The dashboard pipeline with each result taken from the customer's totals (all runs). Targets stay the
 * plan's. "Interested after calls" (contacts the call channel marked interested) follows "Calls made".
 */
export function applyTotals(funnel: FunnelStage[], totals: CustomerTotals | null): FunnelStage[] {
  if (!totals) return funnel;
  const achieved: Record<string, number> = {
    accounts: totals.leads.companies,
    contacts: totals.leads.people,
    emails: totals.email.people,
    calls: totals.calls.total,
  };
  return funnel.flatMap((stage) => {
    if (!(stage.key in achieved)) return [stage];
    const next = {
      ...stage,
      achieved: achieved[stage.key],
      ...(stage.key === "emails" ? { label: "People emailed" } : {}),
    };
    if (stage.key !== "calls" || !totals.calls.total) return [next];
    return [
      next,
      { ...stage, key: "interested", label: "Interested after calls", achieved: totals.calls.interested, target: null, planTarget: null },
    ];
  });
}
