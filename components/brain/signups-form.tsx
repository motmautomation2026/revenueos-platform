"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MAX_SIGNUPS } from "@/lib/brain/results";
import { saveWeeklySignups } from "@/app/(app)/projects/[id]/execution/actions";

/** The owner types this week's sign-ups each Monday (their app counts them; the Brain cannot read it yet). */
export function SignupsForm({ projectId, saved, monday }: { projectId: string; saved: number | null; monday: string }) {
  const router = useRouter();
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
      router.refresh();
    } catch {
      toast.error("That could not be saved. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="grid gap-1 text-sm">
        <span>Sign-ups this week (from Mon {monday})</span>
        <Input
          type="number"
          inputMode="numeric"
          min={0}
          max={MAX_SIGNUPS}
          step={1}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="w-32"
          aria-invalid={value !== "" && !valid}
        />
      </label>
      <Button type="submit" size="sm" disabled={!valid || busy}>
        {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
        Save
      </Button>
    </form>
  );
}
