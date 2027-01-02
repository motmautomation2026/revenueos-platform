import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseDetached, type Detached, type DetachTool } from "./detach";

// Which tool accounts the owner detached. Kept apart from detach-store.ts because everything that makes an account
// asks this first.

const TABLE = "revenueos_brain_accounts";

/**
 * `available` is false until 0028 is applied: then nothing can have been detached. Throws when it cannot be read,
 * which is not "nothing detached". A Landing Page / SEO account that is there again (any page can make it) is not
 * detached any more.
 */
export async function loadDetached(projectId: string): Promise<{ available: boolean; tools: Detached }> {
  const db = createAdminClient();
  const { data, error } = await db.from(TABLE).select("detached_accounts").eq("project_id", projectId).maybeSingle<{ detached_accounts: unknown }>();
  if (error?.message.includes("detached_accounts")) return { available: false, tools: {} };
  if (error) throw new Error(error.message);
  const tools = parseDetached(data?.detached_accounts);
  if (!tools.landing && !tools.seo) return { available: true, tools };

  const project = await db.from("revenueos_projects").select("brain_customer_key").eq("id", projectId).maybeSingle<{ brain_customer_key: string | null }>();
  if (project.error) throw new Error(project.error.message);
  const key = project.data?.brain_customer_key?.trim() ?? "";
  for (const [tool, table] of [["landing", "landingpage_accounts"], ["seo", "pseo_accounts"]] as const) {
    if (!tools[tool]) continue;
    const link = await db.from(table).select("client_reference").eq("client_reference", key).maybeSingle();
    if (link.error) throw new Error(link.error.message);
    if (link.data) delete tools[tool];
  }
  return { available: true, tools };
}

/**
 * Remember (`at`) or forget (null) that a tool's account is detached. False = not saved.
 * shortcut: read-then-write; only the project's owner presses these buttons, one at a time.
 */
export async function setDetached(projectId: string, tool: DetachTool, at: string | null): Promise<boolean> {
  const db = createAdminClient();
  const { data, error } = await db.from(TABLE).select("detached_accounts").eq("project_id", projectId).maybeSingle<{ detached_accounts: unknown }>();
  if (error) return at === null && error.message.includes("detached_accounts");
  const { [tool]: before, ...others } = parseDetached(data?.detached_accounts);
  if (at === null && !before) return true;
  const saved = await db
    .from(TABLE)
    .upsert({ project_id: projectId, detached_accounts: at ? { ...others, [tool]: at } : others }, { onConflict: "project_id" });
  return !saved.error;
}
