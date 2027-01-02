import type { Metadata } from "next";
import { ExternalLink, Globe, PencilRuler } from "lucide-react";
import { requireProject } from "@/lib/auth";
import { loadLandingPage, LP_STAGES, type LandingPageView } from "@/lib/brain/landingpage";
import { loadBuilderPrefill } from "@/lib/brain/builder-prefill";
import { lpPreview } from "@/lib/brain/landingpage-tool";
import { Pill, dateTime, number } from "@/components/brain/parts";
import { Fold, FoldList, More, Notice, ToolHeader } from "@/components/brain/tool-page";
import { LandingBuilder } from "./builder";
import { PublishButton } from "./publish-button";
import { PreviewButton } from "./preview-button";
import { CustomDomains } from "./domains";

export const metadata: Metadata = { title: "Landing Page" };

const TOOL_URL = process.env.LANDINGPAGE_TOOL_URL ?? "https://revenueoslandingpage.forgegrowth.agency";

/** How many leads are shown before "older". */
const RECENT_LEADS = 10;

type Page = LandingPageView["projects"][number];
type Lead = LandingPageView["leads"][number];

/** Has the latest build reached `target` (or a later stage) in the pipeline order? */
function reachedStage(stage: string | null, target: string): boolean {
  if (!stage) return false;
  const i = LP_STAGES.indexOf(stage as (typeof LP_STAGES)[number]);
  return i >= 0 && i >= LP_STAGES.indexOf(target as (typeof LP_STAGES)[number]);
}

const isBuilt = (p: Page) => reachedStage(p.stage, "preview_ready") && p.stageStatus !== "failed";

export default async function LandingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { project } = await requireProject(id);
  const [lp, prefill] = await Promise.all([loadLandingPage(project.id), loadBuilderPrefill(project.id)]);

  // The page visitors see comes first; without one, the newest that was built, else the newest.
  const main = lp.projects.find((p) => p.liveUrl) ?? lp.projects.find(isBuilt) ?? lp.projects[0] ?? null;
  const others = lp.projects.filter((p) => p !== main);
  const preview = main && lp.clientReference && isBuilt(main) ? await lpPreview(lp.clientReference, main.id) : null;

  const builder = (
    <LandingBuilder
      projectId={project.id}
      linked={lp.linked}
      projects={lp.projects.map((p) => ({ id: p.id, companyName: p.companyName }))}
      stages={LP_STAGES}
      toolUrl={TOOL_URL}
      prefill={prefill}
    />
  );

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
      <ToolHeader title="Landing Page">
        Your own web page with a contact form. Describe it, look at the result, and publish it. Everyone who fills in the
        form is listed here.
      </ToolHeader>

      {lp.readFailed ? (
        <Notice title="Your landing page could not be read">Nothing is lost. Reload this page in a minute.</Notice>
      ) : !main ? (
        builder
      ) : (
        <>
          <section aria-label="Your page" className="overflow-hidden rounded-xl border">
            <PageLine page={main} projectId={project.id} />
            {preview &&
              (preview.ok && preview.url ? (
                <iframe
                  src={preview.url}
                  title="How the page looks"
                  className="h-[70vh] w-full border-t bg-white"
                  sandbox="allow-scripts allow-same-origin allow-popups"
                />
              ) : (
                <p className="border-t px-6 py-12 text-center text-sm text-muted-foreground">
                  {preview.available
                    ? "The picture of the page could not be opened just now. Try the Preview button, or reload."
                    : main.liveUrl
                      ? "The picture of the page is not available just now. Open the address above to see it."
                      : "There is no picture of the page to show yet. Build it again, or wait for the current build to finish."}
                </p>
              ))}
          </section>

          <section aria-labelledby="leads" className="grid grid-cols-[minmax(0,1fr)] gap-3">
            <h3 id="leads" className="text-base font-semibold">
              People who filled in the form {lp.leads.length > 0 && `(${number.format(lp.totals.leads)})`}
            </h3>
            {lp.leads.length === 0 ? (
              <p className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
                {lp.totals.live ? "Nobody yet." : "They appear here once the page is published."}
              </p>
            ) : (
              <>
                <Leads leads={lp.leads.slice(0, RECENT_LEADS)} />
                {lp.leads.length > RECENT_LEADS && (
                  <More title={`${number.format(lp.leads.length - RECENT_LEADS)} older`}>
                    <Leads leads={lp.leads.slice(RECENT_LEADS)} />
                  </More>
                )}
              </>
            )}
          </section>

          {others.length > 0 && (
            <section aria-label="Your other pages" className="grid grid-cols-[minmax(0,1fr)] gap-3">
              <h3 className="text-base font-semibold">Your other pages</h3>
              <div className="divide-y overflow-hidden rounded-xl border">
                {others.map((p) => (
                  <PageLine key={p.id} page={p} projectId={project.id} />
                ))}
              </div>
            </section>
          )}

          <FoldList title="Change and set up">
            <Fold icon={PencilRuler} title="Change this page or build a new one">
              {builder}
            </Fold>
            {lp.projects.filter(isBuilt).map((p) => {
              const domains = lp.domainsByProject[p.id] ?? [];
              return (
                <Fold
                  key={p.id}
                  icon={Globe}
                  title={`Your own web address${lp.projects.length > 1 ? ` for ${p.companyName || "this page"}` : ""}`}
                  hint={domains.map((d) => d.domain).join(", ") || "Optional"}
                >
                  <CustomDomains projectId={project.id} targetProjectId={p.id} domains={domains} />
                </Fold>
              );
            })}
          </FoldList>
        </>
      )}
    </div>
  );
}

/** In one or two words where a page stands, with the colour that goes with it. */
function statusOf(p: Page): { label: string; tone: string } {
  if (p.liveUrl) return { label: "Online", tone: "bg-emerald-500/15 text-emerald-800" };
  if (p.stageStatus === "failed") return { label: "Build failed", tone: "bg-destructive/10 text-destructive" };
  if (p.stageStatus === "running") return { label: "Being built", tone: "bg-primary/10 text-primary" };
  if (isBuilt(p)) return { label: "Ready to publish", tone: "bg-amber-500/20 text-amber-900" };
  return { label: "Not built yet", tone: "bg-muted text-muted-foreground" };
}

/** One page: its name, where it stands, its address, and what can be done with it. */
function PageLine({ page, projectId }: { page: Page; projectId: string }) {
  const status = statusOf(page);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-60">
          <p className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 text-base font-semibold break-words">{page.companyName || "Landing page"}</span>
            <Pill className={status.tone}>{status.label}</Pill>
          </p>
          {page.liveUrl ? (
            <a
              href={page.liveUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex max-w-full items-center gap-1.5 text-primary hover:underline"
            >
              <span className="break-all">{page.liveUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")}</span>
              <ExternalLink className="size-3.5 shrink-0" aria-label="Opens in a new tab" />
            </a>
          ) : (
            page.createdAt && <p className="text-muted-foreground">Made {dateTime.format(new Date(page.createdAt))}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isBuilt(page) && <PreviewButton projectId={projectId} targetProjectId={page.id} />}
          {!page.liveUrl && page.latestGenerationId && page.stageStatus !== "running" && reachedStage(page.stage, "preview_ready") && (
            <PublishButton projectId={projectId} generationId={page.latestGenerationId} />
          )}
        </div>
      </div>
      {page.stageStatus === "failed" && (
        <>
          <p>
            {reachedStage(page.stage, "preview_ready")
              ? "The page was built but could not be put online. Try publishing it again."
              : page.liveUrl
                ? "The last change could not be built. Try the change again."
                : "The page could not be built. Try building it again."}
          </p>
          {page.error && (
            <More title="Technical details">
              <p className="break-words text-muted-foreground">{page.error}</p>
            </More>
          )}
        </>
      )}
    </div>
  );
}

function Leads({ leads }: { leads: Lead[] }) {
  return (
    <ul className="divide-y rounded-xl border text-sm">
      {leads.map((l) => (
        <li key={l.id} className="flex flex-wrap gap-x-6 gap-y-1 px-4 py-3">
          <div className="min-w-0 flex-1 basis-52">
            <p className="font-medium break-words">{l.name || "No name given"}</p>
            <p className="break-all text-muted-foreground">{[l.email, l.phone].filter(Boolean).join(" · ") || "No contact details"}</p>
          </div>
          {l.message && <p className="min-w-0 flex-[2] basis-64 break-words">{l.message}</p>}
          {l.createdAt && <p className="text-xs text-muted-foreground">{dateTime.format(new Date(l.createdAt))}</p>}
        </li>
      ))}
    </ul>
  );
}
