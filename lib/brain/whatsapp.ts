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
        // Newest first. The table has no "id" column: ordering by it failed the read, so no reply was ever shown.
        .order("sent_at", { ascending: false, nullsFirst: false })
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
