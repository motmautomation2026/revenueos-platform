# RevenueOS platform: rules for Claude

The Brain (`brain/`) has its own rules in `brain/CLAUDE.md`; changes there are synced by patches only.

## Outreach channels choice (decisions, 2026-12-11)

- **One fixed checklist item `CHANNELS`** (`lib/checklist-channels.ts`, category "Outreach channels"), checkboxes
  Email / WhatsApp / AI calls, at least one (submit refuses none). Always added first by `withFixedQuestions`; the
  checklist agent never asks its own channel question. Stored as the ticked labels joined by ", ".
- **Empty, unknown or missing answer = all three channels** (`parseChannels`): old checklists and projects behave as
  before. The Brain reads the answer by `CHANNELS_CODE` (round 2; no Brain logic yet).
- **"AI calls" = Quickhowl only.** Human tele-calling of hot leads always stays. Non-tool channels (field visits,
  LinkedIn, the customer's own tele-calling) may still be in the GTM plan, labelled "(done by your team)".
- **Changeable after submit** on the Execution page's Channels card (`lib/brain/channels-store.ts`; adds the item to
  old checklists). Applies from the next weekly batch; running campaigns continue; a newly ticked channel may start
  next month; unticking may lower what this month's target can reach.
- **Never auto-regenerates the GTM plan.** When the latest ready plan's `execution.channels` names an unticked tool
  channel (`unpickedInPlan`), the Channels card and the plan page show "Plan mentions channels you've unticked —
  regenerate?"; the button uses the plan page's existing re-run flow.
- **Unticked = no setup needed**: `loadSetupGaps` skips the sender check when Email is unticked and the
  calling-account check when AI calls is unticked; the checklist hides the SENDER-* questions while Email is unticked
  (answers kept).
- The plan agents get a code-pinned first line in the filled checklist: `SELECTED OUTREACH CHANNELS: …`
  (`buildFilledChecklistBlock`); `prompts/execution.md` rule 11 keeps unselected tool channels out of channels,
  roadmap, next steps and prerequisites.
- Round 2 (Brain): content tasks per channel, planning only ticked channels. Landing page tool is not in the list.
