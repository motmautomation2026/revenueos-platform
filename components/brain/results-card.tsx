import Link from "next/link";
import { ChevronRight, Mail, MessageCircle, Phone, TriangleAlert, type LucideIcon } from "lucide-react";
import { number } from "@/components/brain/parts";
import type { ChannelKey, ChannelRow } from "@/lib/brain/overview";
import { percent, rates, type Counts, type ResultLine, type Results } from "@/lib/brain/results";

const CHANNEL: Record<string, string> = { email: "Email", whatsapp: "WhatsApp", call: "AI calls" };
const ICON: Record<ChannelKey, LucideIcon> = { email: Mail, call: Phone, whatsapp: MessageCircle };
const PAGE: Record<ChannelKey, string> = { email: "email", call: "calls", whatsapp: "whatsapp" };

/**
 * Results: one line per channel for the month to date, in words ("20 emailed, 16 delivered, 0 replied"). The exact
 * numbers per campaign, channel and message version A / B, for this week and the month, are one click below
 * (CRM brain_results_lead). `children` is the landing page + SEO line.
 */
export function ResultsCard({
  rows,
  results,
  campaigns,
  batch,
  base,
  children,
}: {
  rows: ChannelRow[];
  results: Results;
  campaigns: { id: string; name: string }[];
  /** This week's weekly batch, "Batch 1 — week of 14 Dec" (null: none / an old run). */
  batch?: string | null;
  /** The Execution page's path; each channel links to its own page under it. */
  base: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="@container rounded-xl border">
      <ul className="divide-y">
        {rows.map((row) => (
          <ChannelLine key={row.key} row={row} href={`${base}/${PAGE[row.key]}`} />
        ))}
        {children && <li className="min-w-0">{children}</li>}
      </ul>

      {results.lines.length > 0 && (
        <details className="group border-t">
          <summary className="flex w-fit list-none items-center gap-1 px-4 py-3 text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 sm:px-5 [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 transition-transform group-open:rotate-90" aria-hidden />
            Compare campaigns and message versions
          </summary>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-5 px-4 pb-5 sm:px-5">
            <p className="max-w-[75ch] text-sm text-muted-foreground">
              Every message is written in two versions, A and B, to see which one works better. Bounced is a share of
              what was sent; opened, read and replied are shares of what was delivered. &quot;—&quot; means there is
              nothing to count yet.
            </p>
            <ResultsTable title={batch ? `This week · ${batch}` : "This week"} lines={results.lines} campaigns={campaigns} pick={(l) => l.week} />
            <ResultsTable title="This month so far" lines={results.lines} campaigns={campaigns} pick={(l) => l.month} />
          </div>
        </details>
      )}
    </div>
  );
}

function ChannelLine({ row, href }: { row: ChannelRow; href: string }) {
  const Icon = ICON[row.key];
  const numbers = [
    { label: row.peopleWord, value: row.people, note: row.planned ? `of ${number.format(row.planned)} planned` : "" },
    { label: row.throughWord, value: row.through, note: "" },
    { label: "replied", value: row.replied, note: "" },
    { label: "interested", value: row.interested, note: "" },
  ];
  return (
    <li className="grid items-center gap-x-4 gap-y-3 px-4 py-4 sm:px-5 @2xl:grid-cols-[minmax(8.5rem,1fr)_minmax(0,3fr)_auto]">
      <p className="flex items-center gap-3 font-medium">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Icon className="size-4" aria-hidden />
        </span>
        {row.label}
      </p>

      {row.people === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nobody {row.peopleWord} this month yet{row.planned ? `. ${number.format(row.planned)} planned.` : "."}
        </p>
      ) : (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 @md:grid-cols-4">
          {numbers.map((n) => (
            <div key={n.label} className="flex min-w-0 flex-col-reverse justify-end">
              <dt className="text-xs text-muted-foreground">
                {n.label}
                {n.note && <span className="block">{n.note}</span>}
              </dt>
              <dd className="text-xl leading-tight font-semibold tabular-nums">{number.format(n.value)}</dd>
            </div>
          ))}
        </dl>
      )}

      <Link
        href={href}
        className="inline-flex w-fit items-center gap-0.5 rounded-md text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        Open<span className="sr-only"> {row.label}</span>
        <ChevronRight className="size-4" aria-hidden />
      </Link>

      {row.warning && (
        <p className="flex items-start gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-950 @2xl:col-span-3">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden />
          {row.warning}
        </p>
      )}
    </li>
  );
}

function ResultsTable({
  title,
  lines,
  campaigns,
  pick,
}: {
  title: string;
  lines: ResultLine[];
  campaigns: { id: string; name: string }[];
  pick: (l: ResultLine) => Counts;
}) {
  const shown = lines.filter((l) => pick(l).sent > 0);
  const nameOf = new Map(campaigns.map((c) => [c.id, c.name]));
  const ids = [...new Set(shown.map((l) => l.campaign))];
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <h4 className="text-sm font-semibold">{title}</h4>
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing was sent in this period.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm tabular-nums">
            <caption className="sr-only">{title}: results per campaign, channel and message version</caption>
            <thead className="text-xs text-muted-foreground">
              <tr>
                {["Channel", "Version"].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2 text-left font-medium">{h}</th>
                ))}
                {["Sent", "Delivered", "Bounced", "Opened / read", "Replies", "Reply rate", "Interested", "Opted out"].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2 text-right font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            {ids.map((id) => (
              <tbody key={id} className="border-t">
                <tr className="bg-muted/50">
                  <th scope="rowgroup" colSpan={10} className="px-3 py-2 text-left font-medium">
                    {nameOf.has(id) ? `${id} · ${nameOf.get(id)}` : id}
                  </th>
                </tr>
                {shown
                  .filter((l) => l.campaign === id)
                  .map((l) => {
                    const c = pick(l);
                    const r = rates(c);
                    return (
                      <tr key={`${l.channel}-${l.version}`} className="border-t">
                        <td className="px-3 py-2">{CHANNEL[l.channel] ?? l.channel}</td>
                        <td className="px-3 py-2">{l.version}</td>
                        <td className="px-3 py-2 text-right">{number.format(c.sent)}</td>
                        <td className="px-3 py-2 text-right">{number.format(c.delivered)}</td>
                        <td className="px-3 py-2 text-right">{l.channel === "call" ? "—" : percent(r.bounced)}</td>
                        <td className="px-3 py-2 text-right">{l.channel === "call" ? "—" : percent(r.opened)}</td>
                        <td className="px-3 py-2 text-right">{number.format(c.replied)}</td>
                        <td className="px-3 py-2 text-right">{percent(r.replied)}</td>
                        <td className="px-3 py-2 text-right">{number.format(c.interested)}</td>
                        <td className="px-3 py-2 text-right">{number.format(c.optedOut)}</td>
                      </tr>
                    );
                  })}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </div>
  );
}
