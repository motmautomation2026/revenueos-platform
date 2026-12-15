import "server-only";
import { loadLandingPage } from "./landingpage";
import { loadPseo } from "./pseo";
import { seoChannelStage, type LandingFacts, type PseoFacts, type SeoChannelView } from "./seo-channel";

/**
 * Read both tools (each fails open to empty) and derive the "Landing page + pSEO" channel's guided
 * status for the Execution dashboard. Caller must have already checked the signed-in user may open the
 * project (both underlying loads use the service role). Read-only — never triggers a build or publish.
 */
export async function loadSeoChannel(projectId: string): Promise<SeoChannelView> {
  const [lp, ps] = await Promise.all([loadLandingPage(projectId), loadPseo(projectId)]);

  const notLive = lp.projects.filter((p) => !p.liveUrl);
  const building = notLive.some((p) => p.stageStatus !== "failed" && !p.error);
  const failed = notLive.some((p) => p.stageStatus === "failed" || !!p.error);

  const landing: LandingFacts = { pages: lp.totals.pages, live: lp.totals.live, building, failed };
  const pseo: PseoFacts = { sites: ps.totals.projects, entries: ps.totals.entries, published: ps.totals.published };

  const base = `/projects/${projectId}/execution`;
  return {
    stage: seoChannelStage(landing, pseo),
    landing,
    pseo,
    hrefs: { landing: `${base}/landing-page`, seoPages: `${base}/seo-pages` },
  };
}
