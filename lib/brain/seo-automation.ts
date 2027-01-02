// Pure decision logic for the ONE-APPROVAL auto build-and-publish of the "Landing page + pSEO"
// channel. No I/O here, so it is unit-testable. The server orchestrator (seo-automation-store.ts)
// builds a snapshot from the real tool state + the persisted state, calls nextSeoAction, performs the
// single returned step, then reloads and returns the new decision. The browser polls that while a step
// is in flight (the platform has no server-side scheduler); because every decision is derived from the
// tools' real state, closing the tab never loses progress — reopening resumes from wherever the tools
// actually are.
//
// The flow it drives (auto-mode on):
//   generate the landing page (brief auto-composed) -> wait for the build
//   -> AWAITING APPROVAL (the single human gate: a person approves the built page)
//   -> publish the landing (live on the tool's default subdomain)
//   -> create the pSEO site onto that landing + connect publishing
//   -> generate the keyword plan -> publish every page -> done.
// It NEVER publishes anything public before `approved` is true, and does nothing while `enabled` is false.

/** Persisted per project (revenueos_projects.seo_automation). Minimal: everything else is read live. */
export type SeoAutoState = {
  /** Auto-build turned on by the owner. Off = the orchestrator does nothing. */
  enabled: boolean;
  /** The owner approved the built landing page for publishing (the one gate). */
  approved: boolean;
  /** The landing build we started (landingpage_generations.id), so we can poll + publish it. */
  landingGenerationId: string | null;
  /** lpPublish has been called for that build (so we wait for live, never re-gate). */
  landingPublished: boolean;
  /** The pSEO site (project) we created onto the landing. */
  pseoSiteId: string | null;
  /** Last error, surfaced to the owner; a Retry clears it and advances again. */
  error: string | null;
  /**
   * A step being performed right now, taken with a compare-and-swap so two open tabs never perform the same (paid)
   * step. One older than CLAIM_STALE_MS was interrupted: nobody knows if the tool did it, so a person decides.
   */
  claim: { step: SeoAutoStep; at: string } | null;
  /** When publishing the landing was last asked: the tool needs a moment before its "failed" turns to "running". */
  publishAskedAt: string | null;
  /** Set by "Try again": the next publish step sends the failed pages once more. */
  retryPages: boolean;
  updatedAt: string | null;
};

export const EMPTY_SEO_AUTO_STATE: SeoAutoState = {
  enabled: false,
  approved: false,
  landingGenerationId: null,
  landingPublished: false,
  pseoSiteId: null,
  error: null,
  claim: null,
  publishAskedAt: null,
  retryPages: false,
  updatedAt: null,
};

export const CLAIM_STALE_MS = 15 * 60_000;
const PUBLISH_START_MS = 60_000;

/** "busy" = another tab is performing a step; "interrupted" = a step was begun and never reported back. */
export function claimState(state: SeoAutoState, now: number): "free" | "busy" | "interrupted" {
  if (!state.claim) return "free";
  return now - Date.parse(state.claim.at) < CLAIM_STALE_MS ? "busy" : "interrupted";
}

/** The landing build's failure, not counting the "failed" a publish we just asked for is about to replace. */
export function landingFailed(
  gen: { stageStatus: string | null; error: string | null },
  state: SeoAutoState,
  now: number
): boolean {
  if (state.landingPublished && state.publishAskedAt && now - Date.parse(state.publishAskedAt) < PUBLISH_START_MS) return false;
  return gen.stageStatus === "failed" || (!!gen.error && gen.stageStatus !== "running");
}

/**
 * What "Try again" (or turning auto-build on again) changes, so it really starts again. A failed publish is asked
 * again for the same page; a failed build is dropped and built anew, and the new page needs its own approval.
 */
export function retryPatch(
  state: SeoAutoState,
  landing: { failed: boolean; republishable: boolean } | null,
  now: number
): Partial<SeoAutoState> {
  const patch: Partial<SeoAutoState> = { error: null, retryPages: true };
  if (claimState(state, now) === "interrupted") patch.claim = null;
  if (landing?.failed && landing.republishable) return { ...patch, landingPublished: false, publishAskedAt: null };
  if (landing?.failed) {
    return { ...patch, landingGenerationId: null, landingPublished: false, publishAskedAt: null, approved: false };
  }
  return patch;
}

/** Entry states in the SEO tool: a failed page is never sent again by itself (each try costs AI credit). */
const PAGE_FAILED = new Set(["failed", "verification_failed"]);
/** A person stopped or deleted it. */
const PAGE_SKIPPED = new Set(["stopped", "deleted"]);

export type PageState = "live" | "idle" | "failed" | "skipped" | "in_flight";

export function pageState(e: { status: string | null; generationStatus: string | null }): PageState {
  if (e.status === "published" || e.generationStatus === "live") return "live";
  if (!e.generationStatus || e.generationStatus === "idle") return "idle";
  if (PAGE_FAILED.has(e.generationStatus)) return "failed";
  return PAGE_SKIPPED.has(e.generationStatus) ? "skipped" : "in_flight";
}

/** A normalized view of where the two tools really are, built by the server from live reads. */
export type SeoAutoSnapshot = {
  enabled: boolean;
  approved: boolean;
  error: string | null;
  landing: {
    /** A build was started (we hold its generation id). */
    started: boolean;
    /** The build reached preview_ready (or beyond) but is not live or failed — i.e. ready to approve. */
    built: boolean;
    /** A landing page is live (this build, or one built earlier). */
    live: boolean;
    /** The build errored. */
    failed: boolean;
    /** It failed while being published: the page itself is built, so publishing can be asked again. */
    republishable: boolean;
    /** lpPublish was already called for this build. */
    published: boolean;
  };
  site: {
    /** A pSEO site exists for this project. */
    exists: boolean;
    /** Keyword entries planned across the site(s). */
    entries: number;
    /** Entries that are live/published. */
    published: number;
    /** A plan has been generated (even if entries are still appearing). */
    hasPlan: boolean;
    /** Unpublished entries not yet queued (idle) — the ones a publish step should fire. */
    readyToPublish: number;
    /** Entries whose last try failed. */
    failed: number;
    /** Entries a person stopped or deleted: never published, and not waited for. */
    skipped: number;
    /** "Try again" was clicked: send the failed ones once more. */
    retryFailed: boolean;
  };
};

/** The single next step the orchestrator should perform (or none, when waiting / gated / done). */
export type SeoAutoStep =
  | "none"
  | "generate_landing"
  | "publish_landing"
  | "create_site"
  | "generate_plan"
  | "publish_pages";

/** The phase shown to the owner. */
export type SeoAutoPhase =
  | "off"
  | "error"
  | "unreadable"
  | "need_landing"
  | "landing_building"
  | "awaiting_approval"
  | "publishing_landing"
  | "need_site"
  | "need_plan"
  | "planning"
  | "publishing_pages"
  | "done";

export type SeoAutoDecision = {
  phase: SeoAutoPhase;
  step: SeoAutoStep;
  /** True when we are waiting on a tool (poll again); false when a step is to be performed, off, gated, or done. */
  waiting: boolean;
};

/**
 * Decide the single next thing to do from the snapshot. Pure and total. Guarantees:
 *   - nothing happens while `enabled` is false,
 *   - the landing is NEVER published before `approved` is true (the one gate),
 *   - at most one step is returned per call (the browser polls to advance).
 */
export function nextSeoAction(s: SeoAutoSnapshot): SeoAutoDecision {
  const wait = (phase: SeoAutoPhase): SeoAutoDecision => ({ phase, step: "none", waiting: true });
  const act = (phase: SeoAutoPhase, step: SeoAutoStep): SeoAutoDecision => ({ phase, step, waiting: false });
  const stop = (phase: SeoAutoPhase): SeoAutoDecision => ({ phase, step: "none", waiting: false });

  if (!s.enabled) return stop("off");
  if (s.error) return stop("error");

  const l = s.landing;

  // --- Landing phase: only while no landing is live and no pSEO site exists yet. ---
  if (!l.live && !s.site.exists) {
    if (l.failed) {
      if (l.republishable && s.approved && !l.published) return act("publishing_landing", "publish_landing");
      return stop("error");
    }
    if (l.built) {
      if (l.published) return wait("publishing_landing"); // approved + published, waiting to go live
      if (!s.approved) return wait("awaiting_approval"); // THE gate
      return act("publishing_landing", "publish_landing");
    }
    if (l.started) return wait("landing_building");
    return act("need_landing", "generate_landing");
  }

  // --- pSEO phase: the landing is live (or a site already exists). Creating the site + plan are not
  // public, so they run automatically; PUBLISHING pages is public, so it waits for the one approval too.
  // (When a new landing was built, `approved` is already set from its gate, so there is no second gate;
  // when a landing was ALREADY live, this is the only gate — pages never go public without approval.)
  if (!s.site.exists) return act("need_site", "create_site");
  if (s.site.entries === 0) {
    return s.site.hasPlan ? wait("planning") : act("need_plan", "generate_plan");
  }
  const open = s.site.entries - s.site.published - s.site.skipped;
  if (open > 0) {
    if (!s.approved) return wait("awaiting_approval");
    if (s.site.readyToPublish > 0 || (s.site.failed > 0 && s.site.retryFailed)) return act("publishing_pages", "publish_pages");
    // Wait for the ones on their way; then the failed ones are the owner's call.
    return open > s.site.failed ? wait("publishing_pages") : stop("error");
  }
  return stop("done");
}

/** A short, human-readable label for each phase (UI progress line). */
export const SEO_AUTO_PHASE_LABEL: Record<SeoAutoPhase, string> = {
  off: "Auto-build is off",
  error: "Something needs attention",
  unreadable: "The tools could not be read just now. Nothing was started; checking again…",
  need_landing: "Starting the landing page build…",
  landing_building: "Building your landing page…",
  awaiting_approval: "Your landing page is ready to review",
  publishing_landing: "Publishing your landing page…",
  need_site: "Setting up your SEO site…",
  need_plan: "Planning keyword pages…",
  planning: "Planning keyword pages…",
  publishing_pages: "Publishing your SEO pages…",
  done: "Your landing page and SEO pages are live",
};
