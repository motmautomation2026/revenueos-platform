import { SectionTitle, StatTile, number } from "@/components/brain/parts";
import { percent, rates, ratio, type Counts, type ResultLine } from "@/lib/brain/results";
import type { ResultsData } from "@/lib/brain/results-store";
import { SignupsForm } from "./signups-form";

const CHANNEL: Record<string, string> = { email: "Email", whatsapp: "WhatsApp", call: "Calls" };

/**
 * Results: real numbers per campaign, version A / B and channel, this week and month to date (CRM brain_results_lead),
 * the month's totals against the target, and the owner's typed sign-ups (own products).
 */
export function ResultsCard({
  projectId,
  data,
  target,
  unit,
  batch,
  canEdit,
}: {
  projectId: string;
  data: ResultsData;
  target: number | null;
  unit: string;
  /** This week's weekly batch, "Batch 1 — week of 14 Dec" (null: none / an old run). */
  batch?: string | null;
  canEdit: boolean;
}) {
  const { results, signups } = data;
  const interested = results.month.interested;
  return (
    <section aria-label="Results" className="grid min-w-0 gap-3">
      <SectionTitle aside={`Week from Mon ${data.monday} · India time`}>Results · this week and month to date</SectionTitle>
      <p className="text-sm text-muted-foreground">
        The three numbers below are the ones that matter: how many people are interested, your sign-ups, and how much was
        sent. Early in the month most of these are small.
      </p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:max-w-3xl">
        <StatTile
          label="Interested this month"
          value={number.format(interested)}
          of={target != null ? number.format(target) : undefined}
          percent={target ? Math.round((interested / target) * 100) : null}
          note={target != null ? `Target: ${number.format(target)} ${unit}` : "No approved target for this month"}
        />
        {signups && (
          <StatTile
            label="Sign-ups this month (you enter these)"
            value={number.format(signups.month)}
            of={target != null ? number.format(target) : undefined}
            percent={target ? Math.round((signups.month / target) * 100) : null}
            note={signups.thisWeek == null ? "This week: not entered yet" : `This week: ${number.format(signups.thisWeek)}`}
          />
        )}
        <StatTile
          label="Sent this month"
          value={number.format(results.month.sent)}
          note={`Replies ${number.format(results.month.replied)} · reply rate ${percent(ratio(results.month.replied, results.month.delivered))}`}
        />
      </div>
      {signups && canEdit && <SignupsForm projectId={projectId} saved={signups.thisWeek} monday={data.monday} />}

      {results.lines.length === 0 ? (
        <p className="rounded-xl border p-4 text-sm text-muted-foreground">
          No sends recorded this month yet. Numbers appear here once the CRM has the campaigns&apos; results.
        </p>
      ) : (
        // The per-campaign tables are detailed marketing numbers (campaigns C1/C2…, message versions A/B, delivery
        // and reply rates). Most owners only need the three tiles above, so the full breakdown is tucked away.
        <details className="group grid gap-3">
          <summary className="w-fit cursor-pointer list-none text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
            <span className="group-open:hidden">Show the full breakdown per campaign</span>
            <span className="hidden group-open:inline">Hide the full breakdown per campaign</span>
          </summary>
          <div className="mt-1 grid gap-3">
            <p className="text-sm text-muted-foreground">
              Each row is one campaign (C1, C2…), channel and message version. &quot;A&quot; and &quot;B&quot; are two
              versions of a message tested against each other to see which works better.
            </p>
            <ResultsTable title={batch ? `This week · ${batch}` : "This week"} lines={results.lines} pick={(l) => l.week} />
            <ResultsTable title="Month to date" lines={results.lines} pick={(l) => l.month} />
            <p className="text-xs text-muted-foreground">
              How the percentages work: bounced is a share of what was sent; open rate (email), read rate (WhatsApp) and
              reply rate are shares of what was delivered. &quot;—&quot; means there is nothing to count yet.
              &quot;All campaigns&quot; covers weeks that were sent as one batch.
            </p>
          </div>
        </details>
      )}
    </section>
  );
}

function ResultsTable({ title, lines, pick }: { title: string; lines: ResultLine[]; pick: (l: ResultLine) => Counts }) {
  const shown = lines.filter((l) => pick(l).sent > 0);
  return (
    <div className="grid gap-2">
      <h4 className="text-sm font-semibold">{title}</h4>
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing sent in this period.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-sm tabular-nums">
            <caption className="sr-only">{title}: results per campaign, channel and version</caption>
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                {["Campaign", "Channel", "Version"].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2 text-left font-medium">{h}</th>
                ))}
                {["Sent", "Delivered", "Bounced", "Open / read rate", "Replies", "Reply rate", "Interested", "Opt-outs"].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2 text-right font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {shown.map((l) => {
                const c = pick(l);
                const r = rates(c);
                return (
                  <tr key={`${l.campaign}-${l.channel}-${l.version}`}>
                    <th scope="row" className="px-3 py-2 text-left font-medium">{l.campaign}</th>
                    <td className="px-3 py-2">{CHANNEL[l.channel] ?? l.channel}</td>
                    <td className="px-3 py-2">{l.version}</td>
                    <td className="px-3 py-2 text-right">{number.format(c.sent)}</td>
                    <td className="px-3 py-2 text-right">{number.format(c.delivered)}</td>
                    <td className="px-3 py-2 text-right">{percent(r.bounced)}</td>
                    <td className="px-3 py-2 text-right">{l.channel === "call" ? "—" : percent(r.opened)}</td>
                    <td className="px-3 py-2 text-right">{number.format(c.replied)}</td>
                    <td className="px-3 py-2 text-right">{percent(r.replied)}</td>
                    <td className="px-3 py-2 text-right">{number.format(c.interested)}</td>
                    <td className="px-3 py-2 text-right">{number.format(c.optedOut)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
