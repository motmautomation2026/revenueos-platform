import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { credentialsKey, decryptSecret, encryptSecret } from "../lib/credentials-crypto";
import { isCredentialQuestion, mergeCallSecrets, smtpBlock, withStoredSecrets } from "../lib/credentials";

// The shared test vector: brain/credentials_crypto.py has the same three values.
const VECTOR_KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
const VECTOR_TEXT = '{"password":"s3cret"}';
const VECTOR_TOKEN = "v1.oKGio6Slpqeoqaqr.7DOmnKeYJGJJpvLdWw06RA.nToMTDa4ddAQAaXpJQnzvQLJLTLv";

test("the shared vector: the platform and the Brain encrypt the same way", () => {
  const key = credentialsKey(VECTOR_KEY)!;
  const iv = Buffer.from(Array.from({ length: 12 }, (_, i) => 0xa0 + i));
  assert.equal(encryptSecret(VECTOR_TEXT, key, iv), VECTOR_TOKEN);
  assert.equal(decryptSecret(VECTOR_TOKEN, key), VECTOR_TEXT);
  const brain = readFileSync("brain/credentials_crypto.py", "utf8");
  for (const value of [VECTOR_KEY, VECTOR_TOKEN]) assert.ok(brain.includes(value), "the Brain's selftest has the same vector");
});

test("a random IV round-trips; a wrong key, a changed value or plain text is refused", () => {
  const key = credentialsKey(VECTOR_KEY)!;
  const token = encryptSecret("pässwörd", key);
  assert.notEqual(token, encryptSecret("pässwörd", key), "a new IV every time");
  assert.equal(decryptSecret(token, key), "pässwörd");
  assert.throws(() => decryptSecret(VECTOR_TOKEN, Buffer.alloc(32)));
  assert.throws(() => decryptSecret(VECTOR_TOKEN.slice(0, -1) + (VECTOR_TOKEN.endsWith("w") ? "x" : "w"), key));
  assert.throws(() => decryptSecret("s3cret", key));
});

test("no key, a short key or junk = not configured (never a crash)", () => {
  assert.equal(credentialsKey(""), null);
  assert.equal(credentialsKey(undefined), null);
  assert.equal(credentialsKey(Buffer.alloc(16).toString("base64")), null);
  assert.equal(credentialsKey("not a key"), null);
});

test("the smtp block is what the Brain sends the email tool", () => {
  const mailbox = { name: " Acme Sales ", email: "Sales@Acme.com ", host: "smtp.acme.com", security: "SSL/TLS (port 465)", imapHost: "imap.acme.com" };
  assert.deepEqual(smtpBlock(mailbox, "pw"), {
    host: "smtp.acme.com",
    port: 465,
    security_mode: "IMPLICIT_TLS",
    username: "sales@acme.com",
    password: "pw",
    email_address: "sales@acme.com",
    sender_display_name: "Acme Sales",
    imap_host: "imap.acme.com",
    imap_port: 993,
    imap_security_mode: "IMPLICIT_TLS",
  });
  assert.equal("imap_host" in smtpBlock({ ...mailbox, imapHost: "" }, "pw"), false);
});

test("call secrets: a value sets, null clears, missing keeps; the store wins over the old column", () => {
  const saved = { calls_user_password: "old-pw", calls_vobiz_auth_token: "old-tok" };
  assert.deepEqual(mergeCallSecrets(saved, { calls_vobiz_auth_token: "new" }), { calls_user_password: "old-pw", calls_vobiz_auth_token: "new" });
  assert.deepEqual(mergeCallSecrets(saved, { calls_user_password: null, calls_vobiz_auth_token: "" }), { calls_vobiz_auth_token: "old-tok" });
  const row = { calls_user_password: "plain", calls_vobiz_auth_token: "plain-tok", calls_did: "+91" };
  assert.deepEqual(withStoredSecrets(row, { calls_vobiz_auth_token: "stored" }), { ...row, calls_vobiz_auth_token: "stored" });
  assert.equal(withStoredSecrets(row, null), row);
  assert.deepEqual(withStoredSecrets(null, { calls_user_password: "s" }), { calls_user_password: "s" });
});

test("credential questions are recognised; ordinary ones are not", () => {
  for (const q of [
    "What is the SMTP password (or app password) of that mailbox?",
    "Which sender name should prospects see?",
    "What is the IMAP host?",
    "Should each email be personalised for its recipient?",
    "Share the login details for your CRM",
  ]) assert.ok(isCredentialQuestion({ category: "Setup", question: q }), q);
  assert.ok(isCredentialQuestion({ category: "Email sender setup", question: "Anything?" }));
  for (const q of ["What is your website?", "Who receives hot leads?", "Average order value in ₹?", "Which cities do you serve?"])
    assert.ok(!isCredentialQuestion({ category: "Business basics", question: q }), q);
});

test("every link to the Credentials tab uses the real route", async () => {
  const { existsSync, readdirSync } = await import("node:fs");
  const { credentialsHref } = await import("../lib/credentials");
  assert.equal(credentialsHref("p1"), "/projects/p1/credentials");
  assert.ok(existsSync("app/(app)/projects/[id]/credentials/page.tsx"));
  // No hand-built credentials hrefs (the execution page once linked /execution/credentials: a 404).
  const files = ["app", "components", "lib"].flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => `${dir}/${f.replaceAll("\\", "/")}`),
  );
  const handBuilt = files.filter((f) => f !== "lib/credentials.ts" && /(\}|\/projects\/[^/"'`]*)\/credentials[`"'?#]/.test(readFileSync(f, "utf8")));
  assert.deepEqual(handBuilt, []);
});

test("Test & connect saves the email-tool link only when it is missing; a reused account is never changed", async () => {
  const { emailAccountLink } = await import("../lib/credentials");
  assert.deepEqual(emailAccountLink(null, "quickicp-7d996e", "quickicp@gmail.com"), {
    email_client_reference: "quickicp-7d996e",
    email_user_email: "quickicp@gmail.com",
  });
  assert.deepEqual(emailAccountLink({ email_client_reference: " ", email_user_email: "ops@x.co" }, "k", "login@x.co"), {
    email_client_reference: "k",
    email_user_email: "ops@x.co",
  });
  assert.equal(emailAccountLink({ email_client_reference: "k", email_user_email: "ops@x.co" }, "k", "l@x.co"), null);
  assert.equal(emailAccountLink({ email_client_reference: "other-project", email_user_email: null }, "k", "l@x.co"), null);
  assert.equal(emailAccountLink(null, "", "l@x.co"), null);
});

test("Test & connect sends the email-tool identity the Brain's launch sends (QuickICP, 15 Dec 409)", async () => {
  const { emailAccountIdentity } = await import("../lib/credentials");
  const project = { customer_name: " quickicp ", customer_email: "NaitikP666@gmail.com", brain_customer_key: "quickicp-7d996e" };
  const account = { email_client_reference: "quickicp-7d996e", email_user_email: "naitikp666@gmail.com" };
  // brain/run_for.py selftest expects these same values from environment_for -> the launch's `user` block.
  const quickicp = { reference: "quickicp-7d996e", email: "naitikp666@gmail.com", workspace_name: "quickicp", role: "ADMIN" };
  assert.deepEqual(emailAccountIdentity(project, account, []), quickicp);
  assert.deepEqual(emailAccountIdentity(project, null, []), quickicp, "first Test & connect: the project's own values");
  // Stored values win, so a renamed project or edited customer email still matches the existing account.
  assert.deepEqual(
    emailAccountIdentity({ ...project, customer_name: "QuickICP Inc", customer_email: "new@x.co" }, account, [
      { public: null },
      { public: { workspaceName: "quickicp" } },
    ]),
    quickicp
  );
  // A reused account with no stored name: "" (the launch's legacy default), never this project's name.
  assert.equal(emailAccountIdentity(project, { email_client_reference: "other-co" }, []).workspace_name, "");
  const brain = readFileSync("brain/run_for.py", "utf8");
  assert.ok(brain.includes('("quickicp-7d996e", "naitikp666@gmail.com", "quickicp")'), "the Brain's selftest has the same identity");
});
