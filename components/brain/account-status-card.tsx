"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { AccountStatus, AccountStatusValue } from "@/lib/brain/account-status";
import { refreshToolAccountStatus } from "@/app/(app)/projects/[id]/execution/actions";
import { cn } from "@/lib/utils";

const WORDS: Record<AccountStatusValue, string> = {
  created: "Created",
  reused: "Uses an account that already existed",
  error: "Could not be set up",
  unknown: "",
};

/** When the tool makes it, while there is nothing to report yet. */
const MADE_WHEN = {
  email: "No campaign has used it yet",
  calls: "Made with the first test call or campaign",
};

const dateTime = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

/** Whether this customer's account in one tool was created, reused or failed. A line, for inside a row that opens. */
export function AccountStatusCard({ projectId, status, only }: { projectId: string; status: AccountStatus; only: "email" | "calls" }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const account = status[only];

  const recheck = async () => {
    setBusy(true);
    try {
      const result = await refreshToolAccountStatus({ projectId });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success("Account status updated.");
      router.refresh();
    } catch {
      toast.error("Could not refresh the status. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-start justify-between gap-3 text-sm">
      <div className="min-w-0">
        <p className="font-medium">Account in the {only === "email" ? "email" : "calling"} tool</p>
        <p className={cn("break-words", account.status === "error" ? "text-destructive" : "text-muted-foreground")}>
          {[WORDS[account.status] || MADE_WHEN[only], account.account].filter(Boolean).join(": ")}
        </p>
        {account.status === "error" && account.detail && <p className="break-words text-muted-foreground">{account.detail}</p>}
        {account.checkedAt && (
          <p className="text-xs text-muted-foreground">Checked {dateTime.format(new Date(account.checkedAt))}</p>
        )}
      </div>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void recheck()}>
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
        Check again
      </Button>
    </div>
  );
}
