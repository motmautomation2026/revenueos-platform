# RevenueOS platform: rules for Claude

The Brain (`brain/`) has its own rules in `brain/CLAUDE.md`; it lives only here since 2026-12-09 (no separate
repo, no patch sync): edit it directly.

## Outreach channels choice (decisions, 2026-12-11)

- **One fixed checklist item `CHANNELS`** (`lib/checklist-channels.ts`, category "Outreach channels"), checkboxes
  Email / WhatsApp / AI calls / "Landing page + pSEO (in development)". At least one of the three OUTREACH channels
  (UI and submit; landing page alone is not enough). Always added first by `withFixedQuestions`; the checklist agent
  never asks its own channel question. Stored as the ticked labels joined by ", ".
- **No outreach channel ticked (empty, unknown, old checklists) = Email + WhatsApp + AI calls, never the landing
  page** (`parseChannels`): existing projects behave as before. The Brain reads it in round 2 by `CHANNELS_CODE`,
  labels mapped by `CHANNEL_CODES` (email / whatsapp / call / landing_pseo). No Brain logic yet.
- **"AI calls" = Quickhowl only.** Human tele-calling of hot leads always stays. Non-tool channels (field visits,
  LinkedIn, the customer's own tele-calling) may still be in the GTM plan, labelled "(done by your team)".
- **Landing page + pSEO ticked**: the GTM plan adds that channel (month 1 build + publish a landing page with our tool,
  then pSEO pages on it; roadmap, next steps, prerequisites: page approval, domain). Unticked: never mentioned. The
  landing page tool's code (`execution/landing-page/`, `lib/brain/landingpage*.ts`) is Rameshwar's: never touched.
- **Changeable after submit** on the Execution page's Channels card (`lib/brain/channels-store.ts`; adds the item to
  old checklists). Changes apply from the next weekly batch; running campaigns continue; a newly ticked channel may
  start next month; unticking may lower what the month target can reach.
- **Never auto-regenerates the GTM plan.** When the latest ready plan's `execution.channels` names an unticked
  channel or misses a ticked one (`planMismatch`; only once a channel is really ticked), the Channels card and the
  plan page say "Plan doesn't match your channels — regenerate?"; the button uses the plan page's existing re-run.
- **Unticked = no setup needed**: `loadSetupGaps` skips the sender check when Email is unticked and the
  calling-account check when AI calls is unticked; the checklist hides the SENDER-* questions while Email is unticked
  (answers kept).
- The plan agents get a code-pinned first line in the filled checklist: `SELECTED OUTREACH CHANNELS: Email.` — ONLY the
  ticked channels, never a list of unticked ones (the model read that list as channels to use; QuickICP, 2026-12-11).
  The CHANNELS item's own line (its question names every tool) and all SENDER-* items are left out of agent inputs
  (`buildFilledChecklistBlock`). Diagnosis, Strategy and Execution prompts all say the line is FINAL for tool channels
  and overrides signed scope, CAM notes, known facts, documents and earlier agent outputs.
- **Hard check after the Execution agent** (`lib/agents/pipeline.ts`, `channelsRepairMessage` → `planMismatch`):
  an unticked tool named in channels/roadmap/next_steps/prerequisites, or a ticked one missing from channels, gets ONE
  repair round; still wrong = the run fails with a clear error. A mismatched plan is never saved as ready.
- Round 2 (Brain, done): the Brain reads `CHANNELS` (see `brain/CLAUDE.md`, "Channel choice"); a test keeps
  `CHANNEL_CODES` here and in `brain/intake_adapter.py` in step.

## Month plan approval: who sees what (R0, 2026-12-11)

- Compulsory steps follow the ticked channels (`plan.channels` when `channels_source` = "checklist", see
  `brain/CLAUDE.md`): an Email-only plan needs no Quickhowl step; no answer = email + calls (never WhatsApp).
- `plan_errors`, compulsory problems and the Brain's refusal message reach only the project's owner (the admin:
  `loadRequest(id, owner)` → `buildRequestView(..., admin)`), in a "Details (admin only)" section. Everyone else gets
  `needsRetry` only: "The plan needs another try — Retry". Retry sends a change request whose note the server builds
  from the plan's own problems (`retryNote`); it is never shown.

## Campaign month plans (R2, 2026-12-11)

- **One path**: every new month plan is a campaign plan (`plan.format = "campaigns"`, `brain/campaigns.py`); no switch.
  Old task-list plans still display (`readMonthPlan` → `campaignPlan: null`), but runs from them are closed before deploy.
- **Project type** (migration `0021_project_type.sql`, run by hand): `revenueos_projects.project_type` `client` (default)
  | `own_product` + `signup_url` (required for an own product, http/https; cleared for a client). Set on the new-project
  form and Edit page (`ProjectTypeFields`). The Brain's worker reads it (`run_for.read_project_type`, env
  `PROJECT_TYPE` / `SIGNUP_URL`) and `intake_adapter` writes both into `intake_source.json`.
- **Approval screen**: `readCampaignPlan` → `CampaignPlan` cards (who, leads, channel per week, messages A/B → CTA, goal,
  change rule), the realism verdict + options, and the human steps. The plan still carries the code-built `tasks`, so
  `compulsoryProblems` works unchanged. The target field is labelled with the plan's goal unit (sign-ups for an own
  product); the lead budget = the campaigns' people.

## Checklist secrets

- `SENDER-SMTP-PASSWORD` is stored as plain text in `revenueos_checklist_items.answer` (the Brain and the SMTP test
  need it). It is hidden by code OR question wording (`isSecretItem`/`answerForSharing`, `lib/checklist-secrets.ts`)
  in the Excel export and the checklist form, and its stored value is scrubbed to "(hidden)" from every plan-agent
  input and fact-sheet input (uploaded file text included; `scrubSecrets`).

## Results screen (R3, 2026-12-14)

- **Execution page Results card** (`components/brain/results-card.tsx`, `lib/brain/results.ts` pure + tested,
  `lib/brain/results-store.ts`): per campaign, version A / B and channel, this week (from Monday, India time) and month
  to date, from CRM 027 `brain_results_lead` (`first_at`): sent, delivered, bounced %, open rate (email) / read rate
  (WhatsApp), replies, reply rate, interested, opt-outs. Bounced % of sent; open / read / reply rate of delivered;
  nothing to divide by = "—". Campaign from the task id (`parseTaskId`; old `W{n}-EMAIL-A` = "All campaigns").
- **Month totals vs target**: interested this month vs `plan.targets.target_interested` (unit `plan.goal.unit`).
- **Sign-ups typed in** (own products only, owner only): `saveWeeklySignups` stores this week's number per Monday in
  `revenueos_weekly_signups` (migration `0022_weekly_signups.sql`, run by hand; until then the field is hidden);
  shown as the month's sum vs the target.
- **Hot-lead CRM task** (CRM repo, `brain-feed.service.ts qualify`): own product = "Help with first search / send
  sign-up link", client = "Schedule discovery meeting" (project type read via `to_jsonb`, so a DB without 0021 = client).
