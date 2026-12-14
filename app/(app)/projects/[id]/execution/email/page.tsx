import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  CalendarClock,
  ChevronDown,
  Info,
  ListOrdered,
  Mail,
  MousePointerClick,
  TriangleAlert,
  Users,
  type LucideIcon,
} from "lucide-react";
import {
  loadCustomerTotals,
  loadDeliverability,
  loadEmailPlans,
  loadEmailSafetyHold,
  loadEmailStats,
  type Deliverability,
  type EmailStats,
} from "@/lib/brain/read";
import { emailLine } from "@/lib/brain/totals";
import {
  EmptyTool,
  ExecutionEmpty,
  ExecutionHeader,
  Pill,
  SectionTitle,
  StageTrack,
  StatTile,
  StepsTimeline,
  TASK_STATUS,
  dateTime,
  number,
} from "@/components/brain/parts";
import { SenderCard } from "@/components/brain/sender-card";
import { AccountStatusCard } from "@/components/brain/account-status-card";
import { loadAccountStatus } from "@/lib/brain/account-status";
import { loadImapAddedAt, loadSender } from "@/lib/brain/sender-store";
import { loadCredentials } from "@/lib/brain/credentials-store";
import { credentialsHref } from "@/lib/credentials";
import {
  buildEmailReport,
  sendingProgress,
  type EmailCampaign,
  type EmailPlan,
  type EmailSample,
  type SendingProgress,
} from "@/lib/brain/tools";
import { cn } from "@/lib/utils";
import { loadExecutionPage, type ExecutionPageProps } from "../load";

export const metadata: Metadata = { title: "Email" };

const WEEKDAYS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export default async function EmailPage(props: ExecutionPageProps) {
  const { project, data, base, query } = await loadExecutionPage(props);
  const [sender, credentials] = await Promise.all([loadSender(project.id, project.owner_id), loadCredentials(project.id)]);
  // Mailboxes live on the Credentials tab once it is configured; until then the old Sender card (checklist answers).
  const onCredentials = credentials.available && credentials.configured;
  const senderCard = onCredentials ? (
    <section aria-label="Sender account" className="grid gap-1 rounded-xl border p-5 text-sm">
      <p className="font-semibold">Sender mailboxes</p>
      <p className="text-muted-foreground">
        {credentials.mailboxes.length
          ? `${credentials.mailboxes.map((m) => m.email).join(", ")}. `
          : credentials.legacySender
            ? `${credentials.legacySender} (from the checklist). `
            : "No mailbox yet. "}
        Mailboxes are added, tested and removed on the{" "}
        <Link href={credentialsHref(project.id)} className="font-medium text-foreground underline">
          Credentials
        </Link>{" "}
        tab (project owner only).
      </p>
    </section>
  ) : sender.available ? (
    <SenderCard projectId={project.id} view={sender.view} />
  ) : null;
  const accountStatus = await loadAccountStatus(project.id);
  const emailStatusCard = accountStatus.available ? (
    <AccountStatusCard projectId={project.id} status={accountStatus} only="email" />
  ) : null;

  // A plain-language orientation so a first-time viewer knows what the Email tab is and the order of things.
  const intro = (
    <p className="max-w-3xl text-sm text-muted-foreground">
      This is your AI email outreach. First connect a{" "}
      <span className="font-medium text-foreground">sender account</span> — the mailbox emails go out from — and send
      yourself a test email to check it. Each run, the AI emails this customer&apos;s leads, and every campaign&apos;s
      sequence, schedule, and delivery stats appear below. You only need to step in where something is marked{" "}
      <span className="font-medium text-amber-700">waiting</span> or{" "}
      <span className="font-medium text-destructive">failed</span>.
    </p>
  );

  // Once the sender is connected, tuck its setup + status into a collapsible so the page leads with results;
  // it stays open while the sender still needs setting up.
  const senderReady = onCredentials
    ? credentials.mailboxes.some((m) => m.status !== "failed") || (!!credentials.legacySender && sender.view.missing.length === 0)
    : sender.view.missing.length === 0;
  const setupSection = senderCard ? (
    <details className="group grid gap-4" open={!senderReady}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl border bg-background px-4 py-3 text-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2">
          <Mail className="size-4 text-muted-foreground" aria-hidden />
          Sender account
        </span>
        <span className="flex items-center gap-2 font-normal text-muted-foreground">
          {senderReady ? "Connected · view or change" : "Needs setup"}
          <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
        </span>
      </summary>
      <div className="grid gap-4">
        {senderCard}
        {emailStatusCard}
      </div>
    </details>
  ) : null;

  // Before the first run there is still something to do here: say who the emails come from.
  if (data.state === "no_runs" && senderCard) {
    return (
      <div className="grid gap-6">
        <div className="grid gap-2">
          <h2 className="text-xl font-semibold tracking-tight">Email</h2>
          {intro}
        </div>
        {senderCard}
        {emailStatusCard}
        <EmptyTool>No email campaign yet. It appears here once execution starts and the Brain reaches its email task.</EmptyTool>
      </div>
    );
  }
  if (data.state !== "ok") return <ExecutionEmpty data={data} />;

  const { view, runs, rows } = data;
  const report = buildEmailReport(rows);
  // What the email tool itself recorded after the Brain handed the campaign over (counts only),
  // and the campaign as the Brain handed it over (sequence, schedule, recipients).
  const [stats, plans, imapAddedAt, deliverability, totals, held] = await Promise.all([
    loadEmailStats(report.campaigns.map((c) => c.campaignId)),
    loadEmailPlans(report.campaigns.map((c) => c.taskRowId)),
    loadImapAddedAt(project.id),
    loadDeliverability(report.campaigns.map((c) => c.campaignId)),
    loadCustomerTotals(data.customer),
    loadEmailSafetyHold(data.customer),
  ]);
  const now = Date.now();
  const dashboard = query.run ? `${base}?run=${encodeURIComponent(query.run)}` : base;

  return (
    <div className="grid gap-8">
      <ExecutionHeader title="Email" view={view} runs={runs} basePath={`${base}/email`} />
      {intro}
      {setupSection}

      {totals && totals.email.sent + totals.email.unconfirmed + totals.email.skipped > 0 && (
        <section aria-label="All email campaigns" className="grid gap-3 sm:max-w-md">
          <StatTile
            label="Emails sent · all months"
            value={number.format(totals.email.sent)}
            note={`${emailLine(totals.email)}. Only emails the email tool confirms are counted as sent.`}
          />
        </section>
      )}

      {report.campaigns.length === 0 && <EmptyTool>This month plan has no email task.</EmptyTool>}

      {report.campaigns.map((campaign, index) => {
        const sending = stats.get(campaign.campaignId);
        const plan = plans.get(campaign.taskRowId) ?? null;
        const progress = sending ? sendingProgress(sending, now, held) : null;
        // The Brain's task is "done" once the campaign is handed over and started; sending goes on after that.
        const status =
          campaign.status === "done" && progress
            ? progress.finished
              ? { label: "Finished", tone: TASK_STATUS.done.tone }
              : { label: "Sending", tone: "bg-primary/10 text-primary" }
            : TASK_STATUS[campaign.status];
        // The mailbox reaches the email tool when the campaign is launched: IMAP added later is not part of it.
        const launchedAt = campaign.steps.find((step) => step.step === "launch")?.startedAt ?? null;
        const repliesReadable =
          !!imapAddedAt && (!launchedAt || Date.parse(imapAddedAt) <= Date.parse(launchedAt));
        return (
          <section key={campaign.taskId} className="grid gap-6">
            <div className="grid gap-1.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h3 className="text-lg font-semibold">
                  {plan?.name || `Email campaign${report.campaigns.length > 1 ? ` ${index + 1}` : ""}`}
                </h3>
                <Pill className={status.tone}>{status.label}</Pill>
                <Pill className="bg-primary/10 text-primary">
                  {campaign.type === "standard" ? "Standard" : "Personalised"}
                </Pill>
                <span className="text-sm text-muted-foreground">Task {campaign.taskId}</span>
              </div>
              <p className="text-sm text-muted-foreground">
                {campaign.type === "standard"
                  ? "Every recipient gets the same emails; only their name and company change."
                  : "Each recipient gets their own version, rewritten by AI for them."}
                {campaign.typeNote && <span className="text-foreground"> {campaign.typeNote}</span>}
              </p>
            </div>

            <NextStep campaign={campaign} dashboard={dashboard} />

            {progress?.overdueSince && (
              <div role="alert" className="flex items-start gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm">
                <TriangleAlert className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden />
                <p>
                  <span className="font-semibold text-destructive">
                    Overdue since {dateTime.format(new Date(progress.overdueSince))}: the email tool has not sent the next emails.
                  </span>{" "}
                  <span className="text-muted-foreground">
                    {number.format(progress.toSend)} still to send and none failed, so the email tool&apos;s sending
                    processes have most likely stopped. Its owner should check that its scheduler and send workers are
                    running.
                  </span>
                </p>
              </div>
            )}

            {campaign.lastError && (
              <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                {campaign.lastError}
              </p>
            )}

            {plan && <AtAGlance plan={plan} campaign={campaign} />}

            <div className="grid gap-3">
              <SectionTitle>How far it got</SectionTitle>
              <StageTrack stages={campaign.stages} />
            </div>

            {sending && progress && <Sending stats={sending} progress={progress} repliesReadable={repliesReadable} />}

            <Samples campaign={campaign} plan={plan} />

            {plan && plan.recipients.length > 0 && <Recipients plan={plan} />}

            <details className="rounded-xl border text-sm">
              <summary className="cursor-pointer px-4 py-3 font-medium">Technical details</summary>
              <div className="grid gap-4 border-t px-4 py-4">
                <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[max-content_1fr]">
                  {campaign.reference && (
                    <>
                      <dt className="text-muted-foreground">Campaign reference</dt>
                      <dd className="font-mono text-xs break-all">{campaign.reference}</dd>
                    </>
                  )}
                  {campaign.campaignStatus && (
                    <>
                      <dt className="text-muted-foreground">Status reported by the email tool</dt>
                      <dd>
                        {campaign.campaignStatus.toLowerCase()}{" "}
                        <span className="text-muted-foreground">(as recorded when the Brain last checked)</span>
                      </dd>
                    </>
                  )}
                </dl>
                <div className="grid gap-2">
                  <p className="font-medium">Every step the Brain took</p>
                  <StepsTimeline steps={campaign.steps} />
                </div>
              </div>
            </details>
          </section>
        );
      })}

      {deliverability.length > 0 && <MailboxDeliverability rows={deliverability} />}

      {report.campaigns.some((c) => c.campaignId && !stats.has(c.campaignId)) && (
        <div className="flex items-start gap-3 rounded-xl border bg-muted/40 p-4 text-sm">
          <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="leading-relaxed text-muted-foreground">
            The email tool has no sending record for this campaign yet, so what happened after sending cannot be shown.
          </p>
        </div>
      )}
    </div>
  );
}

/** What a person has to do now, if anything: the answer itself is given on the Dashboard. */
function NextStep({ campaign, dashboard }: { campaign: EmailCampaign; dashboard: string }) {
  if (!campaign.approval?.open) return null;
  const written = campaign.samples.filter((s) => s.written).length;
  const incomplete = campaign.samplesStatus === "failed" || written < campaign.samples.length;
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border p-4 text-sm",
        incomplete ? "border-destructive/30 bg-destructive/5" : "border-amber-500/40 bg-amber-500/10"
      )}
    >
      <TriangleAlert className={cn("size-5 shrink-0", incomplete ? "text-destructive" : "text-amber-700")} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">
          {incomplete
            ? `${number.format(written)} of ${number.format(campaign.samples.length)} sample emails were written`
            : "The sample emails are waiting for your approval"}
        </p>
        <p className="text-muted-foreground">
          {incomplete
            ? "They cannot be approved until every one is written. Ask for changes on the Dashboard to have them written again."
            : "Nothing is sent until you approve them on the Dashboard."}
          {campaign.samplesVersion ? ` Version ${campaign.samplesVersion}.` : ""}
        </p>
      </div>
      <Link
        href={dashboard}
        className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 font-medium text-primary-foreground hover:bg-primary/90"
      >
        Go to the Dashboard <ArrowRight className="size-4" aria-hidden />
      </Link>
    </div>
  );
}

function weekdaysLabel(days: number[]) {
  const sorted = [...new Set(days)].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
  if (!sorted.length) return "";
  const consecutive = sorted.every((d, i) => i === 0 || d === sorted[i - 1] + 1);
  return consecutive && sorted.length > 2
    ? `${WEEKDAYS[sorted[0]]}–${WEEKDAYS[sorted[sorted.length - 1]]}`
    : sorted.map((d) => WEEKDAYS[d]).join(", ");
}

/** Day each email goes out, counted from the first one (each waits from the one before). */
const sendDays = (plan: EmailPlan) =>
  plan.emails.reduce<number[]>((days, email, i) => [...days, (i ? days[i - 1] : 0) + (i ? email.waitDays : 0)], []);

function AtAGlance({ plan, campaign }: { plan: EmailPlan; campaign: EmailCampaign }) {
  const days = sendDays(plan);
  const people = campaign.recipients ?? plan.recipients.length;
  const capped = campaign.planTarget != null && campaign.planTarget > people;
  const facts: { icon: LucideIcon; label: string; value: string; note?: string }[] = [
    {
      icon: Users,
      label: "Recipients",
      value: number.format(people),
      note: capped
        ? `${people === 1 ? "person" : "people"} · capped by Staging or test mode (plan ${number.format(campaign.planTarget!)})`
        : people === 1
          ? "person"
          : "people",
    },
    {
      icon: ListOrdered,
      label: "Sequence",
      value: `${plan.emails.length} email${plan.emails.length === 1 ? "" : "s"}`,
      note: days.length > 1 ? `over ${days[days.length - 1]} days` : undefined,
    },
    {
      icon: CalendarClock,
      label: "Sending",
      value: [weekdaysLabel(plan.weekdays), plan.windowStart && plan.windowEnd ? `${plan.windowStart}–${plan.windowEnd}` : ""]
        .filter(Boolean)
        .join(" · ") || "Not given",
      note: [plan.dailyLimit ? `up to ${number.format(plan.dailyLimit)} a day` : "", plan.timezone].filter(Boolean).join(" · "),
    },
    { icon: MousePointerClick, label: "Asks the reader", value: plan.cta || "Not given", note: plan.tone || undefined },
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {facts.map((fact) => (
        <div key={fact.label} className="grid content-start gap-1 rounded-xl border p-4">
          <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <fact.icon className="size-3.5" aria-hidden />
            {fact.label}
          </p>
          <p className="leading-snug font-semibold">{fact.value}</p>
          {fact.note && <p className="text-xs text-muted-foreground">{fact.note}</p>}
        </div>
      ))}
    </div>
  );
}

function EmailFrame({
  badge,
  subject,
  preheader,
  children,
  muted,
}: {
  badge: string;
  subject: React.ReactNode;
  preheader?: string;
  children: React.ReactNode;
  muted?: boolean;
}) {
  return (
    <li className={cn("flex min-w-0 flex-col overflow-hidden rounded-xl border text-sm", muted && "border-dashed")}>
      <div className="grid gap-1 border-b bg-muted/50 px-4 py-2.5">
        <p className="text-xs font-medium text-muted-foreground">{badge}</p>
        <p className="font-semibold break-words">{subject}</p>
        {preheader && <p className="text-xs break-words text-muted-foreground italic">{preheader}</p>}
      </div>
      <div className="px-4 py-3 leading-relaxed break-words whitespace-pre-line">{children}</div>
    </li>
  );
}

const dayLabel = (days: number[], i: number) =>
  i === 0 ? "Sent first" : `Day ${days[i]} · ${days[i] - days[i - 1]} day${days[i] - days[i - 1] === 1 ? "" : "s"} after email ${i}`;

/** Samples grouped per recipient, in sequence order; an email the tool could not write is shown in its place. */
function Samples({ campaign, plan }: { campaign: EmailCampaign; plan: EmailPlan | null }) {
  const written = campaign.samples.filter((s) => s.written).length;
  const groups = new Map<string, EmailSample[]>();
  for (const sample of campaign.samples) groups.set(sample.to, [...(groups.get(sample.to) ?? []), sample]);
  const days = plan ? sendDays(plan) : [];

  return (
    <div className="grid gap-3">
      <SectionTitle
        aside={
          campaign.samples.length
            ? `${number.format(written)} of ${number.format(campaign.samples.length)} written${campaign.samplesVersion ? ` · version ${campaign.samplesVersion}` : ""}`
            : undefined
        }
      >
        {campaign.type === "standard" ? "The emails, as the first recipient reads them" : "Sample emails, per recipient"}
      </SectionTitle>
      {campaign.samples.length === 0 ? (
        <p className="text-sm text-muted-foreground">No emails have been written yet.</p>
      ) : (
        <div className="grid gap-3">
          {[...groups.entries()].map(([to, samples], g) => {
            const missing = samples.filter((s) => !s.written).length;
            return (
              <details key={to || g} className="group rounded-xl border" open={g === 0 || missing > 0}>
                <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm">
                  <span className="font-medium">{to || "Recipient"}</span>
                  <span className={cn("text-xs", missing ? "font-semibold text-destructive" : "text-muted-foreground")}>
                    {missing
                      ? `${missing} of ${samples.length} not written`
                      : `${samples.length} email${samples.length === 1 ? "" : "s"}`}
                  </span>
                </summary>
                <ol className="grid gap-3 border-t p-3 xl:grid-cols-3">
                  {[...samples]
                    .sort((a, b) => (a.email ?? 0) - (b.email ?? 0))
                    .map((sample, i) => {
                      const n = sample.email ?? i + 1;
                      const when = days.length >= n ? ` · ${dayLabel(days, n - 1)}` : "";
                      return sample.written ? (
                        <EmailFrame key={i} badge={`Email ${n}${when}`} subject={sample.subject || "(no subject)"} preheader={sample.preheader}>
                          {sample.text}
                        </EmailFrame>
                      ) : (
                        <EmailFrame key={i} badge={`Email ${n}${when}`} subject="Not written" muted>
                          <span className="text-muted-foreground">
                            The email tool could not write this one. Ask for changes on the Dashboard to have it written again.
                          </span>
                        </EmailFrame>
                      );
                    })}
                </ol>
              </details>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Recipients({ plan }: { plan: EmailPlan }) {
  return (
    <details className="rounded-xl border text-sm">
      <summary className="cursor-pointer px-4 py-3 font-medium">
        Who it goes to ({number.format(plan.recipients.length)})
      </summary>
      <div className="overflow-x-auto border-t">
        <table className="w-full text-left">
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2 font-medium">Name</th>
              <th className="px-4 py-2 font-medium">Role</th>
              <th className="px-4 py-2 font-medium">Company</th>
              <th className="px-4 py-2 font-medium">Email</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {plan.recipients.map((r, i) => (
              <tr key={i}>
                <td className="px-4 py-2 font-medium">{r.name || "—"}</td>
                <td className="px-4 py-2 text-muted-foreground">{r.title || "—"}</td>
                <td className="px-4 py-2">{r.company || "—"}</td>
                <td className="px-4 py-2 break-all text-muted-foreground">{r.email || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** What the email tool recorded once the campaign was in its hands. Counts only. */
function Sending({
  stats,
  progress,
  repliesReadable,
}: {
  stats: EmailStats;
  progress: SendingProgress;
  repliesReadable: boolean;
}) {
  const percentSent = progress.total ? Math.round((progress.sent / progress.total) * 100) : null;
  const rate = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 1000) / 10 : null);
  // We can't read the mailbox's open-tracking flag from here, so we never assert it is "off": we only
  // know whether any open has been recorded. No opens yet (tracking off, OR on but nobody has opened,
  // OR direct SMTP) all show "–" with a neutral note, not a misleading 0 and not a false "off" claim.
  const openTracked = stats.opened > 0 || stats.events.some((e) => /open/i.test(e.label));
  // Activity the tiles below don't already cover (e.g. clicks).
  const otherActivity = [...stats.events, ...stats.outcomes].filter(
    (e) => !/open|bounc|complain|unsubscrib|repl/i.test(e.label)
  );
  return (
    <div className="grid gap-3">
      <SectionTitle aside={stats.status ? `Email tool: ${stats.status.toLowerCase()}` : undefined}>
        What happened after sending started
      </SectionTitle>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <StatTile
          label="Emails sent"
          value={number.format(progress.sent)}
          of={number.format(progress.total)}
          percent={percentSent}
          note={
            stats.lastSentAt
              ? `${number.format(stats.recipients)} enrolled · last sent ${dateTime.format(new Date(stats.lastSentAt))}`
              : "Nothing has gone out yet"
          }
        />
        <StatTile
          label="Still to send"
          value={number.format(progress.toSend)}
          attention={!!progress.overdueSince || progress.held}
          note={
            progress.held
              ? "Paused (safety hold) on the sending mailbox"
              : progress.overdueSince
              ? `Overdue since ${dateTime.format(new Date(progress.overdueSince))}`
              : progress.toSend > 0
                ? stats.nextDueAt
                  ? `Later emails in the sequence · next due ${dateTime.format(new Date(stats.nextDueAt))}`
                  : "Later emails in the sequence"
                : "Nothing is waiting"
          }
        />
        <StatTile
          label="Unconfirmed"
          value={number.format(stats.unconfirmed)}
          attention={stats.unconfirmed > 0}
          note={stats.unconfirmed > 0 ? "Handed to the email tool, which never confirmed they went out" : "Every send confirmed"}
        />
        <StatTile
          label="Skipped (follow-ups cancelled)"
          value={number.format(stats.skipped)}
          // The tool's reasons cover skipped and failed together; they explain the skips when nothing failed.
          note={
            (!stats.failed && stats.failureReasons.map((r) => `${r.label}: ${number.format(r.count)}`).join(" · ")) ||
            "Not sent, on purpose: e.g. after a bounce or a reply"
          }
        />
        <StatTile
          label="Failed to send"
          value={number.format(stats.failed)}
          attention={stats.failed > 0}
          note={
            stats.failed
              ? stats.failureReasons.map((r) => `${r.label}: ${number.format(r.count)}`).join(" · ") || "Status FAILED"
              : "No failures"
          }
        />
        <StatTile
          label="Replies received"
          value={repliesReadable || stats.replies > 0 ? number.format(stats.replies) : "–"}
          attention={!repliesReadable && stats.replies === 0}
          note={
            stats.replies > 0
              ? "Read them in the email tool"
              : repliesReadable
                ? "No replies recorded"
                : "Cannot be read: this campaign's mailbox was connected without IMAP. Add the IMAP host in the email tool's mailbox settings."
          }
        />
      </div>

      <SectionTitle>Deliverability</SectionTitle>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Delivered (est.)"
          value={number.format(stats.deliveredEstimated)}
          of={number.format(stats.sent)}
          note="Sent minus bounced — the provider sends no delivery receipt, so this is an estimate"
        />
        <StatTile
          label="Opened"
          value={openTracked ? number.format(stats.opened) : "–"}
          percent={openTracked ? rate(stats.opened, stats.deliveredEstimated) : null}
          note={
            openTracked
              ? `${number.format(stats.totalOpens)} total opens`
              : "No opens recorded yet — opens show once a recipient opens an image-loaded email"
          }
        />
        <StatTile
          label="Bounced"
          value={number.format(stats.bounced)}
          percent={rate(stats.bounced, stats.sent)}
          attention={stats.bounced > 0}
          note={
            stats.bounced > 0
              ? `Hard ${number.format(stats.hardBounced)} · Soft ${number.format(stats.softBounced)}`
              : "No bounces recorded"
          }
        />
        <StatTile
          label="Complaints / Unsubscribes"
          value={`${number.format(stats.complained)} / ${number.format(stats.unsubscribed)}`}
          attention={stats.complained > 0}
          note="Spam complaints / unsubscribe requests"
        />
      </div>

      {stats.failureCategories.length > 0 && (
        <div className="grid gap-1.5">
          <p className="text-sm font-medium">Why sends failed</p>
          <ul className="flex flex-wrap gap-2">
            {stats.failureCategories.map((f) => (
              <li key={f.label} className="rounded-lg border px-3 py-2 text-sm">
                <span className="font-semibold tabular-nums">{number.format(f.count)}</span>{" "}
                <span className="text-muted-foreground">{f.label.toLowerCase()}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {otherActivity.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {otherActivity.map((entry) => (
            <li key={entry.label} className="rounded-lg border px-3 py-2 text-sm">
              <span className="font-semibold tabular-nums">{number.format(entry.count)}</span>{" "}
              <span className="text-muted-foreground">{entry.label.toLowerCase()}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Per-mailbox deliverability for this project's sending mailboxes (email tool parity). */
function MailboxDeliverability({ rows }: { rows: Deliverability[] }) {
  return (
    <section className="grid gap-3">
      <SectionTitle>Sending mailboxes — deliverability</SectionTitle>
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-b bg-muted/40 text-left">
              <th className="px-3 py-2 font-medium">Mailbox</th>
              <th className="px-3 py-2 font-medium">Health</th>
              <th className="px-3 py-2 text-right font-medium">Sent</th>
              <th className="px-3 py-2 text-right font-medium">Bounced</th>
              <th className="px-3 py-2 text-right font-medium">Failed</th>
              <th className="px-3 py-2 text-right font-medium">Holds</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.mailboxId} className="border-b last:border-0">
                <td className="px-3 py-2">
                  <div className="font-medium break-all">{m.emailAddress}</div>
                  <div className="text-xs text-muted-foreground">
                    {m.provider} · {m.connectionState}
                  </div>
                </td>
                <td className="px-3 py-2">
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-xs",
                      /healthy/i.test(m.healthState)
                        ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                        : /disconnect/i.test(m.connectionState)
                          ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                          : "bg-muted text-muted-foreground"
                    )}
                  >
                    {m.healthState || "—"}
                  </span>
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{number.format(m.sent)}</td>
                <td className={cn("px-3 py-2 text-right tabular-nums", m.bounced > 0 && "text-amber-700 dark:text-amber-400")}>
                  {number.format(m.bounced)}
                  {m.sent > 0 && <span className="text-xs text-muted-foreground"> ({m.bounceRate}%)</span>}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{number.format(m.failed)}</td>
                <td className={cn("px-3 py-2 text-right tabular-nums", m.activeHolds > 0 && "text-red-600 dark:text-red-400")}>
                  {number.format(m.activeHolds)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
