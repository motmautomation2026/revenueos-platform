import assert from "node:assert/strict";
import { test } from "node:test";
import { emailChangeProblem, emailLock } from "../lib/brain/client-email";

test("with no account yet the client email can be changed", () => {
  assert.equal(emailChangeProblem("a@x.co", "b@x.co", emailLock("a@x.co", [])), null);
});

test("once an account is there it stays, and saving the same email (any case) is fine", () => {
  const lock = emailLock("a@x.co", [{ tool: "Email", email: "A@x.co " }, { tool: "SEO Pages", email: "a@x.co" }]);
  assert.equal(lock.goBackTo, null);
  assert.equal(emailChangeProblem("a@x.co", "A@x.co", lock), null);
  assert.match(emailChangeProblem("a@x.co", "b@x.co", lock)!, /Email and SEO Pages accounts were made with a@x\.co/);
});

test("changed before this rule: only the way back to the accounts' email is open", () => {
  const lock = emailLock("new@x.co", [{ tool: "Email", email: "old@x.co" }]);
  assert.equal(lock.goBackTo, "old@x.co");
  assert.equal(emailChangeProblem("new@x.co", "old@x.co", lock), null);
  assert.match(emailChangeProblem("new@x.co", "third@x.co", lock)!, /made with old@x\.co/);
});

test("a tool that does not tell its login still locks; a project without an email can get its first", () => {
  const calls = [{ tool: "AI calls", email: null }];
  assert.match(emailChangeProblem("a@x.co", "b@x.co", emailLock("a@x.co", calls))!, /AI calls account was made with a@x\.co/);
  assert.equal(emailChangeProblem(null, "b@x.co", emailLock(null, calls)), null);
});
