import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { brainCustomerFor } from "./read";

// READ-ONLY. SEO Pages (pSEO) data lives on the same shared Supabase as the Landing Page tool,
// in landingpage_pseo_plans / landingpage_pseo_entries, keyed by the tool's auth user_id — the
// SAME user_id landingpage_accounts maps our client_reference to. So the account the Landing Page
// tab creates is reused as-is; here we only READ. Writes (plan + publish) go through the tool.
//
// pSEO builds SEO pages INTO an existing landing-page site (a landingpage_projects row / its
// client-<id> repo), so everything is grouped per landing-page "page".

export type PseoEntry = {
  id: string;
  keyword: string | null;
  topic: string | null;
  pageType: string | null;
  /** pending | published | scheduled | ... */
  status: string;
  liveUrl: string | null;
  pagePath: string | null;
  title: string | null;
  createdAt: string | null;
};

export type PseoPage = {
  /** The landing-page project (site) these SEO pages are built into. */
  landingProjectId: string;
  companyName: string | null;
  liveUrl: string | null;
  planned: PseoEntry[];
  published: PseoEntry[];
  plansCount: number;
};

export type PseoView = {
  available: boolean;
  clientReference: string | null;
  linked: boolean;
  accountEmail: string | null;
  pages: PseoPage[];
  totals: { planned: number; published: number };
};

const EMPTY: PseoView = {
  available: false,
  clientReference: null,
  linked: false,
  accountEmail: null,
  pages: [],
  totals: { planned: 0, published: 0 },
};

type EntryRow = {
  id: string;
  project_id: string | null;
  keyword: string | null;
  topic: string | null;
  page_type: string | null;
  status: string | null;
  live_url: string | null;
  page_path: string | null;
  generated_content: { meta?: { title?: string } } | null;
  created_at: string | null;
};

export async function loadPseo(projectId: string): Promise<PseoView> {
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ...EMPTY };

  const db = createAdminClient();
  try {
    const { data: acct } = await db
      .from("landingpage_accounts")
      .select("user_id, email")
      .eq("client_reference", ref)
      .maybeSingle<{ user_id: string; email: string | null }>();
    if (!acct) return { ...EMPTY, available: true, clientReference: ref };

    const { data: projRows } = await db
      .from("landingpage_projects")
      .select("id, company_name, live_url, created_at")
      .eq("user_id", acct.user_id)
      .order("created_at", { ascending: false });

    const { data: entryRows } = await db
      .from("landingpage_pseo_entries")
      .select("id, project_id, keyword, topic, page_type, status, live_url, page_path, generated_content, created_at")
      .eq("user_id", acct.user_id)
      .order("created_at", { ascending: true });

    const { data: planRows } = await db
      .from("landingpage_pseo_plans")
      .select("project_id")
      .eq("user_id", acct.user_id);

    const plansByProject = new Map<string, number>();
    for (const p of planRows ?? []) {
      const pid = String((p as { project_id: string | null }).project_id ?? "");
      if (pid) plansByProject.set(pid, (plansByProject.get(pid) ?? 0) + 1);
    }

    const toEntry = (e: EntryRow): PseoEntry => ({
      id: String(e.id),
      keyword: e.keyword ?? null,
      topic: e.topic ?? null,
      pageType: e.page_type ?? null,
      status: e.status ?? "pending",
      liveUrl: e.live_url ?? null,
      pagePath: e.page_path ?? null,
      title: e.generated_content?.meta?.title ?? e.keyword ?? null,
      createdAt: e.created_at ?? null,
    });

    const byProject = new Map<string, EntryRow[]>();
    for (const e of (entryRows ?? []) as EntryRow[]) {
      const pid = String(e.project_id ?? "");
      if (!pid) continue;
      let arr = byProject.get(pid);
      if (!arr) {
        arr = [];
        byProject.set(pid, arr);
      }
      arr.push(e);
    }

    let plannedTotal = 0;
    let publishedTotal = 0;
    const pages: PseoPage[] = (projRows ?? [])
      .map((p) => {
        const pid = String(p.id);
        const entries = byProject.get(pid) ?? [];
        const planned = entries.filter((e) => e.status === "pending").map(toEntry);
        const published = entries.filter((e) => e.status === "published" || e.status === "scheduled").map(toEntry);
        plannedTotal += planned.length;
        publishedTotal += published.length;
        return {
          landingProjectId: pid,
          companyName: (p.company_name as string) ?? null,
          liveUrl: (p.live_url as string) ?? null,
          planned,
          published,
          plansCount: plansByProject.get(pid) ?? 0,
        };
      })
      // Only pages that have a live site (pSEO builds into a deployed site) or already have pSEO activity.
      .filter((pg) => pg.liveUrl || pg.plansCount > 0 || pg.planned.length || pg.published.length);

    return {
      available: true,
      clientReference: ref,
      linked: true,
      accountEmail: acct.email ?? null,
      pages,
      totals: { planned: plannedTotal, published: publishedTotal },
    };
  } catch {
    return { ...EMPTY, available: true, clientReference: ref };
  }
}
