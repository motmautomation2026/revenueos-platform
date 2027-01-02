import type { Metadata } from "next";
import { ExternalLink, Plus } from "lucide-react";
import { requireProject } from "@/lib/auth";
import { loadPseo, loadPseoLandingOptions } from "@/lib/brain/pseo";
import { loadBuilderPrefill } from "@/lib/brain/builder-prefill";
import { Fold, FoldList, Notice, ToolHeader } from "@/components/brain/tool-page";
import { ConnectPublishTarget, CreatePseoProject, GeneratePlanButton, SetupPseoAccount, SitePublishing } from "./client";

export const metadata: Metadata = { title: "SEO Pages" };

const TOOL_URL = process.env.PSEO_TOOL_URL ?? "https://revenueospseo.forgegrowth.agency";

const bare = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

export default async function SeoPagesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { project } = await requireProject(id);
  const [ps, landings, prefill] = await Promise.all([
    loadPseo(project.id),
    loadPseoLandingOptions(project.id),
    loadBuilderPrefill(project.id),
  ]);
  const addSite = (
    <CreatePseoProject projectId={project.id} landings={landings} prefill={prefill} />
  );

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
      <ToolHeader title="SEO Pages">
        Many small pages on your website, each written for one thing people search for on Google, so that more of them
        find you.
      </ToolHeader>

      {ps.readFailed ? (
        <Notice title="Your SEO pages could not be read">Nothing is lost. Reload this page in a minute.</Notice>
      ) : !ps.linked ? (
        <SetupPseoAccount projectId={project.id} toolUrl={TOOL_URL} />
      ) : ps.projects.length === 0 ? (
        <>
          <ol className="grid gap-1 text-sm text-muted-foreground">
            <li>1. Choose the website the pages go on.</li>
            <li>2. The AI proposes a list of pages.</li>
            <li>3. You publish the ones you like.</li>
          </ol>
          {addSite}
        </>
      ) : (
        <>
          {ps.projects.map((p) => {
            const address = p.liveUrl ?? p.sourceUrl;
            const allLive = p.entries.every((e) => e.generationStatus === "live" || e.status === "published");
            return (
              <section key={p.id} aria-label={p.companyName || "Website"} className="grid grid-cols-[minmax(0,1fr)] gap-4">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h3 className="min-w-0 text-base font-semibold break-words">{p.companyName || "Website"}</h3>
                  {address && (
                    <a
                      href={address}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex max-w-full items-center gap-1.5 text-sm text-primary hover:underline"
                    >
                      <span className="break-all">{bare(address)}</span>
                      <ExternalLink className="size-3.5 shrink-0" aria-label="Opens in a new tab" />
                    </a>
                  )}
                </div>

                {p.entries.length > 0 && !p.canPublish && !allLive && (
                  <Notice title="These pages cannot go online yet">
                    They can be written, but the website is not connected. Connect it under &quot;Where the pages are
                    published&quot; below.
                  </Notice>
                )}

                {p.entries.length === 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed p-4 text-sm">
                    <p className="text-muted-foreground">No pages yet. Let the AI propose a list; nothing is published by this.</p>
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

                <ConnectPublishTarget
                  projectId={project.id}
                  targetProjectId={p.id}
                  sourceUrl={p.sourceUrl}
                  targets={p.targets}
                  landings={landings}
                />
              </section>
            );
          })}

          <FoldList title="Setup">
            <Fold icon={Plus} title="Add another website">
              {addSite}
            </Fold>
          </FoldList>
        </>
      )}
    </div>
  );
}
