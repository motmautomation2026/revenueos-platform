import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { brainCustomerFor } from "./read";
import { lpGenerate, lpPublish } from "./landingpage-tool";
import { loadLandingCredentials, loadLandingGeneration, LP_STAGES, type LpGenerationStatus } from "./landingpage";
import { plainToolError } from "./login-owner";
import { psConnectPublishTarget, psCreateProject, psGeneratePlan, psPublish } from "./pseo-tool";
import { loadPseo, loadPseoCredentials, loadPseoLandingOptions, type PseoView } from "./pseo";
import {
  claimState,
  EMPTY_SEO_AUTO_STATE,
  landingFailed,
  nextSeoAction,
  pageState,
  retryPatch,
  SEO_AUTO_PHASE_LABEL,
  type SeoAutoDecision,
  type SeoAutoSnapshot,
  type SeoAutoState,
} from "./seo-automation";

// Server orchestrator for the ONE-APPROVAL auto build-and-publish of the "Landing page + pSEO" channel.
// The pure decision logic (what to do next) lives in seo-automation.ts; this module reads the real tool
// state, persists the small SeoAutoState (revenueos_projects.seo_automation, migration 0025), and performs
// the single step the decision returns by calling the existing landing + pSEO tool clients. Owner-check is
// the caller's job (the server action does requireProject before calling in). A missing column leaves auto-build
// off and the panel hidden, never an error page.
//
// Steps cost money, so: a failed READ never counts as "there is none yet" (no step is taken on it); a step is claimed
// in the database before it is performed (two open tabs cannot both perform it); and every save is a compare-and-swap
// on the saved state, so a click during a step and the step's own result never overwrite each other.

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

function parseState(raw: unknown): SeoAutoState {
  if (!raw || typeof raw !== "object") return { ...EMPTY_SEO_AUTO_STATE };
  const o = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
  const claim = (o.claim ?? null) as SeoAutoState["claim"];
  return {
    enabled: o.enabled === true,
    approved: o.approved === true,
    landingGenerationId: str(o.landingGenerationId),
    landingPublished: o.landingPublished === true,
    pseoSiteId: str(o.pseoSiteId),
    error: str(o.error),
    claim: claim && typeof claim.at === "string" && typeof claim.step === "string" ? claim : null,
    publishAskedAt: str(o.publishAskedAt),
    retryPages: o.retryPages === true,
    updatedAt: str(o.updatedAt),
  };
}

type Saved = { kind: "ok"; state: SeoAutoState } | { kind: "not_applied" } | { kind: "unreadable" };

/** Read the persisted state. "not_applied" only when the column is missing (pre-migration). */
async function readState(projectId: string): Promise<Saved> {
  try {
    const { data, error } = await createAdminClient()
      .from("revenueos_projects")
      .select("seo_automation")
      .eq("id", projectId)
      .maybeSingle<{ seo_automation: unknown }>();
    if (error?.message.includes("seo_automation")) return { kind: "not_applied" };
    if (error || !data) return { kind: "unreadable" };
    return { kind: "ok", state: parseState(data.seo_automation) };
  } catch {
    return { kind: "unreadable" };
  }
}

/** Save `next` only if the saved state is still `from`. Null = it changed meanwhile, or could not be saved. */
async function swapState(projectId: string, from: SeoAutoState, next: SeoAutoState): Promise<SeoAutoState | null> {
  // Always later than `from`, so two saves in one millisecond still tell apart.
  const at = Math.max(Date.now(), (Date.parse(from.updatedAt ?? "") || 0) + 1);
  const saved = { ...next, updatedAt: new Date(at).toISOString() };
  try {
    const query = createAdminClient().from("revenueos_projects").update({ seo_automation: saved }).eq("id", projectId);
    const { data, error } = await (from.updatedAt
      ? query.eq("seo_automation->>updatedAt", from.updatedAt)
      : query.is("seo_automation->>updatedAt", null)
    ).select("id");
    if (error) console.error(`[auto-build ${projectId}] could not save the state:`, error.message);
    return !error && data?.length ? saved : null;
  } catch {
    return null;
  }
}

/** Change only these fields of whatever is saved now; tried again when someone else saved in between. */
async function patchState(
  projectId: string,
  patch: (state: SeoAutoState) => Partial<SeoAutoState>
): Promise<SeoAutoState | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
    const saved = await readState(projectId);
    if (saved.kind === "not_applied") return null;
    if (saved.kind === "unreadable") continue;
    const done = await swapState(projectId, saved.state, { ...saved.state, ...patch(saved.state) });
    if (done) return done;
  }
  return null;
}

/** Whether the project's tool account has a landing page online. Throws when it cannot be read. */
async function anyLandingLive(ref: string): Promise<boolean> {
  const db = createAdminClient();
  const account = await db
    .from("landingpage_accounts")
    .select("user_id")
    .eq("client_reference", ref)
    .maybeSingle<{ user_id: string }>();
  if (account.error) throw account.error;
  if (!account.data) return false;
  const live = await db
    .from("landingpage_projects")
    .select("id")
    .eq("user_id", account.data.user_id)
    .not("live_url", "is", null)
    .limit(1);
  if (live.error) throw live.error;
  return live.data.length > 0;
}

const republishable = (gen: LpGenerationStatus) =>
  !!gen.stage && (LP_STAGES as readonly string[]).indexOf(gen.stage) > PREVIEW_READY_IDX;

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

/** The one SEO site auto-build works on: the one it made, else the newest. Other sites are never published by it. */
const autoSite = (ps: PseoView, state: SeoAutoState) => ps.projects.find((p) => p.id === state.pseoSiteId) ?? ps.projects[0] ?? null;

type Snapshot = { snapshot: SeoAutoSnapshot; buildError: string | null; siteId: string | null };

/** The live tool state the decision needs, or null when any of it could not be read: then no step is taken. */
async function buildSnapshot(projectId: string, state: SeoAutoState): Promise<Snapshot | null> {
  const ref = await brainCustomerFor(projectId);
  if (!ref) return null;
  let anyLive: boolean;
  let ps: PseoView;
  let gen: LpGenerationStatus | null;
  try {
    [gen, anyLive, ps] = await Promise.all([
      state.landingGenerationId ? loadLandingGeneration(projectId, state.landingGenerationId) : Promise.resolve(null),
      anyLandingLive(ref),
      loadPseo(projectId),
    ]);
  } catch (error) {
    console.error(`[auto-build ${projectId}] could not read the tools:`, (error as { message?: string })?.message ?? error);
    return null;
  }
  if (ps.readFailed) return null;

  const live = anyLive || (!!gen && (!!gen.liveUrl || gen.stage === "live"));
  const failed = !!gen?.found && !live && landingFailed(gen, state, Date.now());
  const stageIdx = gen && gen.stage ? (LP_STAGES as readonly string[]).indexOf(gen.stage) : -1;
  const built = !!gen && !live && !failed && stageIdx >= PREVIEW_READY_IDX;

  const site = autoSite(ps, state);
  const pages = (site?.entries ?? []).map(pageState);
  const count = (kind: (typeof pages)[number]) => pages.filter((p) => p === kind).length;

  return {
    siteId: site?.id ?? null,
    buildError: failed ? (gen?.error ?? null) : null,
    snapshot: {
      enabled: state.enabled,
      approved: state.approved,
      error: state.error,
      landing: {
        started: !!state.landingGenerationId,
        built,
        live,
        failed,
        republishable: failed && !!gen && republishable(gen),
        published: state.landingPublished,
      },
      site: {
        exists: !!site,
        entries: pages.length,
        published: count("live"),
        hasPlan: !!site?.hasPlan,
        readyToPublish: count("idle"),
        failed: count("failed"),
        skipped: count("skipped"),
        retryFailed: state.retryPages,
      },
    },
  };
}

/** What is wrong, in words, when the phase is "error": our own saved error, else what the tools report. */
function errorLabel(state: SeoAutoState, now: Snapshot): string {
  if (state.error) return state.error;
  const { landing, site } = now.snapshot;
  if (landing.failed) {
    const what = landing.republishable ? "Publishing the landing page failed" : "The landing page build failed";
    const again = landing.republishable ? "Try again publishes it again." : "Try again builds a new page.";
    return `${what}${now.buildError ? `: ${now.buildError.slice(0, 300).replace(/[.\s]+$/, "")}` : ""}. ${again}`;
  }
  if (site.failed) {
    return `${site.failed} of ${site.entries} SEO pages could not be published. Try again sends only those.`;
  }
  return SEO_AUTO_PHASE_LABEL.error;
}

/** `now` null = the tools could not be read. `busy` = another tab is performing the step: only wait for it. */
function view(projectId: string, state: SeoAutoState, now: Snapshot | null, busy = false): SeoAutomationView {
  const wanted: SeoAutoDecision = now
    ? nextSeoAction(now.snapshot)
    : { phase: !state.enabled ? "off" : state.error ? "error" : "unreadable", step: "none", waiting: true };
  const decision: SeoAutoDecision = busy ? { ...wanted, step: "none", waiting: true } : wanted;
  const base = `/projects/${projectId}/execution`;
  return {
    available: true,
    state,
    decision,
    label:
      decision.phase === "error"
        ? now
          ? errorLabel(state, now)
          : (state.error ?? SEO_AUTO_PHASE_LABEL.error)
        : SEO_AUTO_PHASE_LABEL[decision.phase],
    hrefs: { landing: `${base}/landing-page`, seoPages: `${base}/seo-pages` },
  };
}

/** The current automation view for the owner (no side effects). */
export async function loadSeoAutomation(projectId: string): Promise<SeoAutomationView> {
  const saved = await readState(projectId);
  if (saved.kind !== "ok") return { ...view(projectId, { ...EMPTY_SEO_AUTO_STATE }, null), available: false };
  return view(projectId, saved.state, await buildSnapshot(projectId, saved.state));
}

export type SeoAutomationResult = { ok: true; view: SeoAutomationView } | { ok: false; error: string };

const NOT_AVAILABLE =
  "Auto-build isn't available yet — the database migration (0025_seo_automation) hasn't been applied. Ask an admin to run it.";

const UNREADABLE = "Couldn't read the auto-build status. Nothing was started. Try again in a minute.";
const NOT_SAVED = "Couldn't save. Try again.";

/** What saving a click needs first: the saved state, or why there is none. */
async function savedOrError(projectId: string): Promise<{ state: SeoAutoState } | { error: string }> {
  const saved = await readState(projectId);
  if (saved.kind === "ok") return { state: saved.state };
  return { error: saved.kind === "not_applied" ? NOT_AVAILABLE : UNREADABLE };
}

/** Whether auto-build is on or in the middle of a step. null = could not be read. */
export async function autoBuildWorking(projectId: string): Promise<boolean | null> {
  const saved = await readState(projectId);
  if (saved.kind === "not_applied") return false;
  if (saved.kind === "unreadable") return null;
  return saved.state.enabled || claimState(saved.state, Date.now()) === "busy";
}

/** The page or site auto-build made belongs to an account that is being detached: it starts from nothing next time. */
export async function forgetAutoBuild(projectId: string, tool: "landing" | "seo"): Promise<boolean> {
  if ((await readState(projectId)).kind === "not_applied") return true;
  return !!(await patchState(projectId, () => (tool === "landing" ? { ...EMPTY_SEO_AUTO_STATE } : { pseoSiteId: null, error: null, claim: null })));
}

/** Clears what stopped the flow, so that it really starts again (see retryPatch). */
async function startAgain(projectId: string, extra: Partial<SeoAutoState>): Promise<SeoAutomationResult> {
  const saved = await savedOrError(projectId);
  if ("error" in saved) return { ok: false, error: saved.error };
  const now = await buildSnapshot(projectId, saved.state);
  if (!now) return { ok: false, error: UNREADABLE };
  const seen = saved.state.landingGenerationId;
  const done = await patchState(projectId, (state) => ({
    // Only the build that was looked at is dropped, never one started meanwhile.
    ...retryPatch(state, state.landingGenerationId === seen ? now.snapshot.landing : null, Date.now()),
    ...extra,
  }));
  return done ? advanceSeoAutomation(projectId) : { ok: false, error: NOT_SAVED };
}

/** Turn auto-build on or off. Turning on with nothing done yet begins the flow on the next advance. */
export async function setSeoAutomationEnabled(projectId: string, enabled: boolean): Promise<SeoAutomationResult> {
  if (enabled) return startAgain(projectId, { enabled: true });
  const saved = await savedOrError(projectId);
  if ("error" in saved) return { ok: false, error: saved.error };
  const done = await patchState(projectId, () => ({ enabled: false }));
  return done ? { ok: true, view: view(projectId, done, await buildSnapshot(projectId, done)) } : { ok: false, error: NOT_SAVED };
}

/** The single human gate: the owner approves the built landing page for publishing. */
export async function approveSeoLanding(projectId: string): Promise<SeoAutomationResult> {
  const saved = await savedOrError(projectId);
  if ("error" in saved) return { ok: false, error: saved.error };
  const done = await patchState(projectId, () => ({ approved: true, error: null }));
  return done ? advanceSeoAutomation(projectId) : { ok: false, error: NOT_SAVED };
}

/** Clear the last error and try again from wherever the tools really are. */
export async function retrySeoAutomation(projectId: string): Promise<SeoAutomationResult> {
  return startAgain(projectId, {});
}

/** The landing tool's refusal in plain words; an unanswered build may have started, and a second one costs again. */
function landingError(error: string | undefined, fallback: string, building = false): string {
  const text = plainToolError(error ?? fallback);
  return building && /unreachable/i.test(text)
    ? `${text}. The build may still have started: check the Landing Page tab before you try again.`
    : text;
}

/**
 * Perform the single next step and return the fresh view. The browser calls this on mount and polls it
 * while a step is in flight (decision.waiting) — that is how the flow advances without a server scheduler.
 * Any failure is captured onto state.error (surfaced to the owner, Retry clears it); it never throws.
 */
export async function advanceSeoAutomation(projectId: string): Promise<SeoAutomationResult> {
  const saved = await savedOrError(projectId);
  if ("error" in saved) return { ok: false, error: saved.error };
  const now = await buildSnapshot(projectId, saved.state);
  if (!now) return { ok: true, view: view(projectId, saved.state, null) };
  const decision = nextSeoAction(now.snapshot);
  if (decision.step === "none") return { ok: true, view: view(projectId, saved.state, now) };

  // The step's result goes onto whatever is saved by then, and ends the claim.
  const finish = async (patch: Partial<SeoAutoState>): Promise<SeoAutomationResult> => {
    const done = await patchState(projectId, () => ({ ...patch, claim: null }));
    if (!done) {
      // The claim stays, so no other check repeats the step; after CLAIM_STALE_MS the owner is asked.
      console.error(`[auto-build ${projectId}] step ${decision.step} was done but its result was not saved:`, JSON.stringify(patch));
      return { ok: false, error: "The last step was done but could not be saved. Reload the page in a few minutes." };
    }
    return { ok: true, view: view(projectId, done, await buildSnapshot(projectId, done)) };
  };
  // `progress`: what the step did get done (e.g. a created SEO site) is kept with the error.
  const fail = (error: string, progress: Partial<SeoAutoState> = {}): Promise<SeoAutomationResult> => {
    console.error(`[auto-build ${projectId}] step ${decision.step} failed: ${error}`);
    return finish({ ...progress, error });
  };

  const claim = claimState(saved.state, Date.now());
  if (claim === "busy") return { ok: true, view: view(projectId, saved.state, now, true) };
  if (claim === "interrupted") {
    return fail("The last step was interrupted, and it may have been done. Check the Landing Page and SEO Pages tabs, then try again.");
  }
  const state = await swapState(projectId, saved.state, {
    ...saved.state,
    claim: { step: decision.step, at: new Date().toISOString() },
  });
  // Someone else saved first (another tab, a click): look again at the next check.
  if (!state) return { ok: true, view: view(projectId, saved.state, now, true) };

  try {
    const ref = await brainCustomerFor(projectId);
    if (!ref) return await fail("This project isn't linked to a Brain account yet.");
    let next: Partial<SeoAutoState> = {};

    if (decision.step === "generate_landing") {
      const creds = await loadLandingCredentials(projectId);
      if (!creds.email || !creds.password) return await fail("Add the project's email/password in Accounts first.");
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
      if (!r.ok || !r.generationId) return await fail(landingError(r.error, "Couldn't start the landing-page build.", true));
      next = { landingGenerationId: r.generationId, landingPublished: false, publishAskedAt: null };
    } else if (decision.step === "publish_landing") {
      if (!state.landingGenerationId) return await fail("Lost track of the build — turn auto-build off and on to restart.");
      const creds = await loadLandingCredentials(projectId);
      if (!creds.email || !creds.password) return await fail("Add the project's email/password in Accounts first.");
      const r = await lpPublish(ref, creds.email, creds.password, state.landingGenerationId);
      if (!r.ok) return await fail(landingError(r.error, "Couldn't publish the landing page."));
      next = { landingPublished: true, publishAskedAt: new Date().toISOString() };
    } else if (decision.step === "create_site") {
      const landing = (await loadPseoLandingOptions(projectId))[0];
      // The landing is live but not yet queryable as a publish target (repo/url still propagating): just wait.
      if (!landing) return await finish({});
      const creds = await loadPseoCredentials(projectId);
      if (!creds.email || !creds.password) return await fail("Add the project's email/password in Accounts first.");
      const created = await psCreateProject({
        clientRef: ref,
        email: creds.email,
        password: creds.password,
        websiteUrl: landing.liveUrl,
        companyName: landing.companyName ?? undefined,
        aiProvider: "openai",
      });
      if (!created.ok || !created.projectId) return await fail(created.error ?? "Couldn't create the SEO site.");
      next = { pseoSiteId: created.projectId }; // kept even if connecting fails, so the site is not made again
      const token = (process.env.PSEO_SITES_GITHUB_TOKEN ?? "").trim();
      if (!token) return await fail("The SEO site was created but publishing can't be wired: PSEO_SITES_GITHUB_TOKEN isn't set on the server.", next);
      const connect = await psConnectPublishTarget({
        clientRef: ref,
        email: creds.email,
        password: creds.password,
        projectId: created.projectId,
        method: "github",
        config: { owner: landing.owner, repo: landing.repo, deploySlug: landing.id, deployAppDir: landing.appDir },
        token,
      });
      if (!connect.ok) return await fail(`The SEO site was created but connecting publishing failed: ${connect.error}.`, next);
    } else if (decision.step === "generate_plan") {
      const siteId = now.siteId;
      if (!siteId) return await fail("Lost track of the SEO site — turn auto-build off and on to restart.");
      const creds = await loadPseoCredentials(projectId);
      if (!creds.email || !creds.password) return await fail("Add the project's email/password in Accounts first.");
      const r = await psGeneratePlan({ clientRef: ref, email: creds.email, password: creds.password, projectId: siteId });
      if (!r.ok) return await fail(r.error ?? "Couldn't generate the keyword plan.");
      next = { pseoSiteId: siteId };
    } else if (decision.step === "publish_pages") {
      const siteId = now.siteId;
      if (!siteId) return await fail("Lost track of the SEO site — turn auto-build off and on to restart.");
      const creds = await loadPseoCredentials(projectId);
      if (!creds.email || !creds.password) return await fail("Add the project's email/password in Accounts first.");
      const ps = await loadPseo(projectId);
      if (ps.readFailed) return await finish({}); // nothing sent; looked at again at the next check
      // Failed pages only after "Try again"; stopped ones never.
      const toSend = (ps.projects.find((p) => p.id === siteId)?.entries ?? []).filter(
        (e) => pageState(e) === "idle" || (state.retryPages && pageState(e) === "failed")
      );
      let firstError: string | null = null;
      let queued = 0;
      let inARow = 0;
      for (const entry of toSend) {
        const r = await psPublish({ clientRef: ref, email: creds.email, password: creds.password, projectId: siteId, entryId: entry.id });
        inARow = r.ok ? 0 : inARow + 1;
        if (r.ok) queued++;
        else firstError ??= r.error ?? "Couldn't publish a page.";
        if (inARow === 3) break; // the tool is refusing everything or not answering
      }
      next = { pseoSiteId: siteId, retryPages: false };
      if (firstError) {
        const some = queued ? `${toSend.length - queued} of ${toSend.length} pages could not be sent for publishing: ` : "";
        return await fail(`${some}${firstError}`, next);
      }
    }

    return await finish(next);
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Something went wrong — try again.");
  }
}
