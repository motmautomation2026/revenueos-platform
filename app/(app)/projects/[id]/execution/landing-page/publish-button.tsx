"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Rocket, XCircle } from "lucide-react";
import { answered, MAYBE_STARTED } from "@/lib/answered";
import { publishLandingPage, pollLandingGeneration } from "./actions";

const buttonClass =
  "inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60";

/** Checks in a row (one every 4 seconds) without an answer before we stop showing progress. */
const MAX_MISSES = 15;

/** Publish a built (preview_ready) page live, then poll the deploy chain to completion. */
export function PublishButton({ projectId, generationId }: { projectId: string; generationId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [phase, setPhase] = useState<"idle" | "confirm" | "publishing" | "error">("idle");
  const [stage, setStage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const missesRef = useRef(0);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const poll = useCallback(async () => {
    const r = await answered(pollLandingGeneration({ projectId, generationId }));
    if (!r.ok || !r.status.found) {
      missesRef.current += 1;
      if (missesRef.current < MAX_MISSES) return;
      stopPolling();
      setPhase("error");
      setError("The progress could not be read for a minute. It may still be publishing: reload the page before you try again.");
      return;
    }
    missesRef.current = 0;
    setStage(r.status.stage);
    if (r.status.liveUrl || (r.status.stage === "live" && r.status.stageStatus === "done")) {
      stopPolling();
      router.refresh();
    } else if (r.status.stageStatus === "failed") {
      stopPolling();
      setPhase("error");
      setError(r.status.error || "The deploy failed.");
    }
  }, [projectId, generationId, router, stopPolling]);

  const publish = () => {
    setError(null);
    setPhase("publishing");
    startTransition(async () => {
      const r = await answered(publishLandingPage({ projectId, generationId }), MAYBE_STARTED);
      if (!r.ok) {
        setPhase("error");
        setError(r.error);
        return;
      }
      stopPolling();
      missesRef.current = 0;
      await poll();
      pollRef.current = setInterval(poll, 4000);
    });
  };

  if (phase === "publishing") {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
        Publishing{stage ? ` · ${stage.replace(/_/g, " ")}` : "…"}
      </span>
    );
  }

  if (phase === "confirm") {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">Publish this page live?</span>
        <button type="button" onClick={publish} disabled={pending} className={buttonClass}>
          {pending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Rocket className="size-3.5" aria-hidden />}
          Yes, publish
        </button>
        <button
          type="button"
          onClick={() => setPhase("idle")}
          disabled={pending}
          className="inline-flex items-center rounded-lg border px-3 py-1.5 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
        >
          Cancel
        </button>
      </span>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" onClick={() => { setError(null); setPhase("confirm"); }} className={buttonClass}>
        <Rocket className="size-3.5" aria-hidden />
        Publish
      </button>
      {phase === "error" && error && (
        <span className="inline-flex items-center gap-1 text-xs text-destructive">
          <XCircle className="size-3.5 shrink-0" aria-hidden /> {error}
        </span>
      )}
    </span>
  );
}
