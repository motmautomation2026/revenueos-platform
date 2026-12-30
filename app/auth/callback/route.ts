import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/auth-check";
import { createClient } from "@/lib/supabase/server";

/** Landing point for the links in Supabase's confirmation and password-reset emails. */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;

  // Only allow same-site relative redirects.
  const next = safeNext(searchParams.get("next"));

  const supabase = await createClient();
  let ok = false;
  if (code) {
    ok = !(await supabase.auth.exchangeCodeForSession(code)).error;
  } else if (tokenHash && type) {
    ok = !(await supabase.auth.verifyOtp({ token_hash: tokenHash, type })).error;
  }

  // A RELATIVE Location: the browser stays on the address it opened the link on. Behind the proxy, request.nextUrl's
  // origin is the container's own (https://localhost:3000), which sent every reset link to a dead page (2026-12-30).
  // The session cookies set by exchangeCodeForSession / verifyOtp still go on this response.
  return new NextResponse(null, { status: 307, headers: { Location: ok ? next : "/login?error=link" } });
}
