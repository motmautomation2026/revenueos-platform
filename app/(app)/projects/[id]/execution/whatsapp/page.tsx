import type { Metadata } from "next";
import { ExternalLink, MessageCircle, QrCode } from "lucide-react";
import { requireProject } from "@/lib/auth";
import { loadWhatsApp, type WhatsAppView } from "@/lib/brain/whatsapp";
import { EmptyTool, SectionTitle, StatTile, dateTime, number } from "@/components/brain/parts";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "WhatsApp" };

const TOOL_URL = process.env.WHATSAPP_TOOL_URL ?? "https://revenueoswhatsapp.forgegrowth.agency";

export default async function WhatsAppPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { project } = await requireProject(id);
  const wa = await loadWhatsApp(project.id);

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

      <AccountCard wa={wa} />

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

function AccountCard({ wa }: { wa: WhatsAppView }) {
  const connected = wa.connected;
  const anyDevice = wa.devices.length > 0;
  const connectedPhones = wa.devices
    .filter((d) => (d.status ?? "").toLowerCase() === "connected")
    .map((d) => d.phone || d.name)
    .filter(Boolean);

  return (
    <div
      className={cn(
        "grid gap-3 rounded-xl border p-4",
        connected ? "border-emerald-500/40 bg-emerald-500/5" : "border-amber-500/50 bg-amber-500/5"
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <MessageCircle className="size-4 text-muted-foreground" aria-hidden />
        <span className="font-semibold">WhatsApp account</span>
        <span className={cn("ml-auto text-sm font-medium", connected ? "text-emerald-700" : "text-amber-800")}>
          {connected ? "Device connected" : anyDevice ? "Phone not connected" : "No device linked"}
        </span>
      </div>

      {connected ? (
        <p className="text-sm text-muted-foreground">
          Sending from {connectedPhones.join(", ")}.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {anyDevice
            ? "A phone was added but is not connected. Open the WhatsApp tool and re-scan the QR to reconnect it."
            : "This account uses the project's own email & password (same as Email and Calls). The one extra step: open the WhatsApp tool and scan the QR code to link a phone."}
        </p>
      )}

      <a
        href={TOOL_URL}
        target="_blank"
        rel="noreferrer"
        className="inline-flex w-fit items-center gap-1.5 rounded-lg border bg-background px-3 py-1.5 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {connected ? <ExternalLink className="size-3.5" aria-hidden /> : <QrCode className="size-3.5" aria-hidden />}
        {connected ? "Open WhatsApp tool" : "Open WhatsApp tool to link a phone"}
      </a>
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
