import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { brainCustomerFor } from "./read";

// READ-ONLY. The whatsapp_* tables are written by the WhatsApp tool (a separate app) which copies its
// local data into Supabase under the project's key (client_reference = the Brain customer key). They have
// row-level security with no policies, so we read them with the service-role client, only after the caller
// has checked that the signed-in user owns the project. reply_type / next_action are the Brain's to write;
// we never write anything here. Every read fails open: a missing table or error shows an empty tab, never
// an error page.

export type WaDevice = { id: string; name: string; phone: string | null; status: string | null };

export type WaCampaign = {
  reference: string | null;
  name: string | null;
  status: string | null;
  total: number;
  sent: number;
  failed: number;
  replied: number;
  createdAt: string | null;
};

export type WaInbound = {
  phone: string | null;
  contactName: string | null;
  /** The contact's reply. */
  text: string | null;
  /** The message we sent them (so the reply can be shown in context). */
  sentText: string | null;
  isStop: boolean;
  receivedAt: string | null;
};

export type WhatsAppView = {
  /** The project is linked to a Brain customer key (so WhatsApp data can exist for it). */
  available: boolean;
  clientReference: string | null;
  devices: WaDevice[];
  /** At least one linked phone reports "connected". */
  connected: boolean;
  totals: {
    /** Campaigns that actually started (running/paused/completed) — not drafts. */
    campaigns: number;
    /** Draft campaigns (created, never started). */
    drafts: number;
    /** Actually sent (status sent/delivered/read) — NOT drafts/queued. */
    sent: number;
    /** Still to send in the campaigns that are actually running/paused (not abandoned drafts). */
    queued: number;
    delivered: number;
    read: number;
    replied: number;
    failed: number;
    inbound: number;
    optOuts: number;
  };
  campaigns: WaCampaign[];
  recentInbound: WaInbound[];
};

const EMPTY: WhatsAppView = {
  available: false,
  clientReference: null,
  devices: [],
  connected: false,
  totals: { campaigns: 0, drafts: 0, sent: 0, queued: 0, delivered: 0, read: 0, replied: 0, failed: 0, inbound: 0, optOuts: 0 },
  campaigns: [],
  recentInbound: [],
};

export type WaSample = { name: string | null; phone: string | null; text: string | null };

/** Lifecycle of the latest whatsapp_send decision, so the samples can be shown before AND after sending. */
export type WaApprovalStatus = "waiting" | "approved" | "declined";

export type WhatsAppApproval = {
  /** There is a whatsapp_send decision (open or answered) carrying sample messages to show. */
  present: boolean;
  /** The decision is still open: the Brain is waiting for the person to approve before sending. */
  pending: boolean;
  /** waiting (open) · approved (answered yes) · declined (answered no/feedback). */
  status: WaApprovalStatus;
  decisionId: number | null;
  reference: string | null;
  recipients: number | null;
  samples: WaSample[];
};

const NO_APPROVAL: WhatsAppApproval = {
  present: false,
  pending: false,
  status: "waiting",
  decisionId: null,
  reference: null,
  recipients: null,
  samples: [],
};

/**
 * The latest "whatsapp_send" decision for this project — the sample messages the Brain wrote, shown on the
 * WhatsApp tab the way the Email tab shows its sample emails. Like email (see tools.ts approvalOf), the
 * samples live on the decision row forever, so we find it by kind regardless of status and keep showing
 * them after approval — only the header changes (waiting → approved). Read-only, fail-open.
 */
export async function loadWhatsAppApproval(projectId: string): Promise<WhatsAppApproval> {
  const ref = await brainCustomerFor(projectId);
  if (!ref) return NO_APPROVAL;
  const db = createAdminClient();
  try {
    const { data: runs } = await db
      .from("brain_customer_runs")
      .select("id")
      .eq("customer", ref)
      .order("id", { ascending: false })
      .limit(1);
    const runId = runs?.[0]?.id;
    if (!runId) return NO_APPROVAL;
    const { data: decisions } = await db
      .from("brain_decisions")
      .select("id, question, status, answer")
      .eq("run_id", runId)
      .eq("kind", "whatsapp_send")
      .order("id", { ascending: false })
      .limit(1);
    const row = decisions?.[0] as
      | { id: number; question: Record<string, unknown>; status: string | null; answer: string | null }
      | undefined;
    if (!row) return NO_APPROVAL;
    const q = row.question ?? {};
    const rawSamples = Array.isArray(q.samples) ? (q.samples as Record<string, unknown>[]) : [];
    const samples: WaSample[] = rawSamples.map((s) => ({
      name: (s.name as string) ?? null,
      phone: (s.phone as string) ?? null,
      text: (s.text as string) ?? null,
    }));
    const m = /to\s+(\d+)\s+contact/i.exec(String(q.text ?? ""));
    const open = row.status === "open";
    const status: WaApprovalStatus = open ? "waiting" : row.answer === "yes" ? "approved" : "declined";
    return {
      present: true,
      pending: open,
      status,
      decisionId: row.id,
      reference: (q.reference as string) ?? null,
      recipients: m ? Number(m[1]) : null,
      samples,
    };
  } catch {
    return NO_APPROVAL;
  }
}

/**
 * The project's own credentials, used to auto-provision the WhatsApp account (same pair Email/Calls use):
 * customer_email on the project + workspace_password on the brain account. Read with the service-role
 * client (the caller must already have checked ownership). Never throws.
 */
export async function loadWaCredentials(projectId: string): Promise<{ email: string | null; password: string | null }> {
  const db = createAdminClient();
  try {
    const [proj, acct] = await Promise.all([
      db.from("revenueos_projects").select("customer_email").eq("id", projectId).maybeSingle<{ customer_email: string | null }>(),
      db.from("revenueos_brain_accounts").select("workspace_password").eq("project_id", projectId).maybeSingle<{ workspace_password: string | null }>(),
    ]);
    return { email: proj.data?.customer_email ?? null, password: acct.data?.workspace_password ?? null };
  } catch {
    return { email: null, password: null };
  }
}

export async function loadWhatsApp(projectId: string): Promise<WhatsAppView> {
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ...EMPTY };

  const db = createAdminClient();

  try {
    const msg = () => db.from("whatsapp_messages").select("*", { count: "exact", head: true }).eq("client_reference", ref);
    const [
      devicesRes,
      campaignsRes,
      inboundRes,
      sent,
      delivered,
      read,
      replied,
      failed,
      inbound,
      optOuts,
      campaignCount,
      draftCampaigns,
    ] = await Promise.all([
      db.from("whatsapp_devices").select("local_id,name,phone,status").eq("client_reference", ref),
      db
        .from("whatsapp_campaigns")
        .select("reference,name,status,total_contacts,sent_count,failed_count,replied_count,created_at")
        .eq("client_reference", ref)
        .order("created_at", { ascending: false })
        .limit(20),
      // Replies to OUR campaigns only: a message we sent that got a reply (reply_text set by the sync's
      // phone/time correlation). This never includes unrelated messages the linked phone receives.
      db
        .from("whatsapp_messages")
        .select("phone,contact_name,reply_text,message_text")
        .eq("client_reference", ref)
        .not("reply_text", "is", null)
        .order("id", { ascending: false })
        .limit(15),
      // Actually sent (NOT drafts/pending): status sent/delivered/read.
      msg().in("status", ["sent", "delivered", "read"]),
      // Ticks live in delivery_status (status stays 'sent' once sent).
      msg().in("delivery_status", ["delivered", "read"]),
      msg().eq("delivery_status", "read"),
      msg().not("reply_text", "is", null),
      msg().in("status", ["failed", "invalid", "not_whatsapp"]),
      db.from("whatsapp_inbound_messages").select("*", { count: "exact", head: true }).eq("client_reference", ref),
      db.from("whatsapp_opt_outs").select("*", { count: "exact", head: true }).eq("client_reference", ref),
      // Real campaigns: ones that actually started — a draft/cancelled campaign is not a campaign that ran.
      db
        .from("whatsapp_campaigns")
        .select("*", { count: "exact", head: true })
        .eq("client_reference", ref)
        .in("status", ["running", "paused", "completed"]),
      db.from("whatsapp_campaigns").select("*", { count: "exact", head: true }).eq("client_reference", ref).eq("status", "draft"),
    ]);

    const devices: WaDevice[] = (devicesRes.data ?? []).map((d: Record<string, unknown>) => ({
      id: String(d.local_id ?? ""),
      name: String(d.name ?? ""),
      phone: (d.phone as string) ?? null,
      status: (d.status as string) ?? null,
    }));

    const campaigns: WaCampaign[] = (campaignsRes.data ?? []).map((c: Record<string, unknown>) => ({
      reference: (c.reference as string) ?? null,
      name: (c.name as string) ?? null,
      status: (c.status as string) ?? null,
      total: Number(c.total_contacts ?? 0),
      sent: Number(c.sent_count ?? 0),
      failed: Number(c.failed_count ?? 0),
      replied: Number(c.replied_count ?? 0),
      createdAt: (c.created_at as string) ?? null,
    }));

    const recentInbound: WaInbound[] = (inboundRes.data ?? []).map((r: Record<string, unknown>) => ({
      phone: (r.phone as string) ?? null,
      contactName: (r.contact_name as string) ?? null,
      text: (r.reply_text as string) ?? null,
      sentText: (r.message_text as string) ?? null,
      isStop: false,
      receivedAt: null,
    }));

    return {
      available: true,
      clientReference: ref,
      devices,
      connected: devices.some((d) => (d.status ?? "").toLowerCase() === "connected"),
      totals: {
        campaigns: campaignCount.count ?? 0,
        drafts: draftCampaigns.count ?? 0,
        sent: sent.count ?? 0,
        // Still to send = remaining of the campaigns actually running/paused (NOT abandoned drafts).
        queued: campaigns
          .filter((c) => c.status === "running" || c.status === "paused")
          .reduce((total, c) => total + Math.max(0, c.total - c.sent), 0),
        delivered: delivered.count ?? 0,
        read: read.count ?? 0,
        replied: replied.count ?? 0,
        failed: failed.count ?? 0,
        inbound: inbound.count ?? 0,
        optOuts: optOuts.count ?? 0,
      },
      campaigns,
      recentInbound,
    };
  } catch {
    // Tables not there yet, or a transient error: show an empty-but-available tab, never an error.
    return { ...EMPTY, available: true, clientReference: ref };
  }
}
