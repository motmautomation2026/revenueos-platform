"use server";

import { requireProject } from "@/lib/auth";
import { brainCustomerFor } from "@/lib/brain/read";
import { loadLandingCredentials } from "@/lib/brain/landingpage";
import { pseoPlan, pseoPublish } from "@/lib/brain/pseo-tool";

type Creds = { ref: string; email: string; password: string };

/** Shared: owner-check + resolve the project's Brain ref and its own email/password. */
async function resolve(projectId: string | undefined): Promise<{ ok: true; creds: Creds } | { ok: false; error: string }> {
  if (!projectId) return { ok: false, error: "Missing project." };
  await requireProject(projectId); // notFound() if the user doesn't own/belong to it
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ok: false, error: "This project is not linked to a Brain account yet." };
  const creds = await loadLandingCredentials(projectId);
  if (!creds.email || !creds.password) {
    return { ok: false, error: "This project has no email/password set yet — set up the Landing Page account first." };
  }
  return { ok: true, creds: { ref, email: creds.email, password: creds.password } };
}

export type PseoPlanActionResult = { ok: true; entryCount?: number } | { ok: false; error: string };

/** Owner-only: generate a content plan (keyword entries) for one landing-page site. */
export async function planSeoPages(input: unknown): Promise<PseoPlanActionResult> {
  const { projectId, landingProjectId } = (input ?? {}) as { projectId?: string; landingProjectId?: string };
  if (!landingProjectId) return { ok: false, error: "Pick a landing page to plan SEO pages for." };
  const r = await resolve(projectId);
  if (!r.ok) return r;
  const res = await pseoPlan(r.creds.ref, r.creds.email, r.creds.password, landingProjectId);
  if (!res.ok) return { ok: false, error: res.error ?? "Couldn't plan the pages." };
  return { ok: true, entryCount: res.entryCount };
}

export type PseoPublishActionResult = { ok: true; liveUrl?: string | null } | { ok: false; error: string };

/** Owner-only: generate + publish one planned SEO page live. Long-running. */
export async function publishSeoEntry(input: unknown): Promise<PseoPublishActionResult> {
  const { projectId, landingProjectId, entryId } = (input ?? {}) as {
    projectId?: string;
    landingProjectId?: string;
    entryId?: string;
  };
  if (!landingProjectId || !entryId) return { ok: false, error: "Missing page or entry." };
  const r = await resolve(projectId);
  if (!r.ok) return r;
  const res = await pseoPublish(r.creds.ref, r.creds.email, r.creds.password, landingProjectId, entryId);
  if (!res.ok) return { ok: false, error: res.error ?? "Couldn't publish the page." };
  return { ok: true, liveUrl: res.liveUrl };
}
