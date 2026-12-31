import assert from "node:assert/strict";
import { test } from "node:test";
import { planningNextStep, sameEmailWarning, type ProjectStatus } from "../lib/projects";

test("the overview says what a person has to do next on a project being planned", () => {
  assert.deepEqual(planningNextStep("draft"), { label: "Upload the handover and proposal", path: "upload" });
  assert.deepEqual(planningNextStep("checklist_ready"), { label: "Fill in and submit the checklist", path: "checklist" });
  assert.deepEqual(planningNextStep("checklist_submitted"), { label: "Generate the GTM plan", path: "plan" });
  assert.deepEqual(planningNextStep("plan_blocked"), { label: "Answer the plan's questions", path: "plan" });
  assert.deepEqual(planningNextStep("failed"), { label: "Resume the plan", path: "plan" });
});

test("nothing is asked while RevenueOS is working, or once the plan is ready (the Brain asks then)", () => {
  for (const status of ["checklist_generating", "plan_running", "plan_ready"] as ProjectStatus[]) {
    assert.equal(planningNextStep(status), null, status);
  }
});

test("project type: client by default; an own product needs its sign-up link (http/https)", async () => {
  const { newProjectSchema, editProjectSchema } = await import("../lib/validation");
  const base = { clientName: "QuickICP", clientEmail: "ops@quickicp.example", clientPassword: "longenough" };
  assert.equal(newProjectSchema.safeParse({ ...base, projectType: "client" }).success, true);
  assert.equal(newProjectSchema.safeParse({ ...base, projectType: "own_product" }).success, false);
  assert.equal(newProjectSchema.safeParse({ ...base, projectType: "own_product", signupUrl: "javascript:alert(1)" }).success, false);
  assert.equal(editProjectSchema.safeParse({ ...base, projectType: "own_product", signupUrl: "https://quickicp.example/s" }).success, true);
  assert.equal(newProjectSchema.safeParse({ ...base, projectType: "agency" }).success, false);
});

test("a client email already on another project warns, naming only the owner's own project", () => {
  assert.match(sameEmailWarning("TechNova Solutions"), /already used by “TechNova Solutions”/);
  assert.match(sameEmailWarning(null), /already used by another person's project/);
  assert.match(sameEmailWarning(null), /continue if it is the same client/);
});
