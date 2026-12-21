import type { Metadata } from "next";
import { ArrowRight, CircleCheck, Hand, Lightbulb, TriangleAlert } from "lucide-react";
import { DecisionList } from "@/components/brain/decision-list";
import { ExecutionBoard } from "@/components/brain/execution-board";
import {
  ExecutionEmpty,
  ExecutionHeader,
  Pill,
  SectionTitle,
  dateTime,
  number,
} from "@/components/brain/parts";
import { PaidStepCard } from "@/components/brain/paid-step-card";
import { RequestPanel } from "@/components/brain/request-panel";
import { RunModeCard } from "@/components/brain/run-mode-card";
import { AutoApproveCard } from "@/components/brain/auto-approve-card";
import { ChannelsCard } from "@/components/brain/channels-card";
import { SeoChannelCard } from "@/components/brain/seo-channel-card";
import { SeoAutomationPanel } from "@/components/brain/seo-automation-panel";
import { loadSeoAutomation } from "@/lib/brain/seo-automation-store";
import { loadChannels } from "@/lib/brain/channels-store";
import { loadSeoChannel } from "@/lib/brain/seo-channel-store";
import { CHANNEL_CODES, LANDING_CHANNEL } from "@/lib/checklist-channels";
import { loadSetupGaps } from "@/lib/brain/setup";
import { readStaging } from "@/lib/brain/staging";
import { readAutoApprove } from "@/lib/brain/auto-approve";
import { loadPaidStep } from "@/lib/brain/paid-steps";
import { loadCustomerTotals } from "@/lib/brain/read";
import { loadResults } from "@/lib/brain/results-store";
import { ResultsCard } from "@/components/brain/results-card";
import { loadRequest, planChangedSince } from "@/lib/brain/request-store";
import { buildFunnel, toolsInRun } from "@/lib/brain/tools";
import { channelRows, monthSteps, onTrackNow, plannedBy, type ChannelKey } from "@/lib/brain/overview";
import { STEPS, workBatches } from "@/lib/brain/work";
import { dayMonth, describeMonth, type ExecutionView } from "@/lib/brain/view";
import { MonthOverview } from "@/components/brain/month-overview";
import { SignupsForm } from "@/components/brain/signups-form";
import { WeeklyCheck } from "@/components/brain/weekly-check";
import { cn } from "@/lib/utils";
import { loadExecutionPage, type ExecutionPageProps } from "./load";
import { requireUser } from "@/lib/auth";
import { credentialsHref } from "@/lib/credentials";
import { ReplanButton } from "@/components/brain/replan-button";
import { rerunTask, replanExecutionWithPlan } from "./actions";

export const metadata: Metadata = { title: "Dashboard" };

const dayOf = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

const ACTION_STATE = {
  open: {
    label: "Waiting for a decision",
    tone: "bg-amber-500/20 text-amber-900",
  },
  accepted: { label: "Accepted", tone: "bg-emerald-500/15 text-emerald-800" },
  rejected: { label: "Rejected", tone: "bg-muted text-muted-foreground" },
  suggested: { label: "Suggested", tone: "bg-muted text-muted-foreground" },
} as const;

export default async function ExecutionPage(props: ExecutionPageProps) {
  const { project, data, base } = await loadExecutionPage(props);
  const { user } = await requireUser();
  // Starting execution is asked for here and done by the Brain's worker; see lib/brain/requests.ts.
  const [request, gaps, channels] = await Promise.all([
    // Only the project's owner (the admin) sees why a plan cannot be approved.
    loadRequest(project.id, project.owner_id === user.id),
    loadSetupGaps(project.id),
    loadChannels(project.id),
  ]);
  const channelsCard = channels.available && (
    <ChannelsCard projectId={project.id} saved={channels.channels} planNote={channels.planNote} />
  );
  // The "Landing page + pSEO" channel spans two human-driven tools; show a guided status card only when
  // it's ticked. Read both tools lazily (not in the Promise.all) so projects without it skip the reads.
  const seoChannel = channels.channels.includes(LANDING_CHANNEL) ? await loadSeoChannel(project.id) : null;
  // Owner-only one-approval auto build+publish for this channel (hidden until migration 0025 is applied).
  const seoAutomation = seoChannel && project.owner_id === user.id ? await loadSeoAutomation(project.id) : null;
  const seoChannelCard = seoChannel && <SeoChannelCard view={seoChannel} />;
  // The auto-build toggle is a setting, so on the main board it lives in the grouped "Settings" section
  // further down (it still shows next to the SEO status in the pre-run view).
  const autoBuildPanel = seoAutomation?.available ? (
    <SeoAutomationPanel projectId={project.id} initial={seoAutomation} />
  ) : null;
  // Never-block (Build 2): only when no ticked channel can send at all; one missing sender only waits.
  const accountsHref = gaps.nothingCanSend ? credentialsHref(project.id) : undefined;
  const saved = readStaging(project);
  const staging = saved.available ? saved : undefined;
  const autoApprove = readAutoApprove(project as { auto_approve_seconds?: number | null });
  const autoApproveSaved = autoApprove.available
    ? { enabled: autoApprove.enabled, seconds: autoApprove.seconds }
    : undefined;
  if (data.state !== "ok") {
    if (data.state === "no_runs" && request.available) {
      return (
        <div className="grid gap-6">
          {channelsCard}
          {seoChannelCard && <div className="@container rounded-xl border">{seoChannelCard}</div>}
          {autoBuildPanel}
          <RequestPanel
            projectId={project.id}
            request={request.view}
            canStart
            accountsHref={accountsHref}
            staging={staging}
          />
        </div>
      );
    }
    return <ExecutionEmpty data={data} />;
  }

  const { view, runs, rows } = data;
  // A new month can be planned only when the latest run is over.
  const latestOver =
    runs[0]?.status === "done" || runs[0]?.status === "stopped";

  // A stopped run that a newer run came after was closed to be re-run (its tasks were cancelled by the
  // re-plan, so they carry no result). The actual execution is in that newer run — point to it, so an
  // empty "stopped" run does not look like lost data. runs is newest-first, so the successor is the one
  // just before the current run in the list.
  const currentRunIndex = runs.findIndex((r) => r.runKey === view.runKey);
  const supersededBy =
    view.status === "stopped" && currentRunIndex > 0 ? runs[currentRunIndex - 1] : null;

  // The "re-run with the updated plan" card is only meaningful when the GTM plan was re-finalised after
  // this run was planned; otherwise it is just noise. Owner-only, and only when the plan is genuinely newer.
  const canReplan = project.owner_id === user.id && (await planChangedSince(project.id, view.startedAt));

  // The Brain never starts a task that buys data on its own; it waits here for a person.
  const paidStep = latestOver ? null : await loadPaidStep(project.id);
  const paidTask = paidStep
    ? rows.tasks.find((task) => task.task_id === paidStep.taskId)
    : undefined;
  const paidOrder = (paidTask?.work_order ?? {}) as {
    task?: unknown;
    target?: unknown;
  };
  // A step waiting to be started counts as something waiting for the person, like a decision.
  const startNeeded =
    paidStep?.status === "waiting" || paidStep?.status === "failed";
  const waiting = view.openDecisions.length + (startNeeded ? 1 : 0);

  const paidCard = view.columns.flatMap((column) => column.cards).find((card) => card.taskId === paidStep?.taskId);
  const paidPanel = paidStep && (
    <PaidStepCard
      projectId={project.id}
      step={paidStep}
      task={
        paidTask
          ? {
              agent: paidTask.agent,
              what: typeof paidOrder.task === "string" ? paidOrder.task : "",
              target: typeof paidOrder.target === "string" ? paidOrder.target : "",
              title: STEPS.find((step) => step.key === paidCard?.step)?.does,
              place: [paidCard?.campaign?.name, paidCard?.weekLabel].filter(Boolean).join(" · "),
            }
          : null
      }
    />
  );

  const tools = toolsInRun(rows.tasks);
  // Results are the customer's numbers across ALL runs (lib/brain/totals.ts), the same the sidebar and the
  // tool pages show; targets stay this month plan's.
  const [totals, data027] = await Promise.all([loadCustomerTotals(data.customer), loadResults(project.id, data.customer)]);
  const results = data027?.results ?? null;
  const isOwner = project.owner_id === user.id;
  // Typed-in sign-ups are for our own products only (their app counts them).
  const ownProduct = project.project_type === "own_product";

  // The live numbers are the current month's. An earlier month's plan must not lend them its goal or targets.
  const thisMonth = view.month.startsWith(new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7));
  const planned = thisMonth ? plannedBy(buildFunnel(rows.tasks)) : new Map<string, number | null>();
  const onlyMonth = new Set(runs.map((r) => describeMonth(r.month).month)).size === 1;
  const interested = results ? results.people.interested : null;
  const ticked = (["Email", "AI calls", "WhatsApp"] as const)
    .filter((label) => channels.channels.includes(label))
    .map((label) => CHANNEL_CODES[label] as ChannelKey);
  const rowsPerChannel = channelRows({ lines: results?.lines ?? [], planned, ticked, calls: totals?.calls ?? null });

  const sent = results?.tasks ?? null;
  const batches = workBatches(view, sent);
  const thisWeek = view.batches.find((b) => b.weekStart === data027?.monday);
  const currentBatch = thisWeek ?? view.batches.at(-1);
  const review = view.review && <Review review={view.review} />;
  // Each settings card keeps its own "Change" control; here they read as one list.
  const settings = [
    channelsCard,
    autoBuildPanel,
    staging && !latestOver && <RunModeCard projectId={project.id} saved={staging} />,
    autoApproveSaved && !latestOver && <AutoApproveCard projectId={project.id} saved={autoApproveSaved} />,
  ].filter(Boolean);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
      <div className="grid gap-2">
        <ExecutionHeader title="Dashboard" staging={staging?.mode === "staging"} view={view} runs={runs} basePath={base} />
        <p className="text-sm text-muted-foreground">
          {view.approval && <>Month plan {view.approval[0].toLowerCase() + view.approval.slice(1)} · </>}
          Started {dateTime.format(new Date(view.startedAt))}
        </p>
        {view.stopReason && <p className="text-sm text-muted-foreground">Stopped because: {view.stopReason}</p>}
        {supersededBy && (
          <a
            href={`${base}?run=${encodeURIComponent(supersededBy.runKey)}`}
            className="inline-flex w-fit items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 text-sm font-medium text-primary outline-none hover:bg-primary/10 focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            This plan was re-run. The work continues in the newer run: open it
            <ArrowRight className="size-3.5" aria-hidden />
          </a>
        )}
      </div>

      {request.available && (request.view.active || latestOver) && (
        <RequestPanel
          projectId={project.id}
          request={request.view}
          canStart={latestOver}
          again
          accountsHref={accountsHref}
          staging={staging}
        />
      )}
      {channels.planNote && (
        <a href="#settings" className="flex w-fit items-center gap-2 rounded-md text-sm font-medium text-amber-900 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50">
          <TriangleAlert className="size-4 shrink-0" aria-hidden />
          Your plan does not match your channels. See Settings below.
        </a>
      )}
      {canReplan && <ReplanButton projectId={project.id} replan={replanExecutionWithPlan} />}

      {waiting > 0 ? (
        <section aria-labelledby="needs-you" className="overflow-hidden rounded-xl border border-amber-500/60">
          <h3 id="needs-you" className="flex items-center gap-2.5 border-b border-amber-500/40 bg-amber-500/15 px-4 py-3 font-semibold text-amber-950 sm:px-5">
            <Hand className="size-5 shrink-0" aria-hidden />
            {waiting === 1 ? "1 question needs your answer" : `${number.format(waiting)} questions need your answer`}
          </h3>
          {startNeeded && <div id="paid-step" className="scroll-mt-20 border-b last:border-b-0">{paidPanel}</div>}
          {view.openDecisions.length > 0 && (
            <div id="decisions" className="scroll-mt-20">
              <DecisionList projectId={project.id} decisions={view.openDecisions} />
            </div>
          )}
        </section>
      ) : (
        !latestOver && (
          <p className="flex items-center gap-2 text-sm">
            <CircleCheck className="size-5 shrink-0 text-emerald-700" aria-hidden />
            Nothing needs you right now. The work carries on by itself.
          </p>
        )
      )}
      {!startNeeded && paidPanel}

      {latestOver && review}

      <section aria-label="This month" className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <SectionTitle>This month</SectionTitle>
        {!thisMonth && (
          <p className="text-sm text-muted-foreground">
            This plan is for {describeMonth(view.month).month}; the numbers here are for the month we are in now.
          </p>
        )}
        {!results && <p className="text-sm text-muted-foreground">The results could not be read from the CRM just now.</p>}
        <MonthOverview
          target={thisMonth ? view.plan.target : null}
          unit={view.plan.goalUnit.replace(/\bsignups?\b/i, "sign-ups")}
          ownProduct={ownProduct}
          interested={interested}
          expected={thisMonth ? (view.managerNote?.expectedByNow ?? null) : null}
          expectedBy={view.managerNote ? dayOf.format(new Date(view.managerNote.at)) : null}
          onTrack={thisMonth ? onTrackNow(view.managerNote, interested) : null}
          steps={monthSteps({ totals, people: results?.people ?? null, planned, onlyMonth })}
        >
          {ownProduct && data027?.signups && (
            <SignupsForm
              projectId={project.id}
              month={data027.signups.month}
              saved={data027.signups.thisWeek}
              weekOf={dayMonth(data027.monday)}
              canEdit={isOwner}
            />
          )}
        </MonthOverview>
      </section>

      {results ? (
        <section aria-label="Channels" className="grid grid-cols-[minmax(0,1fr)] gap-3">
          <SectionTitle>How each channel is doing this month</SectionTitle>
          <ResultsCard rows={rowsPerChannel} results={results} campaigns={view.plan.campaigns} batch={thisWeek?.label ?? null} base={base}>
            {seoChannelCard}
          </ResultsCard>
        </section>
      ) : (
        seoChannelCard && <div className="@container rounded-xl border">{seoChannelCard}</div>
      )}

      <ExecutionBoard
        key={view.runKey}
        batches={batches}
        columns={view.columns}
        weeks={view.weeks}
        sent={sent}
        counts={view.counts}
        currentKey={currentBatch ? `W${currentBatch.n}` : null}
        projectId={project.id}
        canRerun={isOwner}
        rerun={rerunTask}
      />
      {tools.unconnected.length > 0 && (
        <p className="text-sm text-muted-foreground">
          In the plan but not connected yet, so there is nothing to show: {tools.unconnected.join(", ")}.
        </p>
      )}

      {!latestOver && review}

      {view.managerNote && (
        <WeeklyCheck note={view.managerNote} earlier={view.weeklyReviews.slice(1)} campaigns={view.plan.campaigns} />
      )}

      {settings.length > 0 && (
        <section id="settings" aria-label="Settings" className="grid scroll-mt-20 grid-cols-[minmax(0,1fr)] gap-3">
          <SectionTitle>Settings</SectionTitle>
          <div className="divide-y rounded-xl border">
            {settings.map((card, i) => (
              <div key={i} className="[&>section]:rounded-none [&>section]:border-0 [&>section]:bg-transparent">
                {card}
              </div>
            ))}
          </div>
        </section>
      )}

      <MonthPlan plan={view.plan} />

      <p className="text-xs text-muted-foreground">
        This page updates as your campaign runs. Anything you approve here is applied the next time it runs.
      </p>
    </div>
  );
}

function Review({ review }: { review: NonNullable<ExecutionView["review"]> }) {
  return (
    <section className="grid gap-3">
      <SectionTitle aside={dateTime.format(new Date(review.reviewedAt))}>
        The Brain&apos;s review
      </SectionTitle>

      <div className="grid gap-3 md:grid-cols-2">
        <ReviewList title="What worked" items={review.worked} />
        <ReviewList title="What is short" items={review.short} />
      </div>

      {review.actions.length > 0 && (
        <div className="grid gap-2">
          <h4 className="flex items-center gap-1.5 text-sm font-semibold">
            <Lightbulb className="size-4 text-muted-foreground" aria-hidden />
            Suggested actions
          </h4>
          <ul className="grid gap-2">
            {review.actions.map((action, i) => {
              const state = ACTION_STATE[action.state];
              return (
                <li
                  key={action.id ?? i}
                  className="grid gap-1 rounded-xl border p-3 text-sm"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="min-w-0 flex-1 font-medium">{action.text}</p>
                    <Pill className={cn("shrink-0", state.tone)}>
                      {state.label}
                    </Pill>
                  </div>
                  {action.why && (
                    <p className="leading-relaxed text-muted-foreground">
                      {action.why}
                    </p>
                  )}
                  {action.taskId && (
                    <p className="text-xs text-muted-foreground">
                      About task {action.taskId}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}

function ReviewList({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="rounded-xl border p-4">
      <h4 className="mb-2 text-sm font-semibold">{title}</h4>
      <ul className="grid list-disc gap-1.5 pl-4 text-sm leading-relaxed">
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

function MonthPlan({ plan }: { plan: ExecutionView["plan"] }) {
  if (!plan.objectives.length && !plan.revenue.length && !plan.blocked.length)
    return null;
  return (
    <details className="group rounded-xl border">
      <summary className="cursor-pointer list-none px-4 py-3 font-semibold [&::-webkit-details-marker]:hidden">
        The full plan behind this month&apos;s work
        <span className="ml-2 text-sm font-normal text-muted-foreground group-open:hidden">
          Show
        </span>
        <span className="ml-2 hidden text-sm font-normal text-muted-foreground group-open:inline">
          Hide
        </span>
      </summary>
      <div className="grid gap-5 border-t px-4 py-4 text-sm">
        {plan.revenue.length > 0 && (
          <div className="grid gap-2">
            <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Revenue picture
            </h4>
            <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {plan.revenue.map((stat) => (
                <div key={stat.label} className="rounded-lg border p-3">
                  <dt className="text-xs text-muted-foreground">
                    {stat.label}
                  </dt>
                  <dd className="font-semibold">{stat.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
        <PlanList title="Objectives" items={plan.objectives} />
        <PlanList title="Still missing or blocked" items={plan.blocked} />
        <PlanList title="Measures being tracked" items={plan.kpisToTrack} />
      </div>
    </details>
  );
}

function PlanList({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="grid gap-2">
      <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {title}
      </h4>
      <ul className="grid list-disc gap-1 pl-4 leading-relaxed">
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  );
}
