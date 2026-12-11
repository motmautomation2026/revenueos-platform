"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Rocket, Sparkles, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { planSeoPages, publishSeoEntry } from "./actions";

const primaryButton =
  "inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60";
const smallButton =
  "inline-flex items-center gap-1.5 rounded-lg border bg-background px-2.5 py-1 text-xs font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60";

/** Generate a new batch of SEO-page entries for one site. */
export function PlanButton({ projectId, landingProjectId }: { projectId: string; landingProjectId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const plan = () => {
    setError(null);
    start(async () => {
      const r = await planSeoPages({ projectId, landingProjectId });
      if (!r.ok) setError(r.error);
      else router.refresh();
    });
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" onClick={plan} disabled={pending} className={primaryButton}>
        {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
        {pending ? "Planning…" : "Plan SEO pages"}
      </button>
      {error && (
        <span className="inline-flex items-center gap-1 text-xs text-destructive">
          <XCircle className="size-3.5 shrink-0" aria-hidden /> {error}
        </span>
      )}
    </span>
  );
}

/** Generate + publish one planned entry live. Long-running — shows progress, then refreshes. */
export function PublishEntryButton({
  projectId,
  landingProjectId,
  entryId,
}: {
  projectId: string;
  landingProjectId: string;
  entryId: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const publish = () => {
    setError(null);
    start(async () => {
      const r = await publishSeoEntry({ projectId, landingProjectId, entryId });
      if (!r.ok) setError(r.error);
      else router.refresh();
    });
  };

  if (pending) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" aria-hidden /> Publishing…
      </span>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" onClick={publish} className={cn(smallButton)}>
        <Rocket className="size-3" aria-hidden /> Publish
      </button>
      {error && (
        <span className="inline-flex items-center gap-1 text-xs text-destructive">
          <XCircle className="size-3.5 shrink-0" aria-hidden /> {error}
        </span>
      )}
    </span>
  );
}
