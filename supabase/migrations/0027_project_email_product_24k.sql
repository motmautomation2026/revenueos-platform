-- 0027_project_email_product_24k.sql  -  run by hand, as postgres, AFTER 0026. PREPARED ONLY: not run by the build.
--
-- Raises the size limit of revenueos_projects.email_product from 12000 to 24000 bytes, for email engine v2 e2-6
-- (new keys first_emails, buyer_roles, not_business_buyers; the e2-6 product data is 14,559 bytes).
-- Needs only 0026 (the column). Does NOT depend on 0025_seo_automation.sql and touches none of its objects.
--
-- Replaces:   constraint revenueos_projects_email_product_check (the 0026 check, 12000 -> 24000), same name.
-- Creates/deletes: nothing else. No grants, RLS, indexes, functions or triggers change. No data changes.
-- Existing data: every row passed <= 12000, so it passes <= 24000; the ADD re-checks all rows (a short lock).
-- Old code: unaffected (it writes nothing larger than 12000). Safe to run twice (drop if exists + add).
-- Undo:  re-add the check with 12000 (fails if a row is now larger: shrink that row first).
-- Proof (read-only):
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'revenueos_projects_email_product_check';
--   -> CHECK (((email_product IS NULL) OR ((jsonb_typeof(email_product) = 'object'::text) AND
--             (octet_length((email_product)::text) <= 24000))))

begin;

alter table public.revenueos_projects drop constraint if exists revenueos_projects_email_product_check;
alter table public.revenueos_projects add constraint revenueos_projects_email_product_check
  check (email_product is null or (jsonb_typeof(email_product) = 'object' and octet_length(email_product::text) <= 24000));
comment on column public.revenueos_projects.email_product is
  'Approved product data for email engine v2 (facts, approved_claims, forbidden_claims, offer, deliverables, signup_url, link_policy, sample_list_offer, tone, style_examples, link_text, thin_emails, sign_off, first_emails, buyer_roles, not_business_buyers). Max 24000 bytes. Null = engine v1 only. Brain -> EMAIL_PRODUCT -> campaign objective.product.';

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'revenueos_projects_email_product_check'
                   and conrelid = 'public.revenueos_projects'::regclass
                   and pg_get_constraintdef(oid) like '%24000%') then
    raise exception '0027 postflight: revenueos_projects_email_product_check is not the 24000 check';
  end if;
end $$;

commit;
