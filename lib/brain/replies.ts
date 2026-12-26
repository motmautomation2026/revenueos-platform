/**
 * What people answered, per channel, for the Email and Calls pages ("What people replied" / "What people said"):
 * one line per person per campaign from CRM 027 `brain_results_lead` (its `reply_text` is the email reply, the
 * WhatsApp reply or the calling tool's summary of the call), newest first, with who it was.
 *
 *   email  a row that replied or has a reply text; the text without the quoted earlier mail.
 *   call   a row where someone spoke: answered (no outcome yet), an outcome other than no answer, or a summary;
 *          a summary that never arrived says so (the calling tool's records stopped reaching our database).
 *
 * Pure: the loader is `replies-store.ts`.
 */
import { taskParts } from "./view";

export type ReplyChannel = "email" | "call" | "whatsapp";

export type ReplyLeadRow = {
  contact_id: string | null;
  quickicp_person_id: string | number | null;
  run_key?: string | null;
  task_id: string | null;
  channel: string;
  replied: boolean | null;
  answered: boolean | null;
  interested: boolean | null;
  call_outcome: string | null;
  replied_at: string | null;
  reply_text: string | null;
  first_at: string | null;
};

export type ReplyPerson = { name: string; role: string; company: string };

export type Reply = {
  key: string;
  who: string;
  /** "Sales Head · Acme Forgings" */
  about: string;
  /** "Interested", "Not interested", "Call back", "Replied", "Answered" */
  label: string;
  interested: boolean;
  at: string | null;
  /** The reply, or the call's summary; null = none was received. */
  text: string | null;
  /** "Batch 2 · Auto component makers · version A" */
  where: string;
};

/** Call outcomes that mean nobody spoke: not a reply. */
const SILENT = new Set(["no_answer", "voicemail", "busy", "failed", "cancelled", "pending", ""]);

const OUTCOME_WORDS: Record<string, string> = {
  interested: "Interested",
  not_interested: "Not interested",
  callback_requested: "Call back",
  wrong_number: "Wrong number",
  do_not_call: "Do not call",
  call_dropped: "Call dropped",
};

/** The reply without the earlier mail it quotes ("On … wrote:", "> …", a forwarded header). */
export function replyOnly(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const cut = lines.findIndex(
    (line, i) =>
      /^\s*>/.test(line) ||
      // Gmail's "On Mon, 9 Nov 2026 at 6:50 PM Name <a@b.c> wrote:" is often wrapped onto two lines.
      (/^\s*On\s.{4,200}/i.test(line) && (/wrote:\s*$/i.test(line) || /wrote:\s*$/i.test(lines[i + 1] ?? ""))) ||
      /^\s*-{2,}\s*(Original Message|Forwarded message)/i.test(line) ||
      /^\s*From:\s.+/i.test(line)
  );
  const kept = (cut === -1 ? lines : lines.slice(0, cut)).join("\n").trim();
  return kept || text.trim();
}

function where(taskId: string | null, campaigns: Map<string, string>): string {
  if (!taskId) return "";
  const { batch, campaign, version } = taskParts(taskId);
  const retry = /-R(\d+)$/.exec(taskId)?.[1];
  return [
    batch ? `Batch ${batch}` : "",
    campaign ? (campaigns.get(campaign) ?? `campaign ${campaign.slice(1)}`) : "",
    version ? `version ${version}` : "",
    retry ? `retry ${retry}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Campaign names belong to one month's plan: C1 in another month is another campaign. */
export type CampaignNames = { runKey: string; names: Map<string, string> };

const time = (row: ReplyLeadRow) => Date.parse(row.replied_at ?? row.first_at ?? "") || 0;

/** The replies of one channel, newest first, one per person per campaign. */
export function buildReplies(
  rows: ReplyLeadRow[],
  channel: ReplyChannel,
  people: Map<string, ReplyPerson>,
  campaigns: CampaignNames | null = null
): Reply[] {
  const seen = new Set<string>();
  const out: Reply[] = [];
  for (const row of [...rows].sort((a, b) => time(b) - time(a))) {
    if (row.channel !== channel) continue;
    const raw = (row.reply_text ?? "").trim();
    const outcome = (row.call_outcome ?? "").trim().toLowerCase();
    if (channel === "call") {
      // Answered with no outcome yet still counts (someone spoke); "answered" with a no-answer outcome does not.
      const spoke = !!raw || row.interested === true || !SILENT.has(outcome) || (row.answered === true && !outcome);
      if (!spoke) continue;
    } else if (!row.replied && !raw) continue;

    const key = `${row.contact_id ?? row.quickicp_person_id ?? ""}|${row.task_id ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const person = people.get(String(row.quickicp_person_id ?? "")) ?? null;
    const interested = row.interested === true || outcome === "interested";
    out.push({
      key,
      who: person?.name || "Someone on the list",
      about: [person?.role, person?.company].filter(Boolean).join(" · "),
      label: interested
        ? "Interested"
        : channel === "call"
          ? (OUTCOME_WORDS[outcome] ?? "Answered")
          : "Replied",
      interested,
      at: row.replied_at ?? (channel === "call" ? row.first_at : null),
      text: raw ? (channel === "email" ? replyOnly(raw) : raw) : null,
      where: where(row.task_id, campaigns && row.run_key === campaigns.runKey ? campaigns.names : new Map()),
    });
  }
  return out;
}
