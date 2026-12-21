import type { Metadata } from "next";
import {
  ArrowDown,
  ArrowRight,
  CheckCircle2,
  Hand,
  Lightbulb,
} from "lucide-react";
import { DecisionList } from "@/components/brain/decision-list";
import { ExecutionBoard } from "@/components/brain/execution-board";
import {
  ExecutionEmpty,
  ExecutionHeader,
  Pill,
  SectionTitle,
  StatTile,
  TASK_STATUS,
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
import { LANDING_CHANNEL } from "@/lib/checklist-channels";
import { loadSetupGaps } from "@/lib/brain/setup";
import { readStaging } from "@/lib/brain/staging";
import { readAutoApprove } from "@/lib/brain/auto-approve";
import { loadPaidStep } from "@/lib/brain/paid-steps";
import { loadCustomerTotals } from "@/lib/brain/read";
import { loadResults } from "@/lib/brain/results-store";
import { ResultsCard } from "@/components/brain/results-card";
import { loadRequest, planChangedSince } from "@/lib/brain/request-store";
import { buildFunnel, toolsInRun } from "@/lib/brain/tools";
import { applyTotals, type CustomerTotals } from "@/lib/brain/totals";
import type { ExecutionView } from "@/lib/brain/view";
import { cn } from "@/lib/utils";
import { loadExecutionPage, type ExecutionPageProps } from "./load";
import { requireUser } from "@/lib/auth";
import { credentialsHref } from "@/lib/credentials";
import { ReplanButton } from "@/components/brain/replan-button";
import { rerunTask, replanExecutionWithPlan } from "./actions";

export const metadata: Metadata = { title: "Dashboard" };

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
          {seoChannelCard}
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

  const tools = toolsInRun(rows.tasks);
  // Results are the customer's numbers across ALL runs (lib/brain/totals.ts), the same the sidebar and the
  // tool pages show; targets stay this month plan's. Not the Brain's achieved_number, which counts what
  // it launched (e.g. 242 enrolled), not what the tools confirm.
  const [totals, results] = await Promise.all([loadCustomerTotals(data.customer), loadResults(project.id, data.customer)]);
  // Typed-in sign-ups are for our own products only (their app counts them).
  const ownProduct = project.project_type === "own_product";
  const funnel = applyTotals(buildFunnel(rows.tasks), totals);
  const callsStage = funnel.findIndex((stage) => stage.key === "calls");
  // When the run is still live, "stopped" funnel stages were handed to the weekly batches (not failures);
  // a footnote under the list says so, so the greyed rows don't worry a non-technical owner.
  const anyInBatches = view.status !== "stopped" && funnel.some((stage) => stage.status === "stopped");

  const percentDone = view.counts.total
    ? Math.round((view.counts.done / view.counts.total) * 100)
    : 0;

  return (
    <div className="grid gap-8">
      <div className="grid gap-2">
        <ExecutionHeader
          title="Dashboard"
          staging={staging?.mode === "staging"}
          view={view}
          runs={runs}
          basePath={base}
        />
        <p className="text-sm text-muted-foreground">
          {view.approval && (
            <>
              Month plan{" "}
              {view.approval[0].toLowerCase() + view.approval.slice(1)} ·{" "}
            </>
          )}
          Started {dateTime.format(new Date(view.startedAt))}
        </p>
        {view.stopReason && (
          <p className="text-sm text-muted-foreground">
            Stopped because: {view.stopReason}
          </p>
        )}
        {supersededBy && (
          <a
            href={`${base}?run=${encodeURIComponent(supersededBy.runKey)}`}
            className="inline-flex w-fit items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 text-sm font-medium text-primary outline-none hover:bg-primary/10 focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            This plan was re-run — the actual execution is in the newer run. Open it
            <ArrowRight className="size-3.5" aria-hidden />
          </a>
        )}
      </div>

      <WhereThingsStand
        totals={totals}
        plan={view.plan}
        waiting={waiting}
        startNeeded={startNeeded}
      />

      {seoChannelCard}

      {view.managerNote && <ManagerNoteCard note={view.managerNote} />}

      {results ? (
        <ResultsCard
          projectId={project.id}
          data={ownProduct ? results : { ...results, signups: null }}
          target={view.plan.target}
          unit={view.plan.goalUnit}
          batch={view.batches.find((b) => b.weekStart === results.monday)?.label ?? null}
          canEdit={project.owner_id === user.id}
        />
      ) : (
        <p className="text-sm text-muted-foreground">The results could not be read from the CRM just now.</p>
      )}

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

      {paidStep && (
        <div id="paid-step" className="scroll-mt-20">
          <PaidStepCard
            projectId={project.id}
            step={paidStep}
            task={
              paidTask
                ? {
                    agent: paidTask.agent,
                    what:
                      typeof paidOrder.task === "string" ? paidOrder.task : "",
                    target:
                      typeof paidOrder.target === "string"
                        ? paidOrder.target
                        : "",
                  }
                : null
            }
          />
        </div>
      )}

      {/* Progress and what needs you. Each tool's result is in the pipeline below (not repeated here). */}
      <section aria-label="At a glance" className="grid gap-3">
        <SectionTitle>At a glance</SectionTitle>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:max-w-3xl">
        <StatTile
          label="Tasks done"
          value={number.format(view.counts.done)}
          of={number.format(view.counts.total)}
          percent={percentDone}
          note={`${percentDone}% of this month's work`}
        />
        {waiting > 0 ? (
          <a
            href={startNeeded ? "#paid-step" : "#decisions"}
            className="grid content-start gap-2 rounded-xl border border-amber-500/60 bg-amber-500/10 p-4 outline-none hover:bg-amber-500/15 focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <p className="text-sm text-amber-900">Waiting for you</p>
            <p className="text-3xl leading-none font-semibold tabular-nums">
              {number.format(waiting)}
            </p>
            <p className="flex items-center gap-1 text-xs font-medium text-amber-900">
              {startNeeded
                ? `Start ${paidStep?.taskId}`
                : `Review decision${waiting === 1 ? "" : "s"}`}
              <ArrowDown className="size-3" aria-hidden />
            </p>
          </a>
        ) : (
          <div className="grid content-start gap-2 rounded-xl border p-4">
            <p className="text-sm text-muted-foreground">Waiting for you</p>
            <p className="flex items-center gap-2 text-3xl leading-none font-semibold tabular-nums">
              0
              <CheckCircle2 className="size-6 text-emerald-700" aria-hidden />
            </p>
            <p className="text-xs text-muted-foreground">
              {view.status === "done"
                ? "Every task is finished"
                : "The Brain will ask when it needs you"}
            </p>
          </div>
        )}
        </div>
      </section>

      <div className="grid gap-3">
        {funnel.length > 0 && (
          <section className="grid content-start gap-3">
            <SectionTitle
              aside={
                funnel.some((stage) => stage.planTarget != null && stage.target != null && stage.planTarget !== stage.target)
                  ? "Targets capped (Staging (real prospects, small), or test mode): plan targets in brackets"
                  : undefined
              }
            >
              Progress · results so far, targets for this month
            </SectionTitle>
            <ol className="grid divide-y rounded-xl border px-4">
              {funnel.map((stage) => {
                // While a run is still going, a month-plan stage reads "stopped" only because the weekly
                // batches took it over, not because it failed — show the gentler "In weekly batches" so a
                // non-technical owner doesn't read a normal hand-off as something going wrong. A stage that
                // reached its target shows "Done"; once the whole run is over, "Stopped" is left as-is.
                const metTarget =
                  stage.achieved != null && stage.target != null && stage.target > 0 && stage.achieved >= stage.target;
                const handedToBatches = stage.status === "stopped" && view.status !== "stopped";
                const status = metTarget
                  ? TASK_STATUS.done
                  : handedToBatches
                    ? { label: "In weekly batches", tone: "bg-muted text-muted-foreground" }
                    : TASK_STATUS[stage.status];
                const started = stage.achieved != null;
                // "Interested" has no target of its own: it is a share of the calls made.
                const callsMade = callsStage !== -1 ? funnel[callsStage].achieved : null;
                const interested = stage.key === "interested";
                const base = interested ? callsMade : stage.target;
                // Each bar is that stage's own progress to its target, so every row reads the same way.
                const percent = started && base ? Math.round(((stage.achieved ?? 0) / base) * 100) : null;
                const width = percent != null ? Math.min(100, Math.max(percent, stage.achieved ? 2 : 0)) : 0;
                const short =
                  stage.status === "done" && stage.target != null && started ? stage.target - (stage.achieved ?? 0) : 0;
                const capped = stage.planTarget != null && stage.target != null && stage.planTarget !== stage.target;
                return (
                  <li
                    key={stage.key}
                    className="grid items-center gap-x-5 gap-y-1.5 py-3.5 sm:grid-cols-[11rem_minmax(0,1fr)_8.5rem_6.5rem]"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{stage.label}</p>
                      <p className="truncate text-xs text-muted-foreground">{stage.agent}</p>
                    </div>

                    <div className="grid gap-1">
                      <div className="h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                        <div
                          className={cn("h-full rounded-full", percent != null && percent >= 100 ? "bg-emerald-600" : "bg-primary")}
                          style={{ width: `${width}%` }}
                        />
                      </div>
                      {short > 0 && (
                        <p className="text-xs text-muted-foreground">{number.format(short)} short of the target</p>
                      )}
                    </div>

                    <p className="text-sm tabular-nums sm:text-right">
                      {started ? (
                        <>
                          <span className="text-lg leading-none font-semibold">{number.format(stage.achieved ?? 0)}</span>
                          {interested ? (
                            callsMade != null && <span className="text-muted-foreground"> of {number.format(callsMade)} calls</span>
                          ) : (
                            stage.target != null && (
                              <span className="text-muted-foreground">
                                {" "}/ {number.format(stage.target)}
                                {capped && ` (${number.format(stage.planTarget!)})`}
                              </span>
                            )
                          )}
                          {percent != null && (
                            <span className="block text-xs text-muted-foreground">
                              {percent}% {interested ? "interested" : "of target"}
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="text-muted-foreground">
                          {stage.target != null ? `Target ${number.format(stage.target)}` : "Not started"}
                        </span>
                      )}
                    </p>

                    <div className="sm:justify-self-end">
                      <Pill className={status.tone}>{status.label}</Pill>
                    </div>
                  </li>
                );
              })}
            </ol>
            {anyInBatches && (
              <p className="text-xs text-muted-foreground">
                &quot;In weekly batches&quot; means the month&apos;s plan for that step has been handed over to the
                weekly batches — it carries on there, nothing failed.
              </p>
            )}
          </section>
        )}
        {tools.unconnected.length > 0 && (
          <p className="text-sm text-muted-foreground">
            In the plan but not connected to the Brain yet, so there is nothing to show:{" "}
            {tools.unconnected.join(", ")}.
          </p>
        )}
      </div>

      {view.openDecisions.length > 0 && (
        <section id="decisions" className="grid scroll-mt-20 gap-3">
          <div className="flex items-center gap-3 rounded-xl bg-primary px-4 py-3 text-primary-foreground">
            <Hand className="size-5 shrink-0" aria-hidden />
            <div>
              <p className="text-xs font-semibold tracking-wide uppercase opacity-85">
                Your next step
              </p>
              <p className="font-semibold">
                {view.openDecisions.length} decision
                {view.openDecisions.length === 1 ? " is" : "s are"} waiting for
                a person
              </p>
            </div>
          </div>
          <DecisionList projectId={project.id} decisions={view.openDecisions} />
        </section>
      )}

      {canReplan && (
        <ReplanButton projectId={project.id} replan={replanExecutionWithPlan} />
      )}

      <ExecutionBoard
        columns={view.columns}
        weeks={view.weeks}
        projectId={project.id}
        canRerun={project.owner_id === user.id}
        rerun={rerunTask}
      />

      {view.review && <Review review={view.review} />}

      {view.weeklyReviews.length > 0 && <WeeklyReviews items={view.weeklyReviews} />}

      {/* Settings grouped together and out of the way, so the top of the page stays about progress and
          what needs the owner. Each still has its own "Change" control. */}
      {(channelsCard || autoBuildPanel || (staging && !latestOver) || (autoApproveSaved && !latestOver)) && (
        <section aria-label="Settings" className="grid gap-3">
          <SectionTitle>Settings</SectionTitle>
          {channelsCard}
          {autoBuildPanel}
          {staging && !latestOver && <RunModeCard projectId={project.id} saved={staging} />}
          {autoApproveSaved && !latestOver && <AutoApproveCard projectId={project.id} saved={autoApproveSaved} />}
        </section>
      )}

      <MonthPlan plan={view.plan} />

      <p className="text-xs text-muted-foreground">
        This page updates as your campaign runs. Anything you approve here is
        applied the next time it runs.
      </p>
    </div>
  );
}

/**
 * The Dashboard's hero: one plain-English paragraph so a non-technical viewer knows where things stand
 * before any of the detail below, and — most important — a clear "something needs you" prompt that jumps
 * to it. Activity is built only from confirmed tool numbers (lib/brain/totals.ts). Renders nothing when
 * there is neither anything to report nor anything waiting.
 */
function WhereThingsStand({
  totals,
  plan,
  waiting,
  startNeeded,
}: {
  totals: CustomerTotals | null;
  plan: ExecutionView["plan"];
  waiting: number;
  startNeeded: boolean;
}) {
  if (!totals && waiting === 0) return null;
  const n = (v: number) => number.format(v);
  const join = (parts: string[]) =>
    parts.length <= 1 ? parts[0] ?? "" : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

  const found: string[] = [];
  const sent: string[] = [];
  if (totals) {
    if (totals.leads.companies) found.push(`${n(totals.leads.companies)} ${totals.leads.companies === 1 ? "company" : "companies"}`);
    if (totals.leads.people) found.push(`${n(totals.leads.people)} ${totals.leads.people === 1 ? "person" : "people"}`);
    if (totals.email.sent) sent.push(`${n(totals.email.sent)} ${totals.email.sent === 1 ? "email" : "emails"}`);
    if (totals.calls.total) sent.push(`${n(totals.calls.total)} ${totals.calls.total === 1 ? "call" : "calls"}`);
    if (totals.whatsapp.sent) sent.push(`${n(totals.whatsapp.sent)} WhatsApp ${totals.whatsapp.sent === 1 ? "message" : "messages"}`);
  }

  const clauses: string[] = [];
  if (found.length) clauses.push(`found ${join(found)}`);
  if (sent.length) clauses.push(`sent ${join(sent)}`);

  const activity = clauses.length ? `So far your campaign has ${clauses.join(", and ")}.` : "Your campaign is getting started.";

  return (
    <section aria-label="Where things stand" className="grid gap-3 rounded-xl border bg-muted/30 p-4">
      <div className="grid gap-1.5">
        {totals && (
          <p className="text-sm leading-relaxed">
            <span className="font-semibold">Where things stand. </span>
            {activity}
            {totals.interested > 0 && (
              <>
                {" "}
                {n(totals.interested)} {totals.interested === 1 ? "person is" : "people are"} interested.
              </>
            )}
          </p>
        )}
        {plan.target != null && (
          <p className="text-sm text-muted-foreground">
            This month&apos;s goal: {n(plan.target)} {plan.goalUnit}.
          </p>
        )}
      </div>

      {waiting > 0 && (
        <a
          href={startNeeded ? "#paid-step" : "#decisions"}
          className="inline-flex w-fit items-center gap-2 rounded-lg border border-amber-500/60 bg-amber-500/10 px-3 py-2 text-sm font-medium text-amber-900 outline-none hover:bg-amber-500/15 focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <Hand className="size-4 shrink-0" aria-hidden />
          {waiting === 1 ? "1 thing needs you" : `${n(waiting)} things need you`} — take a look
          <ArrowDown className="size-3.5 shrink-0" aria-hidden />
        </a>
      )}
    </section>
  );
}

function ManagerNoteCard({ note }: { note: NonNullable<ExecutionView["managerNote"]> }) {
  const status =
    note.onTrack == null
      ? null
      : note.onTrack
        ? { label: "On track", tone: "bg-emerald-600/10 text-emerald-800" }
        : { label: "Behind", tone: "bg-amber-500/20 text-amber-900" };
  return (
    <section aria-label="Manager's note" className="grid gap-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Manager&apos;s note{note.label ? ` · ${note.label}` : note.week ? ` · week ${note.week}` : ""}</h2>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {status && <Pill className={status.tone}>{status.label}</Pill>}
          <span>{dateTime.format(new Date(note.at))}</span>
        </div>
      </div>

      {note.target != null && (
        <div className="grid gap-1.5">
          <p className="text-sm tabular-nums">
            <span className="text-lg font-semibold">{number.format(note.soFar)}</span>
            <span className="text-muted-foreground">
              {" "}of {number.format(note.target)} interested leads this month
              {note.expectedByNow != null && ` · ${number.format(note.expectedByNow)} expected by now`}
            </span>
          </p>
          <div
            className="h-2 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label="Interested leads against the month's target"
            aria-valuemin={0}
            aria-valuemax={note.target}
            aria-valuenow={note.soFar}
          >
            <div
              className={cn("h-full rounded-full", note.onTrack === false ? "bg-amber-500" : "bg-emerald-600")}
              style={{ width: `${note.percent ?? 0}%` }}
            />
          </div>
        </div>
      )}

      {(note.behind || note.cause) && (
        <p className="text-sm leading-relaxed">
          {note.behind && <span className="font-medium">Behind at: {note.behind}. </span>}
          {note.cause}
          {note.nextStep && <span className="text-muted-foreground"> Next: {note.nextStep}</span>}
        </p>
      )}

      {(note.channels.length > 0 || note.campaigns.length > 0 || note.ladder.length > 0 || note.listClean.length > 0) && (
        <details className="group grid gap-3">
          <summary className="w-fit cursor-pointer list-none text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
            <span className="group-open:hidden">Show the per-campaign detail</span>
            <span className="hidden group-open:inline">Hide the per-campaign detail</span>
          </summary>

          <div className="mt-3 grid gap-3">
            {note.channels.length > 0 && (
              <ul className="grid gap-1.5 text-sm">
                {note.channels.map((c) => (
                  <li key={c.channel} className="grid gap-0.5">
                    <span>
                      <span className="font-medium">{c.channel}:</span>{" "}
                      {c.winner ? `keeping version ${c.winner} (works best so far)` : "still testing — no best version yet"}
                      {c.why && <span className="text-muted-foreground"> ({c.why})</span>}
                    </span>
                    {c.nextChange && <span className="text-muted-foreground">Trying this week: {c.nextChange}</span>}
                  </li>
                ))}
              </ul>
            )}

            {note.campaigns.length > 0 && (
              <ul className="grid gap-1.5 text-sm">
                {note.campaigns.map((c) => (
                  <li key={c.campaign} className="grid gap-0.5">
                    <span>
                      <span className="font-medium">{c.campaign}:</span> {c.explanation}
                    </span>
                    <span className="text-muted-foreground">
                      Proposed: {c.change}
                      {c.why && ` (${c.why})`}
                      {c.needsPerson ? " · needs your approval" : c.change !== "keep" ? " · the manager does this itself" : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {note.ladder.length > 0 && (
              <ul className="grid gap-1 text-sm text-muted-foreground">
                {note.ladder.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            )}

            {note.listClean.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Left out of the outreach list: {note.listClean.map((r) => `${number.format(r.count)} ${r.reason}`).join(", ")}.
              </p>
            )}
          </div>
        </details>
      )}
    </section>
  );
}

function WeeklyReviews({ items }: { items: ExecutionView["weeklyReviews"] }) {
  return (
    <section className="grid gap-3">
      <SectionTitle>Monday reviews</SectionTitle>
      <ul className="grid gap-2">
        {items.map((item, i) => (
          <li key={`${item.week}-${i}`} className="grid gap-1 rounded-xl border p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{item.label ?? (item.week ? `Week ${item.week}` : "Week")}{item.behind ? ` · behind at: ${item.behind}` : ""}</span>
              <span>{dateTime.format(new Date(item.at))}</span>
            </div>
            <p className="leading-relaxed">{item.text}</p>
          </li>
        ))}
      </ul>
    </section>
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
