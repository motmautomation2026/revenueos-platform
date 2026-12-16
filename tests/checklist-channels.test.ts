import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildDocumentBlock, buildFilledChecklistBlock } from "../lib/agents/build-inputs";
import { userMessage } from "../lib/agents/pipeline";
import { secretValues } from "../lib/checklist-secrets";
import {
  CHANNELS_CODE,
  CHANNELS_ITEM,
  channelsAnswerProblem,
  channelsRepairMessage,
  channelsMismatchNote,
  formatChannels,
  isLandingOnlyChannels,
  parseChannels,
  pickedChannels,
  CHANNEL_CODES,
  CHANNEL_OPTIONS,
  LANDING_CHANNEL,
  planMismatch,
  visibleItems,
  withFixedQuestions,
} from "../lib/checklist-channels";
import { SENDER_CATEGORY } from "../lib/checklist-sender";

const question = (category: string, text: string) => ({ category, question: text, options: [] as string[], prefilled_answer: null, reason: null });

test("parseChannels: ticked ones in order; nothing ticked = the 3 outreach channels, landing page only when ticked", () => {
  assert.deepEqual(parseChannels("WhatsApp, Email"), ["Email", "WhatsApp"]);
  assert.deepEqual(parseChannels("AI calls"), ["AI calls"]);
  assert.deepEqual(parseChannels("email and whatsapp"), ["Email", "WhatsApp"]);
  assert.deepEqual(parseChannels(`Email, ${LANDING_CHANNEL}`), ["Email", LANDING_CHANNEL]);
  for (const nothing of [null, undefined, "", "  ", "Fax, LinkedIn"]) {
    assert.deepEqual(parseChannels(nothing), ["Email", "WhatsApp", "AI calls"]);
  }
  // Landing page alone is not enough to submit (channelsAnswerProblem blocks it), so this is never
  // persisted today; read, it resolves to the landing page only (inbound-only groundwork, gated off).
  assert.deepEqual(parseChannels(LANDING_CHANNEL), [LANDING_CHANNEL]);
  assert.deepEqual(pickedChannels("Fax"), []);
  assert.equal(formatChannels(["AI calls", "Email", "Fax"]), "Email, AI calls");
  assert.deepEqual(Object.keys(CHANNEL_CODES), [...CHANNEL_OPTIONS]);
  assert.deepEqual(Object.values(CHANNEL_CODES), ["email", "whatsapp", "call", "landing_pseo"]);
});

test("at least one channel is required; landing page alone is now allowed (inbound-only)", () => {
  assert.match(channelsAnswerProblem("") ?? "", /at least one/);
  assert.match(channelsAnswerProblem("LinkedIn") ?? "", /at least one/); // unknown = nothing ticked
  assert.equal(channelsAnswerProblem(LANDING_CHANNEL), null); // landing-only is allowed to submit
  assert.equal(channelsAnswerProblem("Email"), null);
  assert.equal(channelsAnswerProblem(`WhatsApp, ${LANDING_CHANNEL}`), null);
});

test("isLandingOnlyChannels: only when landing is the single chosen channel", () => {
  assert.equal(isLandingOnlyChannels([LANDING_CHANNEL]), true);
  assert.equal(isLandingOnlyChannels(["Email", LANDING_CHANNEL]), false);
  assert.equal(isLandingOnlyChannels(["Email", "WhatsApp", "AI calls"]), false);
  assert.equal(isLandingOnlyChannels([]), false);
});

test("the channels question is always added first, with fixed code and options", () => {
  const plain = withFixedQuestions([question("Business basics", "Website?"), question("Outreach channels", "Which channels?")]);
  assert.deepEqual(plain.map((q) => q.code), [CHANNELS_CODE, "Q-1"]);
  assert.deepEqual(plain[0].options, ["Email", "WhatsApp", "AI calls", LANDING_CHANNEL]);

  // No sender items are added any more, and the agent's own credential questions are dropped (QuickICP, 14 Dec:
  // AI-made Q-40..Q-46 sender questions incl. "SMTP password").
  const withSender = withFixedQuestions([
    question("Business basics", "Website?"),
    question(SENDER_CATEGORY, "Mailbox?"),
    question("Email setup", "What is the SMTP password (or app password) of that mailbox?"),
    question("Email setup", "What is the IMAP host of that mailbox?"),
    question("Email setup", "Which sender name should prospects see?"),
    question("Email setup", "Should each email be personalised for its recipient, or the same for everyone?"),
    question("Tools", "What is the API key for your CRM?"),
    question("Targets", "Goal?"),
  ]);
  assert.deepEqual(withSender.map((q) => q.code), [CHANNELS_CODE, "Q-1", "Q-2"]);
  assert.deepEqual(withSender.map((q) => q.question).slice(1), ["Website?", "Goal?"]);
});

test("credential questions of older checklists are never shown (answers kept)", () => {
  const items = [
    { id: "c", code: CHANNELS_CODE, category: "Outreach channels", question: "Which channels?" },
    { id: "q", code: "Q-1", category: "Business basics", question: "Website?" },
    { id: "s", code: "SENDER-NAME", category: SENDER_CATEGORY, question: "Sender name?" },
    { id: "p", code: "Q-44", category: "Email setup", question: "What is the SMTP password?" },
  ];
  assert.deepEqual(visibleItems(items).map((i) => i.id), ["c", "q"]);
  assert.deepEqual(visibleItems([{ id: "x", code: "SENDER-STYLE" }, { id: "y", code: "Q-2" }]).map((i) => i.id), ["y"]);
});

test("the plan agents get only the selected channels pinned above the checklist", () => {
  const block = buildFilledChecklistBlock([{ code: CHANNELS_CODE, category: "Outreach channels", question: "Which?", answer: "Email" }]);
  assert.equal(block.split("\n")[1], "SELECTED OUTREACH CHANNELS: Email. Human tele-calling of hot leads always stays.");
  assert.equal(buildFilledChecklistBlock([]).split("\n")[1], "SELECTED OUTREACH CHANNELS: Email, WhatsApp, AI calls. Human tele-calling of hot leads always stays.");
  assert.match(buildFilledChecklistBlock([{ code: CHANNELS_CODE, category: "x", question: "x", answer: `WhatsApp, ${LANDING_CHANNEL}` }]), /CHANNELS: WhatsApp, Landing page \+ pSEO\. /);
});

test("Email-only: the execution input names no other tool, and no secret reaches it", () => {
  const items = [
    { code: CHANNELS_CODE, category: CHANNELS_ITEM.category, question: CHANNELS_ITEM.question, answer: "Email" },
    { code: "Q-1", category: "Business basics", question: "Website?", answer: "quickicp.com" },
    { code: "SENDER-SMTP-HOST", category: "Email sender setup", question: "SMTP host?", answer: "smtp.gmail.com" },
    { code: "SENDER-SMTP-PASSWORD", category: "Email sender setup", question: "Mailbox app pwd?", answer: "s3cret-pw" },
  ];
  const files = [
    { doc_type: "signed_scope" as const, file_name: "scope.pdf", extracted_text: "Email campaigns. SMTP login s3cret-pw" },
  ];
  const later = `${buildDocumentBlock({ customer_name: "QuickICP", engagement_type: "x" }, files)}\n\n${buildFilledChecklistBlock(items)}`;
  const message = userMessage("execution", { diagnosis: later, later }, { diagnosis: {}, strategy: {} }, secretValues(items));
  assert.match(message, /SELECTED OUTREACH CHANNELS: Email\./);
  assert.doesNotMatch(message, /whats\s*app|ai calls|landing|pseo/i);
  assert.doesNotMatch(message, /s3cret-pw/);
  assert.doesNotMatch(message, /SENDER-|smtp\.gmail/);
  assert.match(message, /SMTP login \(hidden\)/);
});

test("hard check: a CAM note's WhatsApp line in an Email-only plan is flagged, anywhere in the plan", () => {
  const ok = { channels: [{ channel: "Email campaigns", scope_item: "Outbound" }], roadmap: [], next_steps: ["Warm up the mailbox"], prerequisites: {} };
  assert.equal(channelsRepairMessage(ok, "Email"), null);
  const camNote = { ...ok, prerequisites: { operational_support: ["WhatsApp number to link"] } };
  assert.match(channelsRepairMessage(camNote, "Email") ?? "", /ONLY these outreach channels: Email\. Your plan still names WhatsApp/);
  const quickicp = { channels: [{ channel: "WhatsApp" }, { channel: "AI calls" }, { channel: "Human tele-calling (done by your team)" }] };
  assert.deepEqual(planMismatch(quickicp, "Email"), { unticked: ["WhatsApp", "AI calls"], missing: ["Email"] });
  assert.match(channelsRepairMessage(quickicp, "Email") ?? "", /has no entry for Email/);
});

test("outside the channels list only an outreach mention of an unticked tool counts", () => {
  const plan = (extra: Record<string, unknown>, channel = "WhatsApp follow-up") => ({ channels: [{ channel }], roadmap: [], next_steps: [], prerequisites: {}, ...extra });
  const none = { unticked: [], missing: [] };
  assert.deepEqual(planMismatch(plan({ next_steps: ["Send the link by email", "Confirm by email"] }), "WhatsApp"), none);
  assert.deepEqual(
    planMismatch(plan({ roadmap: [{ activities: ["Human tele-calling of hot leads", "Follow-up calls by the team", "calling hot leads"] }] }), "WhatsApp"),
    none
  );
  assert.deepEqual(planMismatch(plan({ roadmap: [{ activities: ["Human tele-calling of hot leads"] }] }, "Email campaigns"), "Email"), none);
  assert.deepEqual(planMismatch(plan({ roadmap: [{ phase: "Month 1", activities: ["Launch cold email campaign"] }] }), "WhatsApp"), { unticked: ["Email"], missing: [] });
  assert.deepEqual(planMismatch(plan({ prerequisites: { operational_support: ["Caller line for AI calls"] } }), "WhatsApp"), { unticked: ["AI calls"], missing: [] });
});

test("plan mismatch: unticked channels it still names, ticked ones it misses", () => {
  const execution = {
    channels: [
      { channel: "Email campaigns", scope_item: "Outbound" },
      { channel: "WhatsApp follow-up", scope_item: "Outbound" },
      { channel: "Tele-calling of hot leads", scope_item: "Qualification" },
      { channel: "Field visits (done by your team)", scope_item: "WhatsApp invites before visits" },
    ],
  };
  const none = { unticked: [], missing: [] };
  assert.deepEqual(planMismatch(execution, "Email, WhatsApp"), none);
  assert.deepEqual(planMismatch(execution, "Email"), { unticked: ["WhatsApp"], missing: [] });
  assert.deepEqual(planMismatch(execution, "Email, WhatsApp, AI calls"), { unticked: [], missing: ["AI calls"] });
  assert.deepEqual(planMismatch(execution, `Email, WhatsApp, ${LANDING_CHANNEL}`), { unticked: [], missing: [LANDING_CHANNEL] });
  // Old checklists (nothing ticked) never mismatch, whatever the plan has.
  assert.deepEqual(planMismatch(execution, ""), none);
  assert.deepEqual(planMismatch({ channels: [{ channel: "Quickhowl AI calls" }, { channel: "Email" }] }, "Email"), { unticked: ["AI calls"], missing: [] });
  assert.deepEqual(planMismatch({ channels: [{ channel: "Email" }, { channel: "pSEO pages" }] }, "Email"), { unticked: [LANDING_CHANNEL], missing: [] });
  assert.deepEqual(planMismatch(null, "Email"), none);

  assert.equal(channelsMismatchNote(execution, "Email, WhatsApp"), null);
  assert.equal(
    channelsMismatchNote(execution, "Email, AI calls"),
    "Plan doesn't match your channels — regenerate? It still has WhatsApp. It has no AI calls."
  );
});

test("the Brain reads the same channel labels and names (brain/intake_adapter.py CHANNEL_CODES)", () => {
  const brain = readFileSync("brain/intake_adapter.py", "utf8");
  const block = brain.match(/^CHANNEL_CODES = \{([\s\S]*?)^\}/m)?.[1] ?? "";
  const pairs = Object.fromEntries([...block.matchAll(/"([^"]+)":\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(
    pairs,
    Object.fromEntries(Object.entries(CHANNEL_CODES).map(([label, code]) => [label.toLowerCase(), code]))
  );
  assert.match(brain, new RegExp(`^CHANNELS_CODE = "${CHANNELS_CODE}"$`, "m"));
});
