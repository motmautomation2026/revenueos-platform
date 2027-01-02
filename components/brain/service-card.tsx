"use client";

import { useState } from "react";
import { ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleHelp, type LucideIcon } from "lucide-react";
import { READINESS_LABEL, type ChannelReadiness, type Readiness } from "@/lib/brain/credentials-view";
import { cn } from "@/lib/utils";

// The Credentials page's rows: one line per channel or setting with how it stands, opened in place. What is inside
// has no frame of its own.

const STATE: Record<Readiness, { icon: LucideIcon; tone: string }> = {
  ready: { icon: CircleCheck, tone: "text-emerald-700" },
  setup: { icon: CircleDashed, tone: "text-amber-800" },
  problem: { icon: CircleAlert, tone: "text-destructive" },
  unknown: { icon: CircleHelp, tone: "text-muted-foreground" },
};

export function ServiceRow({
  icon,
  name,
  status,
  line,
  account,
  startOpen = false,
  children,
}: {
  /** An element, not a component: a component cannot be passed from the server page. */
  icon: React.ReactNode;
  name: string;
  status?: ChannelReadiness;
  /** For a setting, which has no status: its present value. */
  line?: string;
  /** The tool account behind the channel; left out when it could not be read. */
  account?: { made: boolean; text: string; action?: React.ReactNode };
  startOpen?: boolean;
  children: React.ReactNode;
}) {
  // Only what it was at the start: connecting something must not close the row the person is working in.
  const [open] = useState(startOpen);
  const state = status && STATE[status.state];
  return (
    <details className="group/service" open={open}>
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3.5 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-5 [&::-webkit-details-marker]:hidden">
        <span className="shrink-0 text-muted-foreground [&_svg]:size-5" aria-hidden>
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{name}</span>
          <span className="block text-sm break-words text-muted-foreground">{status?.line ?? line}</span>
          {account && (
            <span className={cn("mt-0.5 flex flex-wrap items-center gap-x-1.5 text-sm", account.made ? "text-emerald-700" : "text-muted-foreground")}>
              {account.made ? <CircleCheck className="size-4 shrink-0" aria-hidden /> : <CircleDashed className="size-4 shrink-0" aria-hidden />}
              {account.text}
              {account.action && (
                <>
                  <span className="text-muted-foreground" aria-hidden>
                    ·
                  </span>
                  {account.action}
                </>
              )}
            </span>
          )}
        </span>
        {state && status && (
          <span className={cn("flex shrink-0 items-center gap-1.5 text-sm font-medium", state.tone)}>
            <state.icon className="size-4" aria-hidden />
            {READINESS_LABEL[status.state]}
          </span>
        )}
        <ChevronRight
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open/service:rotate-90 motion-reduce:transition-none"
          aria-hidden
        />
      </summary>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 border-t bg-muted/15 px-4 py-5 sm:px-5">{children}</div>
    </details>
  );
}
