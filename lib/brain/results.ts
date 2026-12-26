/**
 * The Results screen's numbers (execution page): per campaign, per version A / B, per channel, this week and month to
 * date, from CRM 027 `brain_results_lead` (one row per person per campaign: sent / delivered / opened / replied /
 * bounced / opted_out / interested, the brain task id, first_at). Real counts only, no estimates.
 *
 *   campaign / version  from the brain task id: W{n}-C{k}-EMAIL-A (R3), W{n}-EMAIL-A (one batch for every campaign,
 *                       before R3: "All campaigns"), C{k}-EMAIL (the plan's own task), anything else "Other".
 *   week / month        first_at from this week's Monday / the 1st of the month, India time (the team's clock).
 *   rates               bounced / sent; opened (email open, WhatsApp read) / delivered; replies / delivered.
 *                       Nothing to divide by = null (shown "—"), never 0% or NaN.
 */

export type ResultLeadRow = {
  /** Who it was, so a person reached on two channels is counted once in `people`. */
  contact_id?: string | null;
  task_id: string | null;
  channel: string;
  delivered: boolean | null;
  opened: boolean | null;
  replied: boolean | null;
  bounced: boolean | null;
  opted_out: boolean | null;
  interested: boolean | null;
  first_at: string | null;
};

export type Counts = {
  sent: number;
  delivered: number;
  bounced: number;
  opened: number;
  replied: number;
  interested: number;
  optedOut: number;
};

export type Rates = { bounced: number | null; opened: number | null; replied: number | null };

export type ResultLine = { campaign: string; version: string; channel: string; week: Counts; month: Counts };

export type Results = {
  weekStart: string;
  monthStart: string;
  lines: ResultLine[];
  /** Month to date, every campaign and channel. */
  month: Counts;
  /** Month to date, each person counted once however many channels reached them. */
  people: { contacted: number; replied: number; interested: number };
  /** What each brain task really sent, by its id ("W1-C1-EMAIL-A"), over the rows given. */
  tasks: Record<string, Counts>;
};

export const MAX_SIGNUPS = 100_000;
const IST_MINUTES = 330;
const DAY = 86_400_000;

/** This week's Monday and the month's 1st, 00:00 India time, as ISO instants (UTC), and the Monday's date. */
export function periods(now: Date = new Date()): { weekStart: string; monthStart: string; monday: string } {
  const ist = new Date(now.getTime() + IST_MINUTES * 60_000);
  const midnight = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
  const monday = midnight - ((ist.getUTCDay() + 6) % 7) * DAY;
  const first = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1);
  const toUtc = (t: number) => new Date(t - IST_MINUTES * 60_000).toISOString();
  return { weekStart: toUtc(monday), monthStart: toUtc(first), monday: new Date(monday).toISOString().slice(0, 10) };
}

const CODES: Record<string, string> = { EMAIL: "email", CALL: "call", WA: "whatsapp" };

/** A same-week call retry (the Brain's call_retry.py): "W3-C1-CALL-A-R1" -> 1; any other id -> null. */
export function retryRound(taskId: string | null): number | null {
  const m = /-R(\d+)$/.exec((taskId ?? "").trim());
  return m ? Number(m[1]) : null;
}

/** A brain task id -> its campaign and version (old and new ids; a call retry counts for the version it retries). */
export function parseTaskId(taskId: string | null): { campaign: string; version: string } {
  const id = (taskId ?? "").trim().replace(/-R\d+$/, "");
  let m = id.match(/^W\d+-(C\d+)-(EMAIL|CALL|WA)-([AB])$/);
  if (m) return { campaign: m[1], version: m[3] };
  m = id.match(/^W\d+-(EMAIL|CALL|WA)-([AB])$/);
  if (m) return { campaign: "All campaigns", version: m[2] };
  m = id.match(/^(C\d+)-(EMAIL|CALL|WA)$/);
  if (m) return { campaign: m[1], version: "—" };
  return { campaign: "Other", version: "—" };
}

export const channelOfCode = (code: string) => CODES[code] ?? null;

export const zero = (): Counts => ({ sent: 0, delivered: 0, bounced: 0, opened: 0, replied: 0, interested: 0, optedOut: 0 });

/** retry: a call retry's row is a person the first call already counted: only what happened now (answered ...) adds. */
function add(into: Counts, r: ResultLeadRow, retry = false) {
  if (!retry) into.sent += 1;
  if (r.delivered) into.delivered += 1;
  if (r.bounced) into.bounced += 1;
  if (r.opened) into.opened += 1;
  if (r.replied) into.replied += 1;
  if (r.interested) into.interested += 1;
  if (r.opted_out) into.optedOut += 1;
}

/** A share, or null when there is nothing to divide by. */
export const ratio = (part: number, whole: number): number | null => (whole > 0 ? part / whole : null);

export const rates = (c: Counts): Rates => ({
  bounced: ratio(c.bounced, c.sent),
  opened: ratio(c.opened, c.delivered),
  replied: ratio(c.replied, c.delivered),
});

/** "12.5%" or "—". */
export const percent = (value: number | null): string =>
  value == null ? "—" : `${(Math.round(value * 1000) / 10).toLocaleString("en-IN")}%`;

const order = (a: string, b: string) => {
  const n = (s: string) => (/^C\d+$/.test(s) ? Number(s.slice(1)) : s === "All campaigns" ? 1e6 : 1e7);
  return n(a) - n(b) || a.localeCompare(b);
};

export function summariseResults(rows: ResultLeadRow[], now: Date = new Date()): Results {
  const { weekStart, monthStart } = periods(now);
  const lines = new Map<string, ResultLine>();
  const month = zero();
  const contacted = new Set<string>();
  const replied = new Set<string>();
  const interested = new Set<string>();
  const tasks: Record<string, Counts> = {};
  for (const r of rows) {
    const at = r.first_at ? new Date(r.first_at).getTime() : NaN;
    const inMonth = at >= new Date(monthStart).getTime();
    const inWeek = at >= new Date(weekStart).getTime();     // a week may start in the month before
    if (!inMonth && !inWeek) continue;
    if (r.task_id) add((tasks[r.task_id] ??= zero()), r);
    const { campaign, version } = parseTaskId(r.task_id);
    const retry = retryRound(r.task_id) != null;
    const key = `${campaign}|${r.channel}|${version}`;
    const line = lines.get(key) ?? { campaign, version, channel: r.channel, week: zero(), month: zero() };
    lines.set(key, line);
    if (inWeek) add(line.week, r, retry);
    if (inMonth) {
      add(line.month, r, retry);
      add(month, r, retry);
      if (r.contact_id) contacted.add(r.contact_id);
      if (r.contact_id && r.replied) replied.add(r.contact_id);
      if (r.contact_id && r.interested) interested.add(r.contact_id);
    }
  }
  const sorted = [...lines.values()].sort(
    (a, b) => order(a.campaign, b.campaign) || a.channel.localeCompare(b.channel) || a.version.localeCompare(b.version),
  );
  return { weekStart, monthStart, lines: sorted, month, people: { contacted: contacted.size, replied: replied.size, interested: interested.size }, tasks };
}

/** Sign-ups typed in by the owner, week by week: this week's number and the month's sum. */
export function signupTotals(
  weeks: { week_start: string; signups: number }[],
  monday: string,
): { thisWeek: number | null; month: number } {
  const monthKey = monday.slice(0, 7);
  return {
    thisWeek: weeks.find((w) => w.week_start === monday)?.signups ?? null,
    month: weeks.filter((w) => w.week_start.slice(0, 7) === monthKey).reduce((s, w) => s + w.signups, 0),
  };
}
