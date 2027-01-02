"use client";

import { useCallback, useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Pause, Play } from "lucide-react";
import { cn } from "@/lib/utils";

const REFRESH_MS = 15_000;
const clock = new Intl.DateTimeFormat("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

// Pausing holds for the whole browser tab: every page with live updates, until it is resumed. It used to be kept in
// the switch itself, so opening Credentials or the Projects page and coming back silently switched it on again.
const KEY = "revenueos-live-paused";
const EVENT = "revenueos-live-paused";
const readPaused = () => {
  try {
    return sessionStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
};
const subscribe = (onChange: () => void) => {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
};
const setPaused = (paused: boolean) => {
  try {
    if (paused) sessionStorage.setItem(KEY, "1");
    else sessionStorage.removeItem(KEY);
  } catch {
    // Storage blocked: the switch still works on this page.
  }
  window.dispatchEvent(new Event(EVENT));
};

/**
 * Keeps a page current: while the page is visible and not paused it re-reads the Brain's data every few seconds
 * (every 15 on the Execution pages; the Projects overview asks for less), so progress appears without reloading.
 * One refresh at a time: a slow page is never asked again before the last answer arrived (they used to pile up, and a
 * refresh asked before "Pause" still changed the page after it). "Updated" is the time of the data on screen.
 */
export function LiveIndicator({ intervalMs = REFRESH_MS }: { intervalMs?: number }) {
  const router = useRouter();
  const paused = useSyncExternalStore(subscribe, readPaused, () => false);
  const [pending, startTransition] = useTransition();
  const [askedAt, setAskedAt] = useState<Date | null>(null);
  const [loadedAt] = useState(() => new Date());

  const refresh = useCallback(() => {
    if (document.visibilityState !== "visible") return;
    setAskedAt(new Date());
    startTransition(() => router.refresh());
  }, [router]);

  useEffect(() => {
    if (paused || pending) return;
    // The next refresh is counted from when the last one finished, so a slow page is never asked twice at once.
    const timer = setTimeout(refresh, intervalMs);
    const onVisible = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [paused, pending, refresh, intervalMs]);

  const resume = () => {
    setPaused(false);
    refresh();
  };
  const shownAt = askedAt ?? loadedAt;

  return (
    <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground print:hidden">
      <span
        aria-hidden
        className={cn(
          "size-2 rounded-full",
          paused ? "bg-muted-foreground/40" : pending ? "animate-pulse bg-amber-500" : "animate-pulse bg-emerald-600"
        )}
      />
      <span aria-live="polite">
        {pending ? "Updating…" : paused ? "Paused" : "Live"}
        {!pending && <> · updated {clock.format(shownAt)}</>}
      </span>
      <button
        type="button"
        onClick={paused ? resume : () => setPaused(true)}
        aria-pressed={paused}
        aria-label={paused ? "Resume live updates" : "Pause live updates"}
        title={paused ? "Resume live updates" : "Pause live updates: the page stays as it is until you resume"}
        className="flex size-7 items-center justify-center rounded-md outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {paused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
      </button>
    </div>
  );
}
