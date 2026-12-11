import type { Metadata } from "next";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { requireProject } from "@/lib/auth";
import { loadPseo, type PseoEntry } from "@/lib/brain/pseo";
import { EmptyTool, SectionTitle, StatTile, dateTime, number } from "@/components/brain/parts";
import { cn } from "@/lib/utils";
import { PlanButton, PublishEntryButton } from "./seo-actions";

export const metadata: Metadata = { title: "SEO Pages" };

export default async function SeoPages({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { project } = await requireProject(id);
  const pv = await loadPseo(project.id);

  const header = (
    <div className="grid gap-1">
      <h2 className="text-xl font-semibold tracking-tight">SEO Pages</h2>
      <p className="max-w-2xl text-sm text-muted-foreground">
        Programmatic SEO: plan a batch of keyword-targeted pages for a published landing page, then publish them
        into that same site. They go live under the site&apos;s own domain and feed organic traffic.
      </p>
    </div>
  );

  // Not linked yet → the account is created on the Landing Page tab (shared account).
  if (!pv.linked) {
    return (
      <div className="grid gap-6">
        {header}
        <EmptyTool>
          Set up the Landing Page account first — SEO Pages uses the same account. Open the{" "}
          <Link href={`/projects/${project.id}/execution/landing-page`} className="font-medium text-primary hover:underline">
            Landing Page
          </Link>{" "}
          tab, create the account and publish a page, then come back here.
        </EmptyTool>
      </div>
    );
  }

  return (
    <div className="grid min-w-0 gap-6">
      {header}

      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <StatTile label="Planned" value={number.format(pv.totals.planned)} note="Waiting to be published" />
        <StatTile label="Published" value={number.format(pv.totals.published)} note="Live SEO pages" />
      </div>

      {pv.pages.length === 0 ? (
        <EmptyTool>
          No published landing page yet. Build and publish one on the{" "}
          <Link href={`/projects/${project.id}/execution/landing-page`} className="font-medium text-primary hover:underline">
            Landing Page
          </Link>{" "}
          tab — SEO pages are built into that live site.
        </EmptyTool>
      ) : (
        <div className="grid gap-4">
          {pv.pages.map((pg) => (
            <div key={pg.landingProjectId} className="grid min-w-0 gap-3 rounded-xl border bg-card p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 truncate font-semibold">{pg.companyName || pg.landingProjectId}</span>
                {pg.liveUrl ? (
                  <a
                    href={pg.liveUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-w-0 items-center gap-1 truncate text-sm text-primary hover:underline"
                  >
                    <span className="truncate">{pg.liveUrl.replace(/^https?:\/\//, "")}</span>
                    <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                  </a>
                ) : (
                  <span className="text-xs text-muted-foreground">Not published yet</span>
                )}
                <span className="ml-auto">
                  <PlanButton projectId={project.id} landingProjectId={pg.landingProjectId} />
                </span>
              </div>

              {pg.planned.length > 0 && (
                <div className="grid gap-2">
                  <SectionTitle aside={`${number.format(pg.planned.length)} planned`}>To publish</SectionTitle>
                  <div className="grid gap-2">
                    {pg.planned.map((e) => (
                      <EntryRow key={e.id} e={e}>
                        <PublishEntryButton projectId={project.id} landingProjectId={pg.landingProjectId} entryId={e.id} />
                      </EntryRow>
                    ))}
                  </div>
                </div>
              )}

              {pg.published.length > 0 && (
                <div className="grid gap-2">
                  <SectionTitle aside={`${number.format(pg.published.length)} live`}>Published</SectionTitle>
                  <div className="overflow-x-auto rounded-lg border">
                    <table className="w-full min-w-[560px] text-left text-sm">
                      <thead className="bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2 font-medium">Page</th>
                          <th className="px-3 py-2 font-medium">Type</th>
                          <th className="px-3 py-2 font-medium">URL</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {pg.published.map((e) => (
                          <tr key={e.id}>
                            <td className="px-3 py-2 font-medium">{e.title || e.keyword || "—"}</td>
                            <td className="px-3 py-2 text-muted-foreground capitalize">
                              {(e.pageType || "").replace(/_/g, " ") || "—"}
                            </td>
                            <td className="px-3 py-2">
                              {e.liveUrl ? (
                                <a
                                  href={e.liveUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-primary hover:underline"
                                >
                                  <span className="break-all">{e.pagePath || e.liveUrl.replace(/^https?:\/\//, "")}</span>
                                  <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                                </a>
                              ) : (
                                <span className="text-muted-foreground">{e.pagePath || "—"}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {pg.planned.length === 0 && pg.published.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No SEO pages yet. Click <span className="font-medium text-foreground">Plan SEO pages</span> to generate a
                  batch of keyword-targeted pages for this site.
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function EntryRow({ e, children }: { e: PseoEntry; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border bg-background p-2.5">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{e.keyword || e.title || "Untitled"}</span>
        {e.topic && <span className="block truncate text-xs text-muted-foreground">{e.topic}</span>}
      </span>
      {e.pageType && (
        <span className={cn("rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground capitalize")}>
          {e.pageType.replace(/_/g, " ")}
        </span>
      )}
      <span className="ml-auto">{children}</span>
    </div>
  );
}
