-- 0028_detached_accounts.sql  -  run by hand, as postgres, AFTER 0027.
--
-- revenueos_brain_accounts.detached_accounts: when the owner detached a tool account from the project (Credentials >
-- Detach account), {"email" | "calls" | "whatsapp" | "landing" | "seo": ISO time}. A tool named here is never given an
-- account again by itself, and an account status older than the time no longer counts. Written by the platform only;
-- the Brain does not read it. Until this has run, the Credentials tab has no Detach buttons and nothing else changes.
-- No new grants: the table keeps its own (service role only).
-- Undo: alter table public.revenueos_brain_accounts drop column detached_accounts;

alter table public.revenueos_brain_accounts
  add column if not exists detached_accounts jsonb not null default '{}'::jsonb;
