import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { brainCustomerFor } from "./read";

// READ-ONLY. The pseo_* tables are written by the pSEO tool (the standalone revenueos_pseo app,
// a SEPARATE tool from the Landing Page one) on the shared Supabase. pseo_accounts maps our
// client_reference -> the tool's Supabase auth user_id; every other pseo_* row is keyed by that
// user_id. RLS has no policies, so we read with the service-role client, only after the caller has
// checked the signed-in user owns the project. Every read fails open: a missing table or error
// shows an empty tab, never an error page.
//
// A pSEO project is built FROM an existing website (the customer's live site or a landing page we
// built). Its plan is a set of keyword "entries"; each entry is generated and published as one SEO
// page. What matters per entry: its status (pending/approved/scheduled/published) and its live
// generation_status (the async publish pipeline the page polls).

/** The pSEO tool's per-entry publish pipeline, in order (generation_status column). */
export const PSEO_GEN_STAGES = [
  "idle",
  "queued",
  "generating",
  "generated",
  "publishing",
  "verifying",
  "committed",
  "live",
] as const;

export type PseoEntry = {
  id: string;
  planId: string | null;
  projectId: string;
  keyword: string | null;
  topic: string | null;
  pageType: string | null;
  /** pending | approved | scheduled | published */
  status: string | null;
  /** idle | queued | generating | generated | publishing | verifying | committed | verification_failed | live | stopped | failed */
  generationStatus: string | null;
  liveUrl: string | null;
  pagePath: string | null;
  publishedAt: string | null;
  createdAt: string | null;
};

export type PseoPublishTarget = {
  id: string;
  method: string;
  /** pending | verified | failed */
  status: string;
  /** Non-secret config summary (repo/host), never the credential. */
  label: string | null;
  verifiedAt: string | null;
};

export type PseoProject = {
  id: string;
  companyName: string | null;
  sourceUrl: string | null;
  liveUrl: string | null;
  githubRepo: string | null;
  createdAt: string | null;
  entries: PseoEntry[];
  /** Whether a plan has been generated for this project yet. */
  hasPlan: boolean;
  /** Publishing targets connected to this site (a verified one is needed to go live). */
  targets: PseoPublishTarget[];
  /** True once a verified target exists — only then does Publish actually deploy. */
  canPublish: boolean;
};

export type PseoView = {
  /** The project is linked to a Brain customer key (so pSEO data can exist for it). */
  available: boolean;
  clientReference: string | null;
  /** The tool has an account linked to this project's client_reference. */
  linked: boolean;
  accountEmail: string | null;
  projects: PseoProject[];
  totals: { projects: number; entries: number; published: number };
  /** The data could not be read: nothing here means "unknown", never "there is none". */
  readFailed?: boolean;
};

const EMPTY: PseoView = {
  available: false,
  clientReference: null,
  linked: false,
  accountEmail: null,
  projects: [],
  totals: { projects: 0, entries: 0, published: 0 },
};

type EntryRow = {
  id: string;
  plan_id: string | null;
  project_id: string;
  keyword: string | null;
  topic: string | null;
  page_type: string | null;
  status: string | null;
  generation_status: string | null;
  live_url: string | null;
  page_path: string | null;
  published_at: string | null;
  created_at: string | null;
};

function mapEntry(e: EntryRow): PseoEntry {
  return {
    id: String(e.id),
    planId: e.plan_id ?? null,
    projectId: String(e.project_id),
    keyword: e.keyword ?? null,
    topic: e.topic ?? null,
    pageType: e.page_type ?? null,
    status: e.status ?? null,
    generationStatus: e.generation_status ?? null,
    liveUrl: e.live_url ?? null,
    pagePath: e.page_path ?? null,
    publishedAt: e.published_at ?? null,
    createdAt: e.created_at ?? null,
  };
}

export async function loadPseo(projectId: string): Promise<PseoView> {
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ...EMPTY, readFailed: true }; // every project has a key: none = it could not be read

  const db = createAdminClient();
  try {
    const { data: acct, error: acctError } = await db
      .from("pseo_accounts")
      .select("user_id, email")
      .eq("client_reference", ref)
      .maybeSingle<{ user_id: string; email: string | null }>();
    if (acctError) throw acctError;
    if (!acct) return { ...EMPTY, available: true, clientReference: ref };

    const { data: projRows, error: projRowsError } = await db
      .from("pseo_projects")
      .select("id, company_name, source_url, live_url, github_repo, created_at")
      .eq("user_id", acct.user_id)
      .order("created_at", { ascending: false });
    if (projRowsError) throw projRowsError;

    const projects: PseoProject[] = [];
    const ids = (projRows ?? []).map((p) => String(p.id));

    // Entries + plans for this account's own projects (never other tenants' rows).
    const entriesByProject: Record<string, PseoEntry[]> = {};
    const planCount: Record<string, number> = {};
    if (ids.length) {
      const { data: entryRows, error: entryRowsError } = await db
        .from("pseo_entries")
        .select("id, plan_id, project_id, keyword, topic, page_type, status, generation_status, live_url, page_path, published_at, created_at")
        .in("project_id", ids)
        .order("created_at", { ascending: true });
      if (entryRowsError) throw entryRowsError;
      for (const e of (entryRows ?? []) as EntryRow[]) {
        (entriesByProject[String(e.project_id)] ??= []).push(mapEntry(e));
      }
      const { data: planRows, error: planRowsError } = await db
        .from("pseo_plans")
        .select("project_id")
        .in("project_id", ids);
      if (planRowsError) throw planRowsError;
      for (const p of planRows ?? []) {
        const pid = String(p.project_id ?? "");
        if (pid) planCount[pid] = (planCount[pid] ?? 0) + 1;
      }
    }

    // Publishing targets (non-secret columns only — never encrypted_credentials).
    const targetsByProject: Record<string, PseoPublishTarget[]> = {};
    if (ids.length) {
      const { data: targetRows, error: targetRowsError } = await db
        .from("pseo_publish_targets")
        .select("id, project_id, method, config, status, verified_at")
        .in("project_id", ids)
        .order("created_at", { ascending: true });
      if (targetRowsError) throw targetRowsError;
      for (const t of targetRows ?? []) {
        const pid = String(t.project_id ?? "");
        if (!pid) continue;
        const cfg = (t.config ?? {}) as Record<string, unknown>;
        const label =
          (cfg.owner && cfg.repo ? `${cfg.owner}/${cfg.repo}` : null) ??
          (cfg.fullName as string) ??
          (cfg.host as string) ??
          (cfg.sshHost as string) ??
          (cfg.url as string) ??
          (cfg.webhookUrl as string) ??
          null;
        (targetsByProject[pid] ??= []).push({
          id: String(t.id),
          method: (t.method as string) ?? "",
          status: (t.status as string) ?? "pending",
          label: label ? String(label) : null,
          verifiedAt: (t.verified_at as string) ?? null,
        });
      }
    }

    let totalEntries = 0;
    let totalPublished = 0;
    for (const p of projRows ?? []) {
      const pid = String(p.id);
      const entries = entriesByProject[pid] ?? [];
      const targets = targetsByProject[pid] ?? [];
      totalEntries += entries.length;
      totalPublished += entries.filter((e) => e.status === "published" || e.generationStatus === "live").length;
      projects.push({
        id: pid,
        companyName: (p.company_name as string) ?? null,
        sourceUrl: (p.source_url as string) ?? null,
        liveUrl: (p.live_url as string) ?? null,
        githubRepo: (p.github_repo as string) ?? null,
        createdAt: (p.created_at as string) ?? null,
        entries,
        hasPlan: (planCount[pid] ?? 0) > 0,
        targets,
        canPublish: targets.some((t) => t.status === "verified"),
      });
    }

    return {
      available: true,
      clientReference: ref,
      linked: true,
      accountEmail: acct.email ?? null,
      projects,
      totals: { projects: projects.length, entries: totalEntries, published: totalPublished },
    };
  } catch (error) {
    console.error("[pseo] could not read the SEO pages:", (error as { message?: string })?.message ?? error);
    return { ...EMPTY, available: true, clientReference: ref, readFailed: true };
  }
}

/**
 * A landing page (built by the Landing Page tool, on the same client_reference) that an SEO site
 * can be published ONTO. We commit the generated pages into the landing's own GitHub repo and
 * redeploy it through the shared VPS deploy service — so the SEO pages go live under the landing's
 * own domain, with no new hosting credentials. `id` is the deploy-service slug.
 */
export type PseoLandingOption = {
  /** The landing page's id — this IS the VPS deploy service's slug. */
  id: string;
  companyName: string | null;
  /** The live site the SEO pages are built from and published onto. */
  liveUrl: string;
  /** GitHub owner/org (e.g. "revenueos-sites"). */
  owner: string;
  /** GitHub repository name (e.g. "client-quickhowl"). */
  repo: string;
  /** Sub-directory the deploy service builds from ("" for a repo-root static site). */
  appDir: string;
};

/**
 * The landing pages this project's account has already built here — the candidates an SEO site can
 * publish onto. Resolved from the SAME client_reference as everything else (landingpage_accounts →
 * landingpage_projects). Only pages that have both a GitHub repo (owner/repo parseable) and a live
 * URL qualify, since those are what the publish + redeploy need. Fails open to [].
 */
export async function loadPseoLandingOptions(projectId: string): Promise<PseoLandingOption[]> {
  const ref = await brainCustomerFor(projectId);
  if (!ref) return [];
  const db = createAdminClient();
  try {
    const { data: acct } = await db
      .from("landingpage_accounts")
      .select("user_id")
      .eq("client_reference", ref)
      .maybeSingle<{ user_id: string }>();
    if (!acct) return [];
    const { data: rows } = await db
      .from("landingpage_projects")
      .select("id, company_name, live_url, github_repo, app_dir")
      .eq("user_id", acct.user_id)
      .not("github_repo", "is", null)
      .not("live_url", "is", null)
      .order("created_at", { ascending: false });
    const out: PseoLandingOption[] = [];
    for (const r of rows ?? []) {
      const repoFull = String(r.github_repo ?? "").trim();
      const liveUrl = String(r.live_url ?? "").trim();
      const slash = repoFull.indexOf("/");
      if (slash <= 0 || slash === repoFull.length - 1 || !liveUrl) continue;
      out.push({
        id: String(r.id),
        companyName: (r.company_name as string) ?? null,
        liveUrl,
        owner: repoFull.slice(0, slash),
        repo: repoFull.slice(slash + 1),
        appDir: typeof r.app_dir === "string" ? r.app_dir : "",
      });
    }
    return out;
  } catch {
    return [];
  }
}

export type PseoEntryStatus = {
  found: boolean;
  status: string | null;
  generationStatus: string | null;
  liveUrl: string | null;
};

/** One entry's live publish snapshot (for the progress poll), scoped to the project's account. */
export async function loadPseoEntry(projectId: string, entryId: string): Promise<PseoEntryStatus> {
  const none: PseoEntryStatus = { found: false, status: null, generationStatus: null, liveUrl: null };
  const ref = await brainCustomerFor(projectId);
  if (!ref) return none;
  const db = createAdminClient();
  try {
    const { data: acct } = await db
      .from("pseo_accounts")
      .select("user_id")
      .eq("client_reference", ref)
      .maybeSingle<{ user_id: string }>();
    if (!acct) return none;
    const { data: e } = await db
      .from("pseo_entries")
      .select("status, generation_status, live_url, user_id")
      .eq("id", entryId)
      .maybeSingle<{ status: string | null; generation_status: string | null; live_url: string | null; user_id: string }>();
    if (!e || e.user_id !== acct.user_id) return none;
    return { found: true, status: e.status, generationStatus: e.generation_status, liveUrl: e.live_url };
  } catch {
    return none;
  }
}

/**
 * The project's own credentials, used to provision the pSEO account (same pair Email / Calls /
 * WhatsApp / Landing Page use): customer_email on the project + workspace_password on the brain
 * account. Read with the service-role client (the caller must already have checked ownership).
 */
export async function loadPseoCredentials(projectId: string): Promise<{ email: string | null; password: string | null }> {
  const db = createAdminClient();
  try {
    const [proj, acct] = await Promise.all([
      db.from("revenueos_projects").select("customer_email").eq("id", projectId).maybeSingle<{ customer_email: string | null }>(),
      db.from("revenueos_brain_accounts").select("workspace_password").eq("project_id", projectId).maybeSingle<{ workspace_password: string | null }>(),
    ]);
    return { email: proj.data?.customer_email ?? null, password: acct.data?.workspace_password ?? null };
  } catch {
    return { email: null, password: null };
  }
}
