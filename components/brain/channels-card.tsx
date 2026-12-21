"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Loader2, Radio } from "lucide-react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { CHANNEL_OPTIONS, CHANNELS_HINT, channelsAnswerProblem, formatChannels, type Channel } from "@/lib/checklist-channels";
import { saveChannelsAction } from "@/app/(app)/projects/[id]/execution/actions";

/**
 * Which tool channels the Brain plans (Email, WhatsApp, AI calls). Kept in the checklist, editable after
 * it is submitted. Never regenerates the GTM plan by itself: when the plan still names an unticked
 * channel, `planNote` says so and links to the plan page, where the usual regenerate button is.
 */
export function ChannelsCard({
  projectId,
  saved,
  planNote,
}: {
  projectId: string;
  saved: Channel[];
  planNote: string | null;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState<Channel[]>(saved);
  const [busy, setBusy] = useState(false);
  const problem = channelsAnswerProblem(formatChannels(value));

  const save = async () => {
    setBusy(true);
    try {
      const result = await saveChannelsAction({ projectId, channels: value });
      if (!result.ok) return void toast.error(result.error);
      toast.success("Channels saved. They apply from the next weekly batch.");
      setEditing(false);
      router.refresh();
    } catch {
      toast.error("That could not be saved. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Outreach channels" className="grid gap-3 rounded-xl border px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <Radio className="size-5 shrink-0 text-muted-foreground" aria-hidden />
        <p className="min-w-0 flex-1 text-sm">
          <span className="font-semibold">Channels</span>
          <span className="text-muted-foreground"> · {saved.join(", ")}</span>
        </p>
        {!editing && (
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            Change
          </Button>
        )}
      </div>

      {!editing && (
        <p className="text-xs text-muted-foreground">
          The ways your campaign reaches people. A change takes effect from next week&apos;s batch.
        </p>
      )}

      {planNote && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
          <AlertTriangle className="size-4 shrink-0 text-amber-700" aria-hidden />
          <span className="min-w-0 flex-1">{planNote}</span>
          <Link href={`/projects/${projectId}/plan`} className={buttonVariants({ variant: "outline", size: "sm" })}>
            Regenerate plan
          </Link>
        </div>
      )}

      {editing && (
        <div className="grid gap-3 border-t pt-3">
          <fieldset className="flex flex-wrap gap-2">
            <legend className="sr-only">Outreach channels</legend>
            {CHANNEL_OPTIONS.map((option) => (
              <label
                key={option}
                className="flex cursor-pointer items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm"
              >
                <input
                  type="checkbox"
                  checked={value.includes(option)}
                  disabled={busy}
                  onChange={(e) =>
                    setValue((current) =>
                      e.target.checked ? [...current, option] : current.filter((c) => c !== option)
                    )
                  }
                  className="size-4 shrink-0 rounded border-input"
                />
                {option}
              </label>
            ))}
          </fieldset>
          <p className="text-sm text-muted-foreground">{CHANNELS_HINT}</p>
          <p className="text-xs text-muted-foreground">
            AI calls means Quickhowl. Human tele-calling of hot leads always stays.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy || !!problem} onClick={() => void save()}>
              {busy && <Loader2 className="animate-spin" aria-hidden />}
              Save
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setValue(saved);
                setEditing(false);
              }}
            >
              Cancel
            </Button>
            {problem && <span className="self-center text-xs text-amber-700">{problem}</span>}
          </div>
        </div>
      )}
    </section>
  );
}
