import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { periods, signupTotals, summariseResults, type ResultLeadRow, type Results } from "./results";

export const SIGNUP_TABLE = "revenueos_weekly_signups";

export type ResultsData = {
  results: Results;
  monday: string;
  /** null = the sign-ups table is not there yet (migration 0022 not run): the field is hidden. */
  signups: { thisWeek: number | null; month: number } | null;
};

/** This week + month to date from CRM 027 brain_results_lead, and the owner's typed sign-ups. Null = unreadable. */
export async function loadResults(projectId: string, customer: string, now: Date = new Date()): Promise<ResultsData | null> {
  try {
    const admin = createAdminClient();
    const { weekStart, monthStart, monday } = periods(now);
    const since = weekStart < monthStart ? weekStart : monthStart;
    const rows: ResultLeadRow[] = [];
    // shortcut: pages of 1000 (the Data API's row cap), fine for a month of one customer; a view per task past that
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin
        .from("brain_results_lead")
        .select("contact_id, task_id, channel, delivered, opened, replied, bounced, opted_out, interested, first_at")
        .eq("customer", customer)
        .gte("first_at", since)
        // unique order so pages never overlap
        .order("contact_id").order("task_row_id").order("channel").order("campaign_ref")
        .range(from, from + 999)
        .returns<ResultLeadRow[]>();
      if (error || !data) return null;
      rows.push(...data);
      if (data.length < 1000) break;
    }
    const { data: weeks, error } = await admin
      .from(SIGNUP_TABLE)
      .select("week_start, signups")
      .eq("project_id", projectId)
      .gte("week_start", `${monday.slice(0, 7)}-01`)
      .returns<{ week_start: string; signups: number }[]>();
    return { results: summariseResults(rows, now), monday, signups: error ? null : signupTotals(weeks ?? [], monday) };
  } catch {
    return null;
  }
}

/** The owner's sign-ups for one week (a Monday), replacing what was typed before. */
export async function saveSignups(projectId: string, userId: string, monday: string, signups: number) {
  const { error } = await createAdminClient()
    .from(SIGNUP_TABLE)
    .upsert({ project_id: projectId, week_start: monday, signups, updated_by: userId }, { onConflict: "project_id,week_start" });
  return !error;
}
