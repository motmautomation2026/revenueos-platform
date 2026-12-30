"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createBrowserClient } from "@supabase/ssr";
import { supabaseEnv } from "@/lib/supabase/env";
import { sessionFromHash } from "@/lib/invite-link";

/**
 * The invitation email lands here with the session after the "#" (Supabase invitations cannot use the PKCE flow, so
 * only the browser sees it). Sign in with it, then go to "Set a new password". The address is cleared at once so the
 * tokens do not stay in the browser history.
 */
export function AcceptInvite() {
  const router = useRouter();
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const found = sessionFromHash(window.location.hash);
    window.history.replaceState(null, "", window.location.pathname);
    if (!found.ok) {
      setProblem(found.error);
      return;
    }
    const { url, anonKey } = supabaseEnv();
    // Its own client: the shared one would first try to read the "#" as a PKCE login and log an error.
    const supabase = createBrowserClient(url, anonKey, { isSingleton: false, auth: { detectSessionInUrl: false } });
    void supabase.auth
      .setSession({ access_token: found.accessToken, refresh_token: found.refreshToken })
      .then(({ error }) => (error ? setProblem(error.message) : router.replace("/reset-password")));
  }, [router]);

  if (!problem) return <p className="text-sm text-muted-foreground">Opening your invitation…</p>;
  return (
    <div className="grid gap-3 text-sm">
      <p>
        This invitation link has expired or was already used. Ask the person who invited you to give you access again:
        you will get a new email. If you have set a password before, log in instead.
      </p>
      <p className="text-xs text-muted-foreground">({problem})</p>
      <Link href="/login" className="underline-offset-4 hover:underline">
        Go to log in
      </Link>
    </div>
  );
}
