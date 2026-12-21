import { Suspense } from "react";
import { cookies } from "next/headers";
import Link from "next/link";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { ProjectMenu } from "@/components/project-menu";
import { ProjectSidebar, type SidebarBadges } from "@/components/project-sidebar";
import { ProjectLive, ProjectStatusPill } from "@/components/project-status-pill";
import { buttonVariants } from "@/components/ui/button";
import { requireProject } from "@/lib/auth";
import { loadPaidStep } from "@/lib/brain/paid-steps";
import { loadCustomerTotals, loadExecution } from "@/lib/brain/read";
import { executionStatus } from "@/lib/brain/status";
import { toolsInRun } from "@/lib/brain/tools";
import { reachedStep, statusLabel, statusTone } from "@/lib/projects";
import { SIDEBAR_COOKIE } from "@/lib/sidebar";
import { cn } from "@/lib/utils";

const number = new Intl.NumberFormat("en-IN");
const updated = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });

const count = (value: number, one: string, many: string) => `${number.format(value)} ${value === 1 ? one : many}`;

/** What the left panel says under each Execution entry, in words; waiting items from the latest month plan. */
async function sidebarBadges(projectId: string): Promise<SidebarBadges | null> {
  const data = await loadExecution(projectId);
  if (data.state !== "ok") return null;

  // One set of numbers across all the customer's runs (lib/brain/totals.ts), the same the pages show.
  const totals = await loadCustomerTotals(data.customer);
  const tools = toolsInRun(data.rows.tasks);
  const paid = await loadPaidStep(projectId);
  const startNeeded = paid?.status === "waiting" || paid?.status === "failed" ? 1 : 0;

  return {
    waiting: data.view.openDecisions.length + startNeeded,
    waitingPeople: data.view.openDecisions.filter((d) => d.kind === "human_task" || d.kind === "human_gate_task").length,
    running: data.view.status === "running",
    research:
      totals && (totals.leads.companies || totals.leads.people)
        ? `${count(totals.leads.companies, "company", "companies")} · ${count(totals.leads.people, "contact", "contacts")}`
        : null,
    email:
      totals?.email.sent
        ? `${count(totals.email.sent, "email", "emails")} · ${count(totals.email.people, "person", "people")}`
        : tools.email ? "Being prepared" : null,
    calls: totals?.calls.total ? count(totals.calls.total, "call", "calls") : tools.calls ? "No calls yet" : null,
    whatsapp: totals?.whatsapp.sent ? `${number.format(totals.whatsapp.sent)} sent` : null,
  };
}

export default async function ProjectLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { project, user } = await requireProject(id);
  const isOwner = project.owner_id === user.id;
  const planReady = project.status === "plan_ready";
  const sidebarCollapsed = (await cookies()).get(SIDEBAR_COOKIE)?.value === "collapsed";
  const badges = planReady ? await sidebarBadges(project.id) : null;
  // Planning status until the plan is ready; after that, where execution stands.
  const status = (planReady && (await executionStatus(project.id))) || {
    label: statusLabel(project.status),
    tone: statusTone(project.status),
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:-mt-4">
      {/* One slim line: who the client is and where they stand; the rare actions are in the menu. */}
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 print:hidden">
        <div className="flex min-w-0 flex-1 items-center gap-2 max-sm:basis-full">
          <Link
            href="/projects"
            aria-label="All projects"
            title="All projects"
            className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "-ml-2 text-muted-foreground")}
          >
            <ArrowLeft aria-hidden />
          </Link>
          <h1 className="truncate text-xl font-semibold tracking-tight" title={project.description || project.customer_name}>
            {project.customer_name}
          </h1>
        </div>
        <ProjectStatusPill
          href={planReady ? `/projects/${project.id}/execution` : `/projects/${project.id}`}
          label={status.label}
          tone={status.tone}
        />
        <div className="ml-auto flex items-center gap-2">
          {/* It keeps refreshing on a phone; only the switch has no room there. */}
          <div className="max-sm:hidden">
            <ProjectLive projectId={project.id} />
          </div>
          {/* The CRM is served under /crm on this same domain (Caddy), so this is a full navigation,
              not Next routing — and the shared session means no second login. */}
          <a href={`/crm/?project=${project.id}`} className={cn(buttonVariants({ variant: "outline" }))}>
            <ExternalLink aria-hidden />
            Open CRM
          </a>
          <ProjectMenu
            projectId={project.id}
            customerName={project.customer_name}
            archived={!!project.archived_at}
            isOwner={isOwner}
          />
        </div>
      </header>

      {project.archived_at && (
        <p className="rounded-xl border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 print:hidden">
          This project was archived on {updated.format(new Date(project.archived_at))}. Everything is kept and can
          be read; restore it from the menu at the top right to start execution again.
        </p>
      )}

      {/* The panel sets its own width (open or collapsed to icons); the page takes the rest. */}
      <div className="grid items-start gap-5 lg:grid-cols-[auto_minmax(0,1fr)] xl:gap-6 print:block">
        <Suspense
          fallback={
            <div
              className={cn(
                "h-12 rounded-xl border bg-background lg:h-96",
                sidebarCollapsed ? "lg:w-14" : "lg:w-56"
              )}
            />
          }
        >
          <ProjectSidebar
            projectId={project.id}
            reached={reachedStep(project.status)}
            planReady={planReady}
            badges={badges}
            initiallyCollapsed={sidebarCollapsed}
            isOwner={isOwner}
          />
        </Suspense>
        <div className="min-w-0 rounded-xl border bg-background p-4 sm:p-6 xl:p-8 print:border-0 print:p-0">
          {children}
        </div>
      </div>
    </div>
  );
}
