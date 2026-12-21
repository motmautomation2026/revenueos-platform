import assert from "node:assert/strict";
import { test } from "node:test";
import { planningStep, since, standing } from "../lib/brain/portfolio";

const now = Date.parse("2026-12-21T12:00:00Z");
const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
const run = (over = {}) => ({ status: "running" as const, allDone: false, lastActivity: ago(1), ...over });

test("something that waits for a person wins over everything else", () => {
  const needs = [{ title: "Start the calls?", since: ago(240) }, { title: "x", since: ago(1) }];
  assert.deepEqual(standing({ status: "plan_ready", needs, run: run() }, now), {
    state: "person", label: "Start the calls?", line: "Waiting 10 days · 1 more question",
  });
  assert.equal(standing({ status: "plan_ready", needs: [{ title: "x", since: null }], run: null }, now).line, "");
});

test("a running month that has not moved for a day is said out loud, unless its work is done", () => {
  assert.equal(standing({ status: "plan_ready", needs: [], run: run() }, now).line, "Last activity 60 min ago".replace("60 min", "1 h"));
  assert.equal(standing({ status: "plan_ready", needs: [], run: run({ lastActivity: ago(72) }) }, now).quiet, true);
  assert.equal(standing({ status: "plan_ready", needs: [], run: run({ lastActivity: ago(72), allDone: true }) }, now).quiet, undefined);
});

test("finished, stopped, ready to start and still planning", () => {
  assert.equal(standing({ status: "plan_ready", needs: [], run: run({ status: "done" }) }, now).label, "Month finished");
  assert.equal(standing({ status: "plan_ready", needs: [], run: run({ status: "stopped" }) }, now).label, "Stopped");
  assert.equal(standing({ status: "plan_ready", needs: [], run: null }, now).label, "Ready to start");
  assert.equal(standing({ status: "plan_ready", needs: [], planningMonth: true, run: null }, now).label, "Planning the month");
  assert.equal(standing({ status: "plan_running", needs: [], run: null }, now).label, "Writing plan");
  assert.deepEqual(planningStep("checklist_ready"), { done: 1, text: "Step 2 of 3: Checklist" });
  assert.equal(since(null, now), "");
});
