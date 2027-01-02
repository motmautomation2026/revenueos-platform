import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { DETACH_NAME, type DetachTool } from "./detach";
import { loadDetached, setDetached } from "./detached";
import { detachEmailAccount, markRealismStale } from "./credentials-store";
import { loadLandingPage } from "./landingpage";
import { loadPseo } from "./pseo";
import { brainCustomerFor, loadExecution } from "./read";
import { loadRequest } from "./request-store";
import { pageState } from "./seo-automation";
import { autoBuildWorking, forgetAutoBuild } from "./seo-automation-store";
import { logToolFailure } from "./tool-log";

// Credentials > Detach account. Owner check is the caller's job. Email, WhatsApp and AI calls have a request for it in
// the tool; Landing Page and SEO Pages are linked by one row in our own database, which is removed.

type Result = { ok: true; message: string } | { ok: false; error: string };
type Done = { ok: true } | { ok: false; error: string };

const RUNNING = new Set(["planning", "running", "waiting_human"]);
const BUILD_MS = 2 * 60 * 60_000;
const UNREADABLE = "It could not be checked whether the account is in use. Nothing was changed. Try again in a minute.";

const trimmed = (url: string | undefined) => url?.trim().replace(/\/+$/, "") ?? "";

/** Where each tool takes the request; null = not set up on this server. */
function endpoint(tool: "calls" | "whatsapp"): { url: string; key: string } | null {
  const [base, key] =
    tool === "calls"
      ? [trimmed(process.env.QUICKHOWL_URL), process.env.QUICKHOWL_KEY]
      : [`${trimmed(process.env.WHATSAPP_TOOL_URL) || "https://revenueoswhatsapp.forgegrowth.agency"}/api/v1/integrations/revenueos`, process.env.WHATSAPP_TOOL_KEY];
  return base && key ? { url: `${base}/account/detach`, key } : null;
}

const supported = new Set<DetachTool>();

/**
 * Whether the tool that is running now has the detach request: an older one must not get the button. Asked with a
 * request that can change nothing (a GET, or one that names no account); a yes is remembered.
 */
async function supportsDetach(tool: DetachTool): Promise<boolean> {
  if (tool === "landing" || tool === "seo" || supported.has(tool)) return true;
  try {
    let status: number;
    const signal = AbortSignal.timeout(5_000);
    if (tool === "email") {
      const [base, key] = [process.env.EMAIL_TOOL_URL?.trim().split("/api/")[0], process.env.EMAIL_TOOL_KEY?.trim()];
      if (!base || !key) return false;
      const url = `${trimmed(base)}/api/v1/workspaces/00000000-0000-0000-0000-000000000000/integrations/revenueos/detach`;
      status = (await fetch(url, { headers: { "X-RevenueOS-Key": key }, signal, cache: "no-store" })).status;
    } else {
      const to = endpoint(tool);
      if (!to) return false;
      const headers = { "X-RevenueOS-Key": to.key, "Content-Type": "application/json" };
      status = (await fetch(to.url, tool === "calls" ? { headers, signal, cache: "no-store" } : { method: "POST", body: "{}", headers, signal })).status;
    }
    // FastAPI: the address is there, GET is not. WhatsApp: "client_reference is required". Older tools: 404.
    if (status === (tool === "whatsapp" ? 400 : 405)) supported.add(tool);
  } catch {
    return false;
  }
  return supported.has(tool);
}

/** Which of these accounts can be detached from the page now. Never throws. */
export async function detachable(tools: DetachTool[]): Promise<Set<DetachTool>> {
  const can = await Promise.all(tools.map(supportsDetach));
  return new Set(tools.filter((_, i) => can[i]));
}

/** Why the account must stay for now, or null. */
async function inUse(projectId: string, tool: DetachTool, key: string): Promise<string | null> {
  if (tool === "landing" || tool === "seo") {
    const auto = await autoBuildWorking(projectId);
    if (auto === null) return UNREADABLE;
    if (auto) return "Auto-build is on. Turn it off on the Dashboard first.";
    if (tool === "landing") {
      const lp = await loadLandingPage(projectId);
      if (lp.readFailed) return UNREADABLE;
      const building = lp.projects.some((p) => p.stageStatus === "running" && Date.now() - Date.parse(p.updatedAt ?? "") < BUILD_MS);
      return building ? "A landing page is being built. Wait until it is finished." : null;
    }
    const ps = await loadPseo(projectId);
    if (ps.readFailed) return UNREADABLE;
    return ps.projects.some((p) => p.entries.some((e) => pageState(e) === "in_flight")) ? "An SEO page is being made. Wait until it is finished." : null;
  }

  const [execution, request] = await Promise.all([loadExecution(projectId), loadRequest(projectId)]);
  if (execution.state === "error" || !request.available) return UNREADABLE;
  if ((execution.state === "ok" && RUNNING.has(execution.runs[0]?.status ?? "")) || request.view.active) {
    return "Execution is in progress for this project. It must finish or be closed first.";
  }
  if (tool === "whatsapp") return null;
  const column = tool === "email" ? "email_client_reference" : "calls_client_reference";
  const accounts = () => createAdminClient().from("revenueos_brain_accounts").select(column);
  const [own, others] = await Promise.all([
    accounts().eq("project_id", projectId).maybeSingle<Record<string, string | null>>(),
    accounts().eq(column, key).neq("project_id", projectId).limit(1),
  ]);
  if (own.error || others.error) return UNREADABLE;
  const reference = own.data?.[column]?.trim();
  if (reference && reference !== key) return "This project uses another project's account. There is nothing of its own to detach.";
  return others.data.length ? "Another project also uses this account. Give that project its own account first." : null;
}

async function askTool(tool: "calls" | "whatsapp", key: string): Promise<Done> {
  const to = endpoint(tool);
  if (!to) return { ok: false, error: `The ${DETACH_NAME[tool]} tool is not configured on this server.` };
  try {
    const response = await fetch(`${to.url}?client_reference=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "X-RevenueOS-Key": to.key, "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(60_000),
      cache: "no-store",
    });
    // 404 = no account under this project any more: an earlier try got through (supportsDetach ruled out an old tool).
    if (response.ok || response.status === 404) return { ok: true };
    const reply = (await response.json().catch(() => ({}))) as { error?: unknown; detail?: unknown };
    const why = [reply.error, reply.detail].find((text) => typeof text === "string" && text) as string | undefined;
    logToolFailure(tool, "/account/detach", response.status, why);
    return { ok: false, error: (why ?? `The ${DETACH_NAME[tool]} tool refused it (HTTP ${response.status}).`).slice(0, 300) };
  } catch (error) {
    logToolFailure(tool, "/account/detach", 0, error);
    return { ok: false, error: `The ${DETACH_NAME[tool]} tool did not answer. Try again in a minute.` };
  }
}

async function detach(projectId: string, userId: string, tool: DetachTool, key: string): Promise<Done> {
  const db = createAdminClient();
  const notSaved = { ok: false as const, error: "It could not be finished. Press Detach account again." };
  if (tool === "email") return detachEmailAccount(projectId, userId);
  if (tool === "calls") return askTool(tool, key);
  if (tool === "whatsapp") {
    const done = await askTool(tool, key);
    if (!done.ok) return done;
    // The tool's copy of its phones: nobody updates it any more, and the Brain would go on counting them as connected.
    const { error } = await db.from("whatsapp_devices").delete().eq("client_reference", key);
    return error ? notSaved : done;
  }
  if (!(await forgetAutoBuild(projectId, tool))) return notSaved;
  const { error } = await db.from(tool === "landing" ? "landingpage_accounts" : "pseo_accounts").delete().eq("client_reference", key);
  return error ? notSaved : { ok: true };
}

/** Ends the link between the project and its own account in one tool. Never throws. */
export async function detachAccount(projectId: string, userId: string, tool: DetachTool): Promise<Result> {
  try {
    const key = await brainCustomerFor(projectId);
    if (!key) return { ok: false, error: UNREADABLE };
    const { available, tools } = await loadDetached(projectId);
    if (!available) return { ok: false, error: "The database update that adds this has not been applied (0028_detached_accounts.sql)." };
    if (!(await supportsDetach(tool))) {
      return { ok: false, error: `The ${DETACH_NAME[tool]} tool can't do this now: it did not answer, or needs its latest version. Nothing was changed.` };
    }
    const reason = await inUse(projectId, tool, key);
    if (reason) return { ok: false, error: reason };

    // First the mark, so nothing makes the account again in between; taken back when the tool says no.
    if (!(await setDetached(projectId, tool, new Date().toISOString()))) return { ok: false, error: "It could not be saved. Nothing was changed. Try again." };
    const done = await detach(projectId, userId, tool, key).catch((error) => {
      console.error("[detach]", projectId, tool, error instanceof Error ? error.message : error);
      return { ok: false as const, error: "Something went wrong. Reload the page and try again." };
    });
    if (!done.ok) {
      await setDetached(projectId, tool, tools[tool] ?? null);
      return done;
    }
    if (tool === "email" || tool === "calls" || tool === "whatsapp") await markRealismStale(projectId);
    return { ok: true, message: `${DETACH_NAME[tool]} account detached.` };
  } catch (error) {
    console.error("[detach]", projectId, tool, error instanceof Error ? error.message : error);
    return { ok: false, error: UNREADABLE };
  }
}
