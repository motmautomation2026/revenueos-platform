"use server";

import { requireProject } from "@/lib/auth";
import { brainCustomerFor } from "@/lib/brain/read";
import { loadPseoCredentials, loadPseoEntry, type PseoEntryStatus } from "@/lib/brain/pseo";
import {
  psCreateProject,
  psEnsureAccount,
  psGeneratePlan,
  psPublish,
  type PsAccount,
} from "@/lib/brain/pseo-tool";

const NO_BRAIN = "This project is not linked to a Brain account yet.";
const NO_CREDS = "This project has no email/password set yet — add them in Accounts first.";
const UNREACHABLE = "Couldn't reach the pSEO tool. Check it's deployed and the key is set, then retry.";

/** Resolve the client_reference + the project's own email/password, after an ownership check. */
async function context(projectId: string): Promise<
  { ok: true; ref: string; email: string; password: string } | { ok: false; error: string }
> {
  await requireProject(projectId); // notFound() if the user doesn't own/belong to it
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ok: false, error: NO_BRAIN };
  const creds = await loadPseoCredentials(projectId);
  if (!creds.email || !creds.password) return { ok: false, error: NO_CREDS };
  return { ok: true, ref, email: creds.email, password: creds.password };
}

export type PsAccountResult = { ok: true; account: PsAccount } | { ok: false; error: string };

/** Owner-only: create/link the project's pSEO account from its own email + password. */
export async function ensurePseoAccount(input: unknown): Promise<PsAccountResult> {
  const { projectId } = (input ?? {}) as { projectId?: string };
  if (!projectId) return { ok: false, error: "Missing project." };
  const ctx = await context(projectId);
  if (!ctx.ok) return ctx;
  const account = await psEnsureAccount(ctx.ref, ctx.email, ctx.password);
  if (!account.known) return { ok: false, error: UNREACHABLE };
  if (!account.exists) return { ok: false, error: "The account couldn't be created — check the project's email/password." };
  return { ok: true, account };
}

export type PsCreateProjectActionResult = { ok: true; projectId: string; warnings: string[] } | { ok: false; error: string };

/** 'openai' is the default — the pSEO tool server currently has only OPENAI_API_KEY set. */
const AI_PROVIDERS = new Set(["openai", "claude"]);

/** Owner-only: create a pSEO project from the customer's existing website URL. */
export async function createPseoProject(input: unknown): Promise<PsCreateProjectActionResult> {
  const { projectId, websiteUrl, companyName, aiProvider } = (input ?? {}) as {
    projectId?: string;
    websiteUrl?: string;
    companyName?: string;
    aiProvider?: string;
  };
  if (!projectId) return { ok: false, error: "Missing project." };
  const cleanUrl = (websiteUrl ?? "").trim();
  if (!/^https?:\/\/[^\s.]+\.[^\s]+/i.test(cleanUrl)) {
    return { ok: false, error: "Enter the full website URL, e.g. https://acme.com." };
  }
  const provider = AI_PROVIDERS.has((aiProvider ?? "").trim()) ? (aiProvider as string).trim() : "openai";
  const ctx = await context(projectId);
  if (!ctx.ok) return ctx;

  const r = await psCreateProject({
    clientRef: ctx.ref,
    email: ctx.email,
    password: ctx.password,
    websiteUrl: cleanUrl,
    companyName: (companyName ?? "").trim() || undefined,
    aiProvider: provider,
  });
  if (!r.ok || !r.projectId) return { ok: false, error: r.error ?? "Couldn't create the project." };
  return { ok: true, projectId: r.projectId, warnings: r.warnings };
}

export type PsSimpleResult = { ok: true } | { ok: false; error: string };

/** Owner-only: generate a content plan (keyword entries) for a pSEO project. */
export async function generatePseoPlan(input: unknown): Promise<PsSimpleResult> {
  const { projectId, targetProjectId } = (input ?? {}) as { projectId?: string; targetProjectId?: string };
  if (!projectId || !targetProjectId) return { ok: false, error: "Missing project or pSEO site." };
  const ctx = await context(projectId);
  if (!ctx.ok) return ctx;
  const r = await psGeneratePlan({ clientRef: ctx.ref, email: ctx.email, password: ctx.password, projectId: targetProjectId });
  if (!r.ok) return { ok: false, error: r.error ?? "Couldn't generate the plan." };
  return { ok: true };
}

/** Owner-only: generate + publish one planned entry (async; poll its status). */
export async function publishPseoEntry(input: unknown): Promise<PsSimpleResult> {
  const { projectId, targetProjectId, entryId, regenerate } = (input ?? {}) as {
    projectId?: string;
    targetProjectId?: string;
    entryId?: string;
    regenerate?: boolean;
  };
  if (!projectId || !targetProjectId || !entryId) return { ok: false, error: "Missing project, site, or page." };
  const ctx = await context(projectId);
  if (!ctx.ok) return ctx;
  const r = await psPublish({
    clientRef: ctx.ref,
    email: ctx.email,
    password: ctx.password,
    projectId: targetProjectId,
    entryId,
    regenerate: regenerate === true,
  });
  if (!r.ok) return { ok: false, error: r.error ?? "Couldn't publish the page." };
  return { ok: true };
}

export type PsEntryStatusResult = { ok: true; status: PseoEntryStatus } | { ok: false; error: string };

/** Owner-only: poll one entry's live publish status (for the progress display). */
export async function pollPseoEntry(input: unknown): Promise<PsEntryStatusResult> {
  const { projectId, entryId } = (input ?? {}) as { projectId?: string; entryId?: string };
  if (!projectId || !entryId) return { ok: false, error: "Missing project or page." };
  await requireProject(projectId);
  const status = await loadPseoEntry(projectId, entryId);
  return { ok: true, status };
}
