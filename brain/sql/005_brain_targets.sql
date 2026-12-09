-- 005_brain_targets.sql
-- The month's numbers for weekly planning (Phase B round 2): the target (interested leads) and the lead budget a
-- person approved with the month plan.
--
--   the platform  writes a row when the person approves the month plan ("yes" / "approve anyway"): the numbers it
--                 showed (the brain's suggestion: lead budget = the plan's contacts target, target = what that
--                 budget yields at real rates), as the person left or changed them
--   the brain     reads it once, when it loads the approved plan as a run (orch/load.py copies it into the run's
--                 plan under 'targets'; weekly/planner.py plans from those)
--
-- Only CREATES a new table. Touches no existing table. One transaction: if any line fails, nothing is created.
-- Service role only (row level security on, no policies), like the other brain_* tables.

begin;

create table brain_targets (
  run_key               text not null,
  customer              text not null,
  month                 text not null,
  target_interested     int  not null,
  lead_budget           int  not null,
  suggested_target      int,
  suggested_lead_budget int,
  approved_by           text,
  approved_at           timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint brain_targets_pkey primary key (run_key),
  constraint brain_targets_numbers_check check (target_interested >= 0 and lead_budget >= 0)
);

create trigger brain_targets_set_updated_at before update on brain_targets
  for each row execute function brain_set_updated_at();

comment on table brain_targets is
  'The month numbers a person approved with the month plan: interested-leads target and lead budget. '
  'Written by the platform on approval; read by the brain when it loads the run (orch/load.py).';
comment on column brain_targets.run_key is
  'The run these numbers are for: <customer>-<month>, the month as the request has it. Example: anvixa-ai-product-2026-12';
comment on column brain_targets.customer is
  'Customer key (lowercase, dashes). Example: anvixa-ai-product';
comment on column brain_targets.month is
  'The request''s month, with a revision if it has one. Example: 2026-12 or 2026-12-r2';
comment on column brain_targets.target_interested is
  'Interested leads wanted this month (a call outcome interested or a reply labelled interested). Example: 12';
comment on column brain_targets.lead_budget is
  'People that may be bought this month (one batch gets every channel). Example: 1200';
comment on column brain_targets.suggested_target is
  'The target the brain suggested (what the suggested budget yields at real rates), before any change. Example: 2';
comment on column brain_targets.suggested_lead_budget is
  'The lead budget the brain suggested: the plan''s own contacts target. Example: 350';
comment on column brain_targets.approved_by is
  'Who approved the month plan in the platform. Example: Suyash Sharma';
comment on column brain_targets.approved_at is
  'When (UTC). Example: 2026-12-10 09:30:00+00';

alter table brain_targets enable row level security;

commit;
