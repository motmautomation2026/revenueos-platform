import Link from "next/link";
import { ArrowRight, ChevronRight, CornerDownRight, Hand, Info, TriangleAlert, type LucideIcon } from "lucide-react";
import { dateTime, number } from "@/components/brain/parts";
import { StateIcon } from "@/components/brain/work-state";
import type { Reply } from "@/lib/brain/replies";
import type { ChannelRow } from "@/lib/brain/overview";
import { shortIdea, type OpenQuestion, type ToolBatch, type ToolRow } from "@/lib/brain/tool-work";
import { cn } from "@/lib/utils";

// The shared layout of the Tools pages, always in this order: what needs you, this month's numbers, the work (a line
// per campaign and version, opened by a click), and the setup last. No hooks: everything renders on the server.

/** How many weekly batches stay open to read; older ones fold into "Earlier weeks". */
const RECENT = 2;

const chevron = "size-4 shrink-0 text-muted-foreground transition-transform";
const plainSummary =
  "cursor-pointer list-none outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset [&::-webkit-details-marker]:hidden";

/** A page without a month plan of its own: just its name and one line on what it is for. */
export function ToolHeader({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <header className="grid gap-1">
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      <p className="max-w-[70ch] text-sm text-muted-foreground">{children}</p>
    </header>
  );
}

/** Something to know or do, in a sentence or two, with at most one button. */
export function Notice({
  tone = "attention",
  title,
  children,
  action,
}: {
  tone?: "attention" | "problem";
  title: React.ReactNode;
  children?: React.ReactNode;
  action?: { href: string; label: string };
}) {
  const problem = tone === "problem";
  return (
    <div
      role={problem ? "alert" : undefined}
      className={cn("flex flex-wrap items-start gap-x-3 gap-y-3 rounded-xl p-4 text-sm", problem ? "bg-destructive/5" : "bg-amber-500/10")}
    >
      <TriangleAlert className={cn("mt-0.5 size-4 shrink-0", problem ? "text-destructive" : "text-amber-700")} aria-hidden />
      <div className="grid min-w-0 flex-1 basis-60 gap-0.5 leading-relaxed">
        <p className="font-semibold">{title}</p>
        {children && <div className="max-w-[75ch]">{children}</div>}
      </div>
      {action && (
        <Link
          href={action.href}
          className="inline-flex items-center gap-1 rounded-lg border bg-background px-3 py-1.5 font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {action.label} <ArrowRight className="size-4" aria-hidden />
        </Link>
      )}
    </div>
  );
}

/** The questions about this tool; they are answered in one place, on the Dashboard. */
export function NeedsAnswer({ questions, href }: { questions: OpenQuestion[]; href: string }) {
  if (!questions.length) return null;
  return (
    <section aria-label="Needs your answer" className="flex flex-wrap items-start gap-x-3 gap-y-3 rounded-xl border border-amber-500/50 bg-amber-500/10 p-4 text-sm">
      <Hand className="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden />
      <ul className="grid min-w-0 flex-1 basis-60 gap-2">
        {questions.map((q) => (
          <li key={q.id}>
            <p className="font-semibold">{q.title}</p>
            {q.place && <p className="text-muted-foreground">{q.place}</p>}
          </li>
        ))}
      </ul>
      <Link
        href={href}
        className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        Answer on the Dashboard <ArrowRight className="size-4" aria-hidden />
      </Link>
    </section>
  );
}

export type Figure = { label: string; value: number | string | null; note?: string; attention?: boolean };

/** A few numbers side by side in one frame. */
export function Figures({ title, figures, footer }: { title?: string; figures: Figure[]; footer?: React.ReactNode }) {
  return (
    <section aria-label={title ?? "Numbers"} className="@container grid grid-cols-[minmax(0,1fr)] gap-3">
      {title && <h3 className="text-base font-semibold">{title}</h3>}
      <div className="overflow-hidden rounded-xl border">
        <dl className={cn("grid grid-cols-2 gap-px bg-border", figures.length === 3 ? "@xl:grid-cols-3" : "@2xl:grid-cols-4")}>
          {figures.map((f, i) => (
            <div key={f.label} className={cn("min-w-0 bg-background p-4 @2xl:px-5", figures.length === 3 && i === 2 && "col-span-2 @xl:col-span-1")}>
              <dt className="text-sm text-muted-foreground">{f.label}</dt>
              <dd className="mt-1.5 grid gap-1.5">
                <span className="text-2xl leading-none font-semibold tracking-tight tabular-nums">
                  {f.value == null ? "—" : typeof f.value === "number" ? number.format(f.value) : f.value}
                </span>
                {f.note && <span className={cn("text-xs", f.attention ? "text-amber-800" : "text-muted-foreground")}>{f.note}</span>}
              </dd>
            </div>
          ))}
        </dl>
        {footer && <div className="border-t px-4 py-3 text-sm text-muted-foreground @2xl:px-5">{footer}</div>}
      </div>
    </section>
  );
}

const ANSWERED: Record<ChannelRow["key"], [string, string]> = {
  email: ["People emailed", "Delivered"],
  call: ["People called", "Answered"],
  whatsapp: ["People messaged", "Delivered"],
};

/** A channel's month, with the same numbers as its line on the Dashboard. */
export function ChannelFigures({ channel, row, footer }: { channel: ChannelRow["key"]; row: ChannelRow | null; footer?: React.ReactNode }) {
  const [reached, through] = ANSWERED[channel];
  const unread = row ? undefined : "Could not be read just now";
  return (
    <Figures
      title="This month"
      figures={[
        { label: reached, value: row?.people ?? null, note: unread ?? (row?.planned ? `of ${number.format(row.planned)} planned` : undefined) },
        { label: through, value: row?.through ?? null, note: row?.people ? `of ${number.format(row.people)}` : undefined },
        // Somebody who answers a call has replied: a number of its own would only confuse.
        ...(channel === "call" ? [] : [{ label: "Replied", value: row?.replied ?? null }]),
        { label: "Interested", value: row?.interested ?? null },
      ]}
      footer={footer}
    />
  );
}

/** The top of a channel page: what is happening on it now, in two or three plain sentences (tool-work channelStory). */
export function ChannelStory({ lines }: { lines: string[] }) {
  if (!lines.length) return null;
  return (
    <section aria-label="What is happening" className="rounded-xl border bg-muted/30 px-4 py-3 text-sm leading-relaxed @2xl:px-5">
      <p className="max-w-[80ch]">{lines.join(" ")}</p>
    </section>
  );
}

/** The frame around the setup rows at the bottom of a page. */
export function FoldList({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <h3 className="text-base font-semibold">{title}</h3>
      <div className="divide-y overflow-hidden rounded-xl border">{children}</div>
    </section>
  );
}

/** One row that opens in place: its name, and in a few words how it stands. */
export function Fold({
  icon: Icon,
  title,
  hint,
  open,
  children,
}: {
  icon?: LucideIcon;
  title: string;
  hint?: React.ReactNode;
  open?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details className="group/fold" open={open}>
      <summary className={cn(plainSummary, "flex items-center gap-3 px-4 py-3 text-sm hover:bg-muted/50")}>
        {Icon && <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{title}</span>
          {hint && <span className="min-w-0 break-words text-muted-foreground">{hint}</span>}
        </span>
        <ChevronRight className={cn(chevron, "group-open/fold:rotate-90")} aria-hidden />
      </summary>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 border-t p-4">{children}</div>
    </details>
  );
}

/** A small "show more" inside a campaign; the page's own sections use Fold. */
export function More({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className="group/more text-sm">
      <summary className={cn(plainSummary, "flex w-fit items-center gap-1 rounded-md font-medium text-primary hover:underline")}>
        <ChevronRight className="size-4 transition-transform group-open/more:rotate-90" aria-hidden />
        {title}
      </summary>
      <div className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-4">{children}</div>
    </details>
  );
}

/**
 * The work of one tool: per weekly batch, each campaign with its message versions. A row opens when there is something
 * to see (`body`); a row that has not started is only a line.
 */
export function ToolWork<T>({
  title,
  batches,
  everything,
  empty,
  flag,
  body,
}: {
  title: string;
  batches: ToolBatch<T>[];
  /** What a row is called when it is not one of two versions, e.g. "All emails". */
  everything: string;
  empty: string;
  /** A few words on the closed row when its numbers alone would mislead, e.g. "none connected". */
  flag?: (row: ToolRow<T>) => string | null;
  body: (row: ToolRow<T>) => React.ReactNode;
}) {
  const recent = batches.slice(0, RECENT);
  const earlier = batches.slice(RECENT);
  const only = batches.length === 1 && batches[0].campaigns.length === 1 && batches[0].campaigns[0].rows.length === 1;
  // The message ideas are said once: on the newest batch that is shown open (a batch that sent nothing is folded).
  const ideasAt = recent.findIndex((b) => !sentNothing(b));
  const show = (list: ToolBatch<T>[], newest = false) =>
    list.map((b, i) => <Batch key={b.key} batch={b} everything={everything} flag={flag} body={body} open={only} ideas={newest && i === ideasAt} />);
  return (
    <section aria-label={title} className="@container grid grid-cols-[minmax(0,1fr)] gap-4">
      <h3 className="flex items-center gap-1.5 text-base font-semibold">
        {title}
        {batches.some((b) => b.campaigns.some((c) => c.rows.some((r) => r.card.version))) && (
          <span title={VERSIONS} aria-label={VERSIONS} className="inline-flex cursor-help">
            <Info className="size-4 text-muted-foreground" aria-hidden />
          </span>
        )}
      </h3>
      {!batches.length && <p className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">{empty}</p>}
      {show(recent, true)}
      {earlier.length > 0 && <More title={`Earlier weeks (${earlier.length})`}>{show(earlier)}</More>}
    </section>
  );
}

/** Every row of the batch closed without sending anything. */
function sentNothing<T>(batch: ToolBatch<T>): boolean {
  const rows = batch.campaigns.flatMap((c) => c.rows);
  return rows.length > 0 && rows.every((r) => r.state === "empty");
}

type BatchProps<T> = {
  batch: ToolBatch<T>;
  everything: string;
  flag?: (row: ToolRow<T>) => string | null;
  body: (row: ToolRow<T>) => React.ReactNode;
  open: boolean;
  /** Say once, on the newest batch, what each version's message is about. */
  ideas: boolean;
};

function Batch<T>(props: BatchProps<T>) {
  const { batch } = props;
  const heading = batch.label && (
    <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm">
      <span className="font-medium">{batch.label}</span>
      {batch.summary && <span className="text-muted-foreground tabular-nums">{batch.summary}</span>}
    </span>
  );
  // A batch that sent nothing at all is one line: its rows only repeat the same reason, so they stay folded.
  if (heading && sentNothing(batch)) {
    return (
      <details className="group/batch rounded-xl border">
        <summary className={cn(plainSummary, "flex items-center gap-3 px-4 py-3 hover:bg-muted/50")}>
          <StateIcon state="empty" />
          <span className="min-w-0 flex-1">{heading}</span>
          <ChevronRight className={cn(chevron, "group-open/batch:rotate-90")} aria-hidden />
        </summary>
        <div className="border-t">
          <BatchRows {...props} ideas={false} />
        </div>
      </details>
    );
  }
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      {heading && <h4>{heading}</h4>}
      <div className="overflow-hidden rounded-xl border">
        <BatchRows {...props} />
      </div>
    </div>
  );
}

function BatchRows<T>({ batch, everything, flag, body, open, ideas }: BatchProps<T>) {
  return (
    <div className="divide-y">
      {batch.campaigns.map((campaign) => {
        const versions = ideas ? campaign.rows.filter((r) => r.idea && r.card.version) : [];
        return (
          <div key={campaign.key}>
            {campaign.name && (
              <h5 className="grid gap-0.5 bg-muted/50 px-4 py-2 text-sm">
                <span className="font-medium">{campaign.name}</span>
                {versions.length > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {versions.map((r) => `${r.card.version}: ${shortIdea(r.idea!)}`).join("   ·   ")}
                  </span>
                )}
              </h5>
            )}
            <div className="divide-y border-t first:border-t-0">
              {campaign.rows.map((row) => (
                <Row key={row.card.rowId} row={row} everything={everything} flag={flag?.(row)} open={open}>
                  {body(row)}
                </Row>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const VERSIONS =
  "Every week is a new batch. Each campaign is one industry and region. Versions A and B are two different messages, each sent to half of the same people, to see which works better.";

/** The two searches of a campaign are rows of their own; every other tool names its rows itself. */
const ROW_NAME: Record<string, string> = { companies: "Companies", people: "People" };

function Row<T>({
  row,
  everything,
  flag,
  open,
  children,
}: {
  row: ToolRow<T>;
  everything: string;
  flag?: string | null;
  open: boolean;
  children: React.ReactNode;
}) {
  const line = (
    <>
      {row.card.retry ? (
        // A call-again belongs to the version above it: an arrow from it, never a row that looks like a third version.
        <span className="flex w-24 shrink-0 items-center gap-1.5 font-medium">
          <CornerDownRight className="size-4 text-muted-foreground" aria-hidden />
          Call again
        </span>
      ) : (
        <span className="w-24 shrink-0 font-medium" title={row.idea ?? undefined}>
          {row.card.version ? `Version ${row.card.version}` : (ROW_NAME[row.card.step ?? ""] ?? everything)}
        </span>
      )}
      <span className="flex min-w-36 items-center gap-1.5">
        <StateIcon state={row.state} />
        {row.label}
      </span>
      <span className="min-w-0 text-muted-foreground tabular-nums">{row.line}</span>
      {flag && <span className="font-medium text-amber-800">{flag}</span>}
      {row.retry && <span className="basis-full text-xs text-muted-foreground">{row.retry}</span>}
      {row.next && <span className="basis-full text-xs text-muted-foreground">{row.next}</span>}
    </>
  );
  const layout = "flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1";
  const tone = cn(row.state === "person" && "bg-amber-500/10", row.card.retry && "bg-muted/30 pl-8");
  if (!children) {
    return (
      <div className={cn("flex px-4 py-3 text-sm", tone)}>
        <div className={layout}>{line}</div>
      </div>
    );
  }
  return (
    <details className="group/row" open={open}>
      <summary className={cn(plainSummary, "flex items-center gap-3 px-4 py-3 text-sm hover:bg-muted/50", tone)}>
        <span className={layout}>{line}</span>
        <ChevronRight className={cn(chevron, "group-open/row:rotate-90")} aria-hidden />
      </summary>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 border-t bg-muted/15 p-4 text-sm @2xl:px-5">{children}</div>
    </details>
  );
}

/** Labelled values in a wrapping line, for the details of one campaign. Empty values are left out. */
export function Facts({ facts }: { facts: { label: string; value: React.ReactNode; note?: string; attention?: boolean }[] }) {
  const shown = facts.filter((f) => f.value != null && f.value !== "");
  if (!shown.length) return null;
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 @2xl:grid-cols-4">
      {shown.map((f) => (
        <div key={f.label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{f.label}</dt>
          <dd className={cn("font-semibold break-words tabular-nums", f.attention && "text-amber-800")}>{f.value}</dd>
          {f.note && <dd className="text-xs text-muted-foreground">{f.note}</dd>}
        </div>
      ))}
    </dl>
  );
}

/** How many answers show before "N older"; the rest fold away. */
const FIRST_REPLIES = 6;

/**
 * What people answered on one channel (lib/brain/replies.ts), newest first: who, what they said, when, and where it
 * came from. `replies` null = could not be read (said so, never "nobody replied").
 */
export function PeopleReplied({
  title,
  replies,
  empty,
  noText,
}: {
  title: string;
  replies: Reply[] | null;
  /** Said when nobody has answered yet. */
  empty: string;
  /** Said in place of a text that never arrived. */
  noText: string;
}) {
  const list = (rows: Reply[]) => (
    <ul className="divide-y overflow-hidden rounded-xl border">
      {rows.map((r) => (
        <li key={r.key} className="grid gap-1.5 px-4 py-3 text-sm @2xl:px-5">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="font-medium">{r.who}</span>
            {r.about && <span className="text-muted-foreground">{r.about}</span>}
            <span
              className={cn(
                "rounded-full px-2 py-0.5 text-xs font-medium",
                r.interested ? "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300" : "bg-muted text-muted-foreground"
              )}
            >
              {r.label}
            </span>
            {r.at && <span className="ml-auto text-xs text-muted-foreground">{dateTime.format(new Date(r.at))}</span>}
          </div>
          {r.text ? (
            <blockquote className="max-w-[75ch] border-l-2 pl-3 leading-relaxed break-words whitespace-pre-wrap">{r.text}</blockquote>
          ) : (
            <p className="text-muted-foreground">{noText}</p>
          )}
          {r.where && <p className="text-xs text-muted-foreground">{r.where}</p>}
        </li>
      ))}
    </ul>
  );
  return (
    <section aria-label={title} className="@container grid grid-cols-[minmax(0,1fr)] gap-3">
      <h3 className="text-base font-semibold">
        {title}
        {replies && replies.length > 0 && <span className="ml-2 font-normal text-muted-foreground">{number.format(replies.length)}</span>}
      </h3>
      {replies == null ? (
        <p className="text-sm text-muted-foreground">Could not be read just now. Reload the page in a few minutes.</p>
      ) : !replies.length ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <>
          {list(replies.slice(0, FIRST_REPLIES))}
          {replies.length > FIRST_REPLIES && (
            <More title={`${number.format(replies.length - FIRST_REPLIES)} older`}>{list(replies.slice(FIRST_REPLIES))}</More>
          )}
        </>
      )}
    </section>
  );
}
