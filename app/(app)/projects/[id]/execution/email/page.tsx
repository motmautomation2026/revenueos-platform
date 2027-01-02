import type { Metadata } from "next";
import Link from "next/link";
import { Mail, ShieldCheck } from "lucide-react";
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
import { ExecutionEmpty, ExecutionHeader, StageTrack, StepsTimeline, dateTime, number } from "@/components/brain/parts";
import {
  ChannelFigures,
  PeopleReplied,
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
import { SenderCard } from "@/components/brain/sender-card";
import { AccountStatusCard } from "@/components/brain/account-status-card";
import { loadAccountStatus } from "@/lib/brain/account-status";
import { explainFailure } from "@/lib/brain/decision-words";
import { loadResults } from "@/lib/brain/results-store";
import { loadReplies } from "@/lib/brain/replies-store";
import { loadImapAddedAt, loadSender } from "@/lib/brain/sender-store";
import { loadCredentials } from "@/lib/brain/credentials-store";
import { credentialsHref } from "@/lib/credentials";
import { channelStory, channelThisMonth, followUpsLine, notEmailedLine, toolBatches, toolQuestions } from "@/lib/brain/tool-work";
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
  const [sender, credentials, accountStatus] = await Promise.all([
    loadSender(project.id, project.owner_id),
    loadCredentials(project.id),
    loadAccountStatus(project.id),
  ]);
  // Mailboxes live on the Credentials tab once it is configured; until then the old Sender card (checklist answers).
  const onCredentials = credentials.available && credentials.configured;
  const senderReady = onCredentials
    ? credentials.mailboxes.some((m) => m.status !== "failed") || (!!credentials.legacySender && sender.view.missing.length === 0)
    : sender.view.missing.length === 0;
  const addresses = !onCredentials
    ? ""
    : credentials.mailboxes.length
      ? credentials.mailboxes.map((m) => m.email).join(", ")
      : (credentials.legacySender ?? "");

  const senderFold = (onCredentials || sender.available) && (
    <Fold icon={Mail} title="Sending mailbox" hint={senderReady ? addresses || "Connected" : "Needs setup"} open={!senderReady}>
      {onCredentials ? (
        <p className="text-sm">
          {addresses ? `Emails go out from ${addresses}. ` : "No mailbox is connected yet. "}
          The project owner adds, tests and removes mailboxes under{" "}
          <Link href={credentialsHref(project.id)} className="font-medium text-primary hover:underline">
            Credentials
          </Link>
          .
        </p>
      ) : (
        <SenderCard projectId={project.id} view={sender.view} />
      )}
      {accountStatus.available && <AccountStatusCard projectId={project.id} status={accountStatus} only="email" />}
    </Fold>
  );

  // Before the first run there is still something to do here: say who the emails come from.
  if (data.state === "no_runs" && senderFold) {
    return (
      <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
        <ToolHeader title="Email">
          The AI writes and sends emails for you. Nothing has started yet: connect the mailbox they go out from, then
          start execution on the Dashboard.
        </ToolHeader>
        <FoldList title="Setup">{senderFold}</FoldList>
      </div>
    );
  }
  if (data.state !== "ok") return <ExecutionEmpty data={data} />;

  const { view, runs, rows } = data;
  const report = buildEmailReport(rows);
  // What the email tool itself recorded after the Brain handed the campaign over (counts only),
  // and the campaign as the Brain handed it over (sequence, schedule, recipients).
  const [stats, plans, imapAddedAt, deliverability, totals, held, month, replies] = await Promise.all([
    loadEmailStats(report.campaigns.map((c) => c.campaignId)),
    loadEmailPlans(report.campaigns.map((c) => c.taskRowId)),
    loadImapAddedAt(project.id),
    loadDeliverability(report.campaigns.map((c) => c.campaignId)),
    loadCustomerTotals(data.customer),
    loadEmailSafetyHold(data.customer),
    loadResults(project.id, data.customer),
    // What people wrote back, every month (the reply text itself, not only the count).
    loadReplies(data.customer, "email", { runKey: view.runKey, names: new Map(view.plan.campaigns.map((c) => [c.id, c.name])) }),
  ]);
  const now = Date.now();
  const dashboard = `${base}${query.run ? `?run=${encodeURIComponent(query.run)}` : ""}#decisions`;
  const row = channelThisMonth("email", month?.results ?? null, rows.tasks);
  const lastSentAt = [...stats.values()].flatMap((s) => s.lastSentAt ?? []).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  const progressOf = (c: EmailCampaign) => {
    const s = stats.get(c.campaignId);
    return s ? sendingProgress(s, now, held, lastSentAt) : null;
  };
  // One late campaign or ten, the cause is the same: say it once, with the oldest date.
  const overdue = report.campaigns
    .flatMap((c) => progressOf(c) ?? [])
    .filter((p) => p.overdueSince)
    .sort((a, b) => Date.parse(a.overdueSince!) - Date.parse(b.overdueSince!));

  const batches = toolBatches(view, "email", new Map(report.campaigns.map((c) => [c.taskRowId, c])), month?.results.tasks ?? null);
  // People in each campaign vs people the CRM saw emailed (this month only; a campaign nothing went out from counts 0).
  const taskIdOf = new Map(rows.tasks.map((t) => [t.id, t.task_id]));
  const notEmailed = month
    ? notEmailedLine(
        report.campaigns.flatMap((c) => {
          const s = stats.get(c.campaignId);
          if (!s) return [];
          const counted = month.results.tasks[taskIdOf.get(c.taskRowId) ?? ""]?.sent;
          return [{ recipients: s.recipients, emailed: counted ?? (s.sent === 0 ? 0 : null) }];
        })
      )
    : null;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
      <ExecutionHeader title="Email" view={view} runs={runs} basePath={`${base}/email`} />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 empty:hidden">
        <NeedsAnswer questions={toolQuestions(view, ["email"])} href={dashboard} />
        {!senderReady && (
          <Notice
            title="No mailbox is ready to send from"
            action={onCredentials ? { href: credentialsHref(project.id), label: "Connect a mailbox" } : undefined}
          >
            {onCredentials ? "Emails wait until one is connected." : "Emails wait until one is set up. The form is at the bottom of this page."}
          </Notice>
        )}
        {held && (
          <Notice title="Sending is paused to protect the mailbox">
            The email tool put a safety hold on it. Emails that are waiting go out once the hold is lifted.
          </Notice>
        )}
        {overdue.length > 0 && (
          <Notice tone="problem" title={`Emails are late: they were due ${dateTime.format(new Date(overdue[0].overdueSince!))}`}>
            {number.format(overdue.reduce((sum, p) => sum + p.toSend, 0))} emails are still waiting. The email tool&apos;s
            sending has most likely stopped; whoever looks after the tool should check that it is running.
          </Notice>
        )}
        {row?.warning && <Notice title={row.warning}>Correct wrong addresses under Data research before more emails go out.</Notice>}
      </div>

      <ChannelStory lines={[...channelStory("email", batches), followUpsLine([...stats.values()]), notEmailed].filter((l): l is string => !!l)} />

      <ChannelFigures
        channel="email"
        row={row}
        footer={
          totals && totals.email.sent + totals.email.unconfirmed + totals.email.skipped > 0
            ? `All months together: ${emailLine(totals.email)}.`
            : undefined
        }
      />

      <PeopleReplied
        title="What people replied"
        replies={replies}
        empty="Nobody has replied yet. When someone does, what they wrote shows here."
        noText="They replied, but the text of the reply could not be read."
      />

      <ToolWork
        title="Email campaigns"
        everything="All emails"
        empty="This month's plan has no emails."
        batches={batches}
        flag={({ item }) => {
          const bounced = (item && stats.get(item.campaignId)?.bounced) || 0;
          return bounced ? `${number.format(bounced)} bounced` : null;
        }}
        body={({ item }) => {
          if (!item) return null;
          const plan = plans.get(item.taskRowId) ?? null;
          const sending = stats.get(item.campaignId);
          if (!plan && !sending && !item.samples.length && !item.steps.length && !item.lastError) return null;
          // The mailbox reaches the email tool when the campaign is launched: IMAP added later is not part of it.
          const launchedAt = item.steps.find((step) => step.step === "launch")?.startedAt ?? null;
          return (
            <Campaign
              campaign={item}
              plan={plan}
              sending={sending}
              progress={progressOf(item)}
              repliesReadable={!!imapAddedAt && (!launchedAt || Date.parse(imapAddedAt) <= Date.parse(launchedAt))}
              dashboard={dashboard}
            />
          );
        }}
      />

      {(senderFold || deliverability.length > 0) && (
        <FoldList title="Setup">
          {senderFold}
          {deliverability.length > 0 && (
            <Fold
              icon={ShieldCheck}
              title="Mailbox health"
              hint={deliverability.some((m) => m.activeHolds > 0) ? "Paused by a safety hold" : `${number.format(deliverability.length)} in use`}
            >
              <MailboxDeliverability rows={deliverability} />
            </Fold>
          )}
        </FoldList>
      )}
    </div>
  );
}

/** One version of one campaign, opened: why it stopped, what happened to its emails, the emails, then the fine print. */
function Campaign({
  campaign,
  plan,
  sending,
  progress,
  repliesReadable,
  dashboard,
}: {
  campaign: EmailCampaign;
  plan: EmailPlan | null;
  sending: EmailStats | undefined;
  progress: SendingProgress | null;
  repliesReadable: boolean;
  dashboard: string;
}) {
  const refused = campaign.approval && !campaign.approval.open && !["yes", "feedback"].includes(campaign.approval.answer);
  const written = campaign.samples.filter((s) => s.written).length;
  const incomplete = campaign.samplesStatus === "failed" || written < campaign.samples.length;
  return (
    <>
      {campaign.approval?.open ? (
        <Notice
          title={
            incomplete
              ? `${number.format(written)} of ${number.format(campaign.samples.length)} sample emails were written`
              : "These emails wait for your approval"
          }
          action={{ href: dashboard, label: "Answer on the Dashboard" }}
        >
          {incomplete ? "Ask for changes on the Dashboard to have the missing ones written." : "Nothing is sent until you approve them."}
        </Notice>
      ) : (
        campaign.lastError && (
          <p className="max-w-[75ch] leading-relaxed">
            {refused
              ? "The sample emails were not approved, so nothing was sent."
              : (explainFailure(campaign.lastError, "email")?.reason ?? "This step stopped. The exact message is under Technical details.")}
          </p>
        )
      )}

      {sending && progress && <Sending stats={sending} progress={progress} repliesReadable={repliesReadable} />}

      {(plan || campaign.samples.length > 0) &&
        // Needed to decide while they wait for approval; afterwards they are only reading, so folded away.
        (campaign.approval?.open ? (
          <Samples campaign={campaign} plan={plan} />
        ) : (
          <More title="See the emails they get">
            <Samples campaign={campaign} plan={plan} />
          </More>
        ))}

      {plan && plan.recipients.length > 0 && (
        <More title={`Who gets them (${number.format(plan.recipients.length)})`}>
          <Recipients plan={plan} />
        </More>
      )}

      <More title="Technical details">
        <StageTrack stages={campaign.stages} />
        <Facts
          facts={[
            { label: "Task", value: campaign.taskId },
            { label: "Reference", value: campaign.reference },
            { label: "Status in the email tool", value: sending?.status || campaign.campaignStatus.toLowerCase() },
            { label: "Kind", value: campaign.type === "standard" ? "Same email for everyone" : "Written for each person" },
          ]}
        />
        {campaign.typeNote && <p className="text-muted-foreground">{campaign.typeNote}</p>}
        {campaign.approval?.reason && <p className="break-words text-muted-foreground">Note with the answer: {campaign.approval.reason}</p>}
        {campaign.lastError && <p className="break-words text-muted-foreground">{campaign.lastError}</p>}
        <OtherSamples campaign={campaign} plan={plan} />
        <StepsTimeline steps={campaign.steps} />
      </More>
    </>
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

const dayLabel = (days: number[], i: number) =>
  i === 0 ? "Sent first" : `Day ${days[i]} · ${days[i] - days[i - 1]} day${days[i] - days[i - 1] === 1 ? "" : "s"} after email ${i}`;

/** "3 emails per person over 7 days · Mon–Fri, 09:30–17:30 · up to 50 a day" */
function scheduleLine(plan: EmailPlan) {
  const days = sendDays(plan);
  const hours = plan.windowStart && plan.windowEnd ? `${plan.windowStart}–${plan.windowEnd}` : "";
  return [
    plan.emails.length
      ? `${number.format(plan.emails.length)} email${plan.emails.length === 1 ? "" : "s"} per person${days.length > 1 ? ` over ${days[days.length - 1]} days` : ""}`
      : "",
    [weekdaysLabel(plan.weekdays), hours].filter(Boolean).join(", "),
    plan.dailyLimit ? `up to ${number.format(plan.dailyLimit)} a day` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The emails people get: when they go out, and the samples per recipient, in sequence order. */
function Samples({ campaign, plan }: { campaign: EmailCampaign; plan: EmailPlan | null }) {
  const groups = new Map<string, EmailSample[]>();
  for (const sample of campaign.samples) groups.set(sample.to, [...(groups.get(sample.to) ?? []), sample]);
  const days = plan ? sendDays(plan) : [];
  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <div>
        <h6 className="font-semibold">The emails</h6>
        {plan && <p className="text-muted-foreground">{scheduleLine(plan)}</p>}
        {plan?.cta && <p className="text-muted-foreground">What they ask for: {plan.cta}</p>}
      </div>
      {campaign.samples.length === 0 ? (
        <p className="text-muted-foreground">There are no sample emails to show.</p>
      ) : (
        <div className="divide-y overflow-hidden rounded-lg border bg-background">
          {[...groups.entries()].slice(0, 1).map(([to, samples], g) => {
            const missing = samples.filter((s) => !s.written).length;
            return (
              <Fold
                key={to || g}
                title={to || "Recipient"}
                hint={missing ? `${missing} of ${samples.length} not written` : `${samples.length} email${samples.length === 1 ? "" : "s"}`}
                open={g === 0}
              >
                <ol className="grid max-w-[46rem] grid-cols-[minmax(0,1fr)] gap-3">
                  {[...samples]
                    .sort((a, b) => (a.email ?? 0) - (b.email ?? 0))
                    .map((sample, i) => {
                      const n = sample.email ?? i + 1;
                      return <SampleEmail key={i} sample={sample} badge={`Email ${n}${days.length >= n ? ` · ${dayLabel(days, n - 1)}` : ""}`} />;
                    })}
                </ol>
              </Fold>
            );
          })}
        </div>
      )}
      {groups.size > 1 && (
        <p className="text-muted-foreground">
          This is one example. Everyone gets emails written for them; {number.format(groups.size - 1)} more examples are
          under Technical details.
        </p>
      )}
    </section>
  );
}

/** The other recipients' sample emails, for whoever wants to read them all (Technical details). */
function OtherSamples({ campaign, plan }: { campaign: EmailCampaign; plan: EmailPlan | null }) {
  const groups = new Map<string, EmailSample[]>();
  for (const sample of campaign.samples) groups.set(sample.to, [...(groups.get(sample.to) ?? []), sample]);
  const days = plan ? sendDays(plan) : [];
  const rest = [...groups.entries()].slice(1);
  if (!rest.length) return null;
  return (
    <More title={`Other example emails (${number.format(rest.length)})`}>
      <div className="divide-y overflow-hidden rounded-lg border bg-background">
        {rest.map(([to, samples], g) => (
          <Fold key={to || g} title={to || "Recipient"} hint={`${samples.length} email${samples.length === 1 ? "" : "s"}`}>
            <ol className="grid max-w-[46rem] grid-cols-[minmax(0,1fr)] gap-3">
              {[...samples]
                .sort((a, b) => (a.email ?? 0) - (b.email ?? 0))
                .map((sample, i) => {
                  const n = sample.email ?? i + 1;
                  return <SampleEmail key={i} sample={sample} badge={`Email ${n}${days.length >= n ? ` · ${dayLabel(days, n - 1)}` : ""}`} />;
                })}
            </ol>
          </Fold>
        ))}
      </div>
    </More>
  );
}

/** One email as its reader sees it; an email the tool could not write is shown in its place. */
function SampleEmail({ sample, badge }: { sample: EmailSample; badge: string }) {
  return (
    <li className={cn("min-w-0 overflow-hidden rounded-lg border", !sample.written && "border-dashed")}>
      <div className="grid gap-0.5 border-b bg-muted/50 px-4 py-2.5">
        <p className="text-xs text-muted-foreground">{badge}</p>
        <p className="font-semibold break-words">{sample.written ? sample.subject || "(no subject)" : "Not written"}</p>
        {sample.preheader && <p className="text-xs break-words text-muted-foreground">{sample.preheader}</p>}
      </div>
      <div className="px-4 py-3 leading-relaxed break-words whitespace-pre-line">
        {sample.written ? (
          sample.text
        ) : (
          <span className="text-muted-foreground">
            The email tool could not write this one. Ask for changes on the Dashboard to have it written again.
          </span>
        )}
      </div>
    </li>
  );
}

function Recipients({ plan }: { plan: EmailPlan }) {
  return (
    <ul className="max-h-96 divide-y overflow-y-auto rounded-lg border bg-background">
      {plan.recipients.map((r, i) => (
        <li key={i} className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 px-4 py-2">
          <span className="min-w-0 flex-1 basis-56">
            <span className="font-medium">{r.name || "—"}</span>
            <span className="block text-xs text-muted-foreground">{[r.title, r.company].filter(Boolean).join(" · ")}</span>
          </span>
          <span className="break-all text-muted-foreground">{r.email || "—"}</span>
        </li>
      ))}
    </ul>
  );
}

/** What the email tool recorded once the campaign was in its hands. Problems are listed only when there are any. */
function Sending({ stats, progress, repliesReadable }: { stats: EmailStats; progress: SendingProgress; repliesReadable: boolean }) {
  // We can't read the mailbox's open-tracking flag from here, so "no opens" is never stated as "nobody opened it".
  const openTracked = stats.opened > 0 || stats.events.some((e) => /open/i.test(e.label));
  const some = (n: number) => (n > 0 ? number.format(n) : null);
  const reasons = stats.failureReasons.map((r) => `${r.label}: ${number.format(r.count)}`).join(" · ");
  // Activity the lines below don't already cover (e.g. clicks).
  const other = [...stats.events, ...stats.outcomes].filter((e) => !/open|bounc|complain|unsubscrib|repl/i.test(e.label));
  const unreadable = !repliesReadable && stats.replies === 0;
  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <h6 className="font-semibold">What happened</h6>
      <Facts
        facts={[
          {
            label: "Sent",
            value: `${number.format(progress.sent)} of ${number.format(progress.total)}`,
            note: stats.lastSentAt ? `last one ${dateTime.format(new Date(stats.lastSentAt))}` : undefined,
          },
          {
            label: "Still to send",
            value: number.format(progress.toSend),
            attention: !!progress.overdueSince || progress.held,
            note: progress.held
              ? "Paused by a safety hold"
              : progress.overdueSince
                ? `Late since ${dateTime.format(new Date(progress.overdueSince))}`
                : progress.nextAt
                  ? `next ${dateTime.format(new Date(progress.nextAt))}`
                  : progress.toSend > 0
                    ? "Waiting for their turn"
                    : undefined,
          },
          {
            label: "Opened",
            value: openTracked ? number.format(stats.opened) : "—",
            note: openTracked ? undefined : "No opens recorded yet",
          },
          {
            label: "Replies",
            value: unreadable ? "—" : number.format(stats.replies),
            attention: unreadable,
            note: unreadable ? "Cannot be read: the mailbox was connected without IMAP" : undefined,
          },
          {
            label: "Bounced",
            value: some(stats.bounced),
            attention: true,
            note: `${number.format(stats.hardBounced)} for good, ${number.format(stats.softBounced)} for now`,
          },
          { label: "Failed to send", value: some(stats.failed), attention: true, note: reasons || undefined },
          { label: "Not confirmed", value: some(stats.unconfirmed), attention: true, note: "The tool never confirmed these went out" },
          {
            label: "Follow-ups cancelled",
            value: some(stats.skipped),
            // The tool's reasons cover skipped and failed together; they explain the skips when nothing failed.
            note: (!stats.failed && reasons) || "On purpose, for example after a reply or a bounce",
          },
          { label: "Marked as spam", value: some(stats.complained), attention: true },
          { label: "Unsubscribed", value: some(stats.unsubscribed) },
          ...other.map((e) => ({ label: e.label, value: number.format(e.count) })),
        ]}
      />
      {stats.failureCategories.length > 0 && (
        <p className="text-muted-foreground">
          Why sends failed: {stats.failureCategories.map((f) => `${f.label.toLowerCase()} (${number.format(f.count)})`).join(", ")}
        </p>
      )}
    </section>
  );
}

/** Each mailbox this project sends from, as the email tool sees it. */
function MailboxDeliverability({ rows }: { rows: Deliverability[] }) {
  return (
    <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 text-sm">
      {rows.map((m) => (
        <li key={m.mailboxId} className="@container grid gap-2">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium break-all">{m.emailAddress}</span>
            <span className="text-muted-foreground">{[m.healthState, m.connectionState, m.provider].filter(Boolean).join(" · ")}</span>
          </p>
          <Facts
            facts={[
              { label: "Sent", value: number.format(m.sent) },
              {
                label: "Bounced",
                value: `${number.format(m.bounced)}${m.sent > 0 ? ` (${m.bounceRate}%)` : ""}`,
                attention: m.bounced > 0,
              },
              { label: "Failed", value: number.format(m.failed), attention: m.failed > 0 },
              { label: "Safety holds", value: number.format(m.activeHolds), attention: m.activeHolds > 0 },
            ]}
          />
        </li>
      ))}
    </ul>
  );
}
