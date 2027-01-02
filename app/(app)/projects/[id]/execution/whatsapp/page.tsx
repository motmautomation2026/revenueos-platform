import type { Metadata } from "next";
import { CheckCheck, MessageCircle } from "lucide-react";
import { loadWhatsApp, type WaCampaign, type WaInbound } from "@/lib/brain/whatsapp";
import { projectWaAccount } from "@/lib/brain/whatsapp-account";
import type { WaAccount } from "@/lib/brain/whatsapp-tool";
import { loadCustomerTotals } from "@/lib/brain/read";
import { loadResults } from "@/lib/brain/results-store";
import { explainFailure } from "@/lib/brain/decision-words";
import { channelStory, channelThisMonth, toolBatches, toolQuestions } from "@/lib/brain/tool-work";
import { buildWhatsAppReport, type WhatsAppCampaign } from "@/lib/brain/tools";
import { ExecutionHeader, StepsTimeline, dateTime, number } from "@/components/brain/parts";
import {
  ChannelFigures,
  ChannelStory,
  Facts,
  Fold,
  FoldList,
  More,
  NeedsAnswer,
  Notice,
  ToolHeader,
  ToolWork,
} from "@/components/brain/tool-page";
import { cn } from "@/lib/utils";
import { loadExecutionPage, type ExecutionPageProps } from "../load";
import { WhatsAppLinkCard } from "./link-card";

export const metadata: Metadata = { title: "WhatsApp" };

const TOOL_URL = process.env.WHATSAPP_TOOL_URL ?? "https://revenueoswhatsapp.forgegrowth.agency";

const NO_ACCOUNT: WaAccount = { exists: false, known: false, email: null, connected: false, devices: [] };

const STATUS: Record<string, string> = { running: "Sending", paused: "Paused", completed: "Finished" };
const started = (c: WaCampaign) => (c.status ?? "").toLowerCase() in STATUS;
const plural = (n: number, one: string, many: string) => `${number.format(n)} ${n === 1 ? one : many}`;

export default async function WhatsAppPage(props: ExecutionPageProps) {
  const { project, data, base, query } = await loadExecutionPage(props);
  const wa = await loadWhatsApp(project.id);
  const ref = wa.clientReference;
  const [account, totals, month] = await Promise.all([
    // Auto-provision the account from the project's own email + password (like Email/Calls), then read status.
    ref
      ? projectWaAccount(project.id, ref)
      : NO_ACCOUNT,
    // The same numbers the sidebar and dashboard use (client_reference is the customer key).
    ref ? loadCustomerTotals(ref) : null,
    ref && data.state === "ok" ? loadResults(project.id, data.customer) : null,
  ]);
  const ok = data.state === "ok" ? data : null;
  const dashboard = `${base}${query.run ? `?run=${encodeURIComponent(query.run)}` : ""}#decisions`;

  const report = ok ? buildWhatsAppReport(ok.rows) : [];
  const batches = ok
    ? toolBatches(ok.view, "whatsapp", new Map(report.map((c) => [c.rowId, c])), month?.results.tasks ?? null)
    : [];
  const sending = new Map(wa.campaigns.filter(started).map((c) => [c.reference, c]));
  // Started in the WhatsApp tool itself, or by an earlier month: not a row of this plan, so listed on its own.
  const planned = new Set(report.map((c) => c.reference).filter(Boolean));
  const others = wa.campaigns.filter((c) => started(c) && !(c.reference && planned.has(c.reference)));

  const sent = totals?.whatsapp.sent ?? wa.totals.sent;
  const problems = [
    wa.totals.queued > 0 && `${number.format(wa.totals.queued)} still to send`,
    wa.totals.failed > 0 && `${number.format(wa.totals.failed)} could not be sent`,
    wa.totals.optOuts > 0 && `${plural(wa.totals.optOuts, "person", "people")} asked to stop and will not be messaged again`,
  ].filter(Boolean);
  const phones = account.devices.filter((d) => d.status === "connected").map((d) => d.phone || d.name).filter(Boolean);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
      {ok ? (
        <ExecutionHeader title="WhatsApp" view={ok.view} runs={ok.runs} basePath={`${base}/whatsapp`} />
      ) : (
        <ToolHeader title="WhatsApp">
          The AI writes a WhatsApp message for each person and sends it from your own phone number. Link the phone once;
          messages and replies then appear here.
        </ToolHeader>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 empty:hidden">
        {ok && <NeedsAnswer questions={toolQuestions(ok.view, ["whatsapp"])} href={dashboard} />}
        {account.asOf && (
          <Notice title="The WhatsApp tool is not answering right now">
            What this page says about the sending phone is from {dateTime.format(new Date(account.asOf))}.
          </Notice>
        )}
        {ref && !account.connected && (
          <Notice title={account.known ? "No phone is linked yet" : "The WhatsApp tool could not be reached"}>
            {account.known
              ? "Messages wait until you link the phone they go out from. It takes a minute: scan the code at the bottom of this page."
              : "It is not known whether the phone is still linked. Reload the page in a few minutes; if this stays, tell whoever looks after the tool."}
          </Notice>
        )}
      </div>

      {ok && <ChannelStory lines={channelStory("whatsapp", batches)} />}

      {ok && (
        <ChannelFigures
          channel="whatsapp"
          row={channelThisMonth("whatsapp", month?.results ?? null, ok.rows.tasks)}
          footer={
            sent > 0 || problems.length > 0
              ? [
                  sent > 0 &&
                    `All months together: ${plural(sent, "message", "messages")}${totals ? ` to ${plural(totals.whatsapp.people, "person", "people")}` : ""}.`,
                  problems.length > 0 && `${problems.join(" · ")}.`,
                ]
                  .filter(Boolean)
                  .join(" ")
              : undefined
          }
        />
      )}

      {ok && (
        <ToolWork
          title="WhatsApp campaigns"
          everything="All messages"
          empty="This month's plan has no WhatsApp messages."
          batches={batches}
          body={({ item }) => {
            if (!item) return null;
            const campaign = item.reference ? (sending.get(item.reference) ?? null) : null;
            if (!campaign && !item.samples.length && !item.steps.length && !item.lastError) return null;
            return <Campaign item={item} campaign={campaign} dashboard={dashboard} />;
          }}
        />
      )}

      {others.length > 0 && (
        <section aria-label="Other WhatsApp campaigns" className="grid grid-cols-[minmax(0,1fr)] gap-3">
          <h3 className="text-base font-semibold">{ok ? "Sent outside this month's plan" : "WhatsApp campaigns"}</h3>
          <ul className="divide-y rounded-xl border text-sm">
            {others.map((c, i) => (
              <li key={c.reference ?? i} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-3">
                <span className="min-w-0 flex-1 basis-56 font-medium break-words">{c.name || "Campaign"}</span>
                <span className="text-muted-foreground tabular-nums">{countsLine(c)}</span>
                {c.createdAt && <span className="text-xs text-muted-foreground">{dateTime.format(new Date(c.createdAt))}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {wa.recentInbound.length > 0 && (
        <section aria-label="What people replied" className="@container grid grid-cols-[minmax(0,1fr)] gap-3">
          <h3 className="text-base font-semibold">What people replied</h3>
          <Replies rows={wa.recentInbound.slice(0, 6)} />
          {wa.recentInbound.length > 6 && (
            <More title={`${number.format(wa.recentInbound.length - 6)} older replies`}>
              <Replies rows={wa.recentInbound.slice(6)} />
            </More>
          )}
        </section>
      )}

      <FoldList title="Setup">
        <Fold
          icon={MessageCircle}
          title="Sending phone"
          hint={account.asOf ? "Not known" : account.connected ? phones.join(", ") || "Linked" : account.known ? "Needs setup" : "Not known"}
          open={!account.connected}
        >
          <WhatsAppLinkCard projectId={project.id} account={account} toolUrl={TOOL_URL} />
        </Fold>
      </FoldList>
    </div>
  );
}

/** "Sending: 12 of 30 sent, 3 replies, 1 failed" */
const countsLine = (c: WaCampaign) =>
  `${STATUS[(c.status ?? "").toLowerCase()] ?? c.status}: ${[
    `${number.format(c.sent)} of ${number.format(c.total)} sent`,
    c.replied > 0 && plural(c.replied, "reply", "replies"),
    c.failed > 0 && `${number.format(c.failed)} failed`,
  ]
    .filter(Boolean)
    .join(", ")}`;

/** One version of one campaign, opened: why it stopped, how far the sending is, the messages, then the fine print. */
function Campaign({ item, campaign, dashboard }: { item: WhatsAppCampaign; campaign: WaCampaign | null; dashboard: string }) {
  const refused = item.approval && !item.approval.open && !["yes", "feedback"].includes(item.approval.answer);
  return (
    <>
      {item.approval?.open ? (
        <Notice title="These messages wait for your approval" action={{ href: dashboard, label: "Answer on the Dashboard" }}>
          Nothing is sent until you approve them.
        </Notice>
      ) : (
        item.lastError && (
          <p className="max-w-[75ch] leading-relaxed">
            {refused
              ? "The messages were not approved, so nothing was sent."
              : (explainFailure(item.lastError, "whatsapp")?.reason ?? "This step stopped. The exact message is under Technical details.")}
          </p>
        )
      )}

      {campaign && (
        <div className="grid gap-1">
          <h6 className="font-semibold">What happened</h6>
          <p className="tabular-nums">{countsLine(campaign)}</p>
          {(campaign.status ?? "").toLowerCase() === "paused" && (
            <p className="text-muted-foreground">
              Usually the day&apos;s limit is reached; the rest goes out in the next sending hours.
            </p>
          )}
        </div>
      )}

      {item.samples.length > 0 && !item.approval?.open && (
        <More title={`See example messages (${number.format(item.samples.length)})`}>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
            {item.samples.map((s, i) => (
              <Chat key={i} name={s.name || s.phone || "Example"} phone={s.phone}>
                <Bubble ours>{s.text}</Bubble>
              </Chat>
            ))}
          </div>
        </More>
      )}

      {item.samples.length > 0 && item.approval?.open && (
        <section className="grid grid-cols-[minmax(0,1fr)] gap-3">
          <div>
            <h6 className="font-semibold">The messages</h6>
            <p className="text-muted-foreground">Everyone gets their own message. These are examples.</p>
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
            {item.samples.map((s, i) => (
              <Chat key={i} name={s.name || s.phone || "Example"} phone={s.phone}>
                <Bubble ours>{s.text}</Bubble>
              </Chat>
            ))}
          </div>
        </section>
      )}

      <More title="Technical details">
        <Facts
          facts={[
            { label: "Task", value: item.taskId },
            { label: "Reference", value: item.reference },
            { label: "Status in the WhatsApp tool", value: campaign?.status },
          ]}
        />
        {item.approval?.reason && <p className="break-words text-muted-foreground">Note with the answer: {item.approval.reason}</p>}
        {item.lastError && <p className="break-words text-muted-foreground">{item.lastError}</p>}
        <StepsTimeline steps={item.steps} />
      </More>
    </>
  );
}

/** Each reply as a conversation: the message we sent, then what the person wrote back. */
function Replies({ rows }: { rows: WaInbound[] }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
      {rows.map((r, i) => (
        <Chat key={i} name={r.contactName || r.phone || "Contact"} phone={r.phone}>
          {r.sentText && (
            <Bubble ours>
              <span className="line-clamp-4">{r.sentText}</span>
            </Bubble>
          )}
          <Bubble>
            {r.text?.trim() ? (
              r.text
            ) : (
              // The WhatsApp tool keeps typed text only: a voice note, photo, sticker or reaction arrives empty.
              <span className="text-muted-foreground italic">
                Sent a voice note, photo or sticker: open WhatsApp on the sending phone to see it.
              </span>
            )}
          </Bubble>
        </Chat>
      ))}
    </div>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase() || "?";

/** Looks like the chat on a phone, so nobody has to imagine how a message arrives. */
function Chat({ name, phone, children }: { name: string; phone: string | null; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border">
      <div className="flex items-center gap-2 bg-[#008069] px-3 py-2 text-white">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-white/25 text-xs font-semibold" aria-hidden>
          {initials(name)}
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm leading-tight font-medium">{name}</p>
          {phone && phone !== name && <p className="truncate text-xs leading-tight text-white/90">+{phone.replace(/^\+/, "")}</p>}
        </div>
      </div>
      <div className="grid flex-1 content-start gap-2 bg-[#efeae2] p-3 dark:bg-[#0b141a]">{children}</div>
    </div>
  );
}

function Bubble({ ours, children }: { ours?: boolean; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "max-w-[88%] rounded-lg px-2.5 py-1.5 text-sm leading-snug break-words whitespace-pre-wrap text-[#111b21] shadow-sm dark:text-[#e9edef]",
        ours
          ? "justify-self-end rounded-tr-sm bg-[#d9fdd3] dark:bg-[#005c4b]"
          : "justify-self-start rounded-tl-sm bg-white dark:bg-[#202c33]"
      )}
    >
      {children}
      {ours && <CheckCheck className="mt-0.5 ml-auto size-3.5 text-[#53bdeb]" aria-hidden />}
    </div>
  );
}
