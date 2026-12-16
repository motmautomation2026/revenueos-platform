import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { brainCustomerFor } from "./read";
import { lpGenerate, lpPublish } from "./landingpage-tool";
import { loadLandingCredentials, loadLandingGeneration, loadLandingPage, LP_STAGES } from "./landingpage";
import { psConnectPublishTarget, psCreateProject, psGeneratePlan, psPublish } from "./pseo-tool";
import { loadPseo, loadPseoCredentials, loadPseoLandingOptions } from "./pseo";
import {
  EMPTY_SEO_AUTO_STATE,
  nextSeoAction,
  SEO_AUTO_PHASE_LABEL,
  type SeoAutoDecision,
  type SeoAutoSnapshot,
  type SeoAutoState,
} from "./seo-automation";

// Server orchestrator for the ONE-APPROVAL auto build-and-publish of the "Landing page + pSEO" channel.
// The pure decision logic (what to do next) lives in seo-automation.ts; this module reads the real tool
// state, persists the small SeoAutoState (revenueos_projects.seo_automation, migration 0025), and performs
// the single step the decision returns by calling the existing landing + pSEO tool clients. Owner-check is
// the caller's job (the server action does requireProject before calling in). Everything fails open: a
// missing column / unreachable tool leaves auto-build off and the panel hidden, never an error page.

export type SeoAutomationView = {
  /** False when the seo_automation column isn't there yet (migration 0025 not run) — panel stays hidden. */
  available: boolean;
  state: SeoAutoState;
  decision: SeoAutoDecision;
  /** A one-line label for the current phase. */
  label: string;
  hrefs: { landing: string; seoPages: string };
};

const PREVIEW_READY_IDX = LP_STAGES.indexOf("preview_ready");

/** Entry generation_status values that mean "already in flight" (don't re-publish). */
const IN_FLIGHT = new Set(["queued", "generating", "generated", "publishing", "verifying", "committed", "live"]);

function parseState(raw: unknown): SeoAutoState {
  if (!raw || typeof raw !== "object") return { ...EMPTY_SEO_AUTO_STATE };
  const o = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
  return {
    enabled: o.enabled === true,
    approved: o.approved === true,
    landingGenerationId: str(o.landingGenerationId),
    landingPublished: o.landingPublished === true,
    pseoSiteId: str(o.pseoSiteId),
    error: str(o.error),
    updatedAt: str(o.updatedAt),
  };
}

/** Read the persisted state. `available` is false only when the column is missing (pre-migration). */
async function readState(projectId: string): Promise<{ available: boolean; state: SeoAutoState }> {
  try {
    const { data, error } = await createAdminClient()
      .from("revenueos_projects")
      .select("seo_automation")
      .eq("id", projectId)
      .maybeSingle<{ seo_automation: unknown }>();
    if (error) return { available: false, state: { ...EMPTY_SEO_AUTO_STATE } };
    return { available: true, state: parseState(data?.seo_automation) };
  } catch {
    return { available: false, state: { ...EMPTY_SEO_AUTO_STATE } };
  }
}

async function writeState(projectId: string, state: SeoAutoState): Promise<boolean> {
  try {
    const { error } = await createAdminClient()
      .from("revenueos_projects")
      .update({ seo_automation: { ...state, updatedAt: new Date().toISOString() } })
      .eq("id", projectId);
    return !error;
  } catch {
    return false;
  }
}

/** Compose the landing-page brief from the project's own fields (no human typing). */
async function composeBrief(projectId: string): Promise<{ companyName: string; prompt: string }> {
  let name = "";
  let ownProduct = false;
  let site = "";
  try {
    const { data } = await createAdminClient()
      .from("revenueos_projects")
      .select("customer_name, project_type, signup_url")
      .eq("id", projectId)
      .maybeSingle<{ customer_name: string | null; project_type: string | null; signup_url: string | null }>();
    name = (data?.customer_name ?? "").trim();
    ownProduct = (data?.project_type ?? "") === "own_product";
    site = (data?.signup_url ?? "").trim();
  } catch {
    /* fall through to defaults */
  }
  const companyName = name || "Our company";
  const goal = ownProduct ? "drive sign-ups" : "capture qualified leads";
  const prompt =
    `A clean, modern landing page for ${companyName}` +
    `${site ? ` (${site})` : ""} designed to ${goal}: a clear hero with a strong headline, the key ` +
    `benefits, social proof, and a prominent call to action.`;
  return { companyName, prompt };
}

/** Build the normalized snapshot the decision function needs from the live tool state + persisted state. */
async function buildSnapshot(projectId: string, state: SeoAutoState): Promise<SeoAutoSnapshot> {
  const [gen, lp, ps] = await Promise.all([
    state.landingGenerationId ? loadLandingGeneration(projectId, state.landingGenerationId) : Promise.resolve(null),
    loadLandingPage(projectId),
    loadPseo(projectId),
  ]);

  const genLive = !!gen && (!!gen.liveUrl || gen.stage === "live");
  const live = lp.totals.live > 0 || genLive;
  const failed = !!gen && !live && (!!gen.error || gen.stageStatus === "failed");
  const stageIdx = gen && gen.stage ? (LP_STAGES as readonly string[]).indexOf(gen.stage) : -1;
  const built = !!gen && !live && !failed && stageIdx >= PREVIEW_READY_IDX;

  // pSEO: count idle (not-published, not-in-flight) entries so a publish step only fires those.
  let readyToPublish = 0;
  for (const p of ps.projects) {
    for (const e of p.entries) {
      const done = e.status === "published" || e.generationStatus === "live";
      const inFlight = e.generationStatus ? IN_FLIGHT.has(e.generationStatus) : false;
      if (!done && !inFlight) readyToPublish++;
    }
  }

  return {
    enabled: state.enabled,
    approved: state.approved,
    error: state.error,
    landing: { started: !!state.landingGenerationId, built, live, failed, published: state.landingPublished },
    site: {
      exists: ps.totals.projects > 0,
      entries: ps.totals.entries,
      published: ps.totals.published,
      hasPlan: ps.projects.some((p) => p.hasPlan),
      readyToPublish,
    },
  };
}

function view(projectId: string, available: boolean, state: SeoAutoState, snapshot: SeoAutoSnapshot): SeoAutomationView {
  const decision = nextSeoAction(snapshot);
  const base = `/projects/${projectId}/execution`;
  return {
    available,
    state,
    decision,
    label: state.error ? state.error : SEO_AUTO_PHASE_LABEL[decision.phase],
    hrefs: { landing: `${base}/landing-page`, seoPages: `${base}/seo-pages` },
  };
}

/** The current automation view for the owner (no side effects). */
export async function loadSeoAutomation(projectId: string): Promise<SeoAutomationView> {
  const { available, state } = await readState(projectId);
  const snapshot = await buildSnapshot(projectId, state);
  return view(projectId, available, state, snapshot);
}

export type SeoAutomationResult = { ok: true; view: SeoAutomationView } | { ok: false; error: string };

const NOT_AVAILABLE =
  "Auto-build isn't available yet — the database migration (0025_seo_automation) hasn't been applied. Ask an admin to run it.";

/** Turn auto-build on or off. Turning on with nothing done yet begins the flow on the next advance. */
export async function setSeoAutomationEnabled(projectId: string, enabled: boolean): Promise<SeoAutomationResult> {
  const { available, state } = await readState(projectId);
  if (!available) return { ok: false, error: NOT_AVAILABLE };
  // Turning on clears any stale error so the flow can start fresh.
  const next: SeoAutoState = { ...state, enabled, error: enabled ? null : state.error };
  if (!(await writeState(projectId, next))) return { ok: false, error: "Couldn't save. Try again." };
  return advanceSeoAutomation(projectId);
}

/** The single human gate: the owner approves the built landing page for publishing. */
export async function approveSeoLanding(projectId: string): Promise<SeoAutomationResult> {
  const { available, state } = await readState(projectId);
  if (!available) return { ok: false, error: NOT_AVAILABLE };
  if (!(await writeState(projectId, { ...state, approved: true, error: null }))) {
    return { ok: false, error: "Couldn't save. Try again." };
  }
  return advanceSeoAutomation(projectId);
}

/** Clear the last error and try again from wherever the tools really are. */
export async function retrySeoAutomation(projectId: string): Promise<SeoAutomationResult> {
  const { available, state } = await readState(projectId);
  if (!available) return { ok: false, error: NOT_AVAILABLE };
  if (!(await writeState(projectId, { ...state, error: null }))) {
    return { ok: false, error: "Couldn't save. Try again." };
  }
  return advanceSeoAutomation(projectId);
}

/**
 * Perform the single next step and return the fresh view. The browser calls this on mount and polls it
 * while a step is in flight (decision.waiting) — that is how the flow advances without a server scheduler.
 * Any failure is captured onto state.error (surfaced to the owner, Retry clears it); it never throws.
 */
export async function advanceSeoAutomation(projectId: string): Promise<SeoAutomationResult> {
  const { available, state } = await readState(projectId);
  if (!available) return { ok: false, error: NOT_AVAILABLE };

  const snapshot = await buildSnapshot(projectId, state);
  const decision = nextSeoAction(snapshot);
  if (decision.step === "none") return { ok: true, view: view(projectId, available, state, snapshot) };

  // Record an error onto the LATEST state (base), so progress already saved this step (e.g. a created
  // pSEO site id) is never lost by a later failure in the same step.
  const fail = async (error: string, base: SeoAutoState = state): Promise<SeoAutomationResult> => {
    const next = { ...base, error };
    await writeState(projectId, next);
    const snap2 = await buildSnapshot(projectId, next);
    return { ok: true, view: view(projectId, available, next, snap2) };
  };

  const ref = await brainCustomerFor(projectId);
  if (!ref) return fail("This project isn't linked to a Brain account yet.");

  try {
    let next: SeoAutoState = { ...state };

    if (decision.step === "generate_landing") {
      const creds = await loadLandingCredentials(projectId);
      if (!creds.email || !creds.password) return fail("Add the project's email/password in Accounts first.");
      const brief = await composeBrief(projectId);
      const r = await lpGenerate({
        clientRef: ref,
        email: creds.email,
        password: creds.password,
        prompt: brief.prompt,
        mode: "new",
        companyName: brief.companyName,
        leadEmail: creds.email,
      });
      if (!r.ok || !r.generationId) return fail(r.error ?? "Couldn't start the landing-page build.");
      next = { ...next, landingGenerationId: r.generationId, landingPublished: false };
    } else if (decision.step === "publish_landing") {
      if (!state.landingGenerationId) return fail("Lost track of the build — turn auto-build off and on to restart.");
      const creds = await loadLandingCredentials(projectId);
      if (!creds.email || !creds.password) return fail("Add the project's email/password in Accounts first.");
      const r = await lpPublish(ref, creds.email, creds.password, state.landingGenerationId);
      if (!r.ok) return fail(r.error ?? "Couldn't publish the landing page.");
      next = { ...next, landingPublished: true };
    } else if (decision.step === "create_site") {
      const landing = (await loadPseoLandingOptions(projectId))[0];
      // The landing is live but not yet queryable as a publish target (repo/url still propagating): just wait.
      if (!landing) return { ok: true, view: view(projectId, available, state, snapshot) };
      const creds = await loadPseoCredentials(projectId);
      if (!creds.email || !creds.password) return fail("Add the project's email/password in Accounts first.");
      const created = await psCreateProject({
        clientRef: ref,
        email: creds.email,
        password: creds.password,
        websiteUrl: landing.liveUrl,
        companyName: landing.companyName ?? undefined,
        aiProvider: "openai",
      });
      if (!created.ok || !created.projectId) return fail(created.error ?? "Couldn't create the SEO site.");
      const token = (process.env.PSEO_SITES_GITHUB_TOKEN ?? "").trim();
      if (!token) return fail("The SEO site was created but publishing can't be wired: PSEO_SITES_GITHUB_TOKEN isn't set on the server.");
      const connect = await psConnectPublishTarget({
        clientRef: ref,
        email: creds.email,
        password: creds.password,
        projectId: created.projectId,
        method: "github",
        config: { owner: landing.owner, repo: landing.repo, deploySlug: landing.id, deployAppDir: landing.appDir },
        token,
      });
      next = { ...next, pseoSiteId: created.projectId };
      await writeState(projectId, next); // save the site id even if connect fails, so we don't recreate it
      if (!connect.ok) return fail(`The SEO site was created but connecting publishing failed: ${connect.error}.`, next);
    } else if (decision.step === "generate_plan") {
      const siteId = state.pseoSiteId ?? (await firstSiteId(projectId));
      if (!siteId) return fail("Lost track of the SEO site — turn auto-build off and on to restart.");
      const creds = await loadPseoCredentials(projectId);
      if (!creds.email || !creds.password) return fail("Add the project's email/password in Accounts first.");
      const r = await psGeneratePlan({ clientRef: ref, email: creds.email, password: creds.password, projectId: siteId });
      if (!r.ok) return fail(r.error ?? "Couldn't generate the keyword plan.");
      next = { ...next, pseoSiteId: siteId };
    } else if (decision.step === "publish_pages") {
      const siteId = state.pseoSiteId ?? (await firstSiteId(projectId));
      if (!siteId) return fail("Lost track of the SEO site — turn auto-build off and on to restart.");
      const creds = await loadPseoCredentials(projectId);
      if (!creds.email || !creds.password) return fail("Add the project's email/password in Accounts first.");
      const ps = await loadPseo(projectId);
      const site = ps.projects.find((p) => p.id === siteId);
      const idle = (site?.entries ?? []).filter(
        (e) => e.status !== "published" && !(e.generationStatus && IN_FLIGHT.has(e.generationStatus))
      );
      let firstError: string | null = null;
      let queued = 0;
      for (const entry of idle) {
        const r = await psPublish({ clientRef: ref, email: creds.email, password: creds.password, projectId: siteId, entryId: entry.id });
        if (r.ok) queued++;
        else if (!firstError) firstError = r.error ?? "Couldn't publish a page.";
      }
      next = { ...next, pseoSiteId: siteId };
      if (queued === 0 && firstError) return fail(firstError);
    }

    await writeState(projectId, next);
    const snap2 = await buildSnapshot(projectId, next);
    return { ok: true, view: view(projectId, available, next, snap2) };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Something went wrong — try again.");
  }
}

async function firstSiteId(projectId: string): Promise<string | null> {
  const ps = await loadPseo(projectId);
  return ps.projects[0]?.id ?? null;
}
