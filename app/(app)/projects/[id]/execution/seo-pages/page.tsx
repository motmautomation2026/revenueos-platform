import type { Metadata } from "next";
import { ExternalLink, TriangleAlert } from "lucide-react";
import { requireProject } from "@/lib/auth";
import { loadPseo, loadPseoLandingOptions } from "@/lib/brain/pseo";
import { EmptyTool, SectionTitle, StatTile, dateTime, number } from "@/components/brain/parts";
import { cn } from "@/lib/utils";
import { ConnectPublishTarget, CreatePseoProject, GeneratePlanButton, PublishEntryButton, SetupPseoAccount } from "./client";

export const metadata: Metadata = { title: "SEO Pages" };

const TOOL_URL = process.env.PSEO_TOOL_URL ?? "https://revenueospseo.forgegrowth.agency";

export default async function SeoPagesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { project } = await requireProject(id);
  const [ps, landings] = await Promise.all([loadPseo(project.id), loadPseoLandingOptions(project.id)]);

  const header = (
    <div className="grid gap-1">
      <h2 className="text-xl font-semibold tracking-tight">SEO Pages</h2>
      <p className="max-w-2xl text-sm text-muted-foreground">
        Programmatic SEO: build a site from an existing website, generate a{" "}
        <span className="font-medium text-foreground">keyword plan</span>, then publish each page live — one at a time.
      </p>
    </div>
  );

  return (
    <div className="grid min-w-0 gap-6">
      {header}

      {!ps.linked ? (
        <SetupPseoAccount projectId={project.id} toolUrl={TOOL_URL} />
      ) : (
        <>
          <CreatePseoProject projectId={project.id} accountEmail={ps.accountEmail} landings={landings} />

          {ps.projects.length === 0 ? (
            <EmptyTool>No SEO site yet. Add one above — paste a website URL and we&apos;ll read it, then you can plan pages.</EmptyTool>
          ) : (
            <>
              <div className="grid min-w-0 gap-3 sm:grid-cols-3">
                <StatTile label="Sites" value={number.format(ps.totals.projects)} />
                <StatTile label="Planned pages" value={number.format(ps.totals.entries)} />
                <StatTile label="Published" value={number.format(ps.totals.published)} note="Live SEO pages" />
              </div>

              <div className="grid min-w-0 gap-4">
                <SectionTitle>Sites</SectionTitle>
                {ps.projects.map((p) => (
                  <div key={p.id} className="grid min-w-0 gap-3 rounded-xl border bg-card p-4">
                    <div className="flex flex-wrap items-center gap-2">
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

                    {p.sourceUrl && (
                      <p className="text-xs text-muted-foreground">
                        Built from <span className="break-all">{p.sourceUrl.replace(/^https?:\/\//, "")}</span>
                      </p>
                    )}

                    <ConnectPublishTarget projectId={project.id} targetProjectId={p.id} targets={p.targets} landings={landings} />

                    {p.entries.length > 0 && !p.canPublish && (
                      <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-500">
                        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                        Pages generate and validate, but won&apos;t go live until a publishing target above is connected and verified.
                      </p>
                    )}

                    {p.entries.length === 0 ? (
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="text-sm text-muted-foreground">No pages planned yet.</span>
                        <GeneratePlanButton projectId={project.id} targetProjectId={p.id} hasPlan={p.hasPlan} />
                      </div>
                    ) : (
                      <>
                        <div className="min-w-0 overflow-x-auto rounded-lg border">
                          <table className="w-full min-w-[640px] text-left text-sm">
                            <thead className="bg-muted/50 text-xs text-muted-foreground">
                              <tr>
                                <th className="px-3 py-2 font-medium">Keyword / topic</th>
                                <th className="px-3 py-2 font-medium">Type</th>
                                <th className="px-3 py-2 font-medium">Status</th>
                                <th className="px-3 py-2 text-right font-medium">Action</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y">
                              {p.entries.map((e) => (
                                <tr key={e.id}>
                                  <td className="px-3 py-2">
                                    <div className="min-w-0">
                                      <div className="truncate font-medium">{e.keyword || e.topic || "—"}</div>
                                      {e.keyword && e.topic && e.topic !== e.keyword && (
                                        <div className="truncate text-xs text-muted-foreground">{e.topic}</div>
                                      )}
                                      {e.liveUrl && (
                                        <a
                                          href={e.liveUrl}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                                        >
                                          <span className="max-w-[18rem] truncate">{e.liveUrl.replace(/^https?:\/\//, "")}</span>
                                          <ExternalLink className="size-3 shrink-0" aria-hidden />
                                        </a>
                                      )}
                                    </div>
                                  </td>
                                  <td className="px-3 py-2 text-xs whitespace-nowrap text-muted-foreground capitalize">
                                    {e.pageType ? e.pageType.replace(/_/g, " ") : "—"}
                                  </td>
                                  <td className="px-3 py-2">
                                    <EntryStatusBadge status={e.status} gen={e.generationStatus} />
                                  </td>
                                  <td className="px-3 py-2 text-right">
                                    <PublishEntryButton
                                      projectId={project.id}
                                      targetProjectId={p.id}
                                      entryId={e.id}
                                      initialStatus={e.generationStatus}
                                    />
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <div className="flex">
                          <GeneratePlanButton projectId={project.id} targetProjectId={p.id} hasPlan={p.hasPlan} />
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function EntryStatusBadge({ status, gen }: { status: string | null; gen: string | null }) {
  const live = gen === "live" || status === "published";
  const failed = gen === "failed" || gen === "verification_failed" || gen === "stopped";
  const busy = ["queued", "generating", "generated", "publishing", "verifying", "committed"].includes(gen ?? "");
  const label = live ? "Live" : failed ? "Failed" : busy ? (gen ?? "working").replace(/_/g, " ") : status ? status : "Pending";
  const tone = live
    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
    : failed
      ? "bg-destructive/15 text-destructive"
      : busy
        ? "bg-primary/10 text-primary"
        : "bg-muted text-muted-foreground";
  const dot = live ? "bg-emerald-500" : failed ? "bg-destructive" : busy ? "bg-primary animate-pulse" : "bg-muted-foreground/50";
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium capitalize", tone)}>
      <span className={cn("size-1.5 rounded-full", dot)} aria-hidden />
      {label}
    </span>
  );
}
