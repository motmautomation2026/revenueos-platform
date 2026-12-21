import { ChevronRight } from "lucide-react";
import { Pill, dateTime, number } from "@/components/brain/parts";
import type { ExecutionView, ManagerNote } from "@/lib/brain/view";

const STAGE: Record<ManagerNote["stages"][number]["key"], string> = {
  accounts: "Companies found",
  contacts: "People found",
  sent: "Messages and calls sent",
  interested: "Interested people",
};

const Summary = ({ children }: { children: React.ReactNode }) => (
  <summary className="flex w-fit list-none items-center gap-1 text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
    <ChevronRight className="size-4 transition-transform group-open:rotate-90" aria-hidden />
    {children}
  </summary>
);

/** The manager's Monday check of the week before: target against result, then what happens next. The full note is one click away. */
export function WeeklyCheck({ note, earlier, campaigns }: {
  note: ManagerNote;
  earlier: ExecutionView["weeklyReviews"];
  campaigns: { id: string; name: string }[];
}) {
  // "C1" means nothing to a reader; the campaign's name does.
  const named = (text: string) =>
    text.replace(/\b(?:[Cc]ampaign )?(C\d+)\b/g, (all, id) => {
      const name = campaigns.find((c) => c.id === id)?.name;
      return name ? `“${name}”` : all;
    });
  const label = note.label ?? (note.week ? `Week ${note.week}` : "");
  return (
    <section aria-label="Weekly check" className="@container grid grid-cols-[minmax(0,1fr)] content-start gap-3">
      <h3 className="text-base font-semibold">
        Last weekly check
        {label && <span className="ml-2 text-sm font-normal text-muted-foreground">{label}</span>}
      </h3>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 rounded-xl border p-4 sm:p-5">
        {note.stages.length > 0 && (
          <dl className="grid grid-cols-2 gap-4 @2xl:grid-cols-4">
            {note.stages.map((s) => {
              const target = s.target == null ? null : Math.round(s.target);
              return (
                <div key={s.key} className="grid min-w-0 content-start gap-1">
                  <dt className="text-sm text-muted-foreground">{STAGE[s.key]}</dt>
                  <dd className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
                    <span className="text-lg font-semibold">{number.format(s.got)}</span>
                    {!!target && <span className="text-sm text-muted-foreground">of {number.format(target)}</span>}
                    {!!target && s.got < target && <Pill className="bg-amber-500/20 text-amber-900">Behind</Pill>}
                  </dd>
                </div>
              );
            })}
          </dl>
        )}
        {note.nextStep && (
          <p className="max-w-[75ch] text-sm leading-relaxed">
            <span className="font-medium">Suggested next step:</span> {named(note.nextStep)}
          </p>
        )}
        <details className="group">
          <Summary>Read the full note</Summary>
          <div className="mt-3 grid max-w-[75ch] gap-3 text-sm leading-relaxed">
            <p className="text-xs text-muted-foreground">Written {dateTime.format(new Date(note.at))}</p>
            {note.cause && <p>{named(note.cause)}</p>}
            {note.campaigns.map((c) => (
              <p key={c.campaign}>
                <span className="font-medium">{named(c.campaign)}:</span> {named(c.explanation)}{" "}
                <span className="text-muted-foreground">
                  Proposed: {c.change}
                  {c.why && ` (${c.why})`}
                  {c.needsPerson ? " · needs your approval" : c.change !== "keep" ? " · the manager does this itself" : ""}
                </span>
              </p>
            ))}
            {note.channels.length > 0 && (
              <ul className="grid gap-1.5">
                {note.channels.map((c) => (
                  <li key={c.channel}>
                    <span className="font-medium">{named(c.channel)}:</span>{" "}
                    {c.winner ? `keeping version ${c.winner}` : "still testing"}
                    {c.why && <span className="text-muted-foreground"> ({c.why})</span>}
                    {c.nextChange && <span className="text-muted-foreground">. Next: {c.nextChange}</span>}
                  </li>
                ))}
              </ul>
            )}
            {note.ladder.map((line, i) => (
              <p key={i} className="text-muted-foreground">{named(line)}</p>
            ))}
            {note.listClean.length > 0 && (
              <p className="text-muted-foreground">
                Left out of the list: {note.listClean.map((r) => `${number.format(r.count)} ${r.reason}`).join(", ")}.
              </p>
            )}
          </div>
        </details>
        {earlier.length > 0 && (
          <details className="group">
            <Summary>Earlier checks ({earlier.length})</Summary>
            <ul className="mt-3 grid max-w-[75ch] gap-3 text-sm leading-relaxed">
              {earlier.map((item, i) => (
                <li key={i}>
                  <span className="font-medium">{item.label ?? (item.week ? `Week ${item.week}` : "Week")}</span>
                  <span className="text-muted-foreground"> · {dateTime.format(new Date(item.at))}</span>
                  <p>{named(item.text)}</p>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}
