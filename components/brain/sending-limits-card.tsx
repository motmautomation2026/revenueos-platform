"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/form-field";
import { saveLimits } from "@/app/(app)/projects/[id]/credentials/actions";
import { effectiveLimit, type Ceiling, type SendingLimits } from "@/lib/sending-limits";

/** Credentials > Sending limits (owner only): per mailbox / per phone a day + skip warm-up, never above the tool's ceiling. */
export function SendingLimitsCard({
  projectId,
  limits,
  email,
  whatsapp,
  showEmail,
  showWhatsApp,
}: {
  projectId: string;
  limits: SendingLimits;
  email: Ceiling;
  whatsapp: Ceiling;
  showEmail: boolean;
  showWhatsApp: boolean;
}) {
  const router = useRouter();
  const [value, setValue] = useState(limits);
  const [busy, setBusy] = useState(false);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const result = await saveLimits({ projectId, limits: value });
      if (!result.ok) return toast.error(result.error);
      toast.success(result.message);
      router.refresh();
    } catch {
      toast.error("That did not work. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const number = (key: "whatsapp_per_phone_day") => (e: React.ChangeEvent<HTMLInputElement>) =>
    setValue((current) => ({ ...current, [key]: e.target.value === "" ? 0 : Math.trunc(Number(e.target.value)) }));

  return (
    <section aria-label="Sending limits" className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <p className="max-w-[75ch] text-sm">
        The most that goes out in a day. Sending slowly keeps your messages out of spam and your phone from being
        blocked. A change also updates the plan&apos;s numbers.
      </p>
      <form onSubmit={save} className="grid gap-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          {showEmail && (
            // One number per mailbox, set in the email tool: the plan uses exactly what the tool enforces.
            <div className="grid content-start gap-1.5 text-sm">
              <p className="font-medium">Emails per mailbox per day</p>
              <p className="flex h-9 items-center text-base font-semibold tabular-nums">{email.perDay}</p>
              <p className="text-muted-foreground">
                {email.fromTool ? "" : "The email tool's limit could not be read, so the usual number is shown. "}
                Changed in the email tool, on the mailbox&apos;s own page.
              </p>
            </div>
          )}
          {showWhatsApp && (
            <FormField
              id="limit-whatsapp"
              label="WhatsApp messages per phone per day"
              hint={`${
                whatsapp.fromTool ? `The WhatsApp tool allows ${whatsapp.perDay}` : `The WhatsApp tool's limit could not be read; ${whatsapp.perDay} is used`
              }, so ${effectiveLimit(value.whatsapp_per_phone_day, whatsapp)} go out at most.`}
            >
              <Input id="limit-whatsapp" type="number" min={0} step={1} inputMode="numeric" disabled={busy}
                value={value.whatsapp_per_phone_day} onChange={number("whatsapp_per_phone_day")} />
            </FormField>
          )}
        </div>
        <label className="flex cursor-pointer items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={value.skip_warmup}
            disabled={busy}
            onChange={(e) => setValue((current) => ({ ...current, skip_warmup: e.target.checked }))}
            className="mt-0.5 size-4 shrink-0 rounded border-input"
          />
          <span>
            Start new mailboxes and phones at full speed
            <span className="block text-muted-foreground">
              Normally they begin with a few messages a day and slowly send more, which is safer. One that has sent
              before starts at full speed anyway.
            </span>
          </span>
        </label>
        <div>
          <Button type="submit" disabled={busy}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            Save limits
          </Button>
        </div>
      </form>
    </section>
  );
}
