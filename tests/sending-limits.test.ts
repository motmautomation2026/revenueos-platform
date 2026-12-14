import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LIMIT_DEFAULTS, effectiveLimit, emailCeiling, readLimits, sendingLimitsSchema, whatsappCeiling } from "../lib/sending-limits";

test("defaults come from brain/sending_limits.json (the Brain's own config), not from this code", () => {
  const config = JSON.parse(readFileSync("brain/sending_limits.json", "utf8"));
  assert.deepEqual(LIMIT_DEFAULTS, config.owner_defaults);
  assert.deepEqual(readLimits(null), config.owner_defaults);
});

test("a saved value wins; missing / invalid / out of range = the default (same rule as the Brain)", () => {
  assert.deepEqual(readLimits({ email_per_mailbox_day: 20, whatsapp_per_phone_day: -1, skip_warmup: "yes" }), {
    ...LIMIT_DEFAULTS,
    email_per_mailbox_day: 20,
  });
  assert.equal(readLimits({ skip_warmup: true }).skip_warmup, true);
  assert.equal(sendingLimitsSchema.safeParse({ email_per_mailbox_day: 1.5, whatsapp_per_phone_day: 10, skip_warmup: false }).success, false);
  assert.equal(sendingLimitsSchema.safeParse({ email_per_mailbox_day: 30, whatsapp_per_phone_day: 10, skip_warmup: false }).success, true);
});

test("ceiling: read from the tool when it can be, else the config fallback, marked as such", () => {
  assert.deepEqual(emailCeiling([80, 40, null]), { perDay: 40, fromTool: true });
  assert.deepEqual(emailCeiling(null), { perDay: 50, fromTool: false });
  assert.deepEqual(whatsappCeiling([25]), { perDay: 24, fromTool: true });
  assert.deepEqual(whatsappCeiling([0]), { perDay: 48, fromTool: false });
});

test("the Brain plans at the lower of the owner's setting and the tool's ceiling", () => {
  assert.equal(effectiveLimit(30, { perDay: 80, fromTool: true }), 30);
  assert.equal(effectiveLimit(200, { perDay: 50, fromTool: false }), 50);
});
