import assert from "node:assert/strict";
import { test } from "node:test";
import { checkUser, safeNext } from "../lib/auth-check";

type Answer = { data: { user: string | null }; error: { status?: number } | null };
const client = (...answers: Answer[]) => {
  let calls = 0;
  return { auth: { getUser: async () => answers[Math.min(calls++, answers.length - 1)] }, calls: () => calls };
};
const ok: Answer = { data: { user: "u" }, error: null };
const failed = (status?: number): Answer => ({ data: { user: null }, error: { status } });

test("one lost connection does not sign anyone out", async () => {
  for (const status of [undefined, 0, 429, 503]) {
    assert.deepEqual(await checkUser(client(failed(status), ok), [0, 0]), { user: "u", unreachable: false });
  }
});

test("a session that is not valid is signed out at once, without asking again", async () => {
  for (const status of [400, 401, 403]) {
    const c = client(failed(status), ok);
    assert.deepEqual(await checkUser(c, [0, 0]), { user: null, unreachable: false });
    assert.equal(c.calls(), 1);
  }
});

test("no answer at all is reported as such, never as a user", async () => {
  const c = client(failed(0));
  assert.deepEqual(await checkUser(c, [0, 0]), { user: null, unreachable: true });
  assert.equal(c.calls(), 3);
});

test("after signing in: back to the same page, never to another site", () => {
  assert.equal(safeNext("/projects/1/execution/email?run=a"), "/projects/1/execution/email?run=a");
  for (const bad of [undefined, "", "https://evil.test", "//evil.test", "/\\evil.test", "/x/..//evil.test", "/login?next=/a", "/api/x", ["/a"]]) {
    assert.equal(safeNext(bad), "/projects", String(bad));
  }
  assert.equal(safeNext("/reset-password"), "/reset-password");
});
