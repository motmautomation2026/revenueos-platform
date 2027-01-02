"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

type EnsureResult = { ok: true; message: string } | { ok: false; error: string };

/**
 * Presentational account card for a tool that provisions from the project's own email + password
 * (Landing Page, pSEO). Says whether it is ready, with a "Create account"
 * action, and a link to the full builder on the Execution tab. The `run` closure is supplied by a thin
 * client wrapper that imports the right server action (closures can't cross the server→client boundary).
 */
export function ToolAccountCard({
  linked,
  accountEmail,
  login,
  builderHref,
  builderLabel,
  run,
}: {
  linked: boolean;
  accountEmail: string | null;
  login: string | null;
  /** Left out when there is no page to go to from here. */
  builderHref?: string;
  builderLabel?: string;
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
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3 text-sm">
      <p className="break-words">
        {linked
          ? `The account is ready${accountEmail || login ? ` (${accountEmail || login})` : ""}. Nothing to do here.`
          : login
            ? `No account yet. Press Create account: it is made with ${login} and this project's password.`
            : "Add the customer's email on the project's Edit page first: it is the login."}
      </p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {!linked && (
          <Button disabled={busy || !login} onClick={() => void go()}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            Create account
          </Button>
        )}
        {builderHref && (
          <Link href={builderHref} className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline">
            {builderLabel} <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        )}
      </div>
    </div>
  );
}
