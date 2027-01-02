import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { brainCustomerFor } from "./read";

// READ-ONLY. The landingpage_* tables are written by the Landing Page tool (a separate app) on
// the shared Supabase. landingpage_accounts maps our client_reference -> the tool's Supabase auth
// user_id; every other landingpage_* row is keyed by that user_id. RLS has no policies, so we read
// with the service-role client, only after the caller has checked the signed-in user owns the
// project. Every read fails open: a missing table or error shows an empty tab, never an error page.
//
// Unlike WhatsApp, there is no device / QR / campaign model here — a landing page is a server-side
// BUILD. What matters is the 12-stage pipeline, the live URL, and the leads the page captures.

/** The Landing Page tool's build pipeline, in order (server/lib/stages.js). */
export const LP_STAGES = [
  "scraping",
  "prompt_compilation",
  "site_building",
  "image_manifest",
  "image_generation",
  "image_injection",
  "preview_ready",
  "github_sync",
  "validation",
  "image_verification",
  "deployment",
  "live",
] as const;

export type LpProject = {
  id: string;
  companyName: string | null;
  liveUrl: string | null;
  githubRepo: string | null;
  /** Latest build's stage/status (null if no build yet). */
  stage: string | null;
  stageStatus: string | null;
  error: string | null;
  latestGenerationId: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export type LpLead = {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  company: string | null;
  message: string | null;
  createdAt: string | null;
};

export type LpDomain = {
  id: string;
  /** The landing-page project (page) this domain is attached to. */
  projectId: string | null;
  domain: string;
  /** pending | dns_verified | active | failed */
  status: string;
  isApex: boolean;
  dnsTarget: string | null;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  createdAt: string | null;
};

export type LandingPageView = {
  /** The project is linked to a Brain customer key (so landing-page data can exist for it). */
  available: boolean;
  clientReference: string | null;
  /** The tool has an account linked to this project's client_reference. */
  linked: boolean;
  accountEmail: string | null;
  projects: LpProject[];
  leads: LpLead[];
  /** Custom domains keyed by the landing-page project (page) id. */
  domainsByProject: Record<string, LpDomain[]>;
  totals: { pages: number; live: number; leads: number };
  /** The data could not be read: nothing here means "unknown", never "there is none". */
  readFailed?: boolean;
};

const EMPTY: LandingPageView = {
  available: false,
  clientReference: null,
  linked: false,
  accountEmail: null,
  projects: [],
  leads: [],
  domainsByProject: {},
  totals: { pages: 0, live: 0, leads: 0 },
};

export async function loadLandingPage(projectId: string): Promise<LandingPageView> {
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ...EMPTY, readFailed: true }; // every project has a key: none = it could not be read

  const db = createAdminClient();
  try {
    const { data: acct, error: acctError } = await db
      .from("landingpage_accounts")
      .select("user_id, email")
      .eq("client_reference", ref)
      .maybeSingle<{ user_id: string; email: string | null }>();
    if (acctError) throw acctError;
    if (!acct) return { ...EMPTY, available: true, clientReference: ref };

    const { data: projRows, error: projRowsError } = await db
      .from("landingpage_projects")
      .select("id, company_name, live_url, github_repo, created_at")
      .eq("user_id", acct.user_id)
      .order("created_at", { ascending: false });
    if (projRowsError) throw projRowsError;

    const projects: LpProject[] = [];
    for (const p of projRows ?? []) {
      const { data: gens, error: gensError } = await db
        .from("landingpage_generations")
        .select("id, stage, stage_status, error_message, created_at, updated_at")
        .eq("project_id", p.id)
        .order("created_at", { ascending: false })
        .limit(1);
      if (gensError) throw gensError;
      const g = gens?.[0] as
        | { id: string; stage: string | null; stage_status: string | null; error_message: string | null; updated_at: string | null }
        | undefined;
      projects.push({
        id: String(p.id),
        companyName: (p.company_name as string) ?? null,
        liveUrl: (p.live_url as string) ?? null,
        githubRepo: (p.github_repo as string) ?? null,
        stage: g?.stage ?? null,
        stageStatus: g?.stage_status ?? null,
        error: g?.error_message ?? null,
        latestGenerationId: g?.id ?? null,
        createdAt: (p.created_at as string) ?? null,
        updatedAt: g?.updated_at ?? null,
      });
    }

    // Leads only for this account's own pages (never other tenants' leads on the shared table).
    const ids = (projRows ?? []).map((p) => p.id);
    let leads: LpLead[] = [];
    if (ids.length) {
      const { data: leadRows, error: leadRowsError } = await db
        .from("landingpage_leads")
        .select("id, name, email, phone, company, message, created_at")
        .in("project_id", ids)
        .order("created_at", { ascending: false })
        .limit(100);
      if (leadRowsError) throw leadRowsError;
      leads = (leadRows ?? []).map((l) => ({
        id: String(l.id),
        name: (l.name as string) ?? null,
        email: (l.email as string) ?? null,
        phone: (l.phone as string) ?? null,
        company: (l.company as string) ?? null,
        message: (l.message as string) ?? null,
        createdAt: (l.created_at as string) ?? null,
      }));
    }

    // Custom domains for the account, grouped by the page they belong to.
    const domainsByProject: Record<string, LpDomain[]> = {};
    const { data: domainRows, error: domainRowsError } = await db
      .from("landingpage_custom_domains")
      .select("id, project_id, domain, status, is_apex, dns_target, verified_at, last_checked_at, created_at")
      .eq("user_id", acct.user_id)
      .order("created_at", { ascending: false });
    if (domainRowsError) throw domainRowsError;
    for (const d of domainRows ?? []) {
      const pid = String(d.project_id ?? "");
      if (!pid) continue;
      (domainsByProject[pid] ??= []).push({
        id: String(d.id),
        projectId: pid,
        domain: (d.domain as string) ?? "",
        status: (d.status as string) ?? "pending",
        isApex: Boolean(d.is_apex),
        dnsTarget: (d.dns_target as string) ?? null,
        verifiedAt: (d.verified_at as string) ?? null,
        lastCheckedAt: (d.last_checked_at as string) ?? null,
        createdAt: (d.created_at as string) ?? null,
      });
    }

    return {
      available: true,
      clientReference: ref,
      linked: true,
      accountEmail: acct.email ?? null,
      projects,
      leads,
      domainsByProject,
      totals: { pages: projects.length, live: projects.filter((p) => !!p.liveUrl).length, leads: leads.length },
    };
  } catch (error) {
    console.error("[landing] could not read the landing pages:", (error as { message?: string })?.message ?? error);
    return { ...EMPTY, available: true, clientReference: ref, readFailed: true };
  }
}

export type LpGenerationStatus = {
  found: boolean;
  stage: string | null;
  /**
   * Live within-stage label the server/gen pipeline writes (e.g. "Writing page
   * content") while the coarse `stage` column sits frozen at site_building for
   * the whole multi-minute run. Null for the old Replit pipeline / no detail.
   */
  subStage: string | null;
  stageStatus: string | null;
  error: string | null;
  liveUrl: string | null;
};

/** One build's live stage snapshot (for the progress poll), scoped to the project's account. */
export async function loadLandingGeneration(projectId: string, generationId: string): Promise<LpGenerationStatus> {
  const none: LpGenerationStatus = { found: false, stage: null, subStage: null, stageStatus: null, error: null, liveUrl: null };
  const ref = await brainCustomerFor(projectId);
  if (!ref) return none;
  const db = createAdminClient();
  try {
    const { data: acct } = await db
      .from("landingpage_accounts")
      .select("user_id")
      .eq("client_reference", ref)
      .maybeSingle<{ user_id: string }>();
    if (!acct) return none;
    const { data: g } = await db
      .from("landingpage_generations")
      .select("stage, sub_stage, stage_status, error_message, project_id, user_id")
      .eq("id", generationId)
      .maybeSingle<{ stage: string | null; sub_stage: string | null; stage_status: string | null; error_message: string | null; project_id: string | null; user_id: string }>();
    if (!g || g.user_id !== acct.user_id) return none;
    let liveUrl: string | null = null;
    if (g.project_id) {
      const { data: p } = await db
        .from("landingpage_projects")
        .select("live_url")
        .eq("id", g.project_id)
        .maybeSingle<{ live_url: string | null }>();
      liveUrl = p?.live_url ?? null;
    }
    return { found: true, stage: g.stage, subStage: g.sub_stage, stageStatus: g.stage_status, error: g.error_message, liveUrl };
  } catch {
    return none;
  }
}

/**
 * The project's own credentials, used to provision the Landing Page account (same pair Email /
 * Calls / WhatsApp use): customer_email on the project + workspace_password on the brain account.
 * Read with the service-role client (the caller must already have checked ownership). Never throws.
 */
export async function loadLandingCredentials(projectId: string): Promise<{ email: string | null; password: string | null }> {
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
