"use server";

import { requireProject } from "@/lib/auth";
import { brainCustomerFor } from "@/lib/brain/read";
import { loadPseoCredentials, loadPseoEntry, loadPseoLandingOptions, type PseoEntryStatus } from "@/lib/brain/pseo";
import {
  psConnectPublishTarget,
  psCreateProject,
  psEnsureAccount,
  psGeneratePlan,
  psPublish,
  psVerifyPublishTarget,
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

/**
 * Owner-only: create an SEO site that publishes ONTO a landing page built here, wired end-to-end.
 *
 * One click does what the manual URL + GitHub-target flow does, but with nothing to type: it reads
 * the landing page the user picked (server-side authority — never trusts a client-sent owner/repo),
 * creates the pSEO project from the landing's live URL, then connects a verified `github` publish
 * target carrying the landing's own repo + the deploy-service slug/appDir, so each published page is
 * committed to that repo and the site is redeployed through the shared VPS deploy service. The
 * GitHub write token is the shared one held in env (PSEO_SITES_GITHUB_TOKEN) — no per-customer
 * credential. If the project is created but the target can't be connected, the project is still
 * returned (with a warning) so the user can finish it from the Publishing card.
 */
export async function createPseoOnLanding(input: unknown): Promise<PsCreateProjectActionResult> {
  const { projectId, landingId, aiProvider } = (input ?? {}) as {
    projectId?: string;
    landingId?: string;
    aiProvider?: string;
  };
  if (!projectId) return { ok: false, error: "Missing project." };
  if (!landingId) return { ok: false, error: "Pick a landing page to build onto." };
  const provider = AI_PROVIDERS.has((aiProvider ?? "").trim()) ? (aiProvider as string).trim() : "openai";
  const ctx = await context(projectId);
  if (!ctx.ok) return ctx;

  const landings = await loadPseoLandingOptions(projectId);
  const landing = landings.find((l) => l.id === landingId);
  if (!landing) return { ok: false, error: "That landing page is no longer available — refresh and try again." };

  const created = await psCreateProject({
    clientRef: ctx.ref,
    email: ctx.email,
    password: ctx.password,
    websiteUrl: landing.liveUrl,
    companyName: landing.companyName ?? undefined,
    aiProvider: provider,
  });
  if (!created.ok || !created.projectId) return { ok: false, error: created.error ?? "Couldn't create the SEO site." };

  const warnings = [...created.warnings];
  const token = (process.env.PSEO_SITES_GITHUB_TOKEN ?? "").trim();
  if (!token) {
    warnings.push(
      "The SEO site was created, but the shared publishing token isn't set on the server (PSEO_SITES_GITHUB_TOKEN), so it can't go live yet. Connect publishing below once it's set."
    );
    return { ok: true, projectId: created.projectId, warnings };
  }

  const connect = await psConnectPublishTarget({
    clientRef: ctx.ref,
    email: ctx.email,
    password: ctx.password,
    projectId: created.projectId,
    method: "github",
    config: { owner: landing.owner, repo: landing.repo, deploySlug: landing.id, deployAppDir: landing.appDir },
    token,
  });
  if (!connect.ok) {
    warnings.push(
      `The SEO site was created, but connecting publishing to ${landing.owner}/${landing.repo} failed: ${connect.error}. Fix it from the Publishing card below.`
    );
  }
  return { ok: true, projectId: created.projectId, warnings };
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

/**
 * Owner-only: connect an EXISTING SEO site's publishing to a landing page built here — the same
 * wiring createPseoOnLanding() does, but for a site that already exists (e.g. one added via the
 * website-URL path). The server resolves the landing's repo/slug/appDir (never trusts client input)
 * and injects the shared GitHub token from env, so there's nothing to type and no credential in the
 * browser. Publishing then commits to the landing's repo and redeploys it through the shared service.
 */
export async function connectLandingTarget(input: unknown): Promise<PsSimpleResult> {
  const { projectId, targetProjectId, landingId } = (input ?? {}) as {
    projectId?: string;
    targetProjectId?: string;
    landingId?: string;
  };
  if (!projectId || !targetProjectId) return { ok: false, error: "Missing project or site." };
  if (!landingId) return { ok: false, error: "Pick a landing page to publish onto." };
  const ctx = await context(projectId);
  if (!ctx.ok) return ctx;

  const landing = (await loadPseoLandingOptions(projectId)).find((l) => l.id === landingId);
  if (!landing) return { ok: false, error: "That landing page is no longer available — refresh and try again." };

  const token = (process.env.PSEO_SITES_GITHUB_TOKEN ?? "").trim();
  if (!token) {
    return { ok: false, error: "The shared publishing token isn't set on the server (PSEO_SITES_GITHUB_TOKEN). Set it, then try again." };
  }

  const r = await psConnectPublishTarget({
    clientRef: ctx.ref,
    email: ctx.email,
    password: ctx.password,
    projectId: targetProjectId,
    method: "github",
    config: { owner: landing.owner, repo: landing.repo, deploySlug: landing.id, deployAppDir: landing.appDir },
    token,
  });
  if (!r.ok) return { ok: false, error: r.error ?? "Couldn't connect publishing to that landing page." };
  return { ok: true };
}

const PUBLISH_METHODS = new Set(["github", "nextjs", "vercel", "vps", "wordpress"]);

function readTargetInput(input: unknown) {
  const { projectId, targetProjectId, method, config, token } = (input ?? {}) as {
    projectId?: string;
    targetProjectId?: string;
    method?: string;
    config?: Record<string, unknown>;
    token?: string;
  };
  const cleanMethod = (method ?? "").trim();
  return {
    projectId,
    targetProjectId,
    method: cleanMethod,
    config: config && typeof config === "object" ? config : {},
    token: typeof token === "string" ? token : undefined,
    valid: PUBLISH_METHODS.has(cleanMethod),
  };
}

export type PsVerifyTargetResult =
  | { ok: true; repository: string | null; host: string | null }
  | { ok: false; error: string };

/** Owner-only: read-only check that a publishing target's credentials are valid (nothing saved). */
export async function verifyPublishTarget(input: unknown): Promise<PsVerifyTargetResult> {
  const t = readTargetInput(input);
  if (!t.projectId) return { ok: false, error: "Missing project." };
  if (!t.valid) return { ok: false, error: "Pick a publishing method." };
  const ctx = await context(t.projectId);
  if (!ctx.ok) return ctx;
  const r = await psVerifyPublishTarget({
    clientRef: ctx.ref,
    email: ctx.email,
    password: ctx.password,
    method: t.method,
    config: t.config,
    token: t.token,
  });
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, repository: r.repository, host: r.host };
}

/** Owner-only: connect (verify + save) a publishing target to one pSEO site. */
export async function connectPublishTarget(input: unknown): Promise<PsSimpleResult> {
  const t = readTargetInput(input);
  if (!t.projectId || !t.targetProjectId) return { ok: false, error: "Missing project or site." };
  if (!t.valid) return { ok: false, error: "Pick a publishing method." };
  const ctx = await context(t.projectId);
  if (!ctx.ok) return ctx;
  const r = await psConnectPublishTarget({
    clientRef: ctx.ref,
    email: ctx.email,
    password: ctx.password,
    projectId: t.targetProjectId,
    method: t.method,
    config: t.config,
    token: t.token,
  });
  if (!r.ok) return { ok: false, error: r.error ?? "Couldn't connect the publishing target." };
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
