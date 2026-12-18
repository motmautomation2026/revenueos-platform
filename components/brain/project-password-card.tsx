"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/form-field";
import { changeProjectPassword } from "@/app/(app)/projects/[id]/credentials/actions";

/**
 * The project's master/login password — the customer_email + password pair every tool (Email, WhatsApp,
 * Calls, Landing Page, pSEO) opens its account from. Changing it here resets the shared platform/Landing/pSEO
 * login and re-syncs the external tools in one step, so a drifted password (sign-in failing on a tool) can be
 * fixed without touching the database by hand. Owner only. The password is never read back to the browser.
 */
export function ProjectPasswordCard({ projectId, login }: { projectId: string; login: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setPassword("");
    setConfirm("");
    setError(null);
    setOpen(false);
  };

  const submit = async () => {
    setError(null);
    if (password.length < 8) {
      setError("Use at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setError("The two passwords don't match.");
      return;
    }
    setBusy(true);
    try {
      const result = await changeProjectPassword({ projectId, newPassword: password });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success(result.message, { duration: 8000 });
      reset();
      router.refresh();
    } catch {
      setError("Something went wrong. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Project password" className="grid gap-4 rounded-2xl border bg-card p-5 shadow-sm">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <KeyRound className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">Project password</h3>
          <p className="text-sm text-muted-foreground">
            The login every tool uses.{" "}
            {login ? (
              <>
                Account login: <span className="font-medium text-foreground">{login}</span>.
              </>
            ) : (
              <>Add the customer&apos;s email on the Edit page first — it is the login.</>
            )}
          </p>
        </div>
        {!open && (
          <Button variant="outline" onClick={() => setOpen(true)}>
            Change password
          </Button>
        )}
      </div>

      {open && (
        <div className="grid gap-4 border-t pt-4">
          <p className="text-sm text-muted-foreground">
            This resets the platform / Landing Page / pSEO sign-in and re-syncs the Email and WhatsApp tools. Tell the
            customer their new password — it is never shown here again.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="new-password" label="New password" hint="At least 8 characters.">
              <Input
                id="new-password"
                type="password"
                autoComplete="new-password"
                value={password}
                disabled={busy}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError(null);
                }}
              />
            </FormField>
            <FormField id="confirm-password" label="Confirm new password" error={error ?? undefined}>
              <Input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                value={confirm}
                disabled={busy}
                onChange={(e) => {
                  setConfirm(e.target.value);
                  setError(null);
                }}
              />
            </FormField>
          </div>
          <div className="flex gap-2">
            <Button disabled={busy || !password || !confirm} onClick={() => void submit()}>
              {busy && <Loader2 className="animate-spin" aria-hidden />}
              Change password
            </Button>
            <Button variant="ghost" disabled={busy} onClick={reset}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
