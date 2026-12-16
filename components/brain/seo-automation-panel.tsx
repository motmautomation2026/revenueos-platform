"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { ArrowRight, CheckCircle2, Loader2, Rocket, Sparkles, TriangleAlert } from "lucide-react";
import {
  approveSeoAutomation,
  enableSeoAutomation,
  retrySeoAutomationAction,
  tickSeoAutomation,
} from "@/app/(app)/projects/[id]/execution/seo-automation-actions";
import type { SeoAutomationView } from "@/lib/brain/seo-automation-store";

// Owner-only panel on the Execution page: one-approval auto build+publish of the landing page + SEO pages.
// The server holds the real state; this drives it forward by polling tickSeoAutomation while a step is in
// flight (the platform has no scheduler), stopping at the single approval gate and on errors. Nothing
// public is published before the owner clicks "Approve & publish".

const POLL_MS = 4000;

// Phases where there is nothing to poll: the owner must act, or we're finished / off.
const STOPPED = new Set(["off", "done", "awaiting_approval", "error"]);

export function SeoAutomationPanel({ projectId, initial }: { projectId: string; initial: SeoAutomationView }) {
  const [view, setView] = useState<SeoAutomationView>(initial);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const busyRef = useRef(false);

  const { state, decision } = view;
  const phase = decision.phase;
  const active = state.enabled && !state.error && !STOPPED.has(phase);

  // One in-flight call at a time; apply the result (or an action-level error) to the panel.
  const run = useCallback(
    async (call: Promise<{ ok: true; view: SeoAutomationView } | { ok: false; error: string }>) => {
      if (busyRef.current) return;
      busyRef.current = true;
      try {
        const res = await call;
        if (res.ok) {
          setActionError(null);
          setView(res.view);
        } else {
          setActionError(res.error);
        }
      } finally {
        busyRef.current = false;
      }
    },
    []
  );

  // Advance / poll while a step is in flight. Fires once immediately, then on an interval.
  useEffect(() => {
    if (!active) return;
    let stop = false;
    const tick = () => {
      if (stop || busyRef.current) return;
      void run(tickSeoAutomation({ projectId }));
    };
    tick();
    const id = setInterval(tick, POLL_MS);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [active, projectId, run, phase]);

  const enable = (enabled: boolean) => startTransition(() => void run(enableSeoAutomation({ projectId, enabled })));
  const approve = () => startTransition(() => void run(approveSeoAutomation({ projectId })));
  const retry = () => startTransition(() => void run(retrySeoAutomationAction({ projectId })));

  const working = active || pending;

  return (
    <section aria-label="Auto-build and publish" className="grid gap-3 rounded-xl border border-dashed p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Sparkles className="size-4" aria-hidden />
        </span>
        <h3 className="text-sm font-semibold">Auto-build &amp; publish</h3>
        {state.enabled && (
          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
            On
          </span>
        )}
      </div>

      {!state.enabled ? (
        <>
          <p className="text-sm text-muted-foreground">
            Let the platform build your landing page and plan your SEO pages automatically. It pauses once for
            your approval, then publishes everything live.
          </p>
          <div>
            <button
              type="button"
              onClick={() => enable(true)}
              disabled={pending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
            >
              {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Rocket className="size-4" aria-hidden />}
              Turn on auto-build
            </button>
          </div>
        </>
      ) : (
        <>
          {/* Progress / status line */}
          {phase !== "error" && phase !== "awaiting_approval" && phase !== "done" && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              {working && <Loader2 className="size-4 shrink-0 animate-spin text-primary" aria-hidden />}
              {view.label}
            </p>
          )}

          {/* The single approval gate */}
          {phase === "awaiting_approval" && (
            <div className="grid gap-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
              <p className="text-sm font-medium">Ready to publish — your approval is needed.</p>
              <p className="text-sm text-muted-foreground">
                Review your landing page, then publish. This puts the landing page live (if it isn&apos;t
                already) and publishes your SEO pages onto it. Nothing goes public until you approve.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={view.hrefs.landing}
                  className="inline-flex items-center gap-1.5 rounded-lg border bg-background px-3 py-1.5 text-sm font-medium hover:bg-muted"
                >
                  Review the page
                  <ArrowRight className="size-3.5" aria-hidden />
                </a>
                <button
                  type="button"
                  onClick={approve}
                  disabled={pending}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
                >
                  {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Rocket className="size-4" aria-hidden />}
                  Approve &amp; publish
                </button>
              </div>
            </div>
          )}

          {/* Done */}
          {phase === "done" && (
            <p className="flex items-center gap-2 text-sm font-medium text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="size-4 shrink-0" aria-hidden />
              {view.label}
            </p>
          )}

          {/* Error */}
          {(phase === "error" || state.error) && (
            <div className="grid gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
              <p className="flex items-start gap-1.5 text-sm text-destructive">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                {state.error ?? "Something went wrong."}
              </p>
              <div>
                <button
                  type="button"
                  onClick={retry}
                  disabled={pending}
                  className="inline-flex items-center gap-1.5 rounded-lg border bg-background px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-60"
                >
                  {pending && <Loader2 className="size-4 animate-spin" aria-hidden />}
                  Try again
                </button>
              </div>
            </div>
          )}

          {actionError && <p className="text-sm text-destructive">{actionError}</p>}

          <div>
            <button
              type="button"
              onClick={() => enable(false)}
              disabled={pending}
              className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground disabled:opacity-60"
            >
              Turn off auto-build
            </button>
          </div>
        </>
      )}
    </section>
  );
}
