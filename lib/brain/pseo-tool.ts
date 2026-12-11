import "server-only";

// Live, server-side writes to the Landing Page tool's pSEO pipeline, via the same RevenueOS
// integration API + key as the Landing Page tool client. Reads go straight to Supabase
// (lib/brain/pseo.ts); only plan + publish must go through the tool (they run the LLM pipeline,
// push to GitHub and redeploy). The key never reaches the browser.

function base(): string {
  return (process.env.LANDINGPAGE_TOOL_URL ?? "https://revenueoslandingpage.forgegrowth.agency").replace(/\/+$/, "");
}

function key(): string {
  return process.env.LANDINGPAGE_TOOL_KEY ?? "";
}

async function lpFetch<T = Record<string, unknown>>(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: T }> {
  if (!key()) return { ok: false, status: 503, data: { error: "Landing Page tool key not configured" } as T };
  try {
    const res = await fetch(`${base()}/api/v1/integrations/revenueos${path}`, {
      ...init,
      headers: { "X-RevenueOS-Key": key(), "Content-Type": "application/json", ...(init?.headers ?? {}) },
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as T;
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: "Landing Page tool unreachable" } as T };
  }
}

export type PseoPlanResult = { ok: boolean; entryCount?: number; error?: string };

/** Generate a content plan (a batch of keyword entries) for one landing-page site. LLM-backed. */
export async function pseoPlan(
  clientRef: string,
  email: string,
  password: string,
  landingProjectId: string
): Promise<PseoPlanResult> {
  const r = await lpFetch<{ entries?: unknown[]; error?: string }>(`/pseo/plan`, {
    method: "POST",
    body: JSON.stringify({ client_reference: clientRef, email, password, projectId: landingProjectId }),
  });
  if (r.ok) return { ok: true, entryCount: Array.isArray(r.data.entries) ? r.data.entries.length : undefined };
  return { ok: false, error: r.data?.error ?? (r.status === 0 ? "Landing Page tool unreachable" : "Couldn't plan the pages") };
}

export type PseoPublishResult = { ok: boolean; liveUrl?: string | null; error?: string };

/** Generate + publish one planned entry live (LLM + GitHub push + redeploy). Long-running. */
export async function pseoPublish(
  clientRef: string,
  email: string,
  password: string,
  landingProjectId: string,
  entryId: string
): Promise<PseoPublishResult> {
  const r = await lpFetch<{ liveUrl?: string | null; error?: string }>(`/pseo/publish`, {
    method: "POST",
    body: JSON.stringify({ client_reference: clientRef, email, password, projectId: landingProjectId, entryId }),
  });
  if (r.ok) return { ok: true, liveUrl: r.data.liveUrl ?? null };
  return { ok: false, error: r.data?.error ?? (r.status === 0 ? "Landing Page tool unreachable" : "Couldn't publish the page") };
}
