import "server-only";
import { plainToolError, toolAccountProblem } from "@/lib/brain/login-owner";
import { isTimeout, logToolFailure } from "@/lib/brain/tool-log";

// Live, server-side calls to the Landing Page tool's RevenueOS integration API. The key never
// reaches the browser: the page and the landing-page server actions call these; the client only
// ever talks to our own actions. Base + key come from env so they can change without a code edit.
// Reads (projects / leads / status) go straight to Supabase (lib/brain/landingpage.ts); these are
// only the WRITES that must go through the tool — ensuring the account and starting a build.

function base(): string {
  return (process.env.LANDINGPAGE_TOOL_URL ?? "https://revenueoslandingpage.forgegrowth.agency").replace(/\/+$/, "");
}

function key(): string {
  return process.env.LANDINGPAGE_TOOL_KEY ?? "";
}

type Result<T> = { ok: boolean; status: number; data: T };

const ANSWER_MS = 60_000;
/** The page waits for a preview's address before it shows anything. */
const PREVIEW_MS = 15_000;
/** Starting a build or a publish can read a website or fetch the page's files first. */
const START_MS = 280_000;
const TOO_SLOW = "The Landing Page tool did not answer in time. It may still be working: reload the page in a few minutes before you try again.";

async function lpFetch<T = Record<string, unknown>>(path: string, init?: RequestInit, answerMs = ANSWER_MS): Promise<Result<T>> {
  if (!key()) return { ok: false, status: 503, data: { error: "Landing Page tool key not configured" } as T };
  try {
    const res = await fetch(`${base()}/api/v1/integrations/revenueos${path}`, {
      ...init,
      headers: { "X-RevenueOS-Key": key(), "Content-Type": "application/json", ...(init?.headers ?? {}) },
      cache: "no-store",
      signal: AbortSignal.timeout(answerMs),
    });
    const data = (await res.json().catch((e) => {
      if (isTimeout(e)) throw e;
      return {};
    })) as T & { error?: unknown };
    if (!res.ok) logToolFailure("landing", path, res.status, data?.error);
    return { ok: res.ok, status: res.status, data };
  } catch (error) {
    logToolFailure("landing", path, 0, error);
    return { ok: false, status: 0, data: { error: isTimeout(error) ? TOO_SLOW : "Landing Page tool unreachable" } as T };
  }
}

/** The tool's own error in plain words; undefined when it gave none. */
const toolError = (error: unknown) => (typeof error === "string" && error ? plainToolError(error) : undefined);

export type LpAccount = {
  /** The tool has an account for this project (created from the project's own credentials). */
  exists: boolean;
  /** null when the tool is unreachable or not configured — i.e. we genuinely don't know. */
  known: boolean;
  email: string | null;
  /** Why there is no account, in plain words (null when there is one, or the tool did not answer). */
  problem: string | null;
};

/**
 * Ensure the project's account exists in the tool — created from the project's own email + password,
 * the same way Email / Calls / WhatsApp auto-provision. Idempotent. Never throws.
 */
export async function lpEnsureAccount(clientRef: string, email: string | null, password: string | null): Promise<LpAccount> {
  const r = await lpFetch<{ exists?: boolean; email?: string | null; error?: string }>(`/account`, {
    method: "POST",
    body: JSON.stringify({ client_reference: clientRef, email, password }),
  });
  if (r.ok) return { exists: Boolean(r.data.exists), known: true, email: r.data.email ?? email ?? null, problem: null };
  // 0/503 = tool unreachable or not configured → we don't know. 4xx (e.g. missing creds) = known, not set up.
  const unreachable = r.status === 0 || r.status === 503;
  return { exists: false, known: !unreachable, email: null, problem: unreachable ? null : toolAccountProblem(r.status, r.data.error) };
}

export type LpGenerateResult = {
  ok: boolean;
  generationId: string | null;
  projectId: string | null;
  error?: string;
};

/**
 * Start a landing-page build (or update an existing page). Reuses the tool's full generate pipeline.
 * email + password are required: the tool mints a user token from them to authorize the build.
 */
export async function lpGenerate(input: {
  clientRef: string;
  email: string;
  password: string;
  prompt: string;
  mode: "new" | "update";
  projectId?: string;
  companyName?: string;
  companyData?: string;
  websiteUrl?: string;
  theme?: string;
  leadEmail?: string;
}): Promise<LpGenerateResult> {
  const r = await lpFetch<{ generationId?: string; project?: { id?: string }; status?: string; error?: string }>(`/generate`, {
    method: "POST",
    body: JSON.stringify({
      client_reference: input.clientRef,
      email: input.email,
      password: input.password,
      mode: input.mode,
      prompt: input.prompt,
      projectId: input.projectId,
      companyName: input.companyName,
      companyData: input.companyData,
      websiteUrl: input.websiteUrl,
      theme: input.theme,
      leadEmail: input.leadEmail,
    }),
  }, START_MS);
  if (!r.ok) {
    return {
      ok: false,
      generationId: null,
      projectId: null,
      error: toolError(r.data?.error) ?? (r.status === 0 ? "Landing Page tool unreachable" : "Couldn't start the build"),
    };
  }
  // The tool returns status:"error" (HTTP 200) when the build couldn't be kicked off downstream.
  const started = (r.data.status ?? "success") !== "error";
  return {
    ok: started,
    generationId: r.data.generationId ?? null,
    projectId: r.data.project?.id ?? null,
    error: started ? undefined : r.data.error ?? "The build could not be started.",
  };
}

export type LpPreviewResult = {
  ok: boolean;
  /** Absolute URL to open in the browser (null on failure). */
  url: string | null;
  /** The tool holds the built site on disk — false means it was built elsewhere / mid-rebuild. */
  available: boolean;
  error?: string;
};

/**
 * Mint a short-lived preview URL for a built page (served off the tool's disk, before publish).
 * No credentials needed — the key + client_reference scope it to the account. Never throws.
 */
export async function lpPreview(clientRef: string, projectId: string): Promise<LpPreviewResult> {
  const r = await lpFetch<{ path?: string; available?: boolean; error?: string }>(
    `/projects/${encodeURIComponent(projectId)}/preview?client_reference=${encodeURIComponent(clientRef)}`,
    undefined,
    PREVIEW_MS
  );
  if (r.ok && r.data.path) {
    return { ok: true, url: `${base()}${r.data.path}`, available: r.data.available !== false };
  }
  return {
    ok: false,
    url: null,
    available: false,
    error: toolError(r.data?.error) ?? (r.status === 0 ? "Landing Page tool unreachable" : "Couldn't open a preview"),
  };
}

export type LpDnsInstruction = { type: "A" | "CNAME"; name: string; value: string };
export type LpDomainResult =
  | { ok: true; instructions: LpDnsInstruction | null }
  | { ok: false; error: string };

/** Connect a custom domain to a page. Returns the DNS record the customer must set. */
export async function lpAddDomain(
  clientRef: string,
  email: string,
  password: string,
  projectId: string,
  domain: string
): Promise<LpDomainResult> {
  const r = await lpFetch<{ instructions?: LpDnsInstruction; error?: string }>(`/domains`, {
    method: "POST",
    body: JSON.stringify({ client_reference: clientRef, email, password, projectId, domain }),
  });
  if (r.ok) return { ok: true, instructions: r.data.instructions ?? null };
  return { ok: false, error: toolError(r.data?.error) ?? (r.status === 0 ? "Landing Page tool unreachable" : "Couldn't connect the domain") };
}

/** Run an immediate DNS check for one domain; on success the tool activates HTTPS. */
export async function lpVerifyDomain(
  clientRef: string,
  email: string,
  password: string,
  domainId: string
): Promise<{ ok: boolean; status?: string; error?: string }> {
  const r = await lpFetch<{ domain?: { status?: string }; error?: string }>(
    `/domains/${encodeURIComponent(domainId)}/verify`,
    { method: "POST", body: JSON.stringify({ client_reference: clientRef, email, password }) }
  );
  if (r.ok) return { ok: true, status: r.data.domain?.status };
  return { ok: false, error: toolError(r.data?.error) ?? (r.status === 0 ? "Landing Page tool unreachable" : "Couldn't verify the domain") };
}

/** Disconnect a custom domain. */
export async function lpDeleteDomain(
  clientRef: string,
  email: string,
  password: string,
  domainId: string
): Promise<{ ok: boolean; error?: string }> {
  const r = await lpFetch<{ error?: string }>(`/domains/${encodeURIComponent(domainId)}`, {
    method: "DELETE",
    body: JSON.stringify({ client_reference: clientRef, email, password }),
  });
  if (r.ok) return { ok: true };
  return { ok: false, error: toolError(r.data?.error) ?? (r.status === 0 ? "Landing Page tool unreachable" : "Couldn't remove the domain") };
}

export type LpPublishResult = { ok: boolean; error?: string };

/**
 * Push a built (preview_ready) page live — GitHub push + deploy. email + password mint the user token,
 * same as the build. Fails with the tool's own message when the server is preview-only (LOCAL_MODE).
 */
export async function lpPublish(
  clientRef: string,
  email: string,
  password: string,
  generationId: string
): Promise<LpPublishResult> {
  const r = await lpFetch<{ error?: string }>(`/generations/${encodeURIComponent(generationId)}/publish`, {
    method: "POST",
    body: JSON.stringify({ client_reference: clientRef, email, password }),
  }, START_MS);
  if (r.ok) return { ok: true };
  return {
    ok: false,
    error: toolError(r.data?.error) ?? (r.status === 0 ? "Landing Page tool unreachable" : "Couldn't publish the page"),
  };
}
