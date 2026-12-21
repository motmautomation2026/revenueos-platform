"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CircleX, Coins, Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { PaidStep } from "@/lib/brain/paid-steps";
import { startPaidStep } from "@/app/(app)/projects/[id]/execution/actions";

/**
 * The Brain stopped before a task that buys data. It never starts one on its own: a person
 * does, here.
 */
export function PaidStepCard({
  projectId,
  step,
  task,
}: {
  projectId: string;
  step: PaidStep;
  /** What the task is, from the month plan; `title` and `place` say it in plain words. */
  task: { agent: string; what: string; target: string; title?: string; place?: string } | null;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const start = async () => {
    setConfirming(false);
    setBusy(true);
    try {
      const result = await startPaidStep({ projectId, stepId: step.id });
      if (result.ok) toast.success(result.message);
      else toast.error(result.error);
      router.refresh();
    } catch {
      toast.error("That could not be sent. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const title = task?.title || task?.what || step.taskId;

  if (step.status === "approved" || step.status === "running") {
    return (
      <section aria-label="Data being bought" className="flex flex-wrap items-center gap-4 rounded-xl border p-5">
        <Loader2 className="size-5 shrink-0 animate-spin text-primary" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {title}: {step.status === "running" ? "in progress" : "starting"}
          </p>
          <p className="text-sm text-muted-foreground">
            {step.approvedBy ? `Started by ${step.approvedBy}. ` : ""}Finding and checking data takes several minutes;
            results appear under Data research.
          </p>
        </div>
      </section>
    );
  }

  const failed = step.status === "failed";
  return (
    <section aria-label="A step that buys data">
      <div className="flex flex-wrap items-start gap-3 px-4 py-4 sm:px-5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-800">
          {failed ? <CircleX className="size-4" aria-hidden /> : <Coins className="size-4" aria-hidden />}
        </span>
        <div className="grid min-w-0 flex-1 basis-64 gap-1 text-sm">
          <p className="text-base leading-snug font-semibold">{title}: this step costs credits</p>
          {task?.place && <p className="text-muted-foreground">{task.place}</p>}
          {task?.target && <p>Target: {task.target}</p>}
          {failed ? (
            <p className="leading-relaxed break-words text-destructive">
              The last try stopped: {step.error || "no reason was recorded."}
            </p>
          ) : (
            <p className="leading-relaxed text-muted-foreground">
              Everything that is free is done. This search uses paid credits, so it waits for you to start it.
            </p>
          )}
        </div>
        <Button disabled={busy} onClick={() => setConfirming(true)}>
          {busy && <Loader2 className="animate-spin" aria-hidden />}
          {failed ? "Try again" : "Start"}
        </Button>
      </div>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{title}?</AlertDialogTitle>
            <AlertDialogDescription>
              The Brain will search QuickICP for this task, which uses paid credits. It cannot be undone once the
              search has run. No email is sent and no call is made by this step.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not now</AlertDialogCancel>
            <Button onClick={() => void start()}>Start</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
