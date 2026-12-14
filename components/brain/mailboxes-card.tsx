"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2, Mail, Plus, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/form-field";
import { SENDER_ITEMS, SENDER_SECURITY_OPTIONS, SENDER_STYLE } from "@/lib/checklist-sender";
import { mailboxSchema, type EmailStyle, type MailboxInput, type MailboxView } from "@/lib/credentials";
import { chooseEmailStyle, connectMailbox, disconnectMailbox } from "@/app/(app)/projects/[id]/credentials/actions";
import { cn } from "@/lib/utils";

const FIELDS = SENDER_ITEMS.filter((item) => item.key !== "style");
const SELECT =
  "h-9 w-full rounded-lg border border-input bg-transparent px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

const STATUS: Record<MailboxView["status"], { label: string; tone: string }> = {
  connected: { label: "Connected", tone: "bg-emerald-500/15 text-emerald-800" },
  saved: { label: "Saved, not tested here", tone: "bg-muted text-muted-foreground" },
  failed: { label: "Failed", tone: "bg-destructive/10 text-destructive" },
};

/** Credentials > Email: the project's sending mailboxes, each tested and connected in the email tool. Owner only. */
export function MailboxesCard({
  projectId,
  mailboxes,
  emailStyle,
  login,
  canConnect,
  blocked,
  legacySender,
}: {
  projectId: string;
  mailboxes: MailboxView[];
  emailStyle: EmailStyle | null;
  login: string;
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
    <section aria-label="Email" className="grid gap-4 rounded-xl border p-5">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Mail className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">Email</p>
          <p className="text-sm text-muted-foreground">
            The mailboxes emails go out from. Email account login: {login || "not set (Edit page)"}.
          </p>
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
        <ul className="divide-y rounded-lg border">
          {mailboxes.map((m) => (
            <li key={m.id} className="grid gap-3 p-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {m.name} · {m.email}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    SMTP {m.host} · {m.security} · IMAP {m.imapHost || "none"}
                  </p>
                  {m.status === "failed" && m.lastError && <p className="text-xs text-destructive">{m.lastError}</p>}
                </div>
                <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold", STATUS[m.status].tone)}>
                  {STATUS[m.status].label}
                </span>
                {m.toolState && <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-900">{m.toolState}</span>}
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
              </div>
              {open === m.id && <MailboxForm projectId={projectId} mailbox={m} onDone={() => setOpen(null)} />}
            </li>
          ))}
        </ul>
      )}

      {open === "new" && <MailboxForm projectId={projectId} onDone={() => setOpen(null)} />}

      <label className="grid gap-1.5 text-sm sm:max-w-md">
        <span className="font-medium">Email style</span>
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
          Personalised: AI rewrites each email for its recipient. Same: everyone gets one email, with their name and
          company filled in.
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
    <form onSubmit={onSubmit} className="grid gap-4 rounded-lg border bg-muted/30 p-4" noValidate>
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
        <TriangleAlert className="size-3.5" aria-hidden />
        Test &amp; connect logs in to the mailbox from the email tool. The password is stored encrypted and never shown again.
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
