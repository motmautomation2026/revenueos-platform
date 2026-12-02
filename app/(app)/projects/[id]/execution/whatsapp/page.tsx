import type { Metadata } from "next";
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

  const nothingYet = wa.totals.messages === 0 && wa.totals.inbound === 0 && wa.campaigns.length === 0;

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
            <StatTile label="Messages sent" value={number.format(wa.totals.messages)} />
            <StatTile
              label="Delivered"
              value={number.format(wa.totals.delivered)}
              percent={rate(wa.totals.delivered, wa.totals.messages)}
              note="Delivered or read"
            />
            <StatTile
              label="Read"
              value={number.format(wa.totals.read)}
              percent={rate(wa.totals.read, wa.totals.messages)}
            />
            <StatTile
              label="Replies"
              value={number.format(wa.totals.replied)}
              note={wa.totals.inbound ? `${number.format(wa.totals.inbound)} inbound messages` : undefined}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile label="Campaigns" value={number.format(wa.totals.campaigns)} />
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
              <SectionTitle>Recent replies</SectionTitle>
              <InboundTable rows={wa.recentInbound} />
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
        {approval.recipients ? ` (${number.format(approval.recipients)} in total)` : ""} — here are a few. Approve the{" "}
        <span className="font-medium text-foreground">&ldquo;Approve WhatsApp messages&rdquo;</span> decision on the{" "}
        Dashboard to start sending.
      </p>
      <div className="grid gap-2">
        {approval.samples.map((s, i) => (
          <div key={i} className="grid gap-1 rounded-lg border bg-background p-3">
            <div className="text-sm font-medium">{s.name || s.phone || `Contact ${i + 1}`}</div>
            <div className="text-sm whitespace-pre-wrap text-muted-foreground">{s.text || "—"}</div>
          </div>
        ))}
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

function InboundTable({ rows }: { rows: WhatsAppView["recentInbound"] }) {
  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">Contact</th>
            <th className="px-3 py-2 font-medium">Reply</th>
            <th className="px-3 py-2 font-medium">When</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t">
              <td className="px-3 py-2">
                {r.contactName || r.phone || "—"}
                {r.isStop && <span className="ml-2 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs text-amber-800">STOP</span>}
              </td>
              <td className="max-w-md px-3 py-2 text-muted-foreground">{r.text || "—"}</td>
              <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                {r.receivedAt ? dateTime.format(new Date(r.receivedAt)) : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
