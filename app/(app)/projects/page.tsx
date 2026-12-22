import type { Metadata } from "next";
import Link from "next/link";
import { Archive, ArrowDownUp, ArrowRight, Hand, FolderPlus, Plus, Search, TriangleAlert } from "lucide-react";
import { LiveIndicator } from "@/components/brain/live-indicator";
import { StateIcon } from "@/components/brain/work-state";
import { buttonVariants } from "@/components/ui/button";
import { requireUser } from "@/lib/auth";
import { planningStep, since, standing } from "@/lib/brain/portfolio";
import { attentionItems, executionSummary, monthBeingPlanned, type AttentionItem, type ExecutionSummary } from "@/lib/brain/status";
import type { WorkerState } from "@/lib/brain/worker-state";
import { loadWorkerStatus } from "@/lib/brain/worker-status";
import { isArchived, planningNextStep, type Project } from "@/lib/projects";
import { TABLES } from "@/lib/supabase/tables";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Projects" };

const number = new Intl.NumberFormat("en-IN");
const dateFormat = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });

const FILTERS = [
  { key: "all", label: "All" },
  { key: "needs", label: "Needs you" },
  { key: "planning", label: "Planning" },
  { key: "execution", label: "In progress" },
] as const;
type FilterKey = (typeof FILTERS)[number]["key"];

const SORTS = [
  { key: "attention", label: "Needs you first" },
  { key: "active", label: "Recently active" },
  { key: "name", label: "Name (A–Z)" },
  { key: "created", label: "Newest" },
] as const;
type SortKey = (typeof SORTS)[number]["key"];

/** How many clients one page of the list shows. */
const PAGE_SIZE = 24;

function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "") + (words[1]?.[0] ?? "")).toUpperCase() || "?";
}

type Row = {
  project: Project;
  summary: ExecutionSummary | null;
  /** The Brain is planning a month that was just started. */
  planningMonth?: boolean;
  /** What a person has to do on this project now. */
  needs: AttentionItem[];
};

export default async function ProjectsPage({
  searchParams,
}: {
  searchParams: Promise<{ show?: string; filter?: string; q?: string; sort?: string; page?: string }>;
}) {
  const query = await searchParams;
  const showArchived = query.show === "archived";
  const filter: FilterKey = FILTERS.some((f) => f.key === query.filter) ? (query.filter as FilterKey) : "all";
  const search = (query.q ?? "").trim().slice(0, 80);
  const sort: SortKey = SORTS.some((s) => s.key === query.sort) ? (query.sort as SortKey) : "attention";

  const { supabase, user } = await requireUser();
  const workerPromise = loadWorkerStatus();
  // No owner filter: RLS returns the projects this user owns AND those they are a member of
  // (revenueos_project_members). Assigned ones get the same full access and are marked "Shared".
  const { data, error } = await supabase
    .from(TABLES.projects)
    .select("*")
    .order("updated_at", { ascending: false })
    .returns<Project[]>();
  const all = data ?? [];
  const archivedCount = all.filter(isArchived).length;
  // Archived projects live in their own list and are left out of every number above it.
  const listed = all.filter((project) => isArchived(project) === showArchived);

  // Per project: where execution stands (plan ready) and what is waiting for a person.
  const rows: Row[] = await Promise.all(
    listed.map(async (project): Promise<Row> => {
      if (showArchived) return { project, summary: null, needs: [] };
      if (project.status === "plan_ready") {
        const [summary, items, planningMonth] = await Promise.all([
          executionSummary(project.id),
          attentionItems(project.id),
          monthBeingPlanned(project.id),
        ]);
        // Longest waiting first; one without a time goes first too.
        items.sort((a, b) => (a.since ? Date.parse(a.since) : 0) - (b.since ? Date.parse(b.since) : 0));
        return { project, summary, needs: items, planningMonth };
      }
      const next = planningNextStep(project.status);
      return {
        project,
        summary: null,
        needs: next ? [{ key: `planning-${project.status}`, title: next.label, since: project.updated_at, path: next.path }] : [],
      };
    })
  );

  // The default, "Needs you first": clients that need you (longest waiting first), then the most
  // recently active. The person can switch to the other orders below.
  const activity = (row: Row) => Date.parse(row.summary?.lastActivity ?? row.project.updated_at) || 0;
  const oldestNeed = (row: Row) => Math.min(...row.needs.map((n) => (n.since ? Date.parse(n.since) : 0)));
  const SORTERS: Record<SortKey, (a: Row, b: Row) => number> = {
    attention: (a, b) =>
      a.needs.length && b.needs.length ? oldestNeed(a) - oldestNeed(b)
      : a.needs.length ? -1
      : b.needs.length ? 1
      : activity(b) - activity(a),
    active: (a, b) => activity(b) - activity(a),
    name: (a, b) => a.project.customer_name.localeCompare(b.project.customer_name, undefined, { sensitivity: "base" }),
    created: (a, b) => (Date.parse(b.project.created_at) || 0) - (Date.parse(a.project.created_at) || 0),
  };
  rows.sort(SORTERS[sort]);
  const worker = await workerPromise;

  const inFilter = (row: Row) =>
    filter === "needs" ? row.needs.length > 0 : filter === "planning" ? !row.summary : filter === "execution" ? !!row.summary : true;
  const counts: Record<FilterKey, number> = {
    all: rows.length,
    needs: rows.filter((row) => row.needs.length > 0).length,
    planning: rows.filter((row) => !row.summary).length,
    execution: rows.filter((row) => row.summary).length,
  };
  const shown = rows.filter(inFilter).filter((row) => !search || row.project.customer_name.toLowerCase().includes(search.toLowerCase()));

  // Pagination: the grid shows one page of results. Changing filter/sort/search drops the page (href
  // below never carries it), so you always land on page 1 of the new set; only the page controls set it.
  const pageCount = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(Number(query.page) || 1)), pageCount);
  const pageStart = (page - 1) * PAGE_SIZE;
  const pageShown = shown.slice(pageStart, pageStart + PAGE_SIZE);

  const href = (changes: Record<string, string | undefined>) => {
    const params = new URLSearchParams();
    const next = {
      show: showArchived ? "archived" : undefined,
      filter: filter === "all" ? undefined : filter,
      q: search || undefined,
      sort: sort === "attention" ? undefined : sort,
      ...changes,
    };
    for (const [key, value] of Object.entries(next)) if (value) params.set(key, value);
    const text = params.toString();
    return text ? `/projects?${text}` : "/projects";
  };
  const needing = pageShown.filter((row) => row.needs.length > 0);
  // Sorted "Needs you first", the list says so with two headings; any other order is one list.
  const groups =
    !showArchived && sort === "attention" && needing.length > 0 && needing.length < pageShown.length
      ? [
          { title: "Needs you", rows: needing },
          { title: "Other clients", rows: pageShown.filter((row) => row.needs.length === 0) },
        ]
      : [{ title: "", rows: pageShown }];
  const pills = [
    ...FILTERS.map((f) => ({
      key: f.key as string,
      label: f.label,
      // From the archived list the other counts are not known: they are for the active clients.
      count: showArchived ? (f.key === "all" ? all.length - archivedCount : null) : counts[f.key],
      href: href({ show: undefined, filter: f.key === "all" ? undefined : f.key }),
      current: !showArchived && filter === f.key,
    })),
    ...(archivedCount > 0
      ? [{ key: "archived", label: "Archived", count: archivedCount, href: href({ show: "archived", filter: undefined }), current: showArchived }]
      : []),
  ];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
          {rows.length > 0 && !showArchived && (
            <p className="mt-0.5 text-sm text-muted-foreground">
              {counts.needs === 0
                ? "Nothing is waiting for you."
                : `${number.format(counts.needs)} of ${number.format(rows.length)} ${rows.length === 1 ? "client needs" : "clients need"} you.`}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <LiveIndicator intervalMs={60_000} />
          <Link href="/projects/new" className={buttonVariants({ size: "lg" })}>
            <Plus aria-hidden />
            New project
          </Link>
        </div>
      </div>

      {!showArchived && <WorkerAlert worker={worker} />}

      {error ? (
        <p role="alert" className="rounded-xl border border-destructive/30 bg-background p-4 text-sm text-destructive">
          Could not load your projects. Refresh the page to try again.
        </p>
      ) : rows.length === 0 && all.length > 0 ? (
        <p className="rounded-xl border border-dashed bg-background px-6 py-12 text-center text-sm text-muted-foreground">
          {showArchived ? "No archived projects." : "Every project is archived. Create a new one, or restore one from Archived."}
        </p>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-4 rounded-xl border border-dashed bg-background px-6 py-16 text-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-primary/10">
            <FolderPlus className="size-6 text-primary" aria-hidden />
          </span>
          <div className="max-w-sm">
            <p className="font-medium">Start with your first client</p>
            <p className="text-sm text-muted-foreground">
              Create a project, upload the handover and proposal, and RevenueOS writes the
              discovery checklist and then the go-to-market plan.
            </p>
          </div>
          <Link href="/projects/new" className={buttonVariants({ size: "lg" })}>
            <Plus aria-hidden />
            New project
          </Link>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <nav aria-label="Filter projects" className="flex flex-wrap gap-1 text-sm">
              {pills.map((pill) => (
                <Link
                  key={pill.key}
                  href={pill.href}
                  aria-current={pill.current ? "page" : undefined}
                  className={cn(
                    "rounded-full px-3 py-1.5 font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                    pill.current ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  {pill.label} {pill.count != null && <span className="tabular-nums opacity-80">{number.format(pill.count)}</span>}
                </Link>
              ))}
            </nav>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <details className="group relative">
                <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg border bg-background px-3 py-1.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
                  <ArrowDownUp className="size-3.5 text-muted-foreground" aria-hidden />
                  <span className="text-muted-foreground">Sort:</span>
                  {SORTS.find((s) => s.key === sort)!.label}
                </summary>
                <div className="absolute right-0 z-10 mt-1 grid w-48 gap-0.5 rounded-lg border bg-background p-1 shadow-md">
                  {SORTS.map((s) => (
                    <Link
                      key={s.key}
                      href={href({ sort: s.key === "attention" ? undefined : s.key })}
                      aria-current={sort === s.key ? "true" : undefined}
                      className={cn(
                        "rounded-md px-2.5 py-1.5 text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                        sort === s.key ? "font-semibold text-primary" : "text-foreground"
                      )}
                    >
                      {s.label}
                    </Link>
                  ))}
                </div>
              </details>
              <form action="/projects" className="relative w-full sm:w-64">
                {showArchived && <input type="hidden" name="show" value="archived" />}
                {filter !== "all" && <input type="hidden" name="filter" value={filter} />}
                {sort !== "attention" && <input type="hidden" name="sort" value={sort} />}
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <input
                  type="search"
                  name="q"
                  defaultValue={search}
                  placeholder="Search clients"
                  aria-label="Search clients"
                  className="h-9 w-full rounded-lg border bg-background pr-3 pl-9 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                />
              </form>
            </div>
          </div>

          {shown.length === 0 ? (
            <p className="rounded-xl border border-dashed bg-background px-6 py-10 text-center text-sm text-muted-foreground">
              No projects match.{" "}
              <Link href={href({ filter: undefined, q: undefined })} className="font-medium text-primary hover:underline">
                Show all
              </Link>
            </p>
          ) : (
            <>
              {groups.map((group) => (
                <section key={group.title} aria-label={group.title || "Clients"} className="@container grid grid-cols-[minmax(0,1fr)] gap-3">
                  {group.title && <h2 className="text-base font-semibold">{group.title}</h2>}
                  <ul className="grid gap-4 @2xl:grid-cols-2 @6xl:grid-cols-3">
                    {group.rows.map((row) => (
                      <ProjectCard key={row.project.id} row={row} archived={showArchived} myUserId={user.id} />
                    ))}
                  </ul>
                </section>
              ))}
              {pageCount > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <p className="text-xs text-muted-foreground tabular-nums">
                    Showing {number.format(pageStart + 1)}–{number.format(pageStart + pageShown.length)} of {number.format(shown.length)}
                  </p>
                  <nav aria-label="Pagination" className="flex items-center gap-1">
                    <PageStep href={page > 1 ? href({ page: page - 1 === 1 ? undefined : String(page - 1) }) : undefined} label="Previous" />
                    {pageNumbers(page, pageCount).map((p, i) =>
                      p === null ? (
                        <span key={`gap-${i}`} className="px-1.5 text-sm text-muted-foreground">
                          …
                        </span>
                      ) : (
                        <Link
                          key={p}
                          href={href({ page: p === 1 ? undefined : String(p) })}
                          aria-current={p === page ? "page" : undefined}
                          className={cn(
                            "min-w-9 rounded-lg border px-2.5 py-1.5 text-center text-sm font-medium tabular-nums outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                            p === page ? "border-primary bg-primary text-primary-foreground" : "bg-background text-foreground hover:bg-muted"
                          )}
                        >
                          {p}
                        </Link>
                      )
                    )}
                    <PageStep href={page < pageCount ? href({ page: String(page + 1) }) : undefined} label="Next" />
                  </nav>
                </div>
              )}
            </>
          )}
        </>
      )}

      {!showArchived && worker.state === "online" && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <span aria-hidden className="size-2 rounded-full bg-emerald-600" />
          The Brain is online.
        </p>
      )}
    </div>
  );
}

/** A compact page list with gaps, e.g. [1, null, 4, 5, 6, null, 20] — null is an ellipsis. */
function pageNumbers(current: number, total: number): (number | null)[] {
  const wanted = [...new Set([1, total, current - 1, current, current + 1])]
    .filter((p) => p >= 1 && p <= total)
    .sort((a, b) => a - b);
  const out: (number | null)[] = [];
  let prev = 0;
  for (const p of wanted) {
    if (prev && p - prev > 1) out.push(null);
    out.push(p);
    prev = p;
  }
  return out;
}

/** A Previous/Next control: a link when there is a page to go to, a disabled label otherwise. */
function PageStep({ href, label }: { href?: string; label: string }) {
  const base = "rounded-lg border px-3 py-1.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50";
  if (!href) {
    return (
      <span aria-disabled="true" className={cn(base, "cursor-not-allowed text-muted-foreground/50")}>
        {label}
      </span>
    );
  }
  return (
    <Link href={href} className={cn(base, "bg-background text-foreground hover:bg-muted")}>
      {label}
    </Link>
  );
}

/** Only when something is wrong with the Brain worker: nothing moves for any client while it is not running. */
function WorkerAlert({ worker }: { worker: WorkerState }) {
  if (worker.state === "unknown" || worker.state === "online") return null;
  return (
    <div role="alert" className="flex items-start gap-3 rounded-xl bg-destructive/5 p-4 text-sm">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
      <div className="grid max-w-[75ch] gap-0.5 leading-relaxed">
        {worker.state === "several" ? (
          <>
            <p className="font-semibold">The Brain is running {worker.workers.length} times</p>
            <p>Only one may run, or a client&apos;s steps can happen twice. Stop all but one: {worker.workers.join(", ")}.</p>
          </>
        ) : (
          <>
            <p className="font-semibold">The Brain is not running, so nothing moves for any client</p>
            <p>
              {worker.lastSeen ? `It was last seen ${since(worker.lastSeen)} ago (${worker.worker}). ` : "It has never reported in. "}
              Whoever runs the server can start it again: <code className="font-mono text-xs">docker compose up -d worker</code>
            </p>
          </>
        )}
      </div>
    </div>
  );
}

/** Everything found and reached for a client so far, in the order it happens. */
const TOTALS = [
  { key: "companies", label: "Companies" },
  { key: "people", label: "People" },
  { key: "contacted", label: "Contacted" },
  { key: "interested", label: "Interested" },
] as const;

function ProjectCard({ row, archived, myUserId }: { row: Row; archived: boolean; myUserId: string }) {
  const { project, summary, needs, planningMonth } = row;
  const shared = project.owner_id !== myUserId; // assigned to this user (full access), not created by them
  const now = standing({ status: project.status, needs, planningMonth, run: summary });
  const planning = planningStep(project.status);
  const waiting = now.state === "person";
  const tag = "rounded px-1.5 py-px text-[0.6875rem] font-semibold";

  return (
    <li className="min-w-0">
      <Link
        // Straight to the page where the first waiting thing is done.
        href={`/projects/${project.id}${needs[0] ? `/${needs[0].path}` : ""}`}
        className={cn(
          "group flex h-full flex-col gap-4 rounded-xl border bg-background p-4 outline-none transition-[box-shadow,border-color] hover:border-primary/40 hover:shadow-md focus-visible:ring-3 focus-visible:ring-ring/50 sm:p-5",
          waiting && "border-amber-500/50"
        )}
      >
        <div className="flex items-center gap-3">
          <span
            aria-hidden
            className={cn(
              "flex size-11 shrink-0 items-center justify-center rounded-xl text-base font-semibold",
              archived ? "bg-muted text-muted-foreground" : waiting ? "bg-amber-500/15 text-amber-900" : "bg-primary/10 text-primary"
            )}
          >
            {archived ? <Archive className="size-5" /> : initials(project.customer_name)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-semibold" title={project.customer_name}>
              {project.customer_name}
            </p>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              {archived && project.archived_at
                ? `Archived ${dateFormat.format(new Date(project.archived_at))}`
                : summary
                  ? `${summary.month} plan`
                  : `Created ${dateFormat.format(new Date(project.created_at))}`}
              {project.run_mode === "staging" && (
                <span className={cn(tag, "bg-violet-500/10 text-violet-700")} title="A small trial: only a few real people are contacted">
                  Staging
                </span>
              )}
              {shared && <span className={cn(tag, "bg-sky-500/10 text-sky-700")}>Shared</span>}
            </p>
          </div>
        </div>

        {!archived && (
          <>
            {/* What is happening; when it is a question for the person, it stands out. */}
            <div className={cn("flex min-w-0 items-start gap-2.5 rounded-lg p-3 text-sm", waiting ? "bg-amber-500/10" : "bg-muted/50")}>
              {waiting ? <Hand className="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden /> : <StateIcon state={now.state} className="mt-0.5" />}
              <div className="min-w-0">
                {waiting && <p className="text-xs font-semibold text-amber-900">Needs you</p>}
                <p className={cn("line-clamp-2", waiting && "font-medium")}>{now.label}</p>
                {now.line && (
                  <p className={cn("mt-0.5 text-xs", now.quiet ? "font-medium text-amber-800" : "text-muted-foreground")}>{now.line}</p>
                )}
              </div>
            </div>

            <div className="mt-auto">
              {summary ? (
                <dl className="grid grid-cols-4 gap-2">
                  {TOTALS.map((t) => {
                    const value = summary.totals?.[t.key];
                    return (
                      <div key={t.key} className="min-w-0">
                        <dd className={cn("text-lg leading-tight font-semibold tabular-nums", !value && "text-muted-foreground")}>
                          {value == null ? "—" : number.format(value)}
                        </dd>
                        <dt className="truncate text-xs text-muted-foreground">{t.label}</dt>
                      </div>
                    );
                  })}
                </dl>
              ) : project.status === "plan_ready" ? (
                <p className="text-xs text-muted-foreground">No numbers yet: they appear once the first month starts.</p>
              ) : (
                <div className="grid gap-1.5 text-xs text-muted-foreground">
                  {planning.text}
                  <span className="flex gap-1" aria-hidden>
                    {[0, 1, 2].map((i) => (
                      <span
                        key={i}
                        className={cn("h-1.5 flex-1 rounded-full", i < planning.done ? "bg-primary" : i === planning.done ? "bg-primary/40" : "bg-muted")}
                      />
                    ))}
                  </span>
                </div>
              )}
            </div>
          </>
        )}

        <p
          className={cn(
            "flex items-center gap-1 border-t pt-3 text-sm font-medium",
            waiting ? "text-amber-900" : "text-primary",
            archived && "mt-auto"
          )}
        >
          {waiting ? "Open and answer" : archived ? "Open" : "Open project"}
          <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
        </p>
      </Link>
    </li>
  );
}
