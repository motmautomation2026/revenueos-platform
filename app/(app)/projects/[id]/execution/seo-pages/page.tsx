import type { Metadata } from "next";
import { Check, ExternalLink, FileSearch, Globe, TriangleAlert } from "lucide-react";
import { requireProject } from "@/lib/auth";
import { loadPseo, loadPseoLandingOptions } from "@/lib/brain/pseo";
import { loadBuilderPrefill } from "@/lib/brain/builder-prefill";
import { EmptyTool, SectionTitle, StatTile, dateTime, number, percentOf } from "@/components/brain/parts";
import { cn } from "@/lib/utils";
import { ConnectPublishTarget, CreatePseoProject, GeneratePlanButton, SetupPseoAccount, SitePublishing } from "./client";

export const metadata: Metadata = { title: "SEO Pages" };

const TOOL_URL = process.env.PSEO_TOOL_URL ?? "https://revenueospseo.forgegrowth.agency";

export default async function SeoPagesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { project } = await requireProject(id);
  const [ps, landings, prefill] = await Promise.all([
    loadPseo(project.id),
    loadPseoLandingOptions(project.id),
    loadBuilderPrefill(project.id),
  ]);

  const hasSite = ps.projects.length > 0;
  const hasPlan = ps.projects.some((p) => p.entries.length > 0);
  const hasLive = ps.totals.published > 0;

  return (
    <div className="grid min-w-0 gap-6">
      <div className="grid gap-1">
        <h2 className="text-xl font-semibold tracking-tight">SEO Pages</h2>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Programmatic SEO — build a batch of keyword pages onto a{" "}
          <span className="font-medium text-foreground">landing page you&apos;ve published here</span> (or any live site),
          then push them live. More pages, more search terms you rank for.
        </p>
      </div>

      {!ps.linked ? (
        <SetupPseoAccount projectId={project.id} toolUrl={TOOL_URL} />
      ) : (
        <>
          <StepGuide hasSite={hasSite} hasPlan={hasPlan} hasLive={hasLive} />

          <CreatePseoProject projectId={project.id} accountEmail={ps.accountEmail} landings={landings} prefill={prefill} />

          {!hasSite ? (
            <EmptyTool>
              No SEO site yet. Add one above — pick a landing page and we&apos;ll read it, then you can plan and publish
              keyword pages onto it.
            </EmptyTool>
          ) : (
            <>
              <div className="grid min-w-0 gap-3 sm:grid-cols-3">
                <StatTile label="Sites" value={number.format(ps.totals.projects)} />
                <StatTile label="Planned pages" value={number.format(ps.totals.entries)} />
                <StatTile
                  label="Published"
                  value={number.format(ps.totals.published)}
                  of={number.format(ps.totals.entries)}
                  percent={percentOf(ps.totals.published, ps.totals.entries)}
                  note="Live SEO pages"
                />
              </div>

              <div className="grid min-w-0 gap-4">
                <SectionTitle>Sites</SectionTitle>
                {ps.projects.map((p) => {
                  const liveCount = p.entries.filter((e) => e.generationStatus === "live" || e.status === "published").length;
                  return (
                    <div key={p.id} className="grid min-w-0 gap-3 rounded-xl border bg-card p-4">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                          <Globe className="size-4" aria-hidden />
                        </span>
                        <span className="min-w-0 truncate font-medium">{p.companyName || p.id}</span>
                        {p.liveUrl && (
                          <a
                            href={p.liveUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex min-w-0 items-center gap-1.5 text-sm text-primary hover:underline"
                          >
                            <span className="truncate">{p.liveUrl.replace(/^https?:\/\//, "")}</span>
                            <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                          </a>
                        )}
                        {p.createdAt && (
                          <span className="ml-auto text-xs whitespace-nowrap text-muted-foreground">
                            {dateTime.format(new Date(p.createdAt))}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        {p.sourceUrl && (
                          <span>
                            Built from <span className="break-all text-foreground">{p.sourceUrl.replace(/^https?:\/\//, "")}</span>
                          </span>
                        )}
                        {p.entries.length > 0 && (
                          <span className="inline-flex items-center gap-1">
                            <FileSearch className="size-3.5" aria-hidden />
                            {number.format(liveCount)} of {number.format(p.entries.length)} pages live
                          </span>
                        )}
                      </div>

                      <ConnectPublishTarget
                        projectId={project.id}
                        targetProjectId={p.id}
                        sourceUrl={p.sourceUrl}
                        targets={p.targets}
                        landings={landings}
                      />

                      {p.entries.length > 0 && !p.canPublish && (
                        <p className="flex items-start gap-1.5 rounded-lg bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-500">
                          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                          Pages will generate and validate, but won&apos;t go live until a publishing target above is connected
                          and verified.
                        </p>
                      )}

                      {p.entries.length === 0 ? (
                        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed px-4 py-6">
                          <span className="text-sm text-muted-foreground">No pages planned yet.</span>
                          <GeneratePlanButton projectId={project.id} targetProjectId={p.id} hasPlan={p.hasPlan} />
                        </div>
                      ) : (
                        <SitePublishing
                          projectId={project.id}
                          targetProjectId={p.id}
                          hasPlan={p.hasPlan}
                          entries={p.entries.map((e) => ({
                            id: e.id,
                            keyword: e.keyword,
                            topic: e.topic,
                            pageType: e.pageType,
                            status: e.status,
                            generationStatus: e.generationStatus,
                            liveUrl: e.liveUrl,
                          }))}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

/** A compact 1-2-3 of the SEO Pages flow, with the current step highlighted and finished ones ticked. */
function StepGuide({ hasSite, hasPlan, hasLive }: { hasSite: boolean; hasPlan: boolean; hasLive: boolean }) {
  const steps = [
    { n: 1, label: "Add a site", done: hasSite, hint: "pick a landing page" },
    { n: 2, label: "Plan pages", done: hasPlan, hint: "generate keyword pages" },
    { n: 3, label: "Publish", done: hasLive, hint: "push them live" },
  ];
  const currentIndex = steps.findIndex((s) => !s.done);

  return (
    <ol className="flex flex-wrap items-center gap-2">
      {steps.map((s, i) => {
        const current = i === currentIndex;
        return (
          <li
            key={s.n}
            className={cn(
              "flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm",
              s.done && "border-emerald-500/40 bg-emerald-500/5",
              current && "border-primary/50 bg-primary/5"
            )}
          >
            <span
              className={cn(
                "flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                s.done ? "bg-emerald-600 text-white" : current ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
              )}
            >
              {s.done ? <Check className="size-3" aria-hidden /> : s.n}
            </span>
            <span className={cn("font-medium whitespace-nowrap", !s.done && !current && "text-muted-foreground")}>{s.label}</span>
            {current && <span className="hidden text-xs text-muted-foreground sm:inline">— {s.hint}</span>}
          </li>
        );
      })}
    </ol>
  );
}
