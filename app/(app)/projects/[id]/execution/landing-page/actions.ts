"use server";

import { requireProject } from "@/lib/auth";
import { brainCustomerFor } from "@/lib/brain/read";
import { loadLandingCredentials, loadLandingGeneration, type LpGenerationStatus } from "@/lib/brain/landingpage";
import {
  lpAddDomain,
  lpDeleteDomain,
  lpEnsureAccount,
  lpGenerate,
  lpPreview,
  lpPublish,
  lpVerifyDomain,
  type LpAccount,
  type LpDnsInstruction,
} from "@/lib/brain/landingpage-tool";

export type LpAccountResult = { ok: true; account: LpAccount } | { ok: false; error: string };

/** Owner-only: create/link the project's Landing Page account from its own email + password. */
export async function ensureLandingAccount(input: unknown): Promise<LpAccountResult> {
  const { projectId } = (input ?? {}) as { projectId?: string };
  if (!projectId) return { ok: false, error: "Missing project." };
  await requireProject(projectId); // notFound() if the user doesn't own/belong to it
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ok: false, error: "This project is not linked to a Brain account yet." };
  const creds = await loadLandingCredentials(projectId);
  if (!creds.email || !creds.password) {
    return { ok: false, error: "This project has no email/password set yet — add them in Accounts first." };
  }
  const account = await lpEnsureAccount(ref, creds.email, creds.password);
  if (!account.known) {
    return { ok: false, error: "Couldn't reach the Landing Page tool. Check it's deployed and the key is set, then retry." };
  }
  if (!account.exists) return { ok: false, error: "The account couldn't be created — check the project's email/password." };
  return { ok: true, account };
}

export type LpGenerateActionResult =
  | { ok: true; generationId: string | null; projectId: string | null }
  | { ok: false; error: string };

/** Owner-only: start a landing-page build (new) or change an existing page (update). */
export async function generateLandingPage(input: unknown): Promise<LpGenerateActionResult> {
  const { projectId, prompt, companyName, websiteUrl, theme, mode, targetProjectId } = (input ?? {}) as {
    projectId?: string;
    prompt?: string;
    companyName?: string;
    websiteUrl?: string;
    theme?: string;
    mode?: string;
    targetProjectId?: string;
  };
  if (!projectId) return { ok: false, error: "Missing project." };
  const cleanPrompt = (prompt ?? "").trim();
  if (cleanPrompt.length < 10) return { ok: false, error: "Describe the landing page in a bit more detail (at least a sentence)." };

  await requireProject(projectId);
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ok: false, error: "This project is not linked to a Brain account yet." };
  const creds = await loadLandingCredentials(projectId);
  if (!creds.email || !creds.password) {
    return { ok: false, error: "This project has no email/password set yet — add them in Accounts first." };
  }

  const isUpdate = mode === "update" && !!(targetProjectId ?? "").trim();
  if (!isUpdate && !(companyName ?? "").trim()) return { ok: false, error: "Enter the company name for a new landing page." };

  const r = await lpGenerate({
    clientRef: ref,
    email: creds.email,
    password: creds.password,
    prompt: cleanPrompt,
    mode: isUpdate ? "update" : "new",
    projectId: isUpdate ? (targetProjectId as string).trim() : undefined,
    companyName: (companyName ?? "").trim() || undefined,
    websiteUrl: (websiteUrl ?? "").trim() || undefined,
    theme: (theme ?? "").trim() || undefined,
    leadEmail: creds.email,
  });
  if (!r.ok) return { ok: false, error: r.error ?? "Couldn't start the build." };
  return { ok: true, generationId: r.generationId, projectId: r.projectId };
}

export type LpPublishActionResult = { ok: true } | { ok: false; error: string };

/** Owner-only: push a built (preview_ready) page live. */
export async function publishLandingPage(input: unknown): Promise<LpPublishActionResult> {
  const { projectId, generationId } = (input ?? {}) as { projectId?: string; generationId?: string };
  if (!projectId || !generationId) return { ok: false, error: "Missing project or build." };
  await requireProject(projectId);
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ok: false, error: "This project is not linked to a Brain account yet." };
  const creds = await loadLandingCredentials(projectId);
  if (!creds.email || !creds.password) {
    return { ok: false, error: "This project has no email/password set yet — add them in Accounts first." };
  }
  const r = await lpPublish(ref, creds.email, creds.password, generationId);
  if (!r.ok) return { ok: false, error: r.error ?? "Couldn't publish the page." };
  return { ok: true };
}

export type LpPreviewActionResult = { ok: true; url: string; available: boolean } | { ok: false; error: string };

/** Owner-only: mint a short-lived preview URL for a built page (before it is published). */
export async function previewLandingPage(input: unknown): Promise<LpPreviewActionResult> {
  const { projectId, targetProjectId } = (input ?? {}) as { projectId?: string; targetProjectId?: string };
  if (!projectId || !targetProjectId) return { ok: false, error: "Missing project or page." };
  await requireProject(projectId);
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ok: false, error: "This project is not linked to a Brain account yet." };
  const r = await lpPreview(ref, targetProjectId);
  if (!r.ok || !r.url) return { ok: false, error: r.error ?? "Couldn't open a preview." };
  return { ok: true, url: r.url, available: r.available };
}

export type LpAddDomainResult = { ok: true; instructions: LpDnsInstruction | null } | { ok: false; error: string };

/** Owner-only: connect a custom domain to one landing page. Returns the DNS record to set. */
export async function addCustomDomain(input: unknown): Promise<LpAddDomainResult> {
  const { projectId, targetProjectId, domain } = (input ?? {}) as {
    projectId?: string;
    targetProjectId?: string;
    domain?: string;
  };
  if (!projectId || !targetProjectId) return { ok: false, error: "Missing project or page." };
  const cleanDomain = (domain ?? "").trim().toLowerCase();
  if (!cleanDomain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(cleanDomain)) {
    return { ok: false, error: "Enter a valid domain, e.g. acme.com or www.acme.com." };
  }
  await requireProject(projectId);
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ok: false, error: "This project is not linked to a Brain account yet." };
  const creds = await loadLandingCredentials(projectId);
  if (!creds.email || !creds.password) {
    return { ok: false, error: "This project has no email/password set yet — add them in Accounts first." };
  }
  const r = await lpAddDomain(ref, creds.email, creds.password, targetProjectId, cleanDomain);
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, instructions: r.instructions };
}

export type LpSimpleResult = { ok: true; status?: string } | { ok: false; error: string };

/** Owner-only: run a DNS check for one custom domain (activates HTTPS on success). */
export async function verifyCustomDomain(input: unknown): Promise<LpSimpleResult> {
  const { projectId, domainId } = (input ?? {}) as { projectId?: string; domainId?: string };
  if (!projectId || !domainId) return { ok: false, error: "Missing project or domain." };
  await requireProject(projectId);
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ok: false, error: "This project is not linked to a Brain account yet." };
  const creds = await loadLandingCredentials(projectId);
  if (!creds.email || !creds.password) {
    return { ok: false, error: "This project has no email/password set yet — add them in Accounts first." };
  }
  const r = await lpVerifyDomain(ref, creds.email, creds.password, domainId);
  if (!r.ok) return { ok: false, error: r.error ?? "Couldn't verify the domain." };
  return { ok: true, status: r.status };
}

/** Owner-only: disconnect a custom domain. */
export async function deleteCustomDomain(input: unknown): Promise<LpSimpleResult> {
  const { projectId, domainId } = (input ?? {}) as { projectId?: string; domainId?: string };
  if (!projectId || !domainId) return { ok: false, error: "Missing project or domain." };
  await requireProject(projectId);
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ok: false, error: "This project is not linked to a Brain account yet." };
  const creds = await loadLandingCredentials(projectId);
  if (!creds.email || !creds.password) {
    return { ok: false, error: "This project has no email/password set yet — add them in Accounts first." };
  }
  const r = await lpDeleteDomain(ref, creds.email, creds.password, domainId);
  if (!r.ok) return { ok: false, error: r.error ?? "Couldn't remove the domain." };
  return { ok: true };
}

export type LpStatusResult = { ok: true; status: LpGenerationStatus } | { ok: false; error: string };

/** Owner-only: poll one build's live stage (for the progress display). */
export async function pollLandingGeneration(input: unknown): Promise<LpStatusResult> {
  const { projectId, generationId } = (input ?? {}) as { projectId?: string; generationId?: string };
  if (!projectId || !generationId) return { ok: false, error: "Missing project or build." };
  await requireProject(projectId);
  const status = await loadLandingGeneration(projectId, generationId);
  return { ok: true, status };
}
