"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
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
import { detachToolAccount } from "@/app/(app)/projects/[id]/credentials/actions";
import { answered } from "@/lib/answered";
import { DETACH_EFFECT, DETACH_NAME, type DetachTool } from "@/lib/brain/detach";

/** "Detach account" beside a tool account on Credentials, asked once more before it is done. */
export function DetachButton({ projectId, tool }: { projectId: string; tool: DetachTool }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const go = async () => {
    setBusy(true);
    const result = await answered(detachToolAccount({ projectId, tool }), "No answer. Reload the page to see whether it was detached.");
    setBusy(false);
    setOpen(false);
    if (result.ok) toast.success(result.message);
    else toast.error(result.error);
    router.refresh();
  };

  return (
    <>
      <button
        type="button"
        // Inside the row's summary: the click must not also open or close the row.
        onClick={(event) => {
          event.preventDefault();
          setOpen(true);
        }}
        className="rounded text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        Detach account
      </button>
      <AlertDialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Detach the {DETACH_NAME[tool]} account?</AlertDialogTitle>
            <AlertDialogDescription>
              {DETACH_EFFECT[tool]} Nothing is deleted in the tool. With the same client email you get this account back;
              with another email you get a new, empty one.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Keep it</AlertDialogCancel>
            <Button variant="destructive" disabled={busy} onClick={() => void go()}>
              {busy && <Loader2 className="animate-spin" aria-hidden />}
              Detach account
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
