import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { TABLES } from "@/lib/supabase/tables";
import {
  CHANNELS_CODE,
  CHANNELS_ITEM,
  channelsAnswerProblem,
  channelsMismatchNote,
  formatChannels,
  parseChannels,
  type Channel,
} from "@/lib/checklist-channels";

// The customer's outreach channels live in the project's active checklist (item CHANNELS). This reads
// and writes them for the Execution page's Channels card, which stays editable after the checklist is
// submitted (like the Sender card). Service-role client, and only after the caller has checked that the
// signed-in user may open the project (requireProject).

export type ChannelsState = {
  /** False when the project has no checklist yet. */
  available: boolean;
  /** The channels in use (all three when nothing is stored). */
  channels: Channel[];
  /** The raw answer, for the plan check. */
  answer: string | null;
  /** "Plan mentions channels you've unticked — regenerate?" when the latest GTM plan does, else null. */
  planNote: string | null;
};

async function activeChecklist(projectId: string) {
  const admin = createAdminClient();
  const { data: checklist } = await admin
    .from(TABLES.checklists)
    .select("id")
    .eq("project_id", projectId)
    .eq("is_active", true)
    .maybeSingle<{ id: string }>();
  if (!checklist) return null;
  const { data: items } = await admin
    .from(TABLES.checklistItems)
    .select("id, code, position, answer")
    .eq("checklist_id", checklist.id)
    .returns<{ id: string; code: string; position: number; answer: string | null }[]>();
  return { id: checklist.id, items: items ?? [] };
}

export const loadChannels = cache(async (projectId: string): Promise<ChannelsState> => {
  const checklist = await activeChecklist(projectId).catch(() => null);
  const answer = checklist?.items.find((item) => item.code === CHANNELS_CODE)?.answer ?? null;
  const { data: plan } = await createAdminClient()
    .from(TABLES.plans)
    .select("execution")
    .eq("project_id", projectId)
    .eq("status", "ready")
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle<{ execution: unknown }>();
  return {
    available: !!checklist,
    channels: parseChannels(answer),
    answer,
    planNote: channelsMismatchNote(plan?.execution, answer),
  };
});

/** Saves the ticked channels; adds the CHANNELS item to a checklist written before it existed. */
export async function saveChannels(
  projectId: string,
  userId: string,
  channels: string[]
): Promise<{ ok: true } | { ok: false; error: string }> {
  const answer = formatChannels(channels);
  const problem = channelsAnswerProblem(answer);
  if (problem) return { ok: false, error: problem };

  const checklist = await activeChecklist(projectId);
  if (!checklist) return { ok: false, error: "This project has no checklist yet. Generate it first." };

  const admin = createAdminClient();
  const now = new Date().toISOString();
  const existing = checklist.items.find((item) => item.code === CHANNELS_CODE);
  const { error } = existing
    ? await admin
        .from(TABLES.checklistItems)
        .update({ answer, answered_by: userId, answered_at: now })
        .eq("id", existing.id)
    : await admin.from(TABLES.checklistItems).insert({
        checklist_id: checklist.id,
        position: Math.max(0, ...checklist.items.map((item) => item.position)) + 1,
        code: CHANNELS_CODE,
        category: CHANNELS_ITEM.category,
        question: CHANNELS_ITEM.question,
        options: [...CHANNELS_ITEM.options],
        answer,
        answered_by: userId,
        answered_at: now,
        reason: CHANNELS_ITEM.reason,
      });
  return error ? { ok: false, error: "The channels could not be saved. Try again." } : { ok: true };
}
