// Who is signed in, told apart from "we could not ask". One lost connection to Supabase Auth used to count as signed
// out: /login, which then saw the session again and opened /projects, so people were thrown out of their project.

type AuthError = { status?: number } | null;
type AuthClient<User> = { auth: { getUser(): Promise<{ data: { user: User | null }; error: AuthError }> } };

const RETRY_AFTER_MS = [150, 500];

/** Auth did not answer (network, overload, 5xx), as opposed to "this session is not valid" (400 / 401 / 403). */
export const authUnreachable = (error: AuthError) =>
  !!error && (!error.status || error.status >= 500 || error.status === 429);

/** The signed-in user; asks again when Auth does not answer. `unreachable`: still no answer, so nobody knows. */
export async function checkUser<User>(
  supabase: AuthClient<User>,
  waits: number[] = RETRY_AFTER_MS
): Promise<{ user: User | null; unreachable: boolean }> {
  for (let attempt = 0; ; attempt++) {
    const { data, error } = await supabase.auth.getUser();
    if (data.user) return { user: data.user, unreachable: false };
    if (!authUnreachable(error)) return { user: null, unreachable: false };
    if (attempt >= waits.length) return { user: null, unreachable: true };
    await new Promise((resolve) => setTimeout(resolve, waits[attempt]));
  }
}

/** Where to go after signing in: a path on this site only, never another site or the login page itself. */
export function safeNext(next: unknown, fallback = "/projects"): string {
  if (typeof next !== "string" || !next.startsWith("/")) return fallback;
  try {
    const url = new URL(next, "http://here.invalid");
    if (url.origin !== "http://here.invalid" || /^\/(login|signup|api|auth)(\/|$)/.test(url.pathname)) return fallback;
    const path = url.pathname + url.search;
    return path.startsWith("//") ? fallback : path;
  } catch {
    return fallback;
  }
}
