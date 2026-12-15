import assert from "node:assert/strict";
import { test } from "node:test";
import { seoChannelStage, type LandingFacts, type PseoFacts } from "../lib/brain/seo-channel";

const landing = (over: Partial<LandingFacts> = {}): LandingFacts => ({ pages: 0, live: 0, building: false, failed: false, ...over });
const pseo = (over: Partial<PseoFacts> = {}): PseoFacts => ({ sites: 0, entries: 0, published: 0, ...over });

test("seo channel: nothing built yet", () => {
  assert.equal(seoChannelStage(landing(), pseo()), "no_landing");
});

test("seo channel: landing building vs failed vs pending", () => {
  assert.equal(seoChannelStage(landing({ pages: 1, building: true }), pseo()), "landing_building");
  assert.equal(seoChannelStage(landing({ pages: 1, failed: true }), pseo()), "landing_failed");
  // A landing row with no build and no error reads as still building/pending, not failed.
  assert.equal(seoChannelStage(landing({ pages: 1 }), pseo()), "landing_building");
  // Building wins over a separate failed build (something is actively progressing).
  assert.equal(seoChannelStage(landing({ pages: 2, building: true, failed: true }), pseo()), "landing_building");
});

test("seo channel: landing live, no SEO site yet", () => {
  assert.equal(seoChannelStage(landing({ pages: 1, live: 1 }), pseo()), "landing_live_no_site");
});

test("seo channel: SEO site added but no pages planned", () => {
  assert.equal(seoChannelStage(landing({ pages: 1, live: 1 }), pseo({ sites: 1 })), "site_no_pages");
});

test("seo channel: pages planned but none live", () => {
  assert.equal(seoChannelStage(landing({ pages: 1, live: 1 }), pseo({ sites: 1, entries: 5 })), "pages_unpublished");
});

test("seo channel: at least one page live = pages_live (furthest progress wins)", () => {
  assert.equal(seoChannelStage(landing({ pages: 1, live: 1 }), pseo({ sites: 1, entries: 5, published: 2 })), "pages_live");
  // Even if the landing facts look mid-build, published pages dominate.
  assert.equal(seoChannelStage(landing({ pages: 1, building: true }), pseo({ sites: 1, entries: 5, published: 5 })), "pages_live");
});

test("seo channel: a pSEO site created via the URL path (no landing) still reports on the site", () => {
  assert.equal(seoChannelStage(landing(), pseo({ sites: 1 })), "site_no_pages");
  assert.equal(seoChannelStage(landing(), pseo({ sites: 1, entries: 3 })), "pages_unpublished");
});
