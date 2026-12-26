import type { Metadata } from "next";
import { Bot, ChevronRight, PhoneCall, PhoneOutgoing } from "lucide-react";
import {
  ExecutionEmpty,
  ExecutionHeader,
  Pill,
  SectionTitle,
  StageTrack,
  StepsTimeline,
  dateTime,
  number,
} from "@/components/brain/parts";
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
import { CallerCard } from "@/components/brain/caller-card";
import { AccountStatusCard } from "@/components/brain/account-status-card";
import { CallScriptCard } from "@/components/brain/call-script";
import { TestCallCard } from "@/components/brain/test-call-card";
import { explainFailure } from "@/lib/brain/decision-words";
import { loadAccountStatus } from "@/lib/brain/account-status";
import { loadCallSyncHealth } from "@/lib/brain/call-sync";
import { loadCaller } from "@/lib/brain/caller-store";
import { loadResults } from "@/lib/brain/results-store";
import { loadReplies } from "@/lib/brain/replies-store";
import { loadVoice } from "@/lib/brain/voice-store";
import { loadScript } from "@/lib/brain/script-store";
import {
  loadCallProgress,
  loadCallRecords,
  loadCallScripts,
  loadCustomerTotals,
  type CallCampaignRecord,
  type CallProgress,
  type CallRecord,
} from "@/lib/brain/read";
import { callOutcomeLine } from "@/lib/brain/totals";
import { channelStory, channelThisMonth, toolBatches, toolQuestions } from "@/lib/brain/tool-work";
import {
  buildCallTiles,
  buildCallsReport,
  callHealth,
  liveCallLabel,
  summariseLiveCalls,
  type CallCampaign,
  type CallScript,
  type LiveCallSummary,
} from "@/lib/brain/tools";
import { cn } from "@/lib/utils";
import { loadExecutionPage, type ExecutionPageProps } from "../load";

export const metadata: Metadata = { title: "Calls" };

function duration(seconds: number) {
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function outcomeTone(outcome: string) {
  const value = outcome.toLowerCase();
  if (value === "interested") return "bg-emerald-500/15 text-emerald-800";
  if (value.includes("fail") || value.includes("dropped")) return "bg-destructive/10 text-destructive";
  return "bg-muted text-muted-foreground";
}

export default async function CallsPage(props: ExecutionPageProps) {
  const { project, data, base, query } = await loadExecutionPage(props);
  const [caller, accountStatus, callSync] = await Promise.all([
    loadCaller(project.id, project.owner_id),
    loadAccountStatus(project.id),
    loadCallSyncHealth(project.id),
  ]);
  const callerReady = caller.view.ready;

  const callerFold = caller.available && (
    <Fold icon={PhoneCall} title="Calling account" hint={callerReady ? "Connected" : "Needs setup"} open={!callerReady}>
      <CallerCard projectId={project.id} view={caller.view} />
      {accountStatus.available && <AccountStatusCard projectId={project.id} status={accountStatus} only="calls" />}
    </Fold>
  );
  const testFold = caller.available && (
    <Fold icon={PhoneOutgoing} title="Test call" hint="Call your own phone to hear the AI">
      <TestCallCard projectId={project.id} />
    </Fold>
  );
  const syncNotice = callSync.state === "stale" && (
    <Notice title="Some calls may be missing here">
      Calls were started on {dateTime.format(new Date(callSync.lastCampaignAt))}, but{" "}
      {callSync.lastCallAt ? `the newest call saved is from ${dateTime.format(new Date(callSync.lastCallAt))}` : "no call has been saved"}.
      The calling tool may have stopped saving its calls, so the CRM can miss them too.
    </Notice>
  );

  // Before the first run there is still something to do here: say where the calls come from.
  if (data.state === "no_runs" && callerFold) {
    return (
      <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
        <ToolHeader title="Calls">
          The AI phones people for you and writes down what they say. Nothing has started yet: connect the number it calls
          from, then start execution on the Dashboard.
        </ToolHeader>
        {syncNotice}
        <FoldList title="Setup">
          {callerFold}
          {testFold}
        </FoldList>
      </div>
    );
  }
  if (data.state !== "ok") return <ExecutionEmpty data={data} />;

  const { view, runs, rows } = data;
  const report = buildCallsReport(rows);
  const rowIds = report.campaigns.map((c) => c.rowId);
  const [records, scripts, progress, voice, scriptEdit, totals, month, replies] = await Promise.all([
    // The calling tool's own records: full timings, transcripts and what the prospect asked for.
    loadCallRecords(report.campaigns.map((c) => c.reference)),
    // The agent's script per campaign, so a person can check how the agent talks (like the email samples).
    loadCallScripts(rowIds),
    // Live per-call progress from the Brain's latest poll: the only live source while a campaign dials
    // (the voice platform's own tables stopped syncing to this database).
    loadCallProgress(rowIds),
    loadVoice(project.id),
    loadScript(project.id),
    loadCustomerTotals(data.customer),
    loadResults(project.id, data.customer),
    // Every answered call, every month: what the person said (the calling tool's summary) and how it ended.
    loadReplies(data.customer, "call", { runKey: view.runKey, names: new Map(view.plan.campaigns.map((c) => [c.id, c.name])) }),
  ]);
  const dashboard = `${base}${query.run ? `?run=${encodeURIComponent(query.run)}` : ""}#decisions`;
  const row = channelThisMonth("call", month?.results ?? null, rows.tasks, totals?.calls ?? null);
  // The voice and the edited script belong to the project, not to one campaign: shown once, with the newest script.
  const newest = [...rowIds].reverse().map((id) => scripts.get(id)).find((script) => !!script);

  const batches = toolBatches(view, "calls", new Map(report.campaigns.map((c) => [c.rowId, c])), month?.results.tasks ?? null);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
      <ExecutionHeader title="Calls" view={view} runs={runs} basePath={`${base}/calls`} />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 empty:hidden">
        <NeedsAnswer questions={toolQuestions(view, ["calls"])} href={dashboard} />
        {caller.available && !callerReady && (
          <Notice title="The calling account is not set up">Calls wait until it is. The form is at the bottom of this page.</Notice>
        )}
        {row?.warning && (
          <Notice tone="problem" title={row.warning}>
            Make a test call to your own phone (at the bottom of this page). If it does not ring either, the calling
            provider has to look at the line.
          </Notice>
        )}
        {syncNotice}
      </div>

      <ChannelStory lines={channelStory("calls", batches)} />

      <ChannelFigures
        channel="call"
        row={row}
        footer={
          totals && totals.calls.total > 0
            ? `All months together: ${number.format(totals.calls.people)} people called in ${number.format(totals.calls.total)} call attempts (${callOutcomeLine(totals.calls)}).`
            : undefined
        }
      />

      <PeopleReplied
        title="What people said"
        replies={replies}
        empty="Nobody has answered a call yet. When someone does, what they said shows here."
        noText="No summary of this call has reached us yet (the calling tool's records come in late)."
      />

      <ToolWork
        title="Call campaigns"
        everything="All calls"
        empty="This month's plan has no AI calls."
        batches={batches}
        flag={({ item }) => (item && callHealth(item.outcomes).noneConnected ? "none connected" : null)}
        body={({ item }) => {
          if (!item) return null;
          const record = records.get(item.reference) ?? null;
          const script = scripts.get(item.rowId) ?? null;
          if (!record && !script && !item.outcomes.length && !item.steps.length && !item.lastError) return null;
          return (
            <Campaign
              campaign={item}
              record={record}
              script={script}
              // Final outcomes are only written once every call is done; until then the latest poll is what is known.
              live={item.status === "running" ? (progress.get(item.rowId) ?? null) : null}
              dashboard={dashboard}
            />
          );
        }}
      />

      {/* The Brain's own quotes: only when the list above has nothing (said once). */}
      {!replies?.length && report.objections.quotes.length > 0 && (
        <section className="grid gap-3">
          <SectionTitle>What people said</SectionTitle>
          <ul className="divide-y rounded-xl border">
            {report.objections.quotes.map((quote, i) => (
              <li key={i} className="px-4 py-3 text-sm">
                <p className="max-w-[75ch] leading-relaxed">“{quote.quote}”</p>
                <p className="text-xs text-muted-foreground">{[quote.name, quote.label].filter(Boolean).join(" · ")}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {(newest || caller.available) && (
        <FoldList title="Setup">
          {newest && (
            <Fold icon={Bot} title="How the AI talks" hint={scriptEdit.isCustom ? "Your own script" : "Voice and script"}>
              <CallScriptCard script={newest} projectId={project.id} voice={voice} scriptEdit={scriptEdit} />
            </Fold>
          )}
          {testFold}
          {callerFold}
        </FoldList>
      )}
    </div>
  );
}

type CallLineView = {
  key: string;
  name: string;
  about: string;
  outcome: string;
  seconds: number | null;
  startedAt: string | null;
  summary: string;
  /** Only the calling tool's own record has these. */
  record: CallRecord | null;
};

/** One version of one campaign, opened: why it stopped, every call, the script, then the fine print. */
function Campaign({
  campaign,
  record,
  script,
  live,
  dashboard,
}: {
  campaign: CallCampaign;
  record: CallCampaignRecord | null;
  script: CallScript | null;
  live: CallProgress | null;
  dashboard: string;
}) {
  // The calling tool's own record of each call when it can be found, else the Brain's summary of it.
  const calls: CallLineView[] = record
    ? record.calls.map((c) => ({
        key: c.id,
        name: c.contactName,
        about: [c.role, c.company].filter(Boolean).join(" · "),
        outcome: c.outcome || c.status,
        seconds: c.durationSeconds,
        startedAt: c.startedAt,
        summary: c.summary,
        record: c,
      }))
    : campaign.outcomes.map((c, i) => ({
        key: String(i),
        name: c.name,
        about: c.company,
        outcome: c.outcome || c.status,
        seconds: c.durationSeconds,
        startedAt: null,
        summary: c.summary,
        record: null,
      }));
  const tally = new Map<string, number>();
  for (const call of calls) tally.set(call.outcome || "Unknown", (tally.get(call.outcome || "Unknown") ?? 0) + 1);
  const outcomes = [...tally].sort((a, b) => b[1] - a[1]);

  const waiting = campaign.status === "waiting_human";
  // The Brain keeps the last message even after a retry has gone through: only believe it while the task is stopped.
  const stopped = waiting || campaign.status === "failed" || campaign.status === "stopped" || campaign.steps.at(-1)?.status === "failed";
  const reason = stopped && campaign.lastError ? explainFailure(campaign.lastError, "calls")?.reason : null;
  // Calls placed but none connected: the campaign "finished", yet every call failed to reach anyone.
  const health = callHealth(campaign.outcomes);
  const leftOut = buildCallTiles(campaign, null).find((t) => t.key === "notCalled");

  return (
    <>
      {waiting ? (
        <Notice
          title={campaign.approval?.open ? "These calls wait for your approval" : "This step waits for your answer"}
          action={{ href: dashboard, label: "Answer on the Dashboard" }}
        >
          {reason ?? "Nobody is called until you answer."}
        </Notice>
      ) : (
        stopped &&
        campaign.lastError && (
          <p className="max-w-[75ch] leading-relaxed">
            {reason ?? "This step stopped. The exact message is under Technical details."}
          </p>
        )
      )}

      {health.noneConnected && !stopped && (
        <Notice
          tone="problem"
          title={health.attempted === 1 ? "The call did not connect" : `None of these ${number.format(health.attempted)} calls connected`}
        >
          When a whole campaign reaches nobody, the calling line is a more likely cause than the people on the list.
        </Notice>
      )}

      {live && <LiveProgress live={live} summary={summariseLiveCalls(live.calls)} />}

      {calls.length > 0 && (
        <section className="grid grid-cols-[minmax(0,1fr)] gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <h6 className="font-semibold">Every call</h6>
            <span className="flex flex-wrap gap-1.5">
              {outcomes.map(([label, count]) => (
                <Pill key={label} className={outcomeTone(label)}>
                  {number.format(count)} {label.toLowerCase()}
                </Pill>
              ))}
            </span>
          </div>
          <ul className="divide-y overflow-hidden rounded-lg border bg-background">
            {calls.map((call) => (
              <CallLine key={call.key} call={call} />
            ))}
          </ul>
        </section>
      )}

      {!!leftOut?.value && (
        <p className="text-muted-foreground">
          {number.format(leftOut.value)} left out before calling. {leftOut.lines.join(" ")}
        </p>
      )}

      {script && (
        <More title="What the AI says on these calls">
          <CallScriptCard script={script} />
        </More>
      )}

      <More title="Technical details">
        <StageTrack stages={campaign.stages} />
        <Facts
          facts={[
            { label: "Task", value: campaign.taskId },
            { label: "Reference", value: campaign.reference },
            { label: "Name in Quickhowl", value: record?.name },
            { label: "Status in Quickhowl", value: record?.status.toLowerCase() },
            { label: "People in the approved list", value: campaign.contactsApproved || null },
            { label: "Do-not-call check", value: campaign.dnd },
          ]}
        />
        {campaign.approval?.reason && <p className="break-words text-muted-foreground">Note with the answer: {campaign.approval.reason}</p>}
        {campaign.lastError && <p className="break-words text-muted-foreground">{campaign.lastError}</p>}
        <StepsTimeline steps={campaign.steps} />
      </More>
    </>
  );
}

/** One call: who it was and how it ended; opened, what was said. */
function CallLine({ call }: { call: CallLineView }) {
  const record = call.record;
  const more = !!(call.summary || record?.error || record?.extracted.length || record?.transcript.length);
  const line = (
    <>
      <span className="min-w-0 flex-1 basis-44">
        <span className="block font-medium break-words">{call.name || "Unknown person"}</span>
        {call.about && <span className="block text-xs break-words text-muted-foreground">{call.about}</span>}
      </span>
      <span className="text-xs text-muted-foreground tabular-nums">
        {[call.startedAt && dateTime.format(new Date(call.startedAt)), call.seconds ? `talked ${duration(call.seconds)}` : ""]
          .filter(Boolean)
          .join(" · ")}
      </span>
      {call.outcome && <Pill className={outcomeTone(call.outcome)}>{call.outcome}</Pill>}
    </>
  );
  const layout = "flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1";
  if (!more) {
    return (
      <li className="flex py-2.5 pr-11 pl-4">
        <div className={layout}>{line}</div>
      </li>
    );
  }
  return (
    <li>
      <details className="group/call">
        <summary className="flex list-none items-center gap-3 px-4 py-2.5 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset [&::-webkit-details-marker]:hidden">
          <span className={layout}>{line}</span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open/call:rotate-90" aria-hidden />
        </summary>
        <div className="grid grid-cols-[minmax(0,46rem)] gap-3 border-t px-4 py-3">
          {call.summary && <p className="leading-relaxed">{call.summary}</p>}
          {record?.error && <p className="break-words text-destructive">{record.error}</p>}
          {!!record?.extracted.length && (
            <dl className="grid gap-2">
              {record.extracted.map((entry) => (
                <div key={entry.label}>
                  <dt className="text-xs text-muted-foreground">{entry.label}</dt>
                  <dd className="leading-relaxed break-words">{entry.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {!!record?.transcript.length && (
            <ol className="grid max-h-96 gap-2 overflow-y-auto rounded-lg border p-3" aria-label="The conversation">
              {record.transcript.map((turn, i) => (
                <li
                  key={i}
                  className={cn("max-w-[85%] rounded-lg px-3 py-2", turn.speaker === "agent" ? "bg-muted" : "justify-self-end bg-primary/10")}
                >
                  <p className="text-xs font-medium text-muted-foreground">
                    {turn.speaker === "agent" ? "AI caller" : call.name || "Person called"}
                  </p>
                  <p className="leading-relaxed break-words">{turn.text}</p>
                </li>
              ))}
            </ol>
          )}
          {record?.ringSeconds != null && <p className="text-xs text-muted-foreground">Rang for {duration(record.ringSeconds)}.</p>}
        </div>
      </details>
    </li>
  );
}

/** While a campaign is still dialing: the Brain's latest poll. The page re-reads it every few seconds. */
function LiveProgress({ live, summary }: { live: CallProgress; summary: LiveCallSummary }) {
  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h6 className="font-semibold">Calling now</h6>
        <span className="flex flex-wrap gap-1.5">
          <Pill className="bg-primary/10 text-primary">{number.format(summary.total)} dialed</Pill>
          {summary.inProgress > 0 && (
            <Pill className="bg-amber-500/20 text-amber-900">{number.format(summary.inProgress)} in progress</Pill>
          )}
          {summary.outcomes.map((outcome) => (
            <Pill key={outcome.label} className={outcomeTone(outcome.label)}>
              {number.format(outcome.count)} {outcome.label.toLowerCase()}
            </Pill>
          ))}
        </span>
      </div>
      <ul className="divide-y overflow-hidden rounded-lg border bg-background">
        {live.calls
          .slice(-8)
          .reverse()
          .map((call) => (
            <li key={call.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="min-w-0 truncate">
                <span className="font-medium">{call.name || "Unnamed person"}</span>
                {call.company && <span className="text-muted-foreground"> · {call.company}</span>}
              </span>
              <Pill className={cn("shrink-0", outcomeTone(liveCallLabel(call)))}>{liveCallLabel(call)}</Pill>
            </li>
          ))}
      </ul>
    </section>
  );
}
