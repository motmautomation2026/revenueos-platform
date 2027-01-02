import assert from "node:assert/strict";
import { test } from "node:test";
import { callsReadiness, emailReadiness, holdProblem, mailboxProblem, whatsappReadiness } from "../lib/brain/credentials-view";

const box = (status: "connected" | "saved" | "failed", toolState: string | null = null) => ({ email: "a@x.test", status, toolState });
const email = (over: Partial<Parameters<typeof emailReadiness>[0]>) =>
  emailReadiness({ mailboxes: [], legacySender: null, blocked: false, reused: false, ...over });

test("email: a mailbox that does not work is never hidden behind one that does", () => {
  assert.deepEqual(email({ mailboxes: [box("connected"), box("failed")] }), { state: "problem", line: "1 mailbox does not work, 1 can send" });
  assert.equal(email({ mailboxes: [box("connected", "Safety hold")] }).state, "problem");
  assert.deepEqual(email({ mailboxes: [box("connected", "Warming up (day 4)")] }), { state: "ready", line: "a@x.test" });
});

test("email: without a mailbox it is ready only through an older sender or another project's account", () => {
  assert.equal(email({}).state, "setup");
  assert.deepEqual(email({ blocked: true }), { state: "setup", line: "The customer's email is missing" });
  assert.equal(email({ legacySender: "old@x.test" }).line, "old@x.test");
  assert.equal(email({ reused: true, blocked: true }).state, "ready");
});

test("calls: an account that is not made yet is not unfinished setup; one that failed is a problem", () => {
  const caller = { ready: true, mode: "own" as const, did: "+918000000000", existingReference: "" };
  assert.deepEqual(callsReadiness(caller, { status: "unknown" }), { state: "ready", line: "Calls from +918000000000" });
  assert.equal(callsReadiness(caller, { status: "error" }).state, "problem");
  assert.equal(callsReadiness({ ...caller, ready: false }, null).state, "setup");
});

test("WhatsApp: an unreachable tool is not the same as an unlinked phone", () => {
  const none = { connected: false, devices: [] };
  assert.equal(whatsappReadiness(true, { ...none, known: false }).state, "unknown");
  assert.equal(whatsappReadiness(true, { ...none, known: true }).state, "setup");
  assert.equal(whatsappReadiness(false, { ...none, known: false }).state, "setup");
  assert.equal(whatsappReadiness(true, { known: true, connected: true, devices: [{ name: "x", phone: "91", status: "connected" }] }).line, "91");
});

test("mail server refusals in plain words; an unknown one is not guessed at", () => {
  assert.match(mailboxProblem("535-5.7.8 Username and Password not accepted")!, /app password/);
  assert.match(mailboxProblem("getaddrinfo ENOTFOUND smtp.x")!, /server names/);
  assert.equal(mailboxProblem("something odd"), null);
});

test("a paused mailbox: each reason of the email tool says what to do, and when a person is needed", () => {
  const words = (reason: string, resumeAt: string | null = null) => holdProblem({ reason, resumeAt });
  const blocked = words("This mailbox has stopped: it looks blocked, many recipient servers refused it at once. No recipient was marked as bad.");
  assert.match(blocked, /may be blocked.*Release and allow sending/);
  assert.match(words("Bounce rate 31.0% over the last 7 days (9 of 29 emails bounced or were refused)."), /address is wrong.*Release/);
  assert.match(words("Your email provider is blocking this mailbox from sending, so it has stopped."), /Log in at the provider.*Release/);
  const limit = "Your email provider's daily sending limit was reached, so this mailbox has stopped.";
  assert.doesNotMatch(words(limit, "2026-12-30T00:00:00Z"), /Release/);
  assert.match(words(limit), /Release/);
  assert.doesNotMatch(words("Provider checkpoint expired; resync required"), /Release/);
  assert.match(words("something new"), /reason below.*Release/);
});
