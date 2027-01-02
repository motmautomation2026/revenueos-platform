"use client";

import { useState, useTransition } from "react";
import { Eye, Loader2, XCircle } from "lucide-react";
import { answered } from "@/lib/answered";
import { previewLandingPage } from "./actions";

/**
 * Open a short-lived preview of a built page (served off the tool's disk, before publish).
 * The tab is opened synchronously on click so the browser's popup blocker lets it through;
 * its location is then set once the token URL comes back.
 */
export function PreviewButton({ projectId, targetProjectId }: { projectId: string; targetProjectId: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const open = () => {
    setError(null);
    const tab = window.open("about:blank", "_blank");
    startTransition(async () => {
      const r = await answered(previewLandingPage({ projectId, targetProjectId }));
      if (!r.ok) {
        tab?.close();
        setError(r.error);
        return;
      }
      if (!r.available) {
        tab?.close();
        setError("The built page isn't on the tool server yet — rebuild or wait for the build to finish.");
        return;
      }
      if (tab) tab.location.href = r.url;
      else window.open(r.url, "_blank", "noopener");
    });
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={open}
        disabled={pending}
        className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
      >
        {pending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
        Preview
      </button>
      {error && (
        <span className="inline-flex items-center gap-1 text-xs text-destructive">
          <XCircle className="size-3.5 shrink-0" aria-hidden /> {error}
        </span>
      )}
    </span>
  );
}
