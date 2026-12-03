import type { Metadata } from "next";
import { CheckCheck } from "lucide-react";
import { requireProject } from "@/lib/auth";
import { loadWaCredentials, loadWhatsApp, loadWhatsAppApproval, type WhatsAppApproval, type WhatsAppView } from "@/lib/brain/whatsapp";
import { waEnsureAccount } from "@/lib/brain/whatsapp-tool";
import { EmptyTool, SectionTitle, StatTile, dateTime, number } from "@/components/brain/parts";
import { cn } from "@/lib/utils";
import { WhatsAppLinkCard } from "./link-card";

export const metadata: Metadata = { title: "WhatsApp" };

const TOOL_URL = process.env.WHATSAPP_TOOL_URL ?? "https://revenueoswhatsapp.forgegrowth.agency";

export default async function WhatsAppPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { project } = await requireProject(id);
  const wa = await loadWhatsApp(project.id);
  // Auto-provision the account from the project's own email + password (like Email/Calls), then read status.
  const creds = wa.clientReference ? await loadWaCredentials(project.id) : { email: null, password: null };
  const account = wa.clientReference
    ? await waEnsureAccount(wa.clientReference, creds.email, creds.password)
    : { exists: false, known: false, email: null, connected: false, devices: [] };
  const approval = await loadWhatsAppApproval(project.id);

  const intro = (
    <p className="max-w-3xl text-sm text-muted-foreground">
      This is your WhatsApp outreach. The account uses this customer&apos;s own email &amp; password — the same
      credentials as Email and Calls — so there is nothing new to create. The one extra step WhatsApp needs is a{" "}
      <span className="font-medium text-foreground">one-time QR scan</span> to link the phone that sends the messages.
      Once a phone is connected, each campaign&apos;s messages and replies appear below.
    </p>
  );

  const header = (
    <div className="grid gap-2">
      <h2 className="text-xl font-semibold tracking-tight">WhatsApp</h2>
      {intro}
    </div>
  );

  const nothingYet =
    wa.totals.sent === 0 && wa.totals.queued === 0 && wa.totals.inbound === 0 && wa.campaigns.length === 0;

  return (
    <div className="grid gap-6">
      {header}

      <WhatsAppLinkCard projectId={project.id} account={account} toolUrl={TOOL_URL} />

      {approval.pending && <SampleMessages approval={approval} />}

      {nothingYet ? (
        <EmptyTool>
          No WhatsApp activity yet. It appears here once a phone is connected and the first campaign is sent from the
          WhatsApp tool.
        </EmptyTool>
      ) : (
        <>
          <SectionTitle>What happened</SectionTitle>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile
              label="Messages sent"
              value={number.format(wa.totals.sent)}
              note={wa.totals.queued ? `${number.format(wa.totals.queued)} still to send` : undefined}
            />
            <StatTile
              label="Delivered"
              value={number.format(wa.totals.delivered)}
              percent={rate(wa.totals.delivered, wa.totals.sent)}
              note="Delivered or read"
            />
            <StatTile
              label="Read"
              value={number.format(wa.totals.read)}
              percent={rate(wa.totals.read, wa.totals.sent)}
            />
            <StatTile
              label="Replies"
              value={number.format(wa.totals.replied)}
              note="From contacts we messaged (not other chats on this phone)"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile
              label="Campaigns"
              value={number.format(wa.totals.campaigns)}
              note={wa.totals.drafts ? `${number.format(wa.totals.drafts)} draft${wa.totals.drafts === 1 ? "" : "s"} (not started)` : undefined}
            />
            <StatTile
              label="Failed"
              value={number.format(wa.totals.failed)}
              attention={wa.totals.failed > 0}
              note={wa.totals.failed ? undefined : "No failures"}
            />
            <StatTile label="Opted out" value={number.format(wa.totals.optOuts)} note="Replied STOP — never messaged again" />
          </div>

          {wa.campaigns.length > 0 && (
            <div className="grid gap-3">
              <SectionTitle>Campaigns</SectionTitle>
              <CampaignTable campaigns={wa.campaigns} />
            </div>
          )}

          {wa.recentInbound.length > 0 && (
            <div className="grid gap-3">
              <SectionTitle aside={`${number.format(wa.totals.replied)} total`}>Recent replies</SectionTitle>
              <ReplyConversations rows={wa.recentInbound} />
            </div>
          )}
        </>
      )}
    </div>
  );
}

function rate(n: number, of: number): number | null {
  return of > 0 ? Math.round((n / of) * 1000) / 10 : null;
}

function SampleMessages({ approval }: { approval: WhatsAppApproval }) {
  return (
    <div className="grid gap-3 rounded-xl border border-amber-500/50 bg-amber-500/5 p-4">
      <SectionTitle aside="Waiting for your approval">Sample messages</SectionTitle>
      <p className="text-sm text-muted-foreground">
        Nothing is sent until you approve. The Brain wrote a{" "}
        <span className="font-medium text-foreground">personalized message for each contact</span>
        {approval.recipients ? ` (${number.format(approval.recipients)} in total)` : ""} — here is how a few will look in
        WhatsApp. Approve the{" "}
        <span className="font-medium text-foreground">&ldquo;Approve WhatsApp messages&rdquo;</span> decision on the
        Dashboard to start sending.
      </p>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {approval.samples.map((s, i) => (
          <WhatsAppChatPreview
            key={i}
            name={s.name || s.phone || `Contact ${i + 1}`}
            phone={s.phone}
            text={s.text || "—"}
          />
        ))}
      </div>
    </div>
  );
}

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .map((w) => w[0])
      .filter(Boolean)
      .slice(0, 2)
      .join("")
      .toUpperCase() || "?"
  );
}

/** A sample rendered to look like an outgoing WhatsApp chat (green header, chat wallpaper, sent bubble). */
function WhatsAppChatPreview({ name, phone, text }: { name: string; phone: string | null; text: string }) {
  return (
    <div className="overflow-hidden rounded-xl border shadow-sm">
      <div className="flex items-center gap-2 bg-[#008069] px-3 py-2 text-white">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-white/25 text-xs font-semibold">
          {initials(name)}
        </div>
        <div className="min-w-0">
          <div className="truncate text-sm leading-tight font-medium">{name}</div>
          {phone && <div className="truncate text-[11px] leading-tight text-white/80">+{phone}</div>}
        </div>
      </div>
      <div className="min-h-28 bg-[#efeae2] px-3 py-3 dark:bg-[#0b141a]">
        <div className="ml-auto max-w-[88%] rounded-lg rounded-tr-sm bg-[#d9fdd3] px-2.5 py-1.5 text-[13px] leading-snug text-[#111b21] shadow-sm dark:bg-[#005c4b] dark:text-[#e9edef]">
          <span className="whitespace-pre-wrap">{text}</span>
          <span className="mt-0.5 flex items-center justify-end gap-0.5 text-[10px] text-[#667781] dark:text-[#8696a0]">
            now <CheckCheck className="size-3 text-[#53bdeb]" aria-hidden />
          </span>
        </div>
      </div>
    </div>
  );
}

function CampaignTable({ campaigns }: { campaigns: WhatsAppView["campaigns"] }) {
  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">Campaign</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 text-right font-medium">Recipients</th>
            <th className="px-3 py-2 text-right font-medium">Sent</th>
            <th className="px-3 py-2 text-right font-medium">Replies</th>
            <th className="px-3 py-2 text-right font-medium">Failed</th>
            <th className="px-3 py-2 font-medium">Created</th>
          </tr>
        </thead>
        <tbody>
          {campaigns.map((c, i) => (
            <tr key={c.reference ?? i} className="border-t">
              <td className="px-3 py-2">{c.name || c.reference || "—"}</td>
              <td className="px-3 py-2 capitalize">{c.status || "—"}</td>
              <td className="px-3 py-2 text-right tabular-nums">{number.format(c.total)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{number.format(c.sent)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{number.format(c.replied)}</td>
              <td className={cn("px-3 py-2 text-right tabular-nums", c.failed > 0 && "text-amber-700")}>{number.format(c.failed)}</td>
              <td className="px-3 py-2 text-muted-foreground">{c.createdAt ? dateTime.format(new Date(c.createdAt)) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Each reply shown as a WhatsApp conversation: the message we sent, then the contact's reply. */
function ReplyConversations({ rows }: { rows: WhatsAppView["recentInbound"] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {rows.map((r, i) => (
        <div key={i} className="overflow-hidden rounded-xl border shadow-sm">
          <div className="flex items-center gap-2 bg-[#008069] px-3 py-2 text-white">
            <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-white/25 text-xs font-semibold">
              {initials(r.contactName || r.phone || "?")}
            </div>
            <div className="min-w-0">
              <div className="truncate text-sm leading-tight font-medium">{r.contactName || r.phone || "Contact"}</div>
              {r.phone && <div className="truncate text-[11px] leading-tight text-white/80">+{r.phone}</div>}
            </div>
          </div>
          <div className="grid gap-2 bg-[#efeae2] px-3 py-3 dark:bg-[#0b141a]">
            {r.sentText && (
              <div className="ml-auto max-w-[88%] rounded-lg rounded-tr-sm bg-[#d9fdd3] px-2.5 py-1.5 text-[12px] leading-snug text-[#111b21] shadow-sm dark:bg-[#005c4b] dark:text-[#e9edef]">
                <span className="line-clamp-4 whitespace-pre-wrap">{r.sentText}</span>
                <span className="mt-0.5 flex items-center justify-end gap-0.5 text-[10px] text-[#667781] dark:text-[#8696a0]">
                  you <CheckCheck className="size-3 text-[#53bdeb]" aria-hidden />
                </span>
              </div>
            )}
            <div className="mr-auto max-w-[88%] rounded-lg rounded-tl-sm bg-white px-2.5 py-1.5 text-[13px] leading-snug text-[#111b21] shadow-sm dark:bg-[#202c33] dark:text-[#e9edef]">
              <span className="whitespace-pre-wrap font-medium">{r.text || "—"}</span>
              <span className="mt-0.5 block text-[10px] text-[#667781] dark:text-[#8696a0]">their reply</span>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
