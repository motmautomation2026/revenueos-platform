import { test } from "node:test";
import assert from "node:assert/strict";
import { waAccountError } from "../lib/brain/whatsapp-tool";

test("waAccountError: email already used by another project is said in plain words", () => {
  const plain = "This login email already has a WhatsApp account from another project.";
  assert.equal(waAccountError(403, "An account with this email already exists, and this password does not open it"), plain);
  assert.equal(waAccountError(409, "This account is already linked to another project"), plain);
});

test("waAccountError: other refusals keep the tool's message and status", () => {
  assert.equal(waAccountError(400, "Enter a valid email"), "Enter a valid email (HTTP 400).");
  assert.equal(waAccountError(500, undefined), "The WhatsApp tool refused to create the account (HTTP 500).");
});
