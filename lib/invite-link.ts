// Sign-up is by invitation only (2026-12-28: throwaway-email accounts signed up by themselves and used the paid
// landing-page AI). The owner adds a person on a project's Access page; Supabase emails them an invitation
// (admin inviteUserByEmail, through the project's custom SMTP; it works with public sign-up switched off). Clicking it
// verifies the email and opens /accept-invite with the session after the "#" (invitations cannot use the PKCE flow),
// which signs them in and sends them to "Set a new password".

/** Where the invitation email lands: our accept page (it must be in Supabase's Redirect URLs). */
export const acceptInviteUrl = (origin: string) => `${origin.replace(/\/+$/, "")}/accept-invite`;

export type HashSession =
  | { ok: true; accessToken: string; refreshToken: string }
  | { ok: false; error: string };

/** The session Supabase puts after the "#" of the invitation's landing address, or why there is none. */
export function sessionFromHash(hash: string): HashSession {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  if (accessToken && refreshToken) return { ok: true, accessToken, refreshToken };
  const reason = params.get("error_description") ?? params.get("error");
  return { ok: false, error: reason ? reason.replace(/\+/g, " ") : "no invitation in the link" };
}

/** An email as an exact (case-insensitive) ILIKE pattern: `_` and `%` are wildcards there, so they are escaped. */
export const exactEmailPattern = (email: string) => email.replace(/[\\%_]/g, (c) => `\\${c}`);
