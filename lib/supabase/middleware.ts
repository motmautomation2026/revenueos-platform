import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { checkUser, safeNext } from "@/lib/auth-check";
import { supabaseEnv } from "./env";

const PUBLIC_PATHS = ["/login", "/signup", "/reset-password", "/accept-invite", "/auth/callback"];
const SIGNED_OUT_ONLY_PATHS = ["/login", "/signup"];

function matches(pathname: string, paths: string[]) {
  return paths.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });
  const { url, anonKey } = supabaseEnv();

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        );
      },
    },
  });

  // getUser() revalidates the token with Supabase Auth and refreshes it if needed.
  const { user, unreachable } = await checkUser(supabase);

  const { pathname } = request.nextUrl;

  const redirectTo = (path: string) => {
    const target = new URL(path, request.nextUrl);
    const redirect = NextResponse.redirect(target);
    // Keep any refreshed session cookies on the redirect.
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    return redirect;
  };

  if (!user && !matches(pathname, PUBLIC_PATHS)) {
    if (pathname.startsWith("/api/")) {
      return unreachable
        ? NextResponse.json({ error: "Could not check your sign-in. Try again in a moment." }, { status: 503 })
        : NextResponse.json({ error: "Not signed in" }, { status: 401 });
    }
    // Nobody knows yet: the page asks again itself (requireUser) and shows nothing without a user.
    if (unreachable) return response;
    const search = new URLSearchParams(request.nextUrl.search);
    search.delete("_rsc");
    const here = pathname + (search.size ? `?${search}` : "");
    return redirectTo(here === "/" || here === "/projects" ? "/login" : `/login?next=${encodeURIComponent(here)}`);
  }

  if (user && matches(pathname, SIGNED_OUT_ONLY_PATHS)) {
    return redirectTo(safeNext(request.nextUrl.searchParams.get("next")));
  }

  return response;
}
