import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { before, test } from "node:test";

// The tests run with the server's React, which cannot load the browser build of next/navigation: use Next's own
// server build of it (the same redirect and rethrow).
const load = createRequire(__filename);
const navigation = load("next/dist/client/components/navigation.react-server") as typeof import("next/navigation");

let lib: typeof import("../lib/answered");
before(async () => {
  const path = load.resolve("next/navigation");
  load.cache[path] = { id: path, filename: path, loaded: true, exports: navigation } as NodeJS.Module;
  lib = await import("../lib/answered");
});

test("an answer passes through; a lost connection is a refusal, not a crash", async () => {
  const { answered, MAYBE_STARTED, NO_ANSWER } = lib;
  assert.deepEqual(await answered(Promise.resolve({ ok: true, id: 1 })), { ok: true, id: 1 });
  assert.deepEqual(await answered(Promise.reject(new TypeError("Failed to fetch"))), { ok: false, error: NO_ANSWER });
  assert.deepEqual(await answered(Promise.reject(new Error("x")), MAYBE_STARTED), { ok: false, error: MAYBE_STARTED });
});

test("a redirect to the login page still redirects", async () => {
  const signedOut = async (): Promise<{ ok: boolean }> => navigation.redirect("/login");
  await assert.rejects(lib.answered(signedOut()), /NEXT_REDIRECT/);
});
