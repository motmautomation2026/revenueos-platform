import type { Metadata } from "next";
import { ExternalLink } from "lucide-react";
import { requireProject } from "@/lib/auth";
import { loadLandingPage, LP_STAGES } from "@/lib/brain/landingpage";
import { lpPreview } from "@/lib/brain/landingpage-tool";
import { EmptyTool, SectionTitle, StatTile, dateTime, number } from "@/components/brain/parts";
import { cn } from "@/lib/utils";
import { LandingBuilder } from "./builder";
import { PublishButton } from "./publish-button";
import { PreviewButton } from "./preview-button";

export const metadata: Metadata = { title: "Landing Page" };

const TOOL_URL = process.env.LANDINGPAGE_TOOL_URL ?? "https://revenueoslandingpage.forgegrowth.agency";

/** Has the latest build reached `target` (or a later stage) in the pipeline order? */
function reachedStage(stage: string | null, target: string): boolean {
  if (!stage) return false;
  const i = LP_STAGES.indexOf(stage as (typeof LP_STAGES)[number]);
  return i >= 0 && i >= LP_STAGES.indexOf(target as (typeof LP_STAGES)[number]);
}

export default async function LandingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { project } = await requireProject(id);
  const lp = await loadLandingPage(project.id);

  // The most recent page that has been built (reached preview_ready, not failed) — its preview is
  // shown inline by default below, so the user sees the page without clicking anything.
  const latestBuilt = lp.projects.find((p) => reachedStage(p.stage, "preview_ready") && p.stageStatus !== "failed");
  let defaultPreview: { projectId: string; companyName: string | null; url: string | null; available: boolean } | null = null;
  if (lp.clientReference && latestBuilt) {
    const pv = await lpPreview(lp.clientReference, latestBuilt.id);
    defaultPreview = {
      projectId: latestBuilt.id,
      companyName: latestBuilt.companyName,
      url: pv.ok ? pv.url : null,
      available: pv.available,
    };
  }

  const header = (
    <div className="grid gap-2">
      <h2 className="text-xl font-semibold tracking-tight">Landing Page</h2>
      <p className="max-w-3xl text-sm text-muted-foreground">
        Generate a live landing-page site for this customer. Describe it (and optionally a website to match), and the
        tool builds and publishes it — hero, sections, images, and a contact form whose{" "}
        <span className="font-medium text-foreground">leads appear below</span>. It uses the project&apos;s own email
        &amp; password, the same as Email and Calls.
      </p>
    </div>
  );

  return (
    <div className="grid gap-6">
      {header}

      <LandingBuilder
        projectId={project.id}
        linked={lp.linked}
        accountEmail={lp.accountEmail}
        projects={lp.projects.map((p) => ({ id: p.id, companyName: p.companyName }))}
        stages={LP_STAGES}
        toolUrl={TOOL_URL}
      />

      {lp.projects.length === 0 ? (
        lp.linked && (
          <EmptyTool>No landing page yet. Build your first one above — it appears here with its live link once published.</EmptyTool>
        )
      ) : (
        <>
          <SectionTitle>What happened</SectionTitle>
          <div className="grid gap-3 sm:grid-cols-3">
            <StatTile label="Landing pages" value={number.format(lp.totals.pages)} />
            <StatTile label="Live" value={number.format(lp.totals.live)} note="Published and responding" />
            <StatTile label="Leads" value={number.format(lp.totals.leads)} note="From the pages' contact forms" />
          </div>

          {defaultPreview && (
            <div className="grid gap-3">
              <SectionTitle
                aside={
                  defaultPreview.url ? (
                    <a href={defaultPreview.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                      Open full <ExternalLink className="size-3.5" aria-hidden />
                    </a>
                  ) : undefined
                }
              >
                Preview{defaultPreview.companyName ? ` · ${defaultPreview.companyName}` : ""}
              </SectionTitle>
              {defaultPreview.url ? (
                <div className="overflow-hidden rounded-xl border bg-background">
                  <iframe
                    src={defaultPreview.url}
                    title="Landing page preview"
                    className="h-[70vh] w-full"
                    sandbox="allow-scripts allow-same-origin allow-popups"
                  />
                </div>
              ) : (
                <EmptyTool>
                  {defaultPreview.available
                    ? "Couldn't open the preview just now — try the Preview button below, or reload."
                    : "The built page isn't on the tool server yet. Rebuild it, or wait for the current build to finish."}
                </EmptyTool>
              )}
            </div>
          )}

          <div className="grid gap-3">
            <SectionTitle>Pages</SectionTitle>
            <div className="grid gap-2">
              {lp.projects.map((p) => {
                const built = reachedStage(p.stage, "preview_ready") && p.stageStatus !== "failed";
                return (
                <div key={p.id} className="grid gap-2 rounded-xl border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-medium">{p.companyName || p.id}</span>
                    <StageBadge stage={p.stage} status={p.stageStatus} live={!!p.liveUrl} />
                    {p.createdAt && (
                      <span className="ml-auto text-xs whitespace-nowrap text-muted-foreground">
                        {dateTime.format(new Date(p.createdAt))}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                    {p.liveUrl ? (
                      <a
                        href={p.liveUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
                      >
                        {p.liveUrl.replace(/^https?:\/\//, "")} <ExternalLink className="size-3.5" aria-hidden />
                      </a>
                    ) : (
                      <span className="text-muted-foreground">
                        {p.stageStatus === "failed" ? "Build failed" : "Not published yet"}
                        {p.stage ? ` · ${p.stage.replace(/_/g, " ")}` : ""}
                      </span>
                    )}
                    {built && <PreviewButton projectId={project.id} targetProjectId={p.id} />}
                    {!p.liveUrl && p.latestGenerationId && p.stageStatus !== "running" && (
                      <PublishButton projectId={project.id} generationId={p.latestGenerationId} />
                    )}
                    {p.githubRepo && (
                      <a
                        href={`https://github.com/${p.githubRepo}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs text-muted-foreground hover:text-foreground hover:underline"
                      >
                        {p.githubRepo}
                      </a>
                    )}
                  </div>
                  {p.error && p.stageStatus === "failed" && (
                    <p className="text-xs text-destructive">{p.error}</p>
                  )}
                </div>
                );
              })}
            </div>
          </div>

          {lp.leads.length > 0 && (
            <div className="grid gap-3">
              <SectionTitle aside={`${number.format(lp.totals.leads)} total`}>Leads</SectionTitle>
              <div className="overflow-x-auto rounded-xl border">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-medium">Name</th>
                      <th className="px-3 py-2 font-medium">Email</th>
                      <th className="px-3 py-2 font-medium">Phone</th>
                      <th className="px-3 py-2 font-medium">Message</th>
                      <th className="px-3 py-2 font-medium">When</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {lp.leads.map((l) => (
                      <tr key={l.id}>
                        <td className="px-3 py-2 font-medium">{l.name || "—"}</td>
                        <td className="px-3 py-2 break-all text-muted-foreground">{l.email || "—"}</td>
                        <td className="px-3 py-2 text-muted-foreground">{l.phone || "—"}</td>
                        <td className="max-w-xs px-3 py-2 text-muted-foreground">
                          <span className="line-clamp-2">{l.message || "—"}</span>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                          {l.createdAt ? dateTime.format(new Date(l.createdAt)) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function StageBadge({ stage, status, live }: { stage: string | null; status: string | null; live: boolean }) {
  const label = live ? "Live" : status === "failed" ? "Failed" : stage ? stage.replace(/_/g, " ") : "Draft";
  const tone = live
    ? "bg-emerald-500/15 text-emerald-700"
    : status === "failed"
      ? "bg-destructive/15 text-destructive"
      : status === "running"
        ? "bg-primary/10 text-primary"
        : "bg-muted text-muted-foreground";
  return <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium capitalize", tone)}>{label}</span>;
}
