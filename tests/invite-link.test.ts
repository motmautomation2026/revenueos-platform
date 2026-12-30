import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptInviteUrl, exactEmailPattern, sessionFromHash } from "../lib/invite-link";

test("the invitation email lands on our accept page, on the site it was sent from", () => {
  assert.equal(
    acceptInviteUrl("https://revenueosplatform.forgegrowth.agency/"),
    "https://revenueosplatform.forgegrowth.agency/accept-invite"
  );
});

test("the accept page reads the session Supabase puts after the #", () => {
  assert.deepEqual(sessionFromHash("#access_token=a.b.c&expires_in=3600&refresh_token=r1&token_type=bearer&type=invite"), {
    ok: true,
    accessToken: "a.b.c",
    refreshToken: "r1",
  });
});

test("an expired or used invitation says why, never signs in", () => {
  assert.deepEqual(sessionFromHash("#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired"), {
    ok: false,
    error: "Email link is invalid or has expired",
  });
  assert.deepEqual(sessionFromHash(""), { ok: false, error: "no invitation in the link" });
  assert.equal(sessionFromHash("#access_token=only").ok, false);
});

test("the email lookup is exact: _ and % are not wildcards", () => {
  assert.equal(exactEmailPattern("ravi_k@gmail.com"), "ravi\\_k@gmail.com");
  assert.equal(exactEmailPattern("a%b@x.in"), "a\\%b@x.in");
  assert.equal(exactEmailPattern("plain.name@x.com"), "plain.name@x.com");
});
