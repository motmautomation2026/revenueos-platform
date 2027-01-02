import assert from "node:assert/strict";
import { test } from "node:test";
import { isSignUp, loginOwner, plainToolError, toolAccountProblem, type LoginFacts } from "../lib/brain/login-owner";

const facts = (over: Partial<LoginFacts> = {}): LoginFacts => ({
  loginId: "login",
  ownerId: "me",
  ownsProject: false,
  isMember: false,
  invited: false,
  signedUp: false,
  clientOfOwners: ["me"],
  linkedOwners: [],
  ...over,
});

test("a login a tool made for this owner's client may get the project's password", () => {
  assert.equal(loginOwner(facts()), "client");
  assert.equal(loginOwner(facts({ linkedOwners: ["me"] })), "client");
  assert.equal(loginOwner(facts({ clientOfOwners: [] })), "client");
});

test("another person's login is never the client's, whatever shows it", () => {
  const signs: Partial<LoginFacts>[] = [
    { ownsProject: true },
    { isMember: true },
    { invited: true },
    { signedUp: true },
    { clientOfOwners: ["me", "other"] },
    { linkedOwners: ["other"] },
    { linkedOwners: ["me", "other"] },
    { linkedOwners: [null] },
  ];
  for (const sign of signs) assert.equal(loginOwner(facts(sign)), "someone_else", JSON.stringify(sign));
});

test("a signed-up login this owner's project already opened stays usable, but not once the person uses the platform", () => {
  assert.equal(loginOwner(facts({ signedUp: true, linkedOwners: ["me"] })), "client");
  assert.equal(loginOwner(facts({ signedUp: true, linkedOwners: ["me"], isMember: true })), "someone_else");
});

test("the owner's own login is told apart", () => {
  assert.equal(loginOwner(facts({ loginId: "me", ownsProject: true })), "own");
});

test("a self sign-up is known by its metadata; a tool-made login has only email_verified", () => {
  assert.equal(isSignUp({ sub: "x", email: "a@b.example", email_verified: true }), true);
  assert.equal(isSignUp({ full_name: "A B", email_verified: true }), true);
  assert.equal(isSignUp({ email_verified: true }), false);
  assert.equal(isSignUp(null), false);
});

test("the tool's refusal is explained, and never shown raw", () => {
  const taken = "An account with this email already exists, and this password does not open it";
  assert.match(toolAccountProblem(403, taken), /already has a login with a different password.*Change password/);
  assert.match(toolAccountProblem(409, "This account is already linked to another project"), /another project/);
  assert.match(toolAccountProblem(400, "password must be 8–200 characters"), /8 to 200/);
  assert.match(toolAccountProblem(400, "Enter a valid email"), /email is not valid/);
  assert.match(toolAccountProblem(401, "Wrong or missing X-RevenueOS-Key"), /administrator/);
  assert.equal(toolAccountProblem(500, "secret detail"), "The tool could not create the account. Try again in a minute.");
  assert.equal(toolAccountProblem(502, undefined), "The tool could not create the account. Try again in a minute.");
});

test("a wrong-password refusal is plain on every tool call; other errors keep the tool's words", () => {
  assert.match(plainToolError("email/password did not authenticate for this account"), /Change password/);
  assert.match(plainToolError("An account with this email already exists, and this password does not open it"), /Change password/);
  assert.equal(plainToolError("Not enough credits"), "Not enough credits");
});
