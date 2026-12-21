import type { Metadata } from "next";
import Link from "next/link";
import { ExternalLink, SearchIcon } from "lucide-react";
import { ExecutionEmpty, ExecutionHeader, number } from "@/components/brain/parts";
import { Figures, NeedsAnswer, ToolWork } from "@/components/brain/tool-page";
import { ContactEditButton } from "@/components/brain/contact-edit-button";
import { buttonVariants } from "@/components/ui/button";
import { loadResearchRecords, type ResearchRecords } from "@/lib/brain/read";
import { buildFunnel, buildResearchReport, placeOf } from "@/lib/brain/tools";
import { plannedBy } from "@/lib/brain/overview";
import { searchBatches, toolQuestions } from "@/lib/brain/tool-work";
import { maskPhone } from "@/lib/brain/view";
import { cn } from "@/lib/utils";
import { loadExecutionPage, type ExecutionPageProps } from "../load";

export const metadata: Metadata = { title: "Data research" };

/** Only http(s) links are rendered as links; anything else is shown as plain text. */
function safeUrl(value: string | null): string | null {
  if (!value) return null;
  const candidate = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(candidate);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}% of the people` : undefined);

export default async function ResearchPage(props: ExecutionPageProps) {
  const { project, data, base, query } = await loadExecutionPage(props);
  if (data.state !== "ok") return <ExecutionEmpty data={data} />;

  const { view, runs, rows, customer } = data;
  const list = query.list === "companies" ? "companies" : "people";
  const report = buildResearchReport(rows);
  const records = await loadResearchRecords(customer, { list, search: query.q, page: Number(query.page) || 1 });
  // Everything found for this customer is in the totals, so the plan is a fair yardstick only in the first month.
  const planned = runs.length === 1 ? plannedBy(buildFunnel(rows.tasks)) : new Map<string, number | null>();
  const of = (key: string) => (planned.get(key) ? `of ${number.format(planned.get(key)!)} planned` : undefined);
  const dashboard = `${base}${query.run ? `?run=${encodeURIComponent(query.run)}` : ""}#decisions`;

  const href = (changes: Record<string, string | null>) => {
    const params = new URLSearchParams();
    const all = { run: query.run ?? null, list, q: query.q ?? null, page: query.page ?? null, ...changes };
    for (const [key, value] of Object.entries(all)) if (value) params.set(key, value);
    return `${base}/research?${params.toString()}#records`;
  };
  const tabs = [
    { key: "people", label: "People", count: records?.totals.people },
    { key: "companies", label: "Companies", count: records?.totals.companies },
  ] as const;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
      <ExecutionHeader
        title="Data research"
        staging={project.run_mode === "staging"}
        view={view}
        runs={runs}
        basePath={`${base}/research`}
      />

      <NeedsAnswer questions={toolQuestions(view, ["companies", "people"])} href={dashboard} />

      <Figures
        title="Found so far"
        figures={[
          { label: "Companies", value: records?.totals.companies ?? null, note: of("accounts") },
          { label: "People", value: records?.totals.people ?? null, note: of("contacts") },
          {
            label: "Can be emailed",
            value: records?.totals.withEmail ?? null,
            note: records ? percent(records.totals.withEmail, records.totals.people) : undefined,
          },
          {
            label: "Can be called",
            value: records?.totals.withPhone ?? null,
            note: records ? percent(records.totals.withPhone, records.totals.people) : undefined,
          },
        ]}
      />

      <section id="records" aria-labelledby="records-title" className="@container grid scroll-mt-20 grid-cols-[minmax(0,1fr)] gap-3">
        <h3 id="records-title" className="text-base font-semibold">
          The list
        </h3>
        {!records ? (
          <p className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
            The list could not be read just now. It will be tried again by itself.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <nav aria-label="What to list" className="flex rounded-lg border p-0.5 text-sm">
                {tabs.map((tab) => (
                  <Link
                    key={tab.key}
                    aria-current={list === tab.key ? "page" : undefined}
                    href={href({ list: tab.key, q: null, page: null })}
                    className={cn(
                      "rounded-md px-3 py-1 font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                      list === tab.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {tab.label} <span className="font-normal tabular-nums">{number.format(tab.count ?? 0)}</span>
                  </Link>
                ))}
              </nav>
              <form action={`${base}/research#records`} className="flex min-w-0 flex-1 basis-64 justify-end gap-2" role="search">
                {query.run && <input type="hidden" name="run" value={query.run} />}
                <input type="hidden" name="list" value={list} />
                <label className="relative min-w-0 flex-1 @xl:max-w-xs">
                  <span className="sr-only">Search {list} by name</span>
                  <SearchIcon
                    className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                    aria-hidden
                  />
                  <input
                    key={`${list}-${query.q ?? ""}`}
                    type="search"
                    name="q"
                    defaultValue={query.q ?? ""}
                    placeholder={`Search ${list} by name`}
                    className="h-9 w-full rounded-lg border bg-background pr-3 pl-8 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                  />
                </label>
                <button type="submit" className={buttonVariants({ variant: "outline", size: "lg" })}>
                  Search
                </button>
                {query.q && (
                  <Link href={href({ q: null, page: null })} className={buttonVariants({ variant: "ghost", size: "lg" })}>
                    Clear
                  </Link>
                )}
              </form>
            </div>

            {list === "people" ? (
              <People records={records} projectId={project.id} used={new Set(report.usedPeopleIds)} searched={!!query.q} />
            ) : (
              <Companies records={records} used={new Set(report.usedCompanyIds)} searched={!!query.q} />
            )}

            {records.pageCount > 1 && (
              <nav aria-label="Pages of the list" className="flex items-center justify-between gap-3 text-sm">
                {records.page > 1 ? (
                  <Link
                    href={href({ page: records.page > 2 ? String(records.page - 1) : null })}
                    className={buttonVariants({ variant: "outline" })}
                  >
                    Previous
                  </Link>
                ) : (
                  <span />
                )}
                <span className="text-muted-foreground tabular-nums">
                  Page {records.page} of {records.pageCount}
                </span>
                {records.page < records.pageCount ? (
                  <Link href={href({ page: String(records.page + 1) })} className={buttonVariants({ variant: "outline" })}>
                    Next
                  </Link>
                ) : (
                  <span />
                )}
              </nav>
            )}
          </>
        )}
      </section>

      <ToolWork
        title="Searches"
        everything="Search"
        empty="This month's plan has no searches."
        batches={searchBatches(view)}
        body={() => null}
      />
    </div>
  );
}

const cell = "px-4 py-3 align-top";
const head = "px-4 py-2 font-medium";

function Nothing({ searched, what }: { searched: boolean; what: string }) {
  return (
    <p className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
      {searched ? `No ${what} match that search.` : `No ${what} have been found yet.`}
    </p>
  );
}

function People({
  records,
  projectId,
  used,
  searched,
}: {
  records: ResearchRecords;
  projectId: string;
  used: Set<number>;
  searched: boolean;
}) {
  if (!records.people.length) return <Nothing searched={searched} what="people" />;
  return (
    <>
      <p className="max-w-[75ch] text-sm text-muted-foreground">
        Emails and calls go to the address and number shown here. If one is wrong, press Edit and correct it.
      </p>
      <div className="overflow-hidden rounded-xl border">
        <table className="w-full table-fixed text-left text-sm">
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th className={cn(head, "@2xl:w-[32%]")}>Person</th>
              <th className={cn(head, "hidden w-[25%] @2xl:table-cell")}>Company</th>
              <th className={cn(head, "hidden @md:table-cell")}>Email and phone</th>
              <th className="w-20 px-2 py-2">
                <span className="sr-only">Edit</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {records.people.map((person) => {
              const profile = safeUrl(person.user_social);
              const contact = (
                <>
                  <span className={cn("block [overflow-wrap:anywhere]", !person.email && "text-muted-foreground")}>{person.email || "No email"}</span>
                  <span className={cn("block tabular-nums", !person.phone_number && "text-muted-foreground")}>
                    {person.phone_number ? maskPhone(person.phone_number) : "No phone"}
                  </span>
                </>
              );
              return (
                <tr key={person.id}>
                  <td className={cell}>
                    {profile ? (
                      <a href={profile} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline">
                        {person.full_name ?? "—"} <ExternalLink className="inline size-3 text-muted-foreground" aria-label="Opens the profile" />
                      </a>
                    ) : (
                      <span className="font-medium">{person.full_name ?? "—"}</span>
                    )}
                    <span className="block text-xs text-muted-foreground">{person.job_position ?? "—"}</span>
                    <span className="block text-xs text-muted-foreground @2xl:hidden">{person.company_name}</span>
                    <span className="mt-1 block text-xs @md:hidden">{contact}</span>
                    {used.size > 0 && !used.has(person.id) && <span className="block text-xs text-muted-foreground">Not in this month&apos;s plan</span>}
                  </td>
                  <td className={cn(cell, "hidden @2xl:table-cell")}>
                    <span className="break-words">{person.company_name ?? "—"}</span>
                    {person.location && <span className="block text-xs text-muted-foreground">{person.location}</span>}
                  </td>
                  <td className={cn(cell, "hidden @md:table-cell")}>{contact}</td>
                  <td className="px-2 py-2.5 text-right align-top">
                    <ContactEditButton
                      projectId={projectId}
                      personId={person.id}
                      name={person.full_name ?? ""}
                      email={person.email ?? ""}
                      phone={person.phone_number ?? ""}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Companies({ records, used, searched }: { records: ResearchRecords; used: Set<number>; searched: boolean }) {
  if (!records.companies.length) return <Nothing searched={searched} what="companies" />;
  return (
    <div className="overflow-hidden rounded-xl border">
      <table className="w-full table-fixed text-left text-sm">
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th className={head}>Company</th>
            <th className={cn(head, "hidden @md:table-cell")}>Industry</th>
            <th className={cn(head, "hidden @2xl:table-cell")}>Location</th>
            <th className={cn(head, "w-28 text-right")}>Employees</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {records.companies.map((company) => {
            const site = safeUrl(company.website);
            const linkedin = safeUrl(company.linkedin);
            const place = placeOf(company.location);
            return (
              <tr key={company.id}>
                <td className={cell}>
                  <span className="font-medium break-words">{company.company_name ?? "—"}</span>
                  <span className="flex flex-wrap gap-x-3 text-xs">
                    {site && (
                      <a href={site} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                        Website
                      </a>
                    )}
                    {linkedin && (
                      <a href={linkedin} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                        LinkedIn
                      </a>
                    )}
                  </span>
                  {used.size > 0 && !used.has(company.id) && <span className="block text-xs text-muted-foreground">Not in this month&apos;s plan</span>}
                </td>
                <td className={cn(cell, "hidden break-words @md:table-cell")}>{company.industry ?? "—"}</td>
                <td className={cn(cell, "hidden @2xl:table-cell")} title={company.location ?? undefined}>
                  {[place.city, place.region].filter(Boolean).join(", ") || "—"}
                </td>
                <td className={cn(cell, "text-right tabular-nums")}>{company.headcount != null ? number.format(company.headcount) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
