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

  const ceilingText = (ceiling: Ceiling, tool: string) =>
    ceiling.fromTool
      ? `${tool}'s limit: ${ceiling.perDay} a day.`
      : `${tool}'s limit could not be read, so the default ${ceiling.perDay} a day is used.`;
  const number = (key: "whatsapp_per_phone_day") => (e: React.ChangeEvent<HTMLInputElement>) =>
    setValue((current) => ({ ...current, [key]: e.target.value === "" ? 0 : Math.trunc(Number(e.target.value)) }));

  return (
    <section aria-label="Sending limits" className="grid gap-4 rounded-xl border p-5">
      <div className="grid gap-1">
        <h3 className="font-semibold">Sending limits</h3>
        <p className="text-sm text-muted-foreground">
          The most the plan sends a day. It never goes above each tool&apos;s own limit. Changing these recalculates
          the plan&apos;s numbers.
        </p>
      </div>
      <form onSubmit={save} className="grid gap-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          {showEmail && (
            // One number per mailbox, set in the email tool: the plan uses exactly what the tool enforces.
            <FormField
              id="limit-email"
              label="Emails per mailbox per day"
              hint={
                email.fromTool
                  ? "Set on each mailbox's page in the email tool (Sending limits). The plan uses that number."
                  : `${ceilingText(email, "The email tool")} Set it on each mailbox's page in the email tool.`
              }
            >
              <Input id="limit-email" type="number" readOnly disabled value={email.perDay} />
            </FormField>
          )}
          {showWhatsApp && (
            <FormField
              id="limit-whatsapp"
              label="WhatsApp messages per phone per day"
              hint={`${ceilingText(whatsapp, "The WhatsApp tool")} The plan uses ${effectiveLimit(value.whatsapp_per_phone_day, whatsapp)}.`}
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
            Skip warm-up
            <span className="block text-muted-foreground">
              New mailboxes and phones start at the full limit. A mailbox or phone that already sent before skips it
              anyway.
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
