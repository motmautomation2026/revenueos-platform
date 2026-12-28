// Sign-up is by invitation only (2026-12-28: throwaway-email accounts signed up by themselves and used the paid
// landing-page AI). The owner adds a person on a project's Access page; the server makes the account and a one-time
// link (Supabase admin generateLink, which also works with public sign-up switched off). The link opens our own
// /auth/callback (token_hash + verifyOtp, no email template needed), then the "set a password" page.

export type InviteLinkType = "invite" | "recovery";

/** The link the owner sends: our callback with the one-time token, landing on the set-a-password page. */
export function inviteLink(origin: string, hashedToken: string, type: InviteLinkType): string {
  const params = new URLSearchParams({ token_hash: hashedToken, type, next: "/reset-password" });
  return `${origin.replace(/\/+$/, "")}/auth/callback?${params.toString()}`;
}
