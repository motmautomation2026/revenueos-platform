# RevenueOS platform: rules for Claude

The Brain (`brain/`) has its own rules in `brain/CLAUDE.md`; it lives only here since 2026-12-09 (no separate
repo, no patch sync): edit it directly.

## Outreach channels choice (decisions, 2026-12-11)

- **One fixed checklist item `CHANNELS`** (`lib/checklist-channels.ts`, category "Outreach channels"), checkboxes
  Email / WhatsApp / AI calls / "Landing page + pSEO (in development)". At least ONE channel must be ticked (UI and
  submit, `channelsAnswerProblem`). **Landing-page-only is allowed (2026-12-16, was blocked):** such an inbound-only
  project builds its landing + SEO pages from the Execution page's "Landing page + SEO" Auto-build card, and is kept
  out of the Brain's campaign run (`createRequest` refuses it with a pointer to that card — `isLandingOnlyChannels`;
  the Brain's campaign planner has no inbound-only path yet). Always added first by `withFixedQuestions`; the checklist
  agent never asks its own channel question. Stored as the ticked labels joined by ", ".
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
  calling-account check when AI calls is unticked. (SENDER-* questions are never shown since the Credentials tab.)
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

## Credentials tab (Build 1 = R1 + R4 rounds A-C, 2026-12-14)

- **Project sidebar "Credentials"** (`app/(app)/projects/[id]/credentials`), **owner only** (no admin role). One card per
  TICKED channel: Email (mailboxes + email style), WhatsApp (the existing QR `WhatsAppLinkCard`), AI calls (the existing
  `CallerCard` + status + test call). The Email page's Sender card becomes a link to it (the old card, and its
  reuse-another-account chooser, only while credentials are not configured).
- **Store**: `revenueos_project_credentials` (migration `0023_project_credentials.sql`, run by hand; also
  `revenueos_projects.email_style`). One row per mailbox (address lower case), one `call` row per project. Secrets
  AES-256-GCM `v1.<iv>.<tag>.<ct>` (`lib/credentials-crypto.ts` = `brain/credentials_crypto.py`, shared test vector),
  key `CREDENTIALS_KEY` in the app AND worker (Compose passes the root `.env` value to both). Service role only (RLS,
  no policies, no grants); a secret never goes to the browser or any AI input. Removed = `removed_at` + secret emptied
  (the row stays so the old checklist answers never come back).
- **Test & connect** (`credentials-store.testAndConnectMailbox`): the email tool's `POST /integrations/revenueos/users`
  with an `smtp` block, under the Brain's NEW-account identity (reference = brain key, user = customer email,
  workspace = customer name, first password = workspace_password), so a project with no account gets it created first.
  Saved only on `connected` / `updated`. Not offered when the project reuses another project's account. Remove =
  `DELETE /workspaces/{ws}/integrations/revenueos/mailboxes/{id}` (email tool, branch credentials-1), then `removed_at`.
  The platform needs `EMAIL_TOOL_URL` / `EMAIL_TOOL_KEY` for it.
- **Store first, old fields as fallback (one release)**: run_for (`read_credentials` -> sender, calls password, caller
  token), `setup.ts` gaps, the sender test, the Calls / Tool accounts editors (`writeCallSecrets`: secrets go to the
  store; the plain columns only when not configured; a clear is written to both). No key / no table / a different
  key = the old fields, never a crash. `workspace_password` is NOT moved (every tool reads it).
- **Moving old secrets**: `npx tsx scripts/migrate-credentials.mts --dry-run`, then without the flag (SENDER-* answers
  -> a `saved` mailbox, calls password + Vobiz token -> the `call` row, SENDER-STYLE -> email_style; read-back check).
  Overwriting the old plain text is a separate, later step (go-ahead needed).
- **Checklist**: no SENDER-* items for new checklists; the prompt forbids credential / sender / SMTP / IMAP / password /
  personalisation questions and `withFixedQuestions` drops any the AI still writes (`isCredentialQuestion`); the form
  never shows SENDER-* or such items of older checklists (answers kept as the fallback).

## Credentials Build 2 (rounds D + E, 2026-12-14)

- **Never-block**: a ticked channel with no sender only WAITS (its plan tasks say "waiting for a mailbox / WhatsApp
  phone / call account" and start the Monday after it is connected). Starting execution (`createRequest`,
  `loadSetupGaps().nothingCanSend`) and approving (`answerRequest`, `noSenderProblem(plan.channel_capacity)`; the Brain
  checks again in `platform_approval`) are refused only when NO ticked channel can send, with the exact message
  "Nothing can send yet: connect a mailbox (Credentials > Email) or …" (`CONNECT`, same words as the Brain; a test keeps
  them in step). That message is shown to everyone and is never a "needs another try" (a retry cannot fix it).
- **"Your plan needs…"** on the Credentials tab: the latest campaign plan's `needs.lines` (Brain `derive_needs`, code
  only; advice, never a block), "Updating…" while `realism_stale`.
- **realism_stale**: every mailbox connect / remove and call-secret save (`credentials-store`, `markRealismStale`) sets
  `plan.realism_stale` on the project's latest campaign request plan; the Brain's `jobs_tick` recalculates realism, needs
  and `channel_capacity` (no LLM) and clears it. No SQL: it lives in the plan JSON (read-then-write, `shortcut:`).
- **Every connected mailbox sends** (email tool branch credentials-2: launch `mailbox_ids`, default all CONNECTED; the
  Brain passes the project's connected store mailboxes). `caps.one_mailbox` is gone.
- **Shared mailbox** (one address on 2+ projects, e.g. quickicp@gmail.com on QuickICP + Durel Company): counted once in
  total, each project 1/n of its cap (`weekly/facts.py` `shared_by`). Removing it on one project still disconnects the
  email-tool mailbox of that project's row.
- The approval screen shows a campaign's waiting channels; the Execution page's setup link goes to Credentials only when
  nothing can send.

## Sharing a calling account (2026-12-22)

- **"Share another project's number"** (`CallerCard`, pure rules in `lib/brain/caller.ts`, tested in `tests/caller.test.ts`)
  lists the owner's other ACTIVE (not archived) projects that name an account (`calls_client_reference`) OR have their
  own complete line (`calls_did` + Vobiz ID + token, and a customer email + brain key). One option per account
  (reference); "+91… · Project" when the number is known, else "reference · email". Never the project's own account.
- **Sharing an own line** writes the account the Brain opens for it (`brain/run_for.py`): reference = its
  `brain_customer_key`, email = its `customer_email` (lower case), password = its `workspace_password` or else that
  email, name + company = its customer name (`sharedAccountColumns`). Secrets stay on the server.
- **Same number, own accounts (owner's decision 2026-12-22, was refused earlier that day)**: saving "Its own phone
  number" with a number another active project of the owner already has first WARNS, naming it (`projectWithNumber`,
  `sameNumber`); "Use it anyway" saves (`sameNumberOk`), each project keeping its own calling account (the voice platform
  makes one trunk per account for the same Vobiz number; both show that caller number). "Share <project>'s account
  instead" is offered when it can be shared. Sharing puts the project's calls in the other client's account: QuickICP
  Main on Anvixa's was refused by the tool (the account's original email differs from Anvixa's current customer email).
  Re-saving the number a project already has never warns.

## Checklist secrets

- `SENDER-SMTP-PASSWORD` is stored as plain text in `revenueos_checklist_items.answer` (the Brain and the SMTP test
  need it). It is hidden by code OR question wording (`isSecretItem`/`answerForSharing`, `lib/checklist-secrets.ts`)
  in the Excel export and the checklist form, and its stored value is scrubbed to "(hidden)" from every plan-agent
  input and fact-sheet input (uploaded file text included; `scrubSecrets`).

## Results screen (R3, 2026-12-14)

- **Execution page Results card** (behind "Compare campaigns and message versions") (`components/brain/results-card.tsx`, `lib/brain/results.ts` pure + tested,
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

## Sending limits (2026-12-14)

- **Credentials tab "Sending limits" card** (owner only, `components/brain/sending-limits-card.tsx`, action `saveLimits`):
  email per mailbox per day, WhatsApp per phone per day, "Skip warm-up". Stored in `revenueos_projects.sending_limits`
  (migration `0024_sending_limits.sql`, run by hand; until then the card is hidden). Defaults + fallbacks from
  `brain/sending_limits.json` (`lib/sending-limits.ts`, no numbers in code). Each field shows the tool's ceiling (email
  tool policy via `brain_email_mailboxes.daily_cap`, WhatsApp `whatsapp_devices.daily_limit`) or says it could not be
  read and the default is used. Save -> `markRealismStale` (Brain recalculates realism + lead budget suggestion).
- **Test & connect saves the email-tool link** (`emailAccountLink`): `email_client_reference` = brain key and
  `email_user_email` = login, only when empty (a reused account is never changed). Older projects:
  `npx tsx scripts/backfill-email-link.mts --dry-run`, then without the flag.

## Batch labels (display only, 2026-12-15)

- A weekly batch and its tasks always show as **"Batch {n} — week of {Monday}"** (`lib/brain/view.ts batchLabel`):
  n from the `W{n}-…` task id, the Monday from its `work_order.week_start` (the planner's date, India time). Never
  `brain_plan_tasks.week` (that is the week of the month plan: W1 can be week 2). In a run with W tasks every other
  task shows "Month plan" (+ its stop note, e.g. "replaced by weekly batches"). Runs without W ids keep "Week {n}".
  Used by the task board (+ "By week" lanes), People, Manager's note, Monday reviews and Results ("This week · Batch …").
  The approval screen's campaign schedule says "Week of 14 Dec" (no batch number: it is only known once planned).
  Task ids and `week` are never renamed.

## Dashboard layout (Execution page, 2026-12-21)

- **For non-technical owners.** Order: questions that need an answer (paid step + `DecisionList`, one open at a time) ->
  This month (goal, companies -> people -> contacted -> replied) -> one line per channel (+ landing page / SEO) ->
  Weekly work -> Last weekly check -> Settings -> the full plan. No task codes on the page itself: they are under
  "Technical details", with the Brain's own text.
- **Pure logic, tested** (`tests/brain-dashboard.test.ts`): `lib/brain/decision-words.ts` (question -> plain words; an
  unknown text is shown as written), `work.ts` (batch -> campaign rows x steps, Kanban cards), `overview.ts`.
- **Targets are the sum over all `C{k}-…` tasks** (`buildFunnel`), never the first campaign's. Month-plan tasks
  "replaced by weekly batches" are not in `view.counts`.
- A launched campaign is `done` to the Brain but shows "Sending" / "Calling" until everything queued is sent.
- A campaign that closed with nobody to contact (`result.nothing_to_send`, or a "skip" answer: `result.skipped`) shows
  **"Nothing to send"** + the reason + "0 sent" (`nothingSentOf` in `view.ts`, state `empty`), never "Done" with the
  plan's number. Same on every channel page, the Dashboard grid and the board (Stopped lane).
- **A campaign that ran out of new companies moves to a new target group by itself** (Brain, `brain/CLAUDE.md` "A new
  target group ..."): its Find companies cell says "old group used up, now: <cities> · <industries>"; later batches
  going on with that group say "now: …" (`newGroupOf`). The campaign keeps its name.
- Layout uses container queries (`@container`), because the side menu changes the width. The board never scrolls sideways.

## Tools pages layout (2026-12-21)

- **Same order on every page under Tools**: what needs you (questions are answered on the Dashboard, only linked here) ->
  this month's numbers -> the work per batch and campaign (a line per version, opened by a click) -> setup, folded, open
  only while something is missing. Shared parts: `components/brain/tool-page.tsx` (server only, native `<details>` so the
  live refresh never closes a row); pure logic `lib/brain/tool-work.ts`, tested in `tests/brain-tool-pages.test.ts`.
- **A channel's numbers are the Dashboard's line** (`channelThisMonth`); "All months together" is a footer, never a
  second set of tiles. Task codes, references, raw errors and tool steps only under "Technical details".
- **A row must not look better than it is**: `ToolWork flag` ("none connected", "2 bounced").
- **Readable without the Dashboard, and short (2026-12-26)**: say each thing once. Email / WhatsApp / Calls open with
  one sentence box (`channelStory`: "Batch 2 sent nothing: … Batch 1: 31 sent, 28 delivered, 0 replied. Next batch:
  Monday 28 Dec."). A version row = name, state, results (`outcomeOf`: "18 sent · 12 delivered · 0 replied", "6 called ·
  5 answered"; bounces stay the email page's amber flag). The A / B message ideas (plan `messages.{A,B}.angle` →
  `view.plan.campaigns[].angles`) only under each campaign's name on the newest open batch, shortened (`shortIdea`);
  the full idea is the version label's tooltip; batches / A-B explained by the (i) next to the work title. A batch
  where every version sent nothing is ONE folded line. Sample emails / WhatsApp messages are shown in full only while
  they wait for approval; afterwards folded ("See the emails they get": one example; the rest under Technical details).
- **Email counts people, the email tool sends sequences**: CRM `brain_results_lead` has one row per person (first
  email), so rows say "18 emailed" / "18 of 19 people emailed"; follow-ups keep going out after that. The Email page's
  sentence box adds `followUpsLine` from the email tool's stats ("129 emails sent in all (latest 26 Dec), 49 more
  scheduled") while any follow-up is still scheduled. A campaign stays "Sending" until then — correct, not stuck.
- **Counts never add up to more than the totals (2026-12-26)**: a companies / people step says "95 found · 0 new, 95
  found before" from its result `bought` (a later batch can find an earlier batch's companies again; the totals count
  each once). The calls warning and footer count call attempts (a number may be dialled twice); "called" counts people.
  The Email box says how many people in the campaigns had no first email yet (`notEmailedLine`). In a later month the
  Dashboard's contacted / replied say "this month" (companies / people are every month's). A failed read shows "Could
  not be read", never a total that is too low (`loadCustomerTotals`).
- **What people replied (2026-12-26)**: Email ("What people replied") and Calls ("What people said") list every answer,
  every month, newest first, from CRM 027 `brain_results_lead.reply_text` (email reply without the quoted mail; the
  calling tool's call summary) + who it was (Brain people table): name · role · company, Interested / outcome, date,
  "Batch 2 · <campaign> · version A" (the campaign name only for the run shown). Pure `lib/brain/replies.ts`, tested in
  `tests/brain-replies.test.ts`; `PeopleReplied` in `tool-page.tsx`. A call answered with no summary says so. WhatsApp
  keeps its chat view (from the WhatsApp tool), titled the same. Unreadable = "Could not be read", never "nobody".
- Data research lists 25 rows a page, searched in the database, for people as for companies (`loadResearchRecords`).
- Landing Page / SEO Pages: the page that is online comes first; building, web address and publishing setup are folded.

## Credentials tab layout (2026-12-21)

- **One row per ticked channel** (`ServiceRow`, `components/brain/service-card.tsx`): name, one line, Ready / Needs setup /
  Problem / Could not be checked; then "Settings" (sending limits, login and password). A broken channel and the first
  unfinished one start open; a row never closes by itself. The cards inside have no frame or title of their own (the
  Email, Calls and WhatsApp pages use the same ones inside a `Fold`).
- **The states are code, tested** (`lib/brain/credentials-view.ts`): one failed mailbox makes Email a Problem even while
  another sends; a tool account "not created yet" is not unfinished setup (the first campaign makes it).
- **A paused mailbox says why** (2027-01-02): reason, since when and what to do (`holdProblem`), from the database function
  `revenueos_mailbox_holds` (migration `0029_mailbox_holds.sql`, run by hand; until then only "Safety hold"). It is
  released in the email tool, not here. Never "Works" beside it.
- The mailbox form fills the Gmail / Microsoft 365 server names; a mail server refusal is explained (`mailboxProblem`),
  with the server's own words under it.

## Projects page layout (2026-12-21)

- **One card per client** (the owner chose cards over rows, 2026-12-22): name, what is happening (amber "Needs you" box
  when it is a question), then Companies / People / Contacted / Interested (all months together, the same totals as the
  client's Dashboard). "Needs you" first, longest waiting on top; then "Other clients". A row opens
  the page where the first waiting thing is done.
- **The words are code, tested** (`lib/brain/portfolio.ts`, `tests/brain-portfolio.test.ts`): questions via
  `describeDecision`, never a task code. A running month with work left and no movement for a day says so.
- The Brain worker's name and restart command show only when it is offline or running twice.

## Project bar and side panel (2026-12-21)

- **One slim line on top** (`projects/[id]/layout.tsx`): back, client name, status (a link; left out on the Dashboard,
  which says it itself), live switch (Execution pages only), Open CRM. Edit, access and archive are in the "…" menu
  (`components/project-menu.tsx`).
- **Side panel** (`components/project-sidebar.tsx`): one line per page, no results in it (tooltip only). It must fit a
  606 px high window without scrolling, open and collapsed: check that when you add an entry.

## Same-week call retries (2026-12-26)

- The Brain calls people who did not answer again in the same week (`brain/CLAUDE.md`, "Same-week call retries"):
  task ids `W{n}-C{k}-CALL-A-R1` / `-R2` belong to their batch, campaign and version (`taskParts`, `parseTaskId`,
  `retryRound`). Card fields `retry` (round, window, day, people) and `retryNext` (who is called again, who was not
  reached after 3 calls), words in `view.ts` `retryWords` / `retryNextWords`.
- **A person is counted once**: a retry's CRM row adds answered / interested, never "called" again (`summariseResults`,
  tool-work `countsOf`); the Dashboard cell says "20 of 20 called · 4 called again". Tests: `tests/brain-call-retry.test.ts`.
- **Calls page (2026-12-29)**: a retry is a "↳ Call again" row under the version it retries (never looks like a third
  version). Before its window opens with nobody rung it is **Booked** ("Tue 29 Dec, 4–7 pm · 10 people", `retryStartsAt`),
  then Calling / Done with its own results; the line under it says "2nd call for people who did not answer". The row
  above only says what the call-again cannot ("1 not reached after 3 calls", too late), never "N called again". The
  sentence box adds "Calling again: 18 people who did not answer, Tue 29 Dec, 4–7 pm" and says "first calls are done"
  while any call-again is booked or calling.

## Accounts by invitation only (2026-12-28)

- Two throwaway-email accounts (guerrillamailblock.com) signed up by themselves and used the paid landing-page AI.
  **Nobody signs up by themselves any more**: `/signup` only says "Accounts are by invitation", the login page has no
  "Create an account" link, and there is no sign-up action.
- **Invite by email** (2026-12-30, replaced the copy-a-link version): the project's Access page (owner only). An email
  with no account gets one through Supabase admin `inviteUserByEmail` (works with public sign-up OFF); Supabase emails
  the invitation through the project's **custom SMTP** (Supabase's own mailer only reaches the Supabase team).
  Clicking it confirms the email and lands on `/accept-invite` with the session after the "#" (invitations cannot use
  PKCE), which signs them in and opens "Set a new password". Invited before and never accepted = a new invitation; a
  confirmed account that never logged in cannot be invited again = they use "Forgot password". Supabase settings this
  needs: "Allow new users to sign up" OFF, "Confirm email" ON, custom SMTP, and the platform domain in URL
  Configuration (Site URL + Redirect URLs, else the email opens the wrong site). The person lookup is an exact email
  match (`exactEmailPattern`: `_` / `%` escaped). Tool accounts (`admin.createUser`, confirmed) are not affected.
- **"Forgot password" uses the implicit flow too** (2026-12-30, `requestPasswordReset`): it lands on `/accept-invite`,
  so it works on any device. The cookie (PKCE) client's link only worked in the browser that asked: a reset asked on
  a laptop and opened on a phone failed silently.
- **`/auth/callback` redirects with a RELATIVE Location** (older reset links / code logins land there): behind the proxy
  `request.nextUrl.origin` is the container's own `https://localhost:3000`. Middleware redirects are fine (Next
  relativizes them) and must stay `NextResponse.redirect` (a hand-made relative Location crashes there).
- The real door is Supabase's "Allow new users to sign up" switch (the public API can be called without our pages):
  it must stay OFF. The landing / pSEO / email tool login pages still show a sign-up form (their code); with the switch
  off it just fails. Their server `admin.createUser` (platform integration) is not affected.

## Same client email on two projects (2026-12-31)

- **Allowed, with a warning** (owner's decision; a block was not wanted): New / Edit project with a client email that
  another ACTIVE project (any owner) has shows `sameEmailWarning` (`lib/projects.ts`): the tool accounts are made with
  it and the calling platform ties one email to one account. Only the owner's own project is named. "Use it anyway"
  saves (`sameEmailOk`). Edit warns only when the email changed. Exact match (`exactEmailPattern`), server-side key.

## Cancelling a plan version (2026-12-30)

- **"Cancel this version"** on the plan page while a version is being written, stuck, or blocked (`applyPlanAction`
  `cancel`). No database value of its own: the version becomes `failed` with error `CANCELLED_ERROR` ("Cancelled. …",
  `isCancelled`), so the plan status enum is unchanged. The project goes back to `plan_ready` (an earlier ready version
  exists) or `checklist_submitted`; the page shows the latest ready version and lists the other as "(cancelled)".
- **Every pipeline write is conditional on the run's own status** (`runPipeline` `write`): a cancelled run stops at its
  next write (an AI call already started still finishes, nothing more is saved), never becomes ready or blocked, and its
  error path never overwrites "Cancelled". A cancelled version cannot be resumed; "Start a new version" makes the next.


## The client login and its password (2027-01-02)

- The platform, CRM, Landing Page and pSEO tools share ONE set of logins (Supabase auth), and a project's client email
  can be anyone's. **A project sets a login's password only through `checkLogin`** (`lib/brain/auth-admin.ts`; rules in
  `lib/brain/login-owner.ts`, tested): refused when the login is a person's own (owns or is a member of a project,
  invited, signed up by itself, or is a client / tool account of another owner's project). A check that could not be
  read = refused. (`crm_profiles` is not used: the platform's service key may not read it.) Before this, any owner could take over an account by using its email.
- **Change password** checks first and saves nothing when refused; typing the password the login already has is allowed.
  The owner's own login may be changed there, and the result says so.
- **Edit project** puts a CHANGED email / password on the client's login too (`syncLoginAfterEdit`), never on the owner's
  own login; when the two stay out of step the project is saved and a notice says what to do.
- Landing Page / pSEO "Create account" says why it was refused (`toolAccountProblem`), usually: the email already has a
  login with a different password.

## Auto-build and tool errors (2027-01-02)

- Auto-build steps cost money (`lib/brain/seo-automation-store.ts`). **A failed read is never "there is none yet"**:
  any unreadable table = phase `unreadable`, no step. `loadPseo` says `readFailed`; the SEO Pages page then says so.
- **A step is claimed first** (`claim` in `seo_automation`, compare-and-swap on its `updatedAt`), so two tabs never do it
  twice. Every save goes through `patchState` / `swapState`, never a plain write. A claim older than 15 minutes =
  interrupted: nobody knows if it was done, so the owner is asked; it is never repeated by itself.
- **A failed SEO page is never sent again by itself** (`pageState`), only by "Try again" (`retryPages`); stopped ones
  never. Only the site auto-build made is published.
- **Try again / turning on** (`retryPatch`): a failed publish is asked again for the same page; a failed build is dropped
  and built anew, and needs a new approval.
- Landing Page, SEO and WhatsApp tool calls have a time limit, and every refused or unanswered one logs a `[tool …]`
  line (`lib/brain/tool-log.ts`, never the request body).
- **A server action called from a button goes through `answered()`** (`lib/answered.ts`): a lost connection becomes a
  message in place, not the error screen. Actions that start paid work say it may have started (`MAYBE_STARTED`).
- Tests run the real store against a stand-in database and tools: `tests/seo-automation-store.test.ts`.

## When tool accounts are made (2027-01-02)

- **Before anyone is asked to set something up** (`lib/brain/tool-accounts.ts`, tested): Email, WhatsApp, Landing Page
  and SEO accounts of the TICKED channels are made when the checklist is submitted, when a channel is ticked later, and when
  Credentials is opened (`ToolAccountsStarter`; the page itself does WhatsApp's). The button stays as the way to retry.
  A refusal never blocks the submit: it is shown there (waits 10 s at most) and on Credentials.
- **Landing Page, SEO and Email one after the other, never together**: they create the same shared login.
- **Email without a mailbox** (`ensureEmailAccount`): the tool fixes the account's login and name at creation (409 for
  any other), so the name is kept on a store row with address `account`, always `removed_at`, no secret: never a
  mailbox. Edit project no longer changes `email_user_email` once the account is there (`emailAccountMade`). Not done
  while the project still sends from its old checklist sender: any store row switches the Brain away from it.
  `email_client_reference` is not written here: it means "email is set up" (`loadSetupGaps`).
- **Credentials rows** show "✓ Account created by Brain" (also when made with the button: nothing records who pressed
  it), "No account yet" + Create account inside the row, or "Uses another project's account".
- **AI calls cannot be made early**: the calling tool only has `/launch`; the first test call or campaign makes it.

## The client email is fixed once an account exists (2027-01-02, owner's decision)

- A tool account is made once, with the client email of that moment, and no tool can move it. So Edit project **locks
  the client email** as soon as one OWN account exists (`lib/brain/client-email.ts` rule, tested;
  `client-email-store.ts` facts; a shared account does not count). Unreadable = refused, never "no account".
- A project whose email was changed before this rule may only go **back** to the accounts' email ("Use the accounts'
  email"). Do not build "move the account to a new email". Sending from another address = another mailbox.
- The first test call saves `calls_account_status`: it makes the calling account and is not in the Brain's ledger.

## Detach account (2027-01-02, owner's request)

- **Credentials: "Detach account"** next to "✓ Account created by Brain" (owner only, asked once more). It ends the link
  between the project and its OWN account in one tool; nothing is deleted in the tool, published pages stay online. Once
  ALL accounts are detached the client email is free again (`loadEmailLock`): detach -> correct email -> create again.
  The same email gets the same account back, another email a new empty one.
- **`revenueos_brain_accounts.detached_accounts`** (migration `0028_detached_accounts.sql`, run by hand; until then no
  buttons): tool -> time. **Whatever makes an account by itself must ask `loadDetached` first** (`makeToolAccounts`,
  `projectWaAccount`, Change password do). Only the owner makes it again (Create account, Test & connect). AI calls: the next
  test call or campaign. An account status seen before the time no longer counts (`account-status.ts`).
- **Refused** (`detach-store.ts`): execution in progress, auto-build on or a page being built, another project uses the
  account, the account is another project's, anything unreadable, or the tool refuses (a campaign still running there).
- **Email, WhatsApp and AI calls need the tool's own detach request** (`…/detach`). `supportsDetach` asks the running
  tool with a request that changes nothing; an older tool gets no button. Landing Page / SEO: their link row is deleted.
- Email: the detached account's login + workspace name stay on the `account` row (`previous`), because the tool gives
  the same account back only for the same identity. Mailboxes become removed rows.
- While AI calls is detached, the CRM cannot play that account's old recordings (it asks the tool by reference).
- Tests against a stand-in database and tools: `tests/detach.test.ts`.

## Page speed (2027-01-02)

- **Live refresh on the Execution pages is every 15 s** (was 5): every refresh runs the whole page again for every open tab.
- **Big `brain_tool_calls.output` is read once** (`loadRequests` in `lib/brain/read.ts`): what the Email / Calls page shows
  out of a `request` call is remembered in the server's memory under id + `finished_at`, which the Brain sets each time
  it writes `output`. Never write `output` without a new `finished_at`.
- **The WhatsApp tool gets 5 s per question from a page** (`projectWaAccount`), then the page shows its last answer
  (at most an hour old, `asOf`) and says so; Credentials says "Could not be checked", never "Ready". A look (GET) comes first; the
  account is only made when the tool says there is none. Linking and test messages keep their 60 s.
- Index on `brain_tool_calls.task_row_id`: migration `0030_brain_tool_calls_index.sql`, run by hand.
- **"Emails are late" needs two hours without any email sent** (`sendingProgress`): the email tool leaves waiting emails
  untouched until their mailbox's turn (one a minute), so an old due time alone is normal.
