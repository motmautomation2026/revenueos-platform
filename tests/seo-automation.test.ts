import assert from "node:assert/strict";
import { test } from "node:test";
import {
  claimState,
  EMPTY_SEO_AUTO_STATE,
  landingFailed,
  nextSeoAction,
  pageState,
  retryPatch,
  type SeoAutoSnapshot,
} from "../lib/brain/seo-automation";

type SnapOver = {
  enabled?: boolean;
  approved?: boolean;
  error?: string | null;
  landing?: Partial<SeoAutoSnapshot["landing"]>;
  site?: Partial<SeoAutoSnapshot["site"]>;
};

const snap = (over: SnapOver = {}): SeoAutoSnapshot => ({
  enabled: over.enabled ?? true,
  approved: over.approved ?? false,
  error: over.error ?? null,
  landing: { started: false, built: false, live: false, failed: false, republishable: false, published: false, ...(over.landing ?? {}) },
  site: { exists: false, entries: 0, published: 0, hasPlan: false, readyToPublish: 0, failed: 0, skipped: 0, retryFailed: false, ...(over.site ?? {}) },
});

test("off: disabled does nothing, whatever the tool state", () => {
  assert.deepEqual(nextSeoAction(snap({ enabled: false })), { phase: "off", step: "none", waiting: false });
  assert.deepEqual(
    nextSeoAction(snap({ enabled: false, approved: true, landing: { built: true } })),
    { phase: "off", step: "none", waiting: false }
  );
});

test("an error stops and surfaces (owner retries)", () => {
  assert.deepEqual(nextSeoAction(snap({ error: "boom" })), { phase: "error", step: "none", waiting: false });
});

test("landing: start the build, then wait while it builds", () => {
  assert.deepEqual(nextSeoAction(snap()), { phase: "need_landing", step: "generate_landing", waiting: false });
  assert.deepEqual(
    nextSeoAction(snap({ landing: { started: true } })),
    { phase: "landing_building", step: "none", waiting: true }
  );
});

test("the one gate: a built landing WAITS for approval and never publishes without it", () => {
  const built = snap({ landing: { started: true, built: true } });
  assert.deepEqual(nextSeoAction(built), { phase: "awaiting_approval", step: "none", waiting: true });
  // Even approved=false with every other condition met must never publish.
  assert.notEqual(nextSeoAction(built).step, "publish_landing");
});

test("after approval: publish the landing, then wait for it to go live", () => {
  assert.deepEqual(
    nextSeoAction(snap({ approved: true, landing: { started: true, built: true } })),
    { phase: "publishing_landing", step: "publish_landing", waiting: false }
  );
  // Once published, wait for live — do NOT re-gate or re-publish.
  assert.deepEqual(
    nextSeoAction(snap({ approved: true, landing: { started: true, built: true, published: true } })),
    { phase: "publishing_landing", step: "none", waiting: true }
  );
});

test("a failed build stops with an error", () => {
  assert.deepEqual(
    nextSeoAction(snap({ landing: { started: true, failed: true } })),
    { phase: "error", step: "none", waiting: false }
  );
});

test("landing live -> create the pSEO site", () => {
  assert.deepEqual(
    nextSeoAction(snap({ approved: true, landing: { live: true, published: true } })),
    { phase: "need_site", step: "create_site", waiting: false }
  );
});

test("site exists, no plan -> generate the plan; plan made but no entries yet -> wait", () => {
  assert.deepEqual(
    nextSeoAction(snap({ landing: { live: true }, site: { exists: true } })),
    { phase: "need_plan", step: "generate_plan", waiting: false }
  );
  assert.deepEqual(
    nextSeoAction(snap({ landing: { live: true }, site: { exists: true, hasPlan: true } })),
    { phase: "planning", step: "none", waiting: true }
  );
});

test("the gate also covers pSEO pages: planned entries never publish without approval", () => {
  // Landing already live, plan has entries, but NOT approved -> wait at the gate (the key bug the live test found).
  assert.deepEqual(
    nextSeoAction(snap({ approved: false, landing: { live: true }, site: { exists: true, hasPlan: true, entries: 5, readyToPublish: 3 } })),
    { phase: "awaiting_approval", step: "none", waiting: true }
  );
});

test("entries planned (approved): publish the idle ones, wait when all are in flight, done when all live", () => {
  const base = { approved: true, landing: { live: true }, site: { exists: true, hasPlan: true, entries: 5 } };
  assert.deepEqual(
    nextSeoAction(snap({ ...base, site: { ...base.site, published: 2, readyToPublish: 3 } })),
    { phase: "publishing_pages", step: "publish_pages", waiting: false }
  );
  assert.deepEqual(
    nextSeoAction(snap({ ...base, site: { ...base.site, published: 2, readyToPublish: 0 } })),
    { phase: "publishing_pages", step: "none", waiting: true }
  );
  assert.deepEqual(
    nextSeoAction(snap({ ...base, site: { ...base.site, published: 5, readyToPublish: 0 } })),
    { phase: "done", step: "none", waiting: false }
  );
});

test("a pSEO site that already exists skips the landing phase entirely", () => {
  // No landing in flight, but a site is already there -> go straight to the pSEO phase.
  assert.deepEqual(
    nextSeoAction(snap({ site: { exists: true, hasPlan: true, entries: 1, published: 1 } })),
    { phase: "done", step: "none", waiting: false }
  );
});

test("a failed page is never sent again by itself; 'Try again' sends it once more", () => {
  const site = { exists: true, hasPlan: true, entries: 5, published: 3, failed: 2 };
  const base = { approved: true, landing: { live: true } };
  assert.deepEqual(nextSeoAction(snap({ ...base, site })), { phase: "error", step: "none", waiting: false });
  assert.equal(nextSeoAction(snap({ ...base, site: { ...site, retryFailed: true } })).step, "publish_pages");
  // Others still on their way: wait for them first.
  assert.equal(nextSeoAction(snap({ ...base, site: { ...site, published: 2 } })).waiting, true);
});

test("pages a person stopped are not sent and not waited for", () => {
  const site = { exists: true, hasPlan: true, entries: 5, published: 4, skipped: 1 };
  assert.equal(nextSeoAction(snap({ approved: true, landing: { live: true }, site })).phase, "done");
  const state = (generationStatus: string | null, status = "pending") => pageState({ status, generationStatus });
  assert.deepEqual(
    [state(null), state("idle"), state("failed"), state("verification_failed"), state("stopped"), state("queued"), state("live")],
    ["idle", "idle", "failed", "failed", "skipped", "in_flight", "live"]
  );
  assert.equal(state("failed", "published"), "live");
});

test("try again: a failed build is dropped (new approval needed), a failed publish is asked again", () => {
  const state = { ...EMPTY_SEO_AUTO_STATE, enabled: true, approved: true, landingGenerationId: "g1", landingPublished: true, error: "x" };
  const rebuilt = { ...state, ...retryPatch(state, { failed: true, republishable: false }, 0) };
  assert.deepEqual([rebuilt.landingGenerationId, rebuilt.approved, rebuilt.error], [null, false, null]);
  const again = { ...state, ...retryPatch(state, { failed: true, republishable: true }, 0) };
  assert.deepEqual([again.landingGenerationId, again.approved, again.landingPublished], ["g1", true, false]);
  const landing = { started: true, failed: true, republishable: true };
  assert.equal(nextSeoAction(snap({ approved: true, landing })).step, "publish_landing");
  assert.equal(nextSeoAction(snap({ approved: false, landing })).step, "none");
});

test("a claim is busy, then interrupted; try again frees only an interrupted one", () => {
  const at = "2027-01-02T05:00:00.000Z";
  const state = { ...EMPTY_SEO_AUTO_STATE, claim: { step: "generate_landing" as const, at } };
  const t = Date.parse(at);
  assert.equal(claimState(EMPTY_SEO_AUTO_STATE, t), "free");
  assert.equal(claimState(state, t + 60_000), "busy");
  assert.equal(claimState(state, t + 16 * 60_000), "interrupted");
  assert.equal("claim" in retryPatch(state, null, t + 60_000), false);
  assert.equal(retryPatch(state, null, t + 16 * 60_000).claim, null);
});

test("the old 'failed' right after publishing was asked is not a new failure", () => {
  const at = "2027-01-02T05:00:00.000Z";
  const state = { ...EMPTY_SEO_AUTO_STATE, landingPublished: true, publishAskedAt: at };
  const gen = { stageStatus: "failed", error: "push failed" };
  assert.equal(landingFailed(gen, state, Date.parse(at) + 5_000), false);
  assert.equal(landingFailed(gen, state, Date.parse(at) + 90_000), true);
  assert.equal(landingFailed({ stageStatus: "running", error: "old" }, EMPTY_SEO_AUTO_STATE, 0), false);
});
