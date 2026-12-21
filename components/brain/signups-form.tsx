"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MAX_SIGNUPS } from "@/lib/brain/results";
import { saveWeeklySignups } from "@/app/(app)/projects/[id]/execution/actions";

const number = new Intl.NumberFormat("en-IN");

/**
 * Sign-ups for our own products: their app counts them, so the owner types each week's number in. Shows the month's
 * sum; the field opens on demand.
 */
export function SignupsForm({
  projectId,
  month,
  saved,
  weekOf,
  canEdit,
}: {
  projectId: string;
  /** Typed in so far this month. */
  month: number;
  /** This week's number, or null when it has not been typed in yet. */
  saved: number | null;
  /** This week's Monday, "21 Dec". */
  weekOf: string;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(saved == null ? "" : String(saved));
  const [busy, setBusy] = useState(false);
  const signups = Number(value);
  const valid = value.trim() !== "" && Number.isInteger(signups) && signups >= 0 && signups <= MAX_SIGNUPS;

  const save = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      const result = await saveWeeklySignups({ projectId, signups });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success("Sign-ups saved.");
      setOpen(false);
      router.refresh();
    } catch {
      toast.error("That could not be saved. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
      <p className="min-w-0 flex-1 basis-56">
        <span className="font-medium">Sign-ups you counted: {number.format(month)} this month.</span>{" "}
        <span className="text-muted-foreground">
          {saved == null ? "This week's number has not been added yet." : `${number.format(saved)} of them this week.`}
        </span>
      </p>
      {canEdit && !open && (
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          {saved == null ? "Add this week's sign-ups" : "Change this week's number"}
        </Button>
      )}
      {canEdit && open && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="flex items-center gap-2">
            <span>Sign-ups in the week of {weekOf}</span>
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              max={MAX_SIGNUPS}
              step={1}
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="w-24"
              aria-invalid={value !== "" && !valid}
            />
          </label>
          <Button type="submit" size="sm" disabled={!valid || busy}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            Save
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>
            Cancel
          </Button>
        </form>
      )}
    </div>
  );
}
