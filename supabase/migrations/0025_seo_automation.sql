-- 0025_seo_automation.sql  -  run by hand, as postgres, AFTER 0024.
--
-- revenueos_projects.seo_automation (jsonb, null = off): the ONE-APPROVAL auto build-and-publish state for the
-- "Landing page + pSEO" channel, written and read by the app only (service role, owner only). Shape
-- (lib/brain/seo-automation.ts SeoAutoState):
--   { "enabled": bool,                 -- the owner turned auto-build on (off/null = the orchestrator does nothing)
--     "approved": bool,                -- the owner approved the built landing page for publishing (the single gate)
--     "landingGenerationId": text|null,-- the landing build we started (landingpage_generations.id)
--     "landingPublished": bool,        -- lpPublish was called for that build
--     "pseoSiteId": text|null,         -- the pSEO site created onto the landing
--     "error": text|null,              -- last error, surfaced to the owner (Retry clears it)
--     "updatedAt": text|null }
-- No secrets are ever stored here; the actual builds/publishes go through the landing + pSEO tools. No new grants:
-- the table keeps its own (same as sending_limits in 0024). Until this runs, the Auto-build panel stays hidden and
-- enabling it returns a clear "not available yet" message (the app fails open).

begin;

alter table public.revenueos_projects add column if not exists seo_automation jsonb;
comment on column public.revenueos_projects.seo_automation is
  'One-approval auto build+publish state for the Landing page + pSEO channel (lib/brain/seo-automation.ts). Null = off. App-only (service role, owner); never holds a secret.';

commit;
