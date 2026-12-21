import { Check, TriangleAlert } from "lucide-react";
import { Pill, number } from "@/components/brain/parts";
import type { MonthStep } from "@/lib/brain/overview";

/**
 * The month on one card: the goal and how close it is, then how far people got, left to right (companies found ->
 * people found -> contacted -> replied). `children` is the footer (the owner's typed sign-ups).
 */
export function MonthOverview({
  target,
  unit,
  ownProduct,
  interested,
  expected,
  expectedBy,
  onTrack,
  steps,
  children,
}: {
  target: number | null;
  /** What the goal counts, e.g. "sign-ups". */
  unit: string;
  ownProduct: boolean;
  /** Interested people this month; null when the results could not be read. */
  interested: number | null;
  expected: number | null;
  /** The day of the check that expectation comes from, "21 Dec". */
  expectedBy: string | null;
  onTrack: boolean | null;
  steps: MonthStep[];
  children?: React.ReactNode;
}) {
  const reached = target != null && interested != null && interested >= target;
  const percent = target && interested != null ? Math.min(100, (interested / target) * 100) : 0;
  const mark = target && expected != null && !reached ? Math.min(100, (expected / target) * 100) : null;

  return (
    <div className="@container overflow-hidden rounded-xl border">
      <div className="grid items-center gap-x-10 gap-y-4 p-5 @2xl:grid-cols-[auto_minmax(0,1fr)] @2xl:px-6">
        <div>
          <p className="text-sm text-muted-foreground">Interested people</p>
          <p className="mt-1.5 flex items-baseline gap-2">
            <span className="text-5xl leading-none font-semibold tracking-tight tabular-nums">
              {interested == null ? "—" : number.format(interested)}
            </span>
            {target != null && <span className="text-lg text-muted-foreground tabular-nums">of {number.format(target)}</span>}
          </p>
        </div>

        <div className="grid min-w-0 gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm">
              {target == null ? (
                "No goal has been set for this month."
              ) : (
                <>
                  <span className="font-medium">
                    Goal this month: {number.format(target)} {unit}.
                  </span>{" "}
                  {ownProduct && <span className="text-muted-foreground">Every interested person counts towards it.</span>}
                </>
              )}
            </p>
            {reached ? (
              <Pill className="bg-emerald-500/15 text-emerald-800">
                <Check className="size-3.5" aria-hidden /> Goal reached
              </Pill>
            ) : onTrack == null ? null : onTrack ? (
              <Pill className="bg-emerald-500/15 text-emerald-800">
                <Check className="size-3.5" aria-hidden /> On track
              </Pill>
            ) : (
              <Pill className="bg-amber-500/20 text-amber-900">
                <TriangleAlert className="size-3.5" aria-hidden /> Behind
              </Pill>
            )}
          </div>

          {target != null && (
            <>
              <div className="relative h-3 rounded-full bg-muted" aria-hidden>
                <div
                  className={`h-full rounded-full ${reached ? "bg-emerald-600" : "bg-primary"}`}
                  style={{ width: `${percent}%` }}
                />
                {mark != null && (
                  <span className="absolute -top-1 h-5 w-0.5 -translate-x-1/2 rounded-full bg-foreground" style={{ left: `${mark}%` }} />
                )}
              </div>
              {mark != null && (
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="h-3 w-0.5 rounded-full bg-foreground" aria-hidden />
                  About {number.format(Math.max(1, Math.round(expected!)))} expected{expectedBy ? ` by ${expectedBy}` : " by now"}
                </p>
              )}
            </>
          )}
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-px border-t bg-border @2xl:grid-cols-4">
        {steps.map((step) => (
          <div key={step.key} className="grid min-w-0 content-start gap-1.5 bg-background p-4 @2xl:px-6">
            <dt className="text-sm text-muted-foreground">{step.label}</dt>
            <dd className="grid gap-2">
              <span className="text-2xl leading-none font-semibold tracking-tight tabular-nums">
                {step.value == null ? "—" : number.format(step.value)}
              </span>
              {step.percent != null && (
                <span className="block h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
                  <span
                    className="block h-full rounded-full bg-primary"
                    style={{ width: `${step.value ? Math.max(step.percent, 2) : 0}%` }}
                  />
                </span>
              )}
              {step.note && <span className="text-xs text-muted-foreground tabular-nums">{step.note}</span>}
            </dd>
          </div>
        ))}
      </dl>

      {children && <div className="border-t px-5 py-3 @2xl:px-6">{children}</div>}
    </div>
  );
}
