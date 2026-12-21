"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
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
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setPassword("");
    setConfirm("");
    setError(null);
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
    <section aria-label="Login and password" className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <p className="max-w-[75ch] text-sm">
        {login ? (
          <>
            One login opens this project in every tool: <span className="font-medium break-all">{login}</span>.
          </>
        ) : (
          "Add the customer's email on the project's Edit page first: it is the login."
        )}{" "}
        A new password replaces the old one everywhere. Tell the customer, because it is never shown here again.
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
      </div>
    </section>
  );
}
