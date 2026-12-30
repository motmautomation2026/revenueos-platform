"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { safeNext } from "@/lib/auth-check";
import { createClient as createPlainClient } from "@supabase/supabase-js";
import { acceptInviteUrl } from "@/lib/invite-link";
import { createClient } from "@/lib/supabase/server";
import { supabaseEnv } from "@/lib/supabase/env";
import {
  forgotPasswordSchema,
  loginSchema,
  newPasswordSchema,
} from "@/lib/validation";

export type ActionResult = { ok: true; message?: string } | { ok: false; error: string };

const INVALID: ActionResult = { ok: false, error: "Please check the form and try again." };

async function siteOrigin() {
  const h = await headers();
  const origin = h.get("origin");
  if (origin) return origin;
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto = h.get("x-forwarded-proto") ?? "http";
  return `${proto}://${host}`;
}

// No sign-up action: accounts are by invitation only (2026-12-28). A project owner adds a person on the
// project's Access page and sends them the set-a-password link (lib/project-access.ts addProjectMemberByEmail).

export async function logIn(input: unknown, next?: unknown): Promise<ActionResult> {
  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) return INVALID;

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) {
    return {
      ok: false,
      error:
        error.code === "email_not_confirmed"
          ? "Please confirm your email first. Check your inbox for the link."
          : "Wrong email or password.",
    };
  }
  redirect(safeNext(next));
}

export async function requestPasswordReset(input: unknown): Promise<ActionResult> {
  const parsed = forgotPasswordSchema.safeParse(input);
  if (!parsed.success) return INVALID;

  // NOT the cookie client: its PKCE link only works in the browser that asked (a secret kept there), so a reset asked
  // on a laptop and opened on a phone failed silently (2026-12-30). The implicit flow puts the session after the "#"
  // of /accept-invite (the invitation's landing page), which signs them in on any device, then "Set a new password".
  const { url, anonKey } = supabaseEnv();
  const supabase = createPlainClient(url, anonKey, {
    auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  await supabase.auth.resetPasswordForEmail(parsed.data.email, { redirectTo: acceptInviteUrl(await siteOrigin()) });
  // Same answer whether or not the account exists.
  return {
    ok: true,
    message: "If an account exists for that email, a reset link is on its way.",
  };
}

export async function setNewPassword(input: unknown): Promise<ActionResult> {
  const parsed = newPasswordSchema.safeParse(input);
  if (!parsed.success) return INVALID;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { ok: false, error: "This reset link has expired. Request a new one." };
  }

  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) return { ok: false, error: error.message };
  return { ok: true, message: "Password updated." };
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
