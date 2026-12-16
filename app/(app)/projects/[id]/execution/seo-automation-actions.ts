"use server";

import { requireProject } from "@/lib/auth";
import {
  advanceSeoAutomation,
  approveSeoLanding,
  retrySeoAutomation,
  setSeoAutomationEnabled,
  type SeoAutomationResult,
} from "@/lib/brain/seo-automation-store";

// Server actions for the one-approval auto build+publish panel on the Execution page. Owner-only: a
// member can view the project but only its owner may run the automation (it publishes public pages).
// Each returns the fresh SeoAutomationView so the client updates in place without a full reload.

const DENIED: SeoAutomationResult = { ok: false, error: "Only the project owner can do that." };
const MISSING: SeoAutomationResult = { ok: false, error: "Missing project." };

/** Resolve + owner-check the project id from the action input, or null-ish results. */
async function owned(projectId: unknown): Promise<{ ok: true; id: string } | { ok: false; result: SeoAutomationResult }> {
  if (typeof projectId !== "string" || !projectId) return { ok: false, result: MISSING };
  const { user, project } = await requireProject(projectId); // 404s if no access at all
  if (project.owner_id !== user.id) return { ok: false, result: DENIED };
  return { ok: true, id: projectId };
}

/** Perform the next step / poll the current state. */
export async function tickSeoAutomation(input: unknown): Promise<SeoAutomationResult> {
  const { projectId } = (input ?? {}) as { projectId?: string };
  const g = await owned(projectId);
  return g.ok ? advanceSeoAutomation(g.id) : g.result;
}

/** Turn auto-build on or off. */
export async function enableSeoAutomation(input: unknown): Promise<SeoAutomationResult> {
  const { projectId, enabled } = (input ?? {}) as { projectId?: string; enabled?: boolean };
  const g = await owned(projectId);
  return g.ok ? setSeoAutomationEnabled(g.id, enabled === true) : g.result;
}

/** The single human gate: approve the built landing page for publishing. */
export async function approveSeoAutomation(input: unknown): Promise<SeoAutomationResult> {
  const { projectId } = (input ?? {}) as { projectId?: string };
  const g = await owned(projectId);
  return g.ok ? approveSeoLanding(g.id) : g.result;
}

/** Clear the last error and try again. */
export async function retrySeoAutomationAction(input: unknown): Promise<SeoAutomationResult> {
  const { projectId } = (input ?? {}) as { projectId?: string };
  const g = await owned(projectId);
  return g.ok ? retrySeoAutomation(g.id) : g.result;
}
