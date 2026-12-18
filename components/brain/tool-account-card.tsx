"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, CheckCircle2, Loader2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type EnsureResult = { ok: true; message: string } | { ok: false; error: string };

/**
 * Presentational account card for a tool that provisions from the project's own email + password
 * (Landing Page, pSEO). Shows the login + reference, the linked state, a "Create / connect account"
 * action, and a link to the full builder on the Execution tab. The `run` closure is supplied by a thin
 * client wrapper that imports the right server action (closures can't cross the server→client boundary).
 */
export function ToolAccountCard({
  linked,
  accountEmail,
  login,
  clientReference,
  builderHref,
  builderLabel,
  run,
}: {
  linked: boolean;
  accountEmail: string | null;
  login: string | null;
  clientReference: string | null;
  builderHref: string;
  builderLabel: string;
  run: () => Promise<EnsureResult>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const go = async () => {
    setBusy(true);
    try {
      const result = await run();
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(result.message);
      router.refresh();
    } catch {
      toast.error("That could not be done. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-4 rounded-xl border p-4">
      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">Account login</dt>
        <dd className="font-medium break-all">{login || "— (add the customer's email on the Edit page)"}</dd>
        <dt className="text-muted-foreground">Reference</dt>
        <dd className="font-medium break-all">{clientReference || "—"}</dd>
      </dl>

      <p
        className={cn(
          "flex items-start gap-2 text-sm",
          linked ? "text-emerald-800 dark:text-emerald-400" : "text-amber-900 dark:text-amber-300"
        )}
      >
        {linked ? (
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
        ) : (
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        )}
        <span>
          {linked
            ? `Account connected${accountEmail ? ` (${accountEmail})` : ""}.`
            : "No account yet. Create it from this project's email + password."}
        </span>
      </p>

      <div className="flex flex-wrap items-center gap-2">
        {!linked && (
          <Button disabled={busy} onClick={() => void go()}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            Create / connect account
          </Button>
        )}
        <Link
          href={builderHref}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
        >
          {builderLabel} <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      </div>
    </div>
  );
}
