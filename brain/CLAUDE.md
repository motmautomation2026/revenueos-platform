# MOTM Revenue OS: rules for Claude

## Scope

Since 2026-12-09 we own all of `brain/`, including `run_for.py`, `platform_approval.py` and
`install_worker.ps1`: edit them directly. Live/test settings (`BRAIN_TEST_MODE`, staging limits,
`REAL_CALLS_ENABLED`) and call/email go-live still change only on the developer's explicit go.

## Commands that need explicit permission

Never run a command that does any of the following unless the developer explicitly says **"run it"**
for that command:

- calls an LLM (OpenAI), e.g. `master_agent.py`, `e2e_test.py`, `orchestrator.py run` steps that judge, plan or review
- calls a paid tool (QuickICP / n8n webhooks, Prospeo, email tool, Quickhowl), including the manual
  tools below (`quickhowl.py pause` changes a live campaign; even the read-only ones call the tool's API)
- deletes or overwrites files (including anything in `data/`, which has no git backup)

Instead, give the exact PowerShell command and let the developer run it.
Test guards and logic by calling functions directly in a selftest (no LLM, no paid tool, throwaway
folder or `selftest-*` rows that are deleted at the end).
**Never run the orchestrator selftest against the live DB** (an `.env` with `STATE_BACKEND=supabase`): selftests use
SQLite (`STATE_BACKEND=sqlite`, the throwaway file the selftest makes), e.g.
`$env:STATE_BACKEND='sqlite'; python orchestrator.py selftest`.

## Files

- **Run path:** `intake_adapter.py` -> `master_agent.py` (+ `plan_approval.py`) -> `orchestrator.py` (entry point; its code is in `orch/`, one file per job, all re-exported) ->
  `runner_quickicp_accounts.py`, `runner_quickicp_contacts.py`, `runner_email.py`, `runner_calls.py`
  (via `runner_kit.py`) -> `brain_review.py`. State: `state_store.py`, `supabase_store.py`.
  Log: `orch/brain_log.py` -> `logs/brain-YYYY-MM-DD.log` (file only, masked; never stdout/stderr, never stops a run).
  Errors: `orch/brain_sentry.py` (Sentry), started by `quickicp.run_cli` ONLY when `SENTRY_DSN` is set; masked; unset =
  never imported, output byte-identical (`python orch/brain_sentry.py selftest`).
- **Shared tool code:** `quickicp.py` (incl. the one LLM factory `llm()` / `ask_llm`), `company_loop.py`,
  `people_loop.py` (round code only, no CLI), `validator.py`, `email_tool.py`, `quickhowl.py`.
- **Tests and checks:** `orchestrator_selftest.py` (run with `python orchestrator.py selftest`; its parts are in `orch_tests/`), `e2e_test.py selftest`,
  `intake_adapter.py selftest`, `validator.py selftest`, `check_system.py`.
- **Manual tools (kept):** `quickhowl.py status / results / watch / pause --run <month> <task>` and
  `email_tool.py samples --run <month> <task>` (the campaign comes from the ledger, never from a data/
  file; pause needs the full reference typed), `validator.py maps / reset-maps`, `extract_html.py`
  (intake fallback). `tools/email_live_check.py`: ONE real test-mode email check (email runner only,
  key `motm-emailcheck`, 3 read-only anvixa-ai-product people on our 3 test '+' inboxes; needs "run it").
  There are no CLI commands that launch, start, approve, buy or save outside the
  orchestrator: their old code is in `archive/legacy/*_cli.py`.
- **`archive/legacy/`:** the old standalone flow (`pipeline.py`, `goal_check.py`, `email_campaign_payload.py`,
  the old loop CLIs, the old CLI modes of quickhowl / email_tool / quickicp / validator / supabase_store). Reference only: never import it from, or copy it back into, the run path. The
  orchestrator selftest's "imports" part checks this.
- **`lead_qual/`:** Lead Qualification Agent, on its own (brain logic only; nothing imports it yet; it may only use
  `quickicp`'s LLM calls / `run_cli`, `state_store.get_runs` / `get_tasks` / `get_steps` (reads) and
  `intake_adapter.rupees_per_unit`; check-imports
  enforces this). `python -m lead_qual ...`,
  see `lead_qual/README.md`.
- **`brain_memory/`:** approved lessons of earlier months (code facts, 1 LLM call, a person approves -> one answered
  `brain_decisions` row, kind `memory`). Only `master_agent.py` imports it (`lessons_text()`), and `campaigns.py`
  (`rates.customer_rates` / `lines` for the FACTS); no approved
  memory = prompts unchanged; check-imports enforces this. `python -m brain_memory ...`, see `brain_memory/README.md`.
- **`campaign_monitor/`:** tracks every launched calls / email campaign until it really ends (free tool reads, one
  `monitor:<ref>:<n>` ledger step per check, a log line); a stall = an answered `campaign_stalled` decision (never
  open; `config.OPEN_ALERTS` off). Nothing imports it; check-imports enforces this. `python -m campaign_monitor ...`
  (a real `check` needs "run it"), see `campaign_monitor/README.md`.
- **`brain_jobs/`:** durable job queue (table `brain_jobs`, `sql/004_brain_jobs.sql`): `tick` claims due jobs
  atomically (lease), runs `campaign_check` / `run_step`, retries with backoff, dead -> an answered `job_dead`
  decision (never open); heartbeat for "worker offline". `run_step` only by hand or at a set time. Nothing imports
  it; check-imports enforces this. `python -m brain_jobs ...` (tick / enqueue / realtest need "run it"), see
  `brain_jobs/README.md`.
- **`weekly/`:** Phase B planning (pure + FREE Supabase reads): `rates.py` (interested rates per channel from
  027 + reply labels, prior 300 x default; the realism check; `suggest`), `caps.py` (every sending limit, weekly
  capacity, even spread, catch-up <= +30%), `facts.py` (the sending facts, read-only), `targets.py` (the month's
  target + lead budget), `planner.py` (the Monday batch), `manager.py` (winner, change-approach ladder, early warning;
  pure), `review.py` (the Monday review, one LLM call through orch/week.py). Live writes are in `orch/week.py` (`plan_at_load`, `week_tick`, the settle
  guard). Only `master_agent.py` (`campaign_targets`), `orch/load.py` (`plan_with_targets`, `weekly_mode`) and
  `orch/week.py` import it; check-imports enforces this.
  Also `campaigns.py` (caps, rates, facts, Mondays; R2). `python -m weekly selftest | rates | realism | plan [<customer>|--all] --dry [--today YYYY-MM-DD]`. Batch per version (`split`) and the 90-day cooldown live in
  `runner_kit.contacts_split`.
- **Worker and approval (ours since 2026-12-09):** `run_for.py` (project choice, per-customer folders,
  the worker), `platform_approval.py` (plan approval in the platform), `install_worker.ps1`. See Scope.

## Sync with the platform repo — RETIRED (2026-12-09)

**RETIRED: there is no separate master-agent repo since 2026-12-09; `brain/` lives only in the platform repo
and is edited there directly.** The rule below is kept for history only; `PLATFORM_SYNC.txt` gets no new lines.

Patches only. Every sync point is a line in `PLATFORM_SYNC.txt`
(`date | direction | platform commit | master-agent commit | note`).

1. **Pull first, always.** Fetch the platform repo and run
   `git diff <last platform sync point>..origin/<their branch> -- brain/`. If anything is there,
   bring it in unchanged before any push: a new branch here, `git apply -p2 --cached --check <patch>`,
   then apply, write the files out, byte-compare every file with theirs (ignoring CRLF only), commit
   "Platform brain changes <sha>, unchanged", and add a line to `PLATFORM_SYNC.txt`.
2. **Then push, as a patch on a PR branch.** `git diff <last master-agent sync point>..master` here;
   in the platform clone a new branch `brain-sync-<date>` from their latest `origin/main`;
   `git apply --directory=brain --3way --check`, then apply and commit. Pushing that branch and
   opening the PR need the developer's go. PRs target `main` (the developers' rule since 2026-10-23; `version1`
   is no longer the target). After they merge, record the
   merge commit as the new platform sync point (so the next pull does not bring our changes back).
3. **Never:** copy whole files or folders over `brain/`, mirror, or `--delete`; apply a patch that
   touches their files or settings (see Scope): stop and ask. Any conflict: stop and report; it is
   never resolved by overwriting.

## Phase A: the brain learns real results (decisions, 2026-12-09)

- **Results come from the CRM**, read-only through migration 027 (`revenueos_crm`, applied 2026-12-09): views
  `brain_results_campaign` / `brain_results_lead` / `brain_dnc` (service_role only). `supabase_store.crm_results` / `crm_dnc`.
- **Outreach tasks are done at launch** (email, calls, WhatsApp; later tasks never wait), `result.tracking = true`
  (false in test mode). Calls no longer poll; a draft after start = task_failed.
- **campaign_monitor keeps the real numbers on the task** (`results_by_campaign`, `results`, reply `labels`, notable
  `leads`; relaunches add up per campaign). It writes under the run lock, never waiting (busy = next check);
  `run` / `run --until-wait` wait up to 30 s for the monitor, then say "a tool is still running" (run_for looks again).
  A campaign the old monitor finished before results existed gets one more check (go-live backfill).
- **Guards only ask, never stop**: one open `campaign_health` decision (keep | stop) per task at a time, once per
  campaign and guard: bounce > 5%, opt-out > 2%, calls failing, WhatsApp `pause_reason`, no results after 7 days
  (bounce, opt-out and no-results need 20 sent). `stop` acts once on the answer: Quickhowl pause, WhatsApp cancel;
  email has no pause for the brain, the text says where (Campaigns → campaign → Review tab → Pause). No mailbox-hold
  guard: the email tool does not expose it to integrations.
- **Do-not-contact before every launch** (`runner_kit.dnc_filter` when picking, `dnc_gate` right before the send):
  blocked people are left out; blocked since the pick = STOPPED; CRM unreadable = the task waits (`CrmWait`).
- **Deals credited once**: the handover `call:<id>`, else the first positive channel (in 027).
- **Cron** (host, every 15 min): `docker compose exec -T worker flock -n /tmp/jobs_tick.lock timeout 840 python
  jobs_tick.py` = `brain_jobs tick --only campaign_check` per customer. Backfill preview: `tools/backfill_results.py` (dry run).

## Phase B: weekly planning (decisions, 2026-12-09)

- **Rates are for planning volume only**: interested = call outcome `interested` or a reply labelled `interested`
  (never a deal); warm (callback, `not_now`) counted apart; rate = (interested + 300 x default) / (sent + 300),
  defaults calls 0.5%, email 0.3%, WhatsApp 0.5%. No channel is ever stopped or suggested to stop: no results =
  change approach (message -> audience -> timing -> offer -> shift volume); only temporary safety pauses.
- **Warm-up ramp (the brain's own rule; neither tool has one)**: a mailbox or WhatsApp phone younger than 7 days
  sends at most 10 a day, younger than 14 days 20, younger than 21 days 35, then its full policy (email 50 / 24 h,
  WhatsApp 50 / 25 h). Age = mailbox `created_at` / phone linked date (`whatsapp_devices.created_at`).
- **Limits** (`weekly/caps.py`, one place): email 50 / 24 h per mailbox, 60 s apart, in the window; a mailbox with an
  ACTIVE safety hold, not CONNECTED / ENABLED, circuit OPEN, blocked, or in a restricted workspace sends 0. WhatsApp
  50 / 25 h per phone, 30 / day per campaign; not connected = 0. Calls one at a time, 09:00-19:00 Mon-Sat:
  window / (real average attempt + gap) from `voice.calls`, at most `CALLS_MAX_PER_DAY` (150). Lead budget caps
  every channel (one batch gets every channel).
- **Facts are read automatically, read-only** (`weekly/facts.py`): `brain_email_mailboxes` and `brain_call_pace`
  (CRM migration 028, service_role SELECT only; the brain has no grant on `mailboxes`, `safety_holds`, `voice.calls`)
  and `whatsapp_devices`. A source that cannot be read is never planned blind (realism stops); flags override it.
- **90-day cooldown**: nobody reached on ANY channel in 90 days goes into a new campaign: 027 lead results + the
  brain's own launches (non-test), matched by QuickICP id OR email (lowercase) OR phone (E.164, bare 10 digits =
  +91). Other channels on the same batch of the same run are not blocked. Unreadable -> CrmWait.
- **Batch per version**: an outreach task uses the contacts task it depends on (older plans: the latest done one);
  work order `split` = [index, count] gives its share (every count-th id in id order); `variant` reaches the content.

## Phase B round 2: the weekly engine (decisions, 2026-12-09)

- **Weekly mode is the normal way for ALL projects** (no per-project switch). One emergency setting: brain env
  `WEEKLY_MODE` (default on; `off` = today's behaviour: no suggestion in the month plan, nothing planned or closed).
- **Month numbers**: lead budget first: the default = the approved plan's own contacts target; target = the
  interested leads that budget yields at the real rates (`rates.suggest`: each person gets every channel that can send,
  at most its capacity; capacity is only an upper limit). A bigger budget is only ever set by a person on the approval
  screen. `master_agent` adds `suggested_target` + `lead_budget` to the plan shown for approval and to
  `data/month_plan.json` (the LLM schema is unchanged; WEEKLY_MODE off, no contacts number or a source unreadable =
  no suggestion). The platform saves the approved numbers to `brain_targets` (`sql/005_brain_targets.sql`, key
  `<customer>-<month>`); `orch/load.py` copies them into the run's plan as `targets`.
- **Weekly batches only for the weekly run**: a run whose month = the current (Monday's) month AND whose plan
  was approved in weekly mode (plan has `targets`). Test-mode runs too, same rules (their sends go to test recipients
  only); a real run wins over a test run of the same month; only non-test runs give templates / ratios. Older runs get nothing added or closed by the planner. In the weekly
  run, its own tool tasks that never started (accounts, contacts, outreach) are replaced by the W batches ("replaced
  by weekly batches") and tasks after them re-pointed to the matching W tasks.
- **New month replaces older runs** (`orch/load.py replace_older_runs`, when a weekly-mode month run is loaded): every
  older active non-test run's never-launched outreach is stopped and its open decisions answered with their closing
  answer ("replaced by new month"); pending human tasks after them are skipped, so none stays blocked. Launched
  campaigns keep running + tracking. Cooldown + do-not-contact always apply.
- **A channel counts only when it can work**: calls need the project's calling account created / reused
  (`revenueos_brain_accounts.calls_account_status`; no own caller line = a note, the tool's default line is used);
  email a mailbox that may send; WhatsApp a connected phone. Else capacity 0 with the reason.
- **Guesses are marked `shortcut:`** and replaced by real numbers when there are any: people per company (2 until
  the project has >= 100 done accounts with contacts), the suggestion's weeks (master_agent assumes the current month).
  Accounts are never more than contacts x 1.5.
- **Staging is NOT test mode**: a staging project emails and calls REAL prospects (`BRAIN_TEST_MODE=false`), only
  capped by `STAGING_COMPANIES` / `STAGING_PEOPLE`. The planner caps W accounts / contacts / sends to them; the month
  plan, the run's `targets.staging` and the load line say "STAGING: real prospects, max X companies / Y people".
  The request's `test_mode` column records staging (run_for.py, theirs); the platform labels it "Staging (real
  prospects, small)".
- **Week**: Mon-Sun, the Monday's month (4 or 5 Mondays); this week at most (budget - used) / Mondays left, catch-up
  <= +30%; W{n} = accounts -> contacts -> email / call / WhatsApp versions A + B on halves of one batch.
- **Winner pick** (per channel, last week's A vs B): by interested only if A + B have >= 5 interested together; else
  by replies (email / WhatsApp) or answered calls; a tie keeps the current winner.
- **Change approach** only after ~300 sends with 0 interested AND 0 warm, or clearly weak signals (message -> audience
  -> timing -> offer -> shift volume). Never stop a channel or suggest stopping it.
- **Approval reuse**: the same approved version (digest) is answered by the brain only if that version had no
  `campaign_health` warning; a new version always asks a person (email, calls, WhatsApp). The email tool's
  `config_digest` is a hash of objective + email steps + prompt version + model, no campaign id: the same content in
  a new campaign gives the same digest (it changes when the tool's prompt version or model changes).
- **Live (behind WEEKLY_MODE)**: `load_run` plans W1 and replaces the plan's not-started tool tasks BEFORE the run
  becomes running (W1 cannot be planned = STOPPED, nothing starts); `jobs_tick.py` calls `week_tick` every tick (adds
  W{n} once per Monday, under the run lock; busy = next tick); `settle_run` never closes a weekly run before its last
  Monday, and replaced tasks do not count; new-month closure at load. `python -m weekly plan --dry` stays a dry run.
  Runs of other months are never touched.
- **W tasks keep the plan's gates** (`planner.inherit_gates`): W1-ACC / W1-CON wait for every prerequisite of the
  replaced accounts + contacts tasks, W1 outreach for every prerequisite of the replaced outreach tasks (content,
  training, readiness, approvals) and directly for the list approval; never for a replaced or W task (the W order is
  always accounts -> contacts -> outreach, whatever the plan's order). A replaced task with no W task this week passes
  on its own prerequisites. The list approval = a CAM / human task that an accounts or contacts task feeds into and
  that outreach waits for; it is re-pointed to W1-CON. W2+: last week's prerequisites (approved content / training reused,
  not asked again); the plan's list approval is W1 only (decision 2026-12-10: no weekly human list check, no `W{n}-LIST`).
- **Objectives match the weekly numbers** (`targets.objectives_with`, code not LLM): lead counts -> the target,
  contacts counts -> the lead budget, plus one "Weekly mode:" line; again at load with the approved numbers.
- **campaign_monitor tracks campaigns after their run is done**: it finds campaigns in the ledger of every run (any
  status), and the cron ticks every customer with any run.

## Phase B round 3a (decisions, 2026-12-10)

- **Automatic list clean before every outreach launch** (`list_clean.py` via `runner_kit.list_clean`, before the
  do-not-contact filter; no human, no LLM): duplicates (id / email / phone) and people with no email AND no phone are
  dropped; a job title sharing no key word with the contacts task's target titles (its `titles` step) is dropped (no
  titles or a title with no key word = kept). Email only (the person stays for calls / WhatsApp): role inbox (info@,
  sales@ ...), email domain not the company website's (subdomains match), no MX (the system's DNS resolver via dnspython; a
  lookup with no answer blocks nobody). Counts per reason on the task: `result.list_clean`.
  **Rank-only targets (2026-12-23):** a target title that is only a rank word ("Director", "Head") has no key word, so
  it used to match nothing and every "Managing Director" / "Co-Founder and Director" was dropped as `title_mismatch`
  (QuickICP Main batch 2: ~35 never-contacted mobiles lost). `rank_words` now makes such a target fit any title with that
  word as a whole word. NOTE: the worker's `.venv` had no `dnspython` (requirements.txt has it), so `mx_lookup` always
  answered None and the MX check blocked nobody; the selftest needs it too.
- **Lead budget enforced before any paid contacts buy** (`runner_kit.budget_over`, contacts runner step 4): other
  contacts tasks counted as the planner counts them + this task's target > the run's `targets.lead_budget` -> an open
  `budget_over` (trim = buy only what is left | allow | stop) before anything is bought. A buy already started before
  this check existed goes on as planned. Runs without `targets` (not weekly) are never checked.
- **Paid buys inside the approved budget run in `--until-wait`** (2026-12-15, `orch/run.py paid_within_budget`): a new
  QuickICP task starts without a person when the run has `plan_approval` 'yes' AND `targets.source` = "approved"
  (brain_targets) AND every contacts task (done = got, else target) fits `lead_budget`; printed/logged
  "auto (within approved budget)". A contacts task over it starts too (its runner asks `budget_over` before buying);
  an accounts task over it, or no approved budget = "next would buy data" as before. Test mode / staging caps unchanged.
- **Approval reuse, email only** (`runner_email.reusable_approval`): a ready sample batch with no failed checks whose
  `config_digest` a person (or the brain) already approved with 'yes' in a run of this customer with the SAME test
  mode, and no task of that digest ever got a `campaign_health` decision -> the brain records the `email_approve`
  'yes' itself (decided_by `brain`, reason names the earlier decision). STANDARD campaigns (no digest) always ask.
- **brain_memory reads results from `task.result`** (campaign_monitor's numbers), not call `poll` steps (calls no
  longer poll): per channel results + warm, versions A/B and the one that worked (the weekly winner rule), per prospect
  company industry, reply / call labels + objections; real runs only. `python -m brain_memory rates [--all]`
  (read-only; `--all` = per industry over every customer). The `data/leads_inbox.json` lead fact is gone (it matched
  call ids from poll steps).

## Phase B round 3b: the manager brain (decisions, 2026-12-10)

- **Winner pick** (`weekly/manager.py`, run by the planner each Monday): per channel last week's A vs B from the task
  results; W{n}-A copies the winner (work order `content_from` = its task row, `approach` = its angle; the runners
  reuse its saved content: email the launch body's objective + emails, so the same `config_digest`; calls the agent's
  welcome / system prompt; WhatsApp the work order + its Improve notes); W{n}-B is a new challenger (`challenge`).
- **Change-approach ladder per channel**, stored in the W tasks' work order `manager.state` (rung, sends + signals since
  the last change): 300 sends with 0 interested AND 0 warm, or 600 with at most 1 (`shortcut:` guess) -> next rung:
  message (B) -> timing (B sends in the afternoon; email only, skipped elsewhere) -> audience -> offer (an open
  `manager_change` with the channel's last task; the answer's note goes to B) -> shift (the channel keeps half, at least
  `rates.MIN_WEEK`). A signal resets the count; the last rung stays. Never a stop.
- **Early warning**: forecast = interested so far + rate x this week's sizes + base x later weeks. Below 80% of the
  target -> catch-up without the +30% limit (within capacity and the budget), then still below -> one open
  `manager_change` (no task; budget | audience | offer | capacity | extend | lower_target | keep). budget /
  lower_target take a NUMBER from its own field (platform number input; CLI `answer <id> budget 1200 ["note"]`), saved
  as `question.answer_number`, never parsed from the note (optional there): a whole number > 0, a budget at most 5x the
  current one (bigger = refused, the decision stays open and asks again); checked in the platform, `orch/answer.py` and
  again by the planner (`manager.number_problem`). audience / offer / capacity / extend need a note. At the next Monday
  the number goes into the run's `plan.targets` (`targets.applied` = decision ids, once); audience -> W ACC / CON work
  orders `audience`; offer -> B.
- **Monday review** (`weekly/review.py`, from `week_tick` after W{n+1} is added): code finds the first funnel stage
  behind (accounts, contacts, sent, interested = target / Mondays); ONE LLM call explains it from the given data only;
  any number not in the data -> the text is rejected (the code's numbers are saved alone). Saved as an answered
  `weekly_review` (decided_by brain, never open; once per week; a failure never stops the tick). The platform shows
  them read-only ("Monday reviews").
- **Approval reuse for calls + WhatsApp** (`runner_kit.reuse_approval`): question `version` = a hash of the call agent
  (welcome, system prompt, language, voice) / of the WhatsApp message inputs (work order content without week, split,
  target or manager keys; the angle; the Improve notes; the profile). Same version approved 'yes' in a run of this
  customer with the same test mode, never a `campaign_health` on it -> the brain answers 'yes' itself. Only for the
  first question of a task (never after a feedback round).

## Channel choice (decisions, 2026-12-11)

- **The customer chooses the tool channels** on the platform checklist (fixed item `CHANNELS`: Email, WhatsApp,
  AI calls, "Landing page + pSEO (in development)"; editable later on the Execution page). Labels -> brain names in
  `intake_adapter.CHANNEL_CODES` / `channel_codes()` (email / whatsapp / call / landing_pseo; a platform test keeps
  them in step). **No answer, or no outreach channel ticked = email + whatsapp + call** (today's behaviour).
  `landing_pseo` is read and ignored: no brain tasks yet (its tool is in development). "AI calls" = Quickhowl only;
  Human Tele Calling always stays.
- **Read**: at intake (`intake_source.json` `channels` -> `master_agent.intake_channels`) and every Monday
  (`weekly/facts.py read_facts`: `channels`, then `off[channel]`). Unreadable = None + a problem: never planned
  blind (the tick retries; at load W1 = STOPPED, as for any unreadable fact).
- **Month plan**: `engagement_settings` comes from the choice (not hardcoded); the Email Agent needs `email_enabled`;
  an unticked tool agent is "not enabled"; the lead-engine check skips unticked email / WhatsApp (calls: Human Tele
  Calling still counts); the prompt names `channels_not_chosen`; a Content & Training task naming an unticked
  channel's content is rejected (`content_channel_errors`). No unticked channel = the prompt line exactly as before.
- **Caps**: `off[channel]` (replaces `calls_off`): "not chosen on the checklist" first, then a calling account not
  working -> 0 a day. So `rates.suggest` spreads the whole budget over the chosen channels within their caps;
  realism never suggests "add capacity" on a capacity-0 channel.
- **Weekly planner**: an unticked channel gets no W task (note "not chosen on the checklist"); its never-started plan
  tasks are replaced, EVEN in a week where no chosen channel can send (only those; they pass on their own
  prerequisites). The shift-volume rung is skipped when only one channel is chosen (offer stays, full volume).
  Chosen channels go on W outreach work orders as `channels` (only when the customer narrowed the choice).
- **List clean**: `no_contact` = no address on ANY chosen channel (email for email; phone for WhatsApp / calls), the
  choice from the W task's `channels`; none = all three = the old rule.
- **check_system.py follows the choice** (`data/intake_source.json` `channels`; no file / no answer = all three =
  the same checks as before): the email tool settings (`EMAIL_TOOL_URL` / `_KEY` / `_USER_EMAIL`, `CLIENT_REFERENCE`;
  only the email tool uses them) only when email is chosen; the Quickhowl checks only when AI calls are;
  `CUSTOMER_DISPLAY_NAME` when either is. A skipped check prints one PASS line saying why.
  `python check_system.py selftest`. run_for.py needed no change (it has no account checks of its own).
- **Paid lookups follow the choice** (`runner_quickicp_contacts.lookup_kinds`): the planner stamps `channels` on the
  W contacts task too (only when narrowed); no email lookups when email is not chosen, no phone lookups when neither
  WhatsApp nor AI calls is. No stamp = both, as before. The lead budget logic is unchanged.

## Campaign plans (R2, 2026-12-11)

- **One path, no switch**: every new month plan is a campaign plan (`campaigns.py`); the agent catalogue, CAM / Content /
  Sales Engineer generic tasks, `validate_plan`'s old rules (order, numbers, dependencies, content channels) are gone.
  Old runs are closed before deploy.
- **FACTS block** (`campaigns.read_facts`, free reads, counts only; a test checks no secret reaches the prompt): ticked
  channels, project type + sign-up link, Mondays left, per channel per week capacity WITH warm-up at each Monday
  (`caps.per_day` / `weekly_capacity` on aged mailboxes / phones), senders (mailboxes / phones / calling account /
  caller line), rates + prior, lead budget (= the month's capacity; `shortcut:` 2 x 20 a week when nothing can send),
  people reached in 90 days, last results per channel / version / industry (`brain_memory.rates.lines`).
- **Email counts every mailbox that may send** (Build 2; was ONE until then): the email tool assigns every connected
  mailbox to a campaign and paces each on its own. One email per person (no sequences until B2).
- **Prompt** (`plan_month`): role = the sales manager; the business; FACTS; 8 hard rules; lessons; schema; retry =
  previous plan (AI fields only) + the problems. Own product: unit sign-ups (counted as interested replies), CTA
  `signup_link`, sending from week 1, no revenue / close-rate forecast (`analyze_revenue` skips it). Client: the
  client approves list + messages, handover to their sales team.
- **Check loop** (`validate_plan`): `check_campaigns` problems go back to the AI, max 3 rounds; then `shrink` (numbers
  only, never up: budget, weekly capacity shared pro rata across campaigns, per-day cap, sends <= contacts, accounts <=
  contacts x 1.5, goals raised to the target); still broken = `ToolError("STOPPED: We couldn't finish the plan —
  retry.")` + brain_log ERROR + Sentry `plan_failed`. A person never sees plan errors (`plan_errors` stays empty).
- **Code adds** (`campaigns.publish`): `format: "campaigns"`, ids C1..Ck, `realism` (fits / stretch / wont_fit by the
  share of full capacity the target needs, rates.FITS / STRETCH; options: N more mailboxes, raise the budget, a target
  that fits), `human_steps` (fixed templates per project type), `tasks` (`campaigns_to_tasks`: C{k}-ACC -> C{k}-CON ->
  C{k}-EMAIL|CALL|WA per ticked channel with sends; code writes counts + depends_on; each carries `campaign`,
  `audience`, `approach` (message A), `messages`, `signup_url`), objectives. `weekly.targets.campaign_targets`: target
  = the plan's goal, lead budget = the campaigns' contacts (`month_plan_targets` is no longer called).
- **Work orders**: still one LLM call per task (instructions / inputs / done / escalate); the campaign keys are copied
  by code (`TASK_KEYS`); `expected_output` from `OUTPUTS`.
- **Weekly link**: was one merged W{n} batch per channel until R3; see "Campaigns weekly (R3)".
- **Human steps are shown, not tasks**: the client's list approval is not a gate task (the approval decisions of each
  email / call / WhatsApp launch still ask a person).
- **Configured = counted (fix 2026-12-11, QuickICP)**: a ticked channel's capacity counts what is CONNECTED plus what is
  CONFIGURED but not provisioned yet, as NEW senders warming up from week 1 (`weekly/facts.py`): the SENDER-EMAIL +
  SENDER-SMTP-PASSWORD answers with no mailbox row yet = 1 new mailbox (codes read only, never the password); a
  `pending` / `connecting` WhatsApp phone; calls credentials saved with no account status yet. The FACTS block names
  which is which. Still 0 = never a failure: the plan is made with 0 sends (max_per_day 0 is allowed only when the
  daily cap is 0), realism wont_fit, options "connect N mailboxes (each adds about X <unit>)" / link a phone / set up
  the calling account. A plan that still fails prints its last problems to the worker log + brain_log ERROR.
  Build 2: a ticked channel at 0 gets WAITING tasks instead (see "Credentials Build 2"), so it no longer blocks.
- `python campaigns.py selftest` (no LLM): QuickICP replay (email only, own product, target 10, 1 mailbox -> wont_fit
  + options), every rule, shrink, tasks (counts + deps + compulsory check), human steps, no secret, the weekly merge.

## Compulsory steps follow the channels (R0, 2026-12-11)

- `master_agent.main` publishes the ticked channels with the plan for approval: `plan.channels` (email / whatsapp /
  call; no answer = all three). `platform_approval.compulsory_problems` and the platform's `compulsoryProblems`
  (`lib/brain/requests.ts`) require accounts + contacts + one outreach step per channel in it (Email Agent emails,
  Quickhowl calls, WhatsApp Agent messages) ONLY when `plan.channels_source` is "checklist" (an outreach channel was
  ticked). No answer (`"default"`: all three are still planned) or an older plan = the old rule, email + calls: a
  project without a connected WhatsApp phone plans 0 WhatsApp and must stay approvable. Email, calls AND WhatsApp
  steps need a QuickICP contacts step before them (`NEEDS_PEOPLE`). A platform test keeps `REQUIRED_STEPS` /
  `OUTREACH_STEPS` / `LEGACY_CHANNELS` / `NEEDS_PEOPLE` in step.

## Phase B round 3c (decisions, 2026-12-10)

- **Hot leads go to the CRM by a view, never a write**: CRM migration 030 `brain_hot_leads` reads campaign_monitor's
  `result.labels` (+ the reply text from `result.leads`); the CRM feed makes the deal / task / reminder. Label keys
  (`<channel>:<campaign>:<contact id>:<replied_at>`) are a contract with that view: keep them.
- **Manager's note**: the Monday `weekly_review` also saves `month` (target, so far, expected by now, on track = so far
  >= 80% of expected) and `manager` (winner + why + next change per channel, ladder notes); the platform shows the
  latest as a card at the top of the project's execution page.

## Campaigns weekly (R3, 2026-12-14)

- **Per campaign** (`weekly/planner.py`, when the run's plan has C{k} tasks): `W{n}-C{k}-ACC -> W{n}-C{k}-CON ->
  W{n}-C{k}-EMAIL|CALL|WA-A|B`. Sizes = the campaign's `weekly_sends` / `weekly_contacts` for this Monday (`this_week`:
  the plan's `week_starts`) + catch-up of its own shortfall (<= +30%). **One pool per channel**: the campaigns share the
  channel's weekly capacity pro rata (`scale`), never over-booking a mailbox / phone; email counts every mailbox (Build 2). People pro rata within the week's lead budget (Staging: its people /
  companies); sends never above the campaign's people. W1: A = the campaign's message A, B = its message B. The C{k}-CON
  task now carries `weekly_contacts` (`TASK_KEYS`); an older plan without it sizes people by the biggest send.
  Task-list plans keep the old `W{n}-ACC/CON/EMAIL-A` path unchanged.
- **Winner + ladder per campaign + channel**: `manager.channel_week(..., campaign=)`; the state rides on that campaign's
  W tasks (`manager.state`); `manager_change` ladder questions carry `campaign`, its answer goes to that campaign's B
  only; one open per campaign + channel. Early warning stays month-wide.
- **Monday review per campaign**: `numbers.campaigns` (campaign -> channel -> version); the ONE LLM call also writes a
  note per campaign (explanation + one change: keep | message | timing | volume = the manager does it itself |
  audience | offer = `needs_person`, a proposal only); unknown campaigns dropped; any invented number rejects the text.
  The manager's note keys channels `"C1 email"`.
- **Id audit**: `CODE`, `is_weekly` (work order `week_start`), `inherit_gates` (W2+ new campaign: outreach only inherits),
  the replacement resolver (a C{k} task -> that campaign's W tasks), review (version from work order `variant`, old ids
  by their last part), platform Results (`lib/brain/results.ts parseTaskId`: R3, old one-batch "All campaigns", C{k}).
  campaign_monitor, brain_memory (work order `variant`), CRM 027 views and the hot-lead label keys
  (`<channel>:<campaign ref>:…`, the tool's campaign, not the task id) do not parse task ids: unchanged.
- `python -m weekly selftest` (`campaign_weeks`): two campaigns, shared caps, per-campaign winner + ladder, review notes,
  old ids.

## Credentials store (Build 1, 2026-12-14)

- `run_for.read_setup` reads the platform's `revenueos_project_credentials` FIRST (`read_credentials`, select only,
  decrypted with `CREDENTIALS_KEY` by `credentials_crypto.py`; `python credentials_crypto.py selftest` has the vector
  shared with the platform). Any email row (a removed one too) = the store is the truth for the sender
  (`stored_sender`: oldest connected, else oldest saved; never failed / removed); the `call` row's
  `calls_user_password` / `calls_vobiz_auth_token` win over the plain columns. No key, no table, or a row the key
  cannot open = the old fields exactly as before. Email style: `revenueos_projects.email_style`, else SENDER-STYLE.

## Credentials Build 2 (rounds D + E, 2026-12-14)

- **Facts from the store** (`weekly/facts.py`): connected mailboxes from `brain_email_mailboxes`; the project's
  Credentials-tab rows (`store_rows`: address, public ids, status; never the secret) decide once it has ANY email row:
  a stored mailbox the tool does not list yet = NEW (warms up); removed / failed = never. No store row = the old
  SENDER-* fallback. Calls: a store `call` row (existence only) = configured; caller line = `calls_did`.
- **Shared mailbox**: `shared_by` = projects with a live row of that address; `caps.email_per_day` counts 1/n of it, so
  one real mailbox is never double-booked across projects. A row with no tool id (moved, never connected from that
  project, e.g. Durel Company reusing QuickICP's account) is NEW only while the tool lists no mailbox; a listed mailbox
  no row names takes that row's share (`shortcut:` the 028 view has no address).
- **`caps.one_mailbox` removed**: capacity counts every mailbox that may send, each with its own warm-up.
- **`derive_needs(plan, facts)`** (`campaigns.py`, code only): `mailboxes_needed / _connected`, `phone_linked`,
  `call_account` + `lines` (only the differences, "2 more mailboxes"). Published with `channel_capacity` (sends this
  month per ticked channel).
- **Waiting, never blocked**: a ticked channel with 0 capacity gets its C{k} task anyway with `waiting` ("waiting for
  a mailbox / WhatsApp phone / call account"; `weekly.facts.WAITING`), `weekly_sends` = the campaign's
  `weekly_contacts`; the planner sizes it by the capacity of each Monday, so it starts the Monday after connecting
  (`why_zero` says "waiting for …" until then; W tasks never carry `waiting`). WEEKLY_MODE off would run that C task
  as it is: shortcut, the emergency switch only.
- **Approval** (`platform_approval.no_sender_problem`, part of `compulsory_problems`): blocked only when every ticked
  channel's `channel_capacity` is 0: "Nothing can send yet: connect a mailbox (Credentials > Email) or …" (`CONNECT`).
  The reader re-reads the request's plan on each answer, so a recalculated plan unblocks it.
- **realism_stale** (set by the platform after a credential add / remove): `jobs_tick one` runs
  `campaigns.refresh_stale` (realism + needs + channel_capacity from fresh facts, no LLM; unreadable facts keep the mark);
  `jobs_tick` also ticks customers with a stale plan and no run yet.
- **Launch with all mailboxes**: `run_for.stored_mailbox_ids` (connected store rows' `public.mailboxId`, oldest first) ->
  `EMAIL_MAILBOX_IDS` -> the launch body's `mailbox_ids` (`email_tool.mailbox_ids_setting`); none = the tool uses every
  connected mailbox of the workspace.

## Sending limits (2026-12-14)

- **One config place**: `brain/sending_limits.json` (loaded by `sending_limits.py`; also the platform's
  `lib/sending-limits.ts`): owner defaults, tool fallbacks, email / WhatsApp / call pacing, warm-up steps, versions,
  catch-up, rate defaults / prior / FITS / STRETCH / MIN_WEEK. `weekly/caps.py` and `weekly/rates.py` keep their constant
  names, read from it. `python sending_limits.py selftest`.
- **Owner's limits** (`revenueos_projects.sending_limits`, migration `0024_sending_limits.sql`, run by hand): email per
  mailbox per day, WhatsApp per phone per day, skip warm-up. Caps = the lower of the owner's setting and the tool's
  ceiling: mailbox `cap` = `brain_email_mailboxes.daily_cap` (the tool's tenant_rate_policies), phone `cap_25h` =
  `whatsapp_devices.daily_limit`; unread = `tool_fallback` (`facts.ceilings` says which). Launches: email `daily_limit` =
  owner per mailbox x mailboxes handed over; WhatsApp per campaign = min(30, owner per phone) (`SENDING_LIMITS` env from
  run_for), plus `schedule.phone_daily_limit` = owner per phone for the whole number (the WhatsApp tool keeps every
  campaign on that number under it, branch wa-spread-day; an older tool ignores the field).
- **Warm-up by real history** (`brain_sender_history`, 0024): an address / phone that sent (any project) before its
  current record existed = `sent_before` -> no warm-up. Unreadable = warms up.
- **Shared sender**: a mailbox address / phone used by other projects is split only with those having an ACTIVE run
  (planning / waiting_human / running) and not archived (`facts.active_projects` / `shared_phones`; unreadable = all).
- **brain_email_mailboxes** (0024) also lists the workspace of a project's connected Credentials-tab mailbox (no launch
  needed). A limit change sets `realism_stale`; `recalc` also writes `lead_budget_suggestion` (advice only).

## Buyer personas + own-product CTA (2026-12-15)

- Live (QuickICP, quickicp-7d996e-2026-12): campaign titles were Purchase Head / Sourcing Manager / Plant Head (who
  QuickICP's customers sell to), not its buyer personas; emails asked "Would a sign-up link ... be useful?" with no link.
- **Personas** = ONLY the checklist's "raises the need" + "final decision" buyer answers (by meaning,
  `intake_adapter.PERSONA_QUESTION`; a "block or veto" question = blockers, never personas), split on `,` `;` newline;
  none = the strategy's `personas[].persona`. Written to `intake_source.json` `personas` -> `master_agent.intake_project`
  -> `facts.personas` (FACTS line + a hard rule: the ONLY contact roles).
- **Hard check** (`campaigns.check_campaigns`, `persona_ok`, 2nd round): code blocks ONLY the excluded families, a
  purchas* / procure* / sourcing / plant title unless a persona names that word. Everything else (VP Sales, Head of BD,
  Founder ...) is the AI's / the title judge's (role family, personas in context). No personas = no check. The C{k}-CON
  task carries `personas` (`TASK_KEYS`, kept by W tasks).
- **Contacts**: titles to search are filtered by `persona_ok` (none left = the personas); the title judge's context gets
  `campaign_titles` + `only_these_buyer_personas`; after the judge, code fails any passed person outside the personas
  (`keep_personas`: the title map is shared across projects, so a cached 'Purchase Head' pass is not trusted).
- **Own product email** (work order `signup_url`): the CTA must contain the link literally (else code sets
  `You can sign up here: <link>`); signed with the sender's name (`SMTP_DISPLAY_NAME`, else `Team <display>`).
  Samples without the link (`sample_problems(..., link)`) go back to the tool by code (one feedback per batch, key
  `<ref>:feedback:link:<batch>`, counts as a round) before anyone sees them; no rounds left = shown with failed checks.
- **Engine v2 samples** (the samples reply says `engine: "v2"`; no field = v1, checks unchanged): `v2_sample_problems`
  checks only subject/body not empty, `product.signup_url` present exactly as `link_policy` says, the body ends with
  `product.sign_off` (else "Regards,\n<name>"), no never_say, and the FINAL email's state OK + no `failure_codes`.
  No CTA / must_mention. An AI draft the tool replaced by an approved email is valid: its codes come as
  `rejected_draft_codes` (info) and the card's "for" line says "(approved email: <why>...)" (E2e, 2026-12-18).
  e2-6: email 1 is an approved template from `product.first_emails` (AI fills only blanks); the card says
  "(template 1B)", or "(approved email: ...; rejected blanks: codes)". `PRODUCT_KEYS` passes `first_emails`,
  `buyer_roles`, `not_business_buyers` (platform 0027: `email_product` max 24000 bytes).

## Accounts reuse per campaign (2026-12-15)

- Live (quickicp-7d996e-2026-12-r2): W1-C2-ACC (industrial distributors) reused the same 56 Automotive companies as
  W1-C1-ACC ("reused 56, bought 0"): reuse read EVERY company of the customer and the industry judge is run-wide.
- **Campaign accounts tasks** (work order `campaign`, `runner_quickicp_accounts.reuse_check`) reuse a company only when
  its INDUSTRY is one of the task's payload industries (Prospeo names, `validator.industry_key`) AND no accounts task of
  ANOTHER campaign in the run recorded it (`other_campaign_ids`; the same campaign in a later week may reuse it). The
  rest of the target is bought as before (budget gates unchanged). Counts on the result + --dry:
  `skipped_other_segment` / `skipped_other_campaign`. Task-list plans: no filter.
- `orchestrator.py rerun <month> W1-C2-ACC` accepts W ids (`W{n}-C{k}-...`) besides `T{n}`.

## WhatsApp own product + one phone per person (2026-12-15)

- Live (quickicp-7d996e-2026-12-r2): W1-C1-WA-A was the client "company profile" template ("Greetings from MOTM
  Technologies", the owner's email in the footer, no sign-up link); W1-C1-WA-B failed "recipients[4].phone is too
  long (max 40)": the phone finder returned comma lists (US numbers, landlines) and they were saved as is.
- **Own product WhatsApp** (work order `signup_url`, `whatsapp_tool.write_messages`): AS the product (understanding's
  `customer_name`, never the checklist legal name), no links / contact details / sign-off from the LLM (rejected, see
  below), NO contact block; code ends it with `email_tool.SIGNUP_CTA`. Since 2026-12-15 (branch
  wa-own-product-format) the LLM returns only content FIELDS (`OwnProductWhatsAppMessage`: hook emoji + question, what
  emoji + what_we_do, why emoji + 3 benefits, built-for emoji + 3-4 industries) and code builds the fixed layout
  (`_own_product_text`): hook / "Hi <first>, greetings from <product>" / "What we do" / "Why teams use <product>" + 3 ✔️ /
  "Built for" a | b | c / CTA. ALL content from the understanding + the person (first name, role, company, city, company
  industry: `to_recipient` adds `industry`, prompt only, `build_request` drops it); nothing product-specific in code.
  `_own_product_fields` checks each field (hook ends with "?", no "Hi" / first name; one emoji each; 3 benefits; 3-4
  industries; no link / email / phone; word caps `WORD_CAPS`, ~90-120 words). Invalid = one retry with the reasons,
  still invalid = ToolError "Nothing was sent". Improve notes change wording only.
  Client projects: the structured template + contact block as before.
- **Phones** (`supabase_store`): `save_people` stores ONE number (`save_phone`: the first Indian mobile, else the first
  Indian landline, since AI calls dial landlines, else NULL); parts split on `, ; / |`, a `+1` / `1 ` part is never Indian.
  WhatsApp (`runner_whatsapp._pick`) sends only to `indian_mobile()` (+91XXXXXXXXXX, normalised before the
  do-not-contact filter); others go to `skipped`. Rows saved before this keep their old value (fill-empty never
  overwrites): clean them by SQL.

## Company match (E1a, 2026-12-16)

- Live (QuickICP week 1): 14 of 89 emails named the wrong company. Our company record held another firm's website,
  people were found by that domain, and `save_people` dropped the person's own company.
- **`company_match.py`** (pure): `decide(our name, own name, own domain, generic)` -> MATCH | SAME_GROUP (a shared
  distinctive word also in the person's domain; the domain root inside our name, 3 letters when it is the own
  name's word: MyTVS / tvs.in; the domain spelling our name from its word starts: JP Minda Group / jpmgroup.co.in;
  unsure = any shared distinctive word: only MISMATCH can drop a lead) | MISMATCH | UNVERIFIED. Generic words come
  from our company table (`generic_words`, `supabase_store.company_names`), never a list: in >= max(4, 0.4%) of the
  names AND the first word of <= 50% of them (brands start names: Tata 9/9; generic words come later: finance 55).
- **Runs in the people judge, before any paid email / phone lookup** (`validator.judge_people(company_names=...)`,
  set by the contacts runner): MISMATCH is KEPT only when its OWN industry is a positive fit in this customer's
  industry map (score >= PASS_SCORE). An industry the map has not rated is rated once first by the company judge's
  industry step (`rate_industries` -> `fill_map`, context `company_context`, cached in the map); still unrated, empty
  or "Executive Offices" (never rated) = dropped, reason on the person + brain_log (E1b, 2026-12-17: live quickicp
  kept all 22 MISMATCH because their industries were simply absent from the industrial map). SAME_GROUP / MATCH are
  never dropped for industry. A drop is a judge fail, so the people loop's extra rounds refill within the target
  (= lead budget). A full name equal to a company name = not a person.
  Saved: `own_company_name`, `own_company_domain`, `company_match` (sql/006). A website that gave only people of one
  other firm -> `website_other_firm` on our company row; never searched again.
- **Every channel uses `company_match.effective_company`**: the person's own name unless MATCH; MISMATCH never takes
  our record's industry or website (their `own_company_domain`, or none). Email re-decides a missing decision in
  `fetch_people` (second guard).
- **Email recipients use the CURRENT `company_match`** (`email_tool.current_match_rows`, in `recipients_for`, so every
  launch and rerun of an old contacts list): MISMATCH is left out unless `mismatch_drop_reason` keeps them (own
  industry fits, map only, no LLM) and their own name is known (E2e, 2026-12-18: a rerun reuses a done T4's
  `people_ids` and nothing at launch re-checked them; 4 of 20 were MISMATCH). WhatsApp / calls do not drop yet.
- Backfill: `python tools/backfill_own_company.py` (dry run, works before sql/006; prints the generic words, counts
  per customer and every distinct SAME_GROUP / MISMATCH pair with keep / drop by the SAME rule; an unrated industry
  shows "RATE FIRST" + the AI calls / tokens / estimated cost; `--rate` makes that rating (LLM, "run it") into the
  same map file, after which keep / DROP equals the real run; `--apply` writes, needs 006 and "run it"), from
  `brain_tool_calls.response.items` of the `people` steps. `python company_match.py selftest`.

## Fresh search each week (2026-12-22)

- Live (QuickICP Main, quickicp-main-1b482e-2026-12, week 2): every W2 accounts task ran week 1's exact search
  (143 back, 142 already seen), reused week 1's companies, so the W2 people were mostly week 1's people (cooldown) ->
  12 open task_failed questions "no phone number among T4's N people". The "wider" search's note named new cities
  that never reached the payload; later adjust rounds failed "no valid industries or locations".
- **No repeat of a used-up search** (`runner_quickicp_accounts.earlier_searches` / `used_up`): a campaign's accounts
  task reads the done `search` steps of the SAME campaign's earlier-week accounts tasks in this run. Its initial search
  is skipped (log entry `strategy: "skipped"`, `repeat_of`, received 0, no `payload` key, so crash-replay counting is
  unchanged) when an earlier week searched the same industries + locations + company size (`same_filters`; count and
  page ignored) and got FEWER companies than it asked (every company there is). The extra rounds then go straight to
  a wider search. A full earlier page = searched again as before.
- **The wider search knows every earlier search**: `LedgeredTools.adjust` gives the brain earlier weeks' searches
  (`week_task`) + this task's, and refuses (ToolError, the round counts as failed) one with the same filters as any of
  them ("repeats one already done (by Wn-...)"). Test fakes must vary their adjust filters.
- **Widening really widens** (`company_loop.resolve_payload`): every new city keyword keeps its first Prospeo name
  (`exact_names(every_keyword=True)`); an empty half (no valid industries OR no locations) falls back to the previous
  search's (`previous_payload`) before failing; the round's note always ends "Searching: cities | industries."
  (`described`), so it can never claim cities that are not searched.
- **Plain question when a campaign has run out** (`goal_text`): a later week with earlier searches and 0 new companies
  asks "no new companies found for <campaign>. This campaign's search has run out: ..." with `used_up: true` on the
  goal_check question (same answers continue / more / stop). Otherwise the old words exactly.
- **Nobody to contact is not a failure** (`runner_kit.NothingToSend`, `nothing_to_send`): calls / WhatsApp with nobody
  left (all reached in the CRM, no phone, no Indian mobile) finish done with 0 and the reason as the note
  ("Nobody new to contact on this channel this week; nothing was sent."); no task_failed question. Email unchanged.
- `orch_tests/part_fresh.py` (`selftest_fresh_search`): the pure rules, a two-week campaign (skip, guarded repeat, the
  plain question, a new search after "more"), calls + WhatsApp with nobody to reach.

## A new target group when a campaign's group runs out (owner's decision 2026-12-28)

- Live (QuickICP Main batch 3): Auto Components found 19 new companies of 401 needed, Pharma 11 of 32; every batch
  ended "continued by a human". The owner chose: switch BY ITSELF, close to the old group, then tell.
- **When** (`runner_quickicp_accounts.should_switch`, `SWITCH_BELOW` 0.25): a campaign accounts task whose rounds found
  fewer new companies than 25% of its shortfall, after the normal rounds, once per task (`progress.switched` =
  round, companies before, the old search; in the state snapshot). Task-list plans never switch.
- **How**: the next `MAX_EXTRA_ROUNDS` rounds are `adjust` rounds with `switch=True` (`company_loop.SWITCH_RULES`):
  inside the customer's priority segments and target country, new cities first and/or neighbouring industries, the
  same company size, never a group already searched (the repeat guard still refuses one). The judge still checks
  every company against the ICP. The adjust step's output says `switch: true`.
- **Then**: the new group found something -> done with what it has, no question (note "continued by itself: new
  group; the old group ran out, now searching <cities> | <industries>"). Nothing new -> the goal question as before,
  starting "A new group was tried too (...) and found nothing new."
- **Result**: `switched` = {from, to (industries, locations, company_size), new}; `group` = {payload at its next page
  (`coveredpages` = pages done), full} whenever the task switched or carried a group; `carried_from`.
- **Next weeks start from the new group** (`carried_group`): the latest earlier accounts task of the same campaign with
  `result.group` gives the payload step (no keywords built) and its next page (the initial round keeps `coveredpages`).
  A used-up carried search is skipped as before. Reuse filters by the carried group's industries.
- Display: the platform's Find companies cell adds "old group used up, now: Chennai, Coimbatore · Auto Parts"
  (`view.ts newGroupOf`, `work.ts lineOf`). Tests: `orch_tests/part_fresh.py` F1 (pure), F2 (switch by itself), F2b
  (carried + the question after a failed switch).

## Same-week call retries (2026-12-26, behind CALL_RETRIES, default off)

- **The calling tool never re-dials** (a no-answer is final there), so the brain does (`call_retry.py`, from
  `jobs_tick.py` every tick, under the run lock): a done, tracked (real) calls task whose campaign the tool finished ->
  R1 the next working day (Mon-Sat), 16:00-19:00, then R2 the next working day after R1, 09:00-12:00 (R3.. alternate),
  only the people not reached. At most 3 counted calls per person (`MAX_TRIES`), then the normal 90-day pause.
- **What counts** (`campaign_monitor.expect.call_state`): no answer / busy / voicemail = a try; `failed` (our side, before
  anyone answered) = retried, not counted, at most `MAX_FAILS` (2); reached (answered, callback, interested ...) or
  blocked (do-not-call, wrong number, cancelled) = never again. The monitor saves `tool_finished`, `reach` ({last 10
  digits: state}) and `last_call_day` on its step once the tool says finished (its own `finished` = 7 days of tracking,
  too late for this). A retry day more than `LATE_DAYS` (3) back is not made (older batches when switched on).
- **The retry task** `<first call id>-R{n}`: a copy of the first call's work order minus split / manager / waiting, the
  SAME batch (depends_on, so the cooldown does not block it), `content_from` = the task it retries (the same saved
  script -> the same version -> `reuse_approval` answers call_start itself), `retry` = {root, of, round, window, day,
  people_ids, tries, fails}; target text has no number (never a shortfall for catch-up). `runner_kit.contacts_people_ids`
  uses `retry.people_ids`; the CRM-handled / do-not-contact / list clean filters still run. `runner_calls.as_retry` sends
  the window as the tool's `schedule` and names the campaign "... - retry 1 (evening)". The task it retries gets
  `result.retry` = {next, again, gave_up, reached, too_late} once (decided: never planned again).
- Manager / winner pick read last week's A / B by exact id: retries never change the winner. The Monday review counts a
  retry's answers and interest, not its people again (`sent` 0). The platform does the same (results.ts `retryRound`).
- `python call_retry.py selftest` (pure) and `orch_tests/part_retry.py` (SQLite, fake calling tool). Go-live:
  `CALL_RETRIES=on` in the brain .env, on the developer's explicit go only.
