-- 006_people_own_company.sql
-- E1a company match (company_match.py). Live: 14 of 89 QuickICP emails named the wrong company. Our company record
-- held another firm's website, people were found by that domain, and save_people threw away the person's own
-- company, so every channel used our record's name.
--
--   people   own_company_name / own_company_domain  the person's OWN company as QuickICP gave it
--            company_match                          MATCH | SAME_GROUP | MISMATCH | UNVERIFIED (the people judge's
--                                                   decision, before any paid lookup)
--   company  website_other_firm                     set when the website gave only people of ONE other firm: the
--                                                   contacts runner never searches that company again
--
-- Only ADDS nullable columns. Existing rows and readers are unchanged. One transaction. Run BEFORE deploying the
-- brain code that reads these columns (a select of a missing column fails).
-- Fill older people: tools/backfill_own_company.py (dry run by default).

begin;

alter table quickicp_revenueos_client_people_data
  add column if not exists own_company_name   text,
  add column if not exists own_company_domain text,
  add column if not exists company_match      text;

alter table quickicp_revenueos_client_people_data
  drop constraint if exists people_company_match_check;
alter table quickicp_revenueos_client_people_data
  add constraint people_company_match_check
  check (company_match is null or company_match in ('MATCH', 'SAME_GROUP', 'MISMATCH', 'UNVERIFIED'));

alter table quickicp_revenueos_client_company_data
  add column if not exists website_other_firm text;

comment on column quickicp_revenueos_client_people_data.own_company_name is
  'The person''s own company name from QuickICP (COMPANY NAME). Every channel uses it when it differs from the '
  'company record (company_match.effective_company). Example: Webtel Electrosoft';
comment on column quickicp_revenueos_client_people_data.own_company_domain is
  'The person''s own company domain from QuickICP (COMPANY URL, cleaned). Example: webtel.in';
comment on column quickicp_revenueos_client_people_data.company_match is
  'Does the person work at the company record? MATCH | SAME_GROUP | MISMATCH | UNVERIFIED (company_match.decide).';
comment on column quickicp_revenueos_client_company_data.website_other_firm is
  'Set when this company''s website belongs to another firm (all people found on it work there): the firm''s '
  'name. Such a company is never searched for people again. Example: Webtel Electrosoft';

commit;
