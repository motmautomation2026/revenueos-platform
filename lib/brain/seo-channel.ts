// Pure state-mapping for the "Landing page + pSEO" outreach channel (checklist item CHANNELS, label
// LANDING_CHANNEL). The channel spans TWO human-driven tools: first a landing page is built (Landing
// Page tab), then SEO pages are planned and published onto it (SEO Pages tab). This derives ONE guided
// stage for the Execution dashboard so the customer always sees where they are and the single next
// step. No I/O here (so it's unit-testable); the server read lives in seo-channel-store.ts, which never
// builds or publishes anything itself (both tools stay human-initiated: a landing needs content
// approval + a domain, and SEO pages need a reviewed plan).

export type SeoStage =
  | "no_landing"
  | "landing_building"
  | "landing_failed"
  | "landing_live_no_site"
  | "site_no_pages"
  | "pages_unpublished"
  | "pages_live";

/** The landing-page facts the stage decision needs. */
export type LandingFacts = {
  /** How many landing pages exist for this customer. */
  pages: number;
  /** How many of them are live (have a live URL). */
  live: number;
  /** A not-yet-live landing page is mid-build (no error). */
  building: boolean;
  /** A not-yet-live landing page's latest build errored. */
  failed: boolean;
};

/** The pSEO facts the stage decision needs. */
export type PseoFacts = {
  /** How many pSEO sites (projects) exist. */
  sites: number;
  /** How many keyword pages are planned across them. */
  entries: number;
  /** How many of those pages are published / live. */
  published: number;
};

/**
 * Map the two tools' state to ONE channel stage. "Furthest progress wins": once SEO pages exist we
 * report on them, otherwise we report on the landing page the pages must be built onto. Pure and total.
 */
export function seoChannelStage(landing: LandingFacts, pseo: PseoFacts): SeoStage {
  if (pseo.published > 0) return "pages_live";
  if (pseo.entries > 0) return "pages_unpublished";
  if (pseo.sites > 0) return "site_no_pages";
  if (landing.live > 0) return "landing_live_no_site";
  if (landing.building) return "landing_building";
  if (landing.failed) return "landing_failed";
  if (landing.pages > 0) return "landing_building";
  return "no_landing";
}

export type SeoChannelView = {
  stage: SeoStage;
  landing: LandingFacts;
  pseo: PseoFacts;
  hrefs: { landing: string; seoPages: string };
};
