import { test } from "node:test";
import assert from "node:assert/strict";
import { inviteLink } from "../lib/invite-link";

test("an invite link opens our callback with the one-time token and lands on set-a-password", () => {
  const link = new URL(inviteLink("https://revenueosplatform.forgegrowth.agency/", "abc123", "invite"));
  assert.equal(link.origin, "https://revenueosplatform.forgegrowth.agency");
  assert.equal(link.pathname, "/auth/callback");
  assert.equal(link.searchParams.get("token_hash"), "abc123");
  assert.equal(link.searchParams.get("type"), "invite");
  assert.equal(link.searchParams.get("next"), "/reset-password");
});

test("a fresh link for someone who never logged in is a recovery link", () => {
  const link = new URL(inviteLink("http://localhost:3000", "t+/=", "recovery"));
  assert.equal(link.searchParams.get("type"), "recovery");
  assert.equal(link.searchParams.get("token_hash"), "t+/=");
});
