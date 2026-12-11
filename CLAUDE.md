# RevenueOS platform: rules for Claude

The Brain (`brain/`) has its own rules in `brain/CLAUDE.md`; changes there are synced by patches only.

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
- The plan agents get a code-pinned first line in the filled checklist: `SELECTED OUTREACH CHANNELS: …`
  (`buildFilledChecklistBlock`, used by `lib/agents/pipeline.ts`); `prompts/execution.md` rule 11 applies it.
  Diagnosis and Strategy prompts unchanged.
- Round 2 (Brain, done): the Brain reads `CHANNELS` (see `brain/CLAUDE.md`, "Channel choice"); a test keeps
  `CHANNEL_CODES` here and in `brain/intake_adapter.py` in step.
