-- 0026_project_email_product.sql  -  run by hand, as postgres, AFTER 0025.
--
-- revenueos_projects.email_product (jsonb, null = no product data: the email tool stays on engine v1): the project's
-- approved product data for the email tool's engine v2 (E2). Read by the Brain (run_for.py -> EMAIL_PRODUCT ->
-- email_tool.build_launch_request copies it into each campaign's objective). Never in code, never in the v1 prompt.
--   {"name": str, "facts": [str], "approved_claims": [str], "forbidden_claims": [str], "offer": str,
--    "deliverables": [str], "signup_url": str (optional; default revenueos_projects.signup_url),
--    "link_policy": "all" | "follow_ups" | "none", "sample_list_offer": bool, "tone": str,
--    "style_examples": [str] (max 5), "link_text": str,
--    "thin_emails": [{"personas": [str], "subject": str, "body": str}] (max 12; the least used recently is sent),
--    "sign_off": str (max 200, plain text, line breaks allowed; empty = "Regards,\n<sender display name>")}
-- The email tool validates it (12 items per list, 300 characters each). No new grants: the table keeps its own.
-- Undo: alter table public.revenueos_projects drop column email_product;

begin;

alter table public.revenueos_projects add column if not exists email_product jsonb;
alter table public.revenueos_projects drop constraint if exists revenueos_projects_email_product_check;
alter table public.revenueos_projects add constraint revenueos_projects_email_product_check
  check (email_product is null or (jsonb_typeof(email_product) = 'object' and octet_length(email_product::text) <= 12000));
comment on column public.revenueos_projects.email_product is
  'Approved product data for email engine v2 (facts, approved_claims, forbidden_claims, offer, deliverables, signup_url, link_policy, sample_list_offer, tone). Null = engine v1 only. Brain -> EMAIL_PRODUCT -> campaign objective.product.';

commit;
