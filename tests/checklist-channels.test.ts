import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFilledChecklistBlock } from "../lib/agents/build-inputs";
import {
  CHANNELS_CODE,
  channelsAnswerProblem,
  channelsMismatchNote,
  formatChannels,
  parseChannels,
  pickedChannels,
  unpickedInPlan,
  visibleItems,
  withFixedQuestions,
} from "../lib/checklist-channels";
import { SENDER_CATEGORY, SENDER_CODES } from "../lib/checklist-sender";

const question = (category: string, text: string) => ({ category, question: text, options: [] as string[], prefilled_answer: null, reason: null });

test("parseChannels: ticked ones in order; empty, unknown or missing = all three (old checklists)", () => {
  assert.deepEqual(parseChannels("WhatsApp, Email"), ["Email", "WhatsApp"]);
  assert.deepEqual(parseChannels("AI calls"), ["AI calls"]);
  assert.deepEqual(parseChannels("email and whatsapp"), ["Email", "WhatsApp"]);
  for (const nothing of [null, undefined, "", "  ", "Fax, LinkedIn"]) {
    assert.deepEqual(parseChannels(nothing), ["Email", "WhatsApp", "AI calls"]);
  }
  assert.deepEqual(pickedChannels("Fax"), []);
  assert.equal(formatChannels(["AI calls", "Email", "Fax"]), "Email, AI calls");
});

test("at least one channel is required", () => {
  assert.match(channelsAnswerProblem("") ?? "", /at least one/);
  assert.match(channelsAnswerProblem("LinkedIn") ?? "", /at least one/);
  assert.equal(channelsAnswerProblem("Email"), null);
});

test("the channels question is always added first, with fixed code and options", () => {
  const plain = withFixedQuestions([question("Business basics", "Website?"), question("Outreach channels", "Which channels?")]);
  assert.deepEqual(plain.map((q) => q.code), [CHANNELS_CODE, "Q-1"]);
  assert.deepEqual(plain[0].options, ["Email", "WhatsApp", "AI calls"]);

  const withSender = withFixedQuestions([question("Business basics", "Website?"), question(SENDER_CATEGORY, "Mailbox?")]);
  assert.deepEqual(withSender.map((q) => q.code), [CHANNELS_CODE, "Q-1", ...SENDER_CODES]);
});

test("sender questions are hidden while Email is not ticked", () => {
  const items = [
    { id: "c", code: CHANNELS_CODE },
    { id: "q", code: "Q-1" },
    { id: "s", code: "SENDER-NAME" },
  ];
  assert.deepEqual(visibleItems(items, { c: "WhatsApp" }).map((i) => i.id), ["c", "q"]);
  assert.deepEqual(visibleItems(items, { c: "Email" }).map((i) => i.id), ["c", "q", "s"]);
  assert.deepEqual(visibleItems(items, { c: "" }).map((i) => i.id), ["c", "q", "s"]);
  assert.equal(visibleItems(items.slice(1), {}).length, 2);
});

test("the plan agents get the selected channels pinned above the checklist", () => {
  const block = buildFilledChecklistBlock([{ code: CHANNELS_CODE, category: "Outreach channels", question: "Which?", answer: "Email" }]);
  assert.match(block.split("\n")[1], /^SELECTED OUTREACH CHANNELS: Email \(NOT selected, do not plan them: WhatsApp, AI calls\)/);
  assert.match(buildFilledChecklistBlock([]).split("\n")[1], /^SELECTED OUTREACH CHANNELS: Email, WhatsApp, AI calls\. /);
});

test("the regenerate note: only unticked TOOL channels named in the plan's channels", () => {
  const execution = {
    channels: [
      { channel: "Email campaigns", scope_item: "Outbound" },
      { channel: "WhatsApp follow-up", scope_item: "Outbound" },
      { channel: "Tele-calling of hot leads", scope_item: "Qualification" },
      { channel: "Field visits (done by your team)", scope_item: "WhatsApp invites before visits" },
    ],
  };
  assert.deepEqual(unpickedInPlan(execution, "Email"), ["WhatsApp"]);
  assert.deepEqual(unpickedInPlan(execution, "Email, WhatsApp"), []);
  assert.deepEqual(unpickedInPlan(execution, ""), []); // nothing chosen = all = no mismatch
  assert.deepEqual(unpickedInPlan({ channels: [{ channel: "Quickhowl AI calls" }] }, "Email"), ["AI calls"]);
  assert.deepEqual(unpickedInPlan({ channels: [{ channel: "AI calling" }] }, "Email"), ["AI calls"]);
  assert.deepEqual(unpickedInPlan(null, "Email"), []);
  assert.match(channelsMismatchNote(execution, "AI calls") ?? "", /^Plan mentions channels you've unticked \(Email, WhatsApp\) — regenerate\?$/);
  assert.equal(channelsMismatchNote(execution, "Email, WhatsApp"), null);
});
