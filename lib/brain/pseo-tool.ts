import "server-only";
import { plainToolError, toolAccountProblem } from "@/lib/brain/login-owner";
import { isTimeout, logToolFailure } from "@/lib/brain/tool-log";

// Live, server-side calls to the pSEO tool's RevenueOS integration API
// (the standalone revenueos_pseo app — a SEPARATE tool from the Landing Page one).
// The key never reaches the browser: the page and the seo-pages server actions call
// these; the client only ever talks to our own actions. Base + key come from env so
// they can change without a code edit. Reads (projects / plans / entries) go straight
// to Supabase (lib/brain/pseo.ts); these are only the WRITES that must go through the
// tool — ensuring the account, creating a project, planning, and publishing.

function base(): string {
  return (process.env.PSEO_TOOL_URL ?? "https://revenueospseo.forgegrowth.agency").replace(/\/+$/, "");
}

function key(): string {
  return process.env.PSEO_TOOL_KEY ?? "";
}

type Result<T> = { ok: boolean; status: number; data: T };

const ANSWER_MS = 60_000;
/** Reading a website and writing a page list are done by AI while we wait. */
const AI_ANSWER_MS = 280_000;
const TOO_SLOW = "The SEO tool did not answer in time. It may still be working: reload the page in a few minutes before you try again.";

async function psFetch<T = Record<string, unknown>>(path: string, init?: RequestInit, answerMs = ANSWER_MS): Promise<Result<T>> {
  if (!key()) return { ok: false, status: 503, data: { error: "pSEO tool key not configured" } as T };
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
    if (!res.ok) logToolFailure("pseo", path, res.status, data?.error);
    return { ok: res.ok, status: res.status, data };
  } catch (error) {
    logToolFailure("pseo", path, 0, error);
    return { ok: false, status: 0, data: { error: isTimeout(error) ? TOO_SLOW : "pSEO tool unreachable" } as T };
  }
}

/** The tool's own error in plain words; undefined when it gave none. */
const toolError = (error: unknown) => (typeof error === "string" && error ? plainToolError(error) : undefined);

export type PsProjectSummary = {
  id: string;
  companyName: string | null;
  sourceUrl: string | null;
  liveUrl: string | null;
  githubRepo: string | null;
  createdAt: string | null;
};

function mapProjects(raw: unknown): PsProjectSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((p) => {
    const o = (p ?? {}) as Record<string, unknown>;
    return {
      id: String(o.id ?? ""),
      companyName: (o.company_name as string) ?? null,
      sourceUrl: (o.source_url as string) ?? null,
      liveUrl: (o.live_url as string) ?? null,
      githubRepo: (o.github_repo as string) ?? null,
      createdAt: (o.created_at as string) ?? null,
    };
  });
}

export type PsAccount = {
  /** The tool has an account for this project (created from the project's own credentials). */
  exists: boolean;
  /** null when the tool is unreachable or not configured — i.e. we genuinely don't know. */
  known: boolean;
  email: string | null;
  /** Why there is no account, in plain words (null when there is one, or the tool did not answer). */
  problem: string | null;
  projects: PsProjectSummary[];
};

/**
 * Ensure the project's account exists in the tool — created from the project's own email + password,
 * the same way Email / Calls / WhatsApp / Landing Page auto-provision. Idempotent. Never throws.
 */
export async function psEnsureAccount(clientRef: string, email: string | null, password: string | null): Promise<PsAccount> {
  const r = await psFetch<{ exists?: boolean; email?: string | null; projects?: unknown; error?: string }>(`/account`, {
    method: "POST",
    body: JSON.stringify({ client_reference: clientRef, email, password }),
  });
  if (r.ok) {
    return { exists: Boolean(r.data.exists), known: true, email: r.data.email ?? email ?? null, problem: null, projects: mapProjects(r.data.projects) };
  }
  const unreachable = r.status === 0 || r.status === 503;
  const problem = unreachable ? null : toolAccountProblem(r.status, r.data.error);
  return { exists: false, known: !unreachable, email: null, problem, projects: [] };
}

export type PsCreateProjectResult = {
  ok: boolean;
  projectId: string | null;
  warnings: string[];
  error?: string;
};

/**
 * Create a pSEO project from the customer's existing website URL. Ensures the account on first use.
 * Reuses the tool's own POST /api/pseo/external-projects pipeline. email + password mint the user token.
 */
export async function psCreateProject(input: {
  clientRef: string;
  email: string;
  password: string;
  websiteUrl: string;
  companyName?: string;
  /** 'openai' | 'claude'. Decides which API key the tool's generation pipeline needs. */
  aiProvider?: string;
  aiModel?: string;
}): Promise<PsCreateProjectResult> {
  const r = await psFetch<{ project?: { id?: string }; warnings?: unknown; error?: string }>(`/project`, {
    method: "POST",
    body: JSON.stringify({
      client_reference: input.clientRef,
      email: input.email,
      password: input.password,
      websiteUrl: input.websiteUrl,
      companyName: input.companyName,
      aiProvider: input.aiProvider,
      aiModel: input.aiModel,
    }),
  }, AI_ANSWER_MS);
  if (!r.ok || !r.data.project?.id) {
    return {
      ok: false,
      projectId: null,
      warnings: [],
      error: toolError(r.data?.error) ?? (r.status === 0 ? "pSEO tool unreachable" : "Couldn't create the project"),
    };
  }
  const warnings = Array.isArray(r.data.warnings) ? r.data.warnings.map((w) => String(w)) : [];
  return { ok: true, projectId: r.data.project.id, warnings };
}

export type PsPlanResult = { ok: boolean; error?: string };

/**
 * Generate a content plan (keyword entries) for a pSEO project. Reuses the tool's POST /api/pseo/plans.
 */
export async function psGeneratePlan(input: {
  clientRef: string;
  email: string;
  password: string;
  projectId: string;
}): Promise<PsPlanResult> {
  const r = await psFetch<{ error?: string }>(`/plan`, {
    method: "POST",
    body: JSON.stringify({
      client_reference: input.clientRef,
      email: input.email,
      password: input.password,
      projectId: input.projectId,
    }),
  }, AI_ANSWER_MS);
  if (r.ok) return { ok: true };
  return { ok: false, error: toolError(r.data?.error) ?? (r.status === 0 ? "pSEO tool unreachable" : "Couldn't generate the plan") };
}

export type PsTargetVerifyResult =
  | { ok: true; repository: string | null; host: string | null; private: boolean | null }
  | { ok: false; error: string };

/** Read-only check that a publishing target's credentials/config are valid (nothing saved). */
export async function psVerifyPublishTarget(input: {
  clientRef: string;
  email: string;
  password: string;
  method: string;
  config: Record<string, unknown>;
  token?: string;
}): Promise<PsTargetVerifyResult> {
  const r = await psFetch<{ connected?: boolean; repository?: string; host?: string; private?: boolean; error?: string }>(
    `/publish-target/verify`,
    {
      method: "POST",
      body: JSON.stringify({
        client_reference: input.clientRef,
        email: input.email,
        password: input.password,
        method: input.method,
        config: input.config,
        token: input.token,
      }),
    }
  );
  if (r.ok && r.data.connected) {
    return { ok: true, repository: r.data.repository ?? null, host: r.data.host ?? null, private: r.data.private ?? null };
  }
  return { ok: false, error: toolError(r.data?.error) ?? (r.status === 0 ? "pSEO tool unreachable" : "The connection could not be verified") };
}

/** Connect (verify + save) a publishing target to a pSEO project. Publishing then deploys through it. */
export async function psConnectPublishTarget(input: {
  clientRef: string;
  email: string;
  password: string;
  projectId: string;
  method: string;
  config: Record<string, unknown>;
  token?: string;
}): Promise<{ ok: boolean; status?: string; error?: string }> {
  const r = await psFetch<{ status?: string; method?: string; error?: string }>(`/publish-target`, {
    method: "POST",
    body: JSON.stringify({
      client_reference: input.clientRef,
      email: input.email,
      password: input.password,
      projectId: input.projectId,
      method: input.method,
      config: input.config,
      token: input.token,
    }),
  });
  if (r.ok) return { ok: true, status: r.data.status };
  return { ok: false, error: toolError(r.data?.error) ?? (r.status === 0 ? "pSEO tool unreachable" : "Couldn't connect the publishing target") };
}

export type PsPublishResult = { ok: boolean; error?: string };

/**
 * Publish one planned entry: generate + commit + go live. The tool enqueues it (HTTP 202) and the
 * entry's generation_status column tracks progress — the page polls that via lib/brain/pseo.ts.
 */
export async function psPublish(input: {
  clientRef: string;
  email: string;
  password: string;
  projectId: string;
  entryId: string;
  regenerate?: boolean;
}): Promise<PsPublishResult> {
  const r = await psFetch<{ error?: string }>(`/publish`, {
    method: "POST",
    body: JSON.stringify({
      client_reference: input.clientRef,
      email: input.email,
      password: input.password,
      projectId: input.projectId,
      entryId: input.entryId,
      regenerate: input.regenerate === true,
    }),
  });
  // 202 Accepted is the success path (the job was queued).
  if (r.ok) return { ok: true };
  return { ok: false, error: toolError(r.data?.error) ?? (r.status === 0 ? "pSEO tool unreachable" : "Couldn't publish the page") };
}
