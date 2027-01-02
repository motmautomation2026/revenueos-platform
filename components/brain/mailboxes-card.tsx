"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2, Plus, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/form-field";
import { SENDER_ITEMS, SENDER_SECURITY_OPTIONS, SENDER_STYLE } from "@/lib/checklist-sender";
import { mailboxSchema, type EmailStyle, type MailboxInput, type MailboxView } from "@/lib/credentials";
import { chooseEmailStyle, connectMailbox, disconnectMailbox } from "@/app/(app)/projects/[id]/credentials/actions";
import { holdProblem, mailboxProblem } from "@/lib/brain/credentials-view";
import { cn } from "@/lib/utils";

const FIELDS = SENDER_ITEMS.filter((item) => item.key !== "style");
const SELECT =
  "h-9 w-full rounded-lg border border-input bg-transparent px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

/** The server names of the two usual providers, so that nobody has to look them up. */
const PRESETS = [
  { name: "Gmail", host: "smtp.gmail.com", imapHost: "imap.gmail.com" },
  { name: "Microsoft 365", host: "smtp.office365.com", imapHost: "outlook.office365.com" },
];

const dateTime = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

const STATUS: Record<MailboxView["status"], { label: string; tone: string }> = {
  connected: { label: "Works", tone: "bg-emerald-500/15 text-emerald-800" },
  saved: { label: "Not tested yet", tone: "bg-muted text-muted-foreground" },
  failed: { label: "Does not work", tone: "bg-destructive/10 text-destructive" },
};

/** Credentials > Email: the project's sending mailboxes, each tested and connected in the email tool. Owner only. */
export function MailboxesCard({
  projectId,
  mailboxes,
  emailStyle,
  canConnect,
  blocked,
  legacySender,
}: {
  projectId: string;
  mailboxes: MailboxView[];
  emailStyle: EmailStyle | null;
  /** Test & connect can reach the email tool. */
  canConnect: boolean;
  /** Why mailboxes cannot be added here (a reused account, no client email...), or null. */
  blocked: string | null;
  legacySender: string | null;
}) {
  const router = useRouter();
  // null: no form; "new": the add form; an id: editing that mailbox.
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (key: string, action: () => Promise<{ ok: true; message: string } | { ok: false; error: string }>) => {
    setBusy(key);
    try {
      const result = await action();
      if (!result.ok) return toast.error(result.error);
      toast.success(result.message);
      router.refresh();
    } catch {
      toast.error("That did not work. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label="Mailboxes" className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-medium">Mailboxes the emails go out from</p>
          <p className="text-muted-foreground">More mailboxes means more emails a day.</p>
        </div>
        {!open && !blocked && (
          <Button variant="outline" disabled={!canConnect} onClick={() => setOpen("new")}>
            <Plus aria-hidden />
            Add mailbox
          </Button>
        )}
      </div>

      {blocked && <p className="text-sm text-amber-900">{blocked}</p>}
      {!canConnect && !blocked && (
        <p className="text-sm text-amber-900">The email tool is not configured on this server, so mailboxes cannot be tested.</p>
      )}
      {legacySender && !mailboxes.length && (
        <p className="text-sm text-muted-foreground">
          Until a mailbox is added here, emails go out from {legacySender} (from the checklist&apos;s sender answers).
        </p>
      )}

      {mailboxes.length > 0 && (
        <ul className="divide-y rounded-lg border bg-background">
          {mailboxes.map((m) => (
            <li key={m.id} className="grid gap-3 p-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <div className="min-w-0 flex-1 basis-52 text-sm">
                  <p className="font-medium break-all">{m.email}</p>
                  <p className="break-words text-muted-foreground">
                    Shown as {m.name}
                    {!m.imapHost && ". Replies cannot be read: no IMAP server"}
                  </p>
                </div>
                {/* A paused mailbox is connected but sends nothing: never "Works" beside it. */}
                {!(m.status === "connected" && m.toolState === "Safety hold") && (
                  <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold", STATUS[m.status].tone)}>
                    {STATUS[m.status].label}
                  </span>
                )}
                {m.toolState && <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-900">{m.toolState}</span>}
                <span className="flex items-center">
                  {!blocked && (
                    <Button size="sm" variant="ghost" disabled={!canConnect} onClick={() => setOpen(open === m.id ? null : m.id)}>
                      {m.status === "saved" ? "Test & connect" : "Edit"}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy === m.id}
                    onClick={() => {
                      if (window.confirm(`Remove ${m.email}? It is disconnected in the email tool and no longer sends.`)) {
                        void run(m.id, () => disconnectMailbox({ projectId, id: m.id }));
                      }
                    }}
                  >
                    {busy === m.id && <Loader2 className="animate-spin" aria-hidden />}
                    Remove
                  </Button>
                </span>
              </div>
              {m.hold && (
                <div className="max-w-[75ch] text-sm">
                  <p>
                    No email goes out from it since {dateTime.format(new Date(m.hold.since))}. {holdProblem(m.hold)}
                    {m.hold.resumeAt && ` Expected: ${dateTime.format(new Date(m.hold.resumeAt))}.`}
                  </p>
                  <p className="text-xs break-words text-muted-foreground">The email tool said: {m.hold.reason}</p>
                </div>
              )}
              {m.status === "failed" && m.lastError && (
                <div className="max-w-[75ch] text-sm">
                  <p>{mailboxProblem(m.lastError) ?? "The mailbox could not be connected. Press Edit, check the details and test it again."}</p>
                  <p className="text-xs break-words text-muted-foreground">The mail server said: {m.lastError}</p>
                </div>
              )}
              {open === m.id && <MailboxForm projectId={projectId} mailbox={m} onDone={() => setOpen(null)} />}
            </li>
          ))}
        </ul>
      )}

      {open === "new" && <MailboxForm projectId={projectId} onDone={() => setOpen(null)} />}

      <label className="grid gap-1.5 text-sm sm:max-w-md">
        <span className="font-medium">How the emails are written</span>
        <select
          className={SELECT}
          value={emailStyle ?? ""}
          disabled={busy === "style"}
          onChange={(event) => void run("style", () => chooseEmailStyle({ projectId, style: event.target.value }))}
        >
          {!emailStyle && <option value="">Personalised for each recipient (default)</option>}
          {Object.entries(SENDER_STYLE).map(([label, value]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <span className="text-muted-foreground">
          Personalised: the AI writes a different email for each person. Same: everyone gets one email with their own
          name and company in it.
        </span>
      </label>
    </section>
  );
}

function MailboxForm({ projectId, mailbox, onDone }: { projectId: string; mailbox?: MailboxView; onDone: () => void }) {
  const router = useRouter();
  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<MailboxInput>({
    // A new mailbox needs its password; an edit keeps the saved one when the field is empty.
    resolver: zodResolver(mailboxSchema(!mailbox)),
    defaultValues: mailbox
      ? { name: mailbox.name, email: mailbox.email, host: mailbox.host, security: mailbox.security as MailboxInput["security"], imapHost: mailbox.imapHost, password: "" }
      : { name: "", email: "", host: "", imapHost: "", password: "" },
  });

  const onSubmit = handleSubmit(async (input) => {
    try {
      const result = await connectMailbox({ projectId, id: mailbox?.id, mailbox: input });
      if (!result.ok) return toast.error(result.error);
      toast.success(result.message);
      onDone();
      router.refresh();
    } catch {
      toast.error("That did not work. Check your connection and try again.");
    }
  });

  return (
    <form onSubmit={onSubmit} className="grid grid-cols-[minmax(0,1fr)] gap-4 rounded-lg border bg-background p-4" noValidate>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">Fill in the server names for</span>
        {PRESETS.map((preset) => (
          <Button
            key={preset.name}
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setValue("host", preset.host, { shouldValidate: true });
              setValue("imapHost", preset.imapHost, { shouldValidate: true });
              setValue("security", "STARTTLS (port 587)", { shouldValidate: true });
            }}
          >
            {preset.name}
          </Button>
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {FIELDS.map((item) => {
          const secret = item.key === "password";
          const key = item.key as keyof MailboxInput;
          return (
            <FormField
              key={key}
              id={`mailbox-${key}`}
              label={item.label}
              error={errors[key]?.message}
              hint={secret && mailbox ? "Saved. Leave empty to keep it, or type a new one." : item.hint}
            >
              {key === "security" ? (
                <select id={`mailbox-${key}`} className={SELECT} {...register(key)}>
                  <option value="">Choose…</option>
                  {SENDER_SECURITY_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  id={`mailbox-${key}`}
                  type={secret ? "password" : key === "email" ? "email" : "text"}
                  autoComplete={secret ? "new-password" : "off"}
                  placeholder={secret && mailbox ? "••••••••" : undefined}
                  readOnly={key === "email" && !!mailbox}
                  {...register(key)}
                />
              )}
            </FormField>
          );
        })}
      </div>
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <ShieldCheck className="size-3.5 shrink-0" aria-hidden />
        The mailbox is tested at once. The password is stored encrypted and never shown again.
      </p>
      <div className="flex gap-2">
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting && <Loader2 className="animate-spin" aria-hidden />}
          {isSubmitting ? "Testing…" : "Test & connect"}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
