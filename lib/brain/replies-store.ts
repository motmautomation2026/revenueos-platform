import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildReplies, type CampaignNames, type Reply, type ReplyChannel, type ReplyLeadRow, type ReplyPerson } from "./replies";

const PEOPLE = "quickicp_revenueos_client_people_data";
const COMPANIES = "quickicp_revenueos_client_company_data";
/** shortcut: the newest 300 rows that answered are plenty for one page; older ones are in the CRM. */
const LIMIT = 300;

/**
 * What people replied on one channel, every month, newest first (CRM 027 brain_results_lead + who they are from the
 * Brain's people table). Null = unreadable, so the page never says "nobody replied" when it simply could not look.
 */
export async function loadReplies(
  customer: string,
  channel: ReplyChannel,
  campaigns: CampaignNames | null = null
): Promise<Reply[] | null> {
  try {
    const admin = createAdminClient();
    const answered = channel === "call" ? "answered.eq.true,interested.eq.true,reply_text.not.is.null,call_outcome.not.is.null" : "replied.eq.true,reply_text.not.is.null";
    const { data: rows, error } = await admin
      .from("brain_results_lead")
      .select("contact_id, quickicp_person_id, run_key, task_id, channel, replied, answered, interested, call_outcome, replied_at, reply_text, first_at")
      .eq("customer", customer)
      .eq("channel", channel)
      .or(answered)
      .order("first_at", { ascending: false })
      .limit(LIMIT)
      .returns<ReplyLeadRow[]>();
    if (error || !rows) return null;

    const ids = [...new Set(rows.map((r) => Number(r.quickicp_person_id)).filter((id) => Number.isInteger(id) && id > 0))];
    const people = new Map<string, ReplyPerson>();
    if (ids.length) {
      const { data: found } = await admin
        .from(PEOPLE)
        .select("id, full_name, job_position, company_id, own_company_name")
        .eq("customer", customer)
        .in("id", ids)
        .returns<{ id: number; full_name: string | null; job_position: string | null; company_id: number | null; own_company_name: string | null }[]>();
      const companyIds = [...new Set((found ?? []).map((p) => p.company_id).filter((id): id is number => !!id))];
      const { data: companies } = companyIds.length
        ? await admin.from(COMPANIES).select("id, company_name").in("id", companyIds).returns<{ id: number; company_name: string | null }[]>()
        : { data: [] as { id: number; company_name: string | null }[] };
      const companyOf = new Map((companies ?? []).map((c) => [c.id, c.company_name ?? ""]));
      for (const p of found ?? []) {
        people.set(String(p.id), {
          name: (p.full_name ?? "").trim(),
          role: (p.job_position ?? "").trim(),
          // Their own employer when it is known (company_match), else the company we found them at.
          company: (p.own_company_name || (p.company_id ? companyOf.get(p.company_id) : "") || "").trim(),
        });
      }
    }
    return buildReplies(rows, channel, people, campaigns);
  } catch {
    return null;
  }
}
