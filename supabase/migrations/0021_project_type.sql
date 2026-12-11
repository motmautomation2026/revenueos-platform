-- Project type (R2 campaign plans).
--
-- client       a MOTM client (default; every existing project stays this): goal = interested leads, the client
--              approves the list and the messages, hot leads are handed over to the client's sales team.
-- own_product  our own product (e.g. QuickICP): goal = sign-ups, every message's call to action is the sign-up link
--              (signup_url), sending starts in week 1, no revenue / close-rate forecast.
--
-- Set on the new-project form and the project's Edit page. The Brain's worker (brain/run_for.py) reads both columns
-- (select only) and hands them to intake_source.json; before this migration the Brain plans a client project.

alter table public.revenueos_projects
  add column if not exists project_type text not null default 'client'
    check (project_type in ('client', 'own_product')),
  add column if not exists signup_url text check (signup_url is null or length(signup_url) <= 2000);

comment on column public.revenueos_projects.project_type is
  'client (default) | own_product: how the Brain plans the month (goal unit, call to action, human steps).';
comment on column public.revenueos_projects.signup_url is
  'own_product only: the sign-up link every campaign message points to.';
