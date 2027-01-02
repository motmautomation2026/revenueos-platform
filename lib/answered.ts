import { unstable_rethrow } from "next/navigation";

// A server action whose answer never arrives (connection lost, server restarted) rejects. Inside a React transition that
// replaces the whole page with the error screen, and what was typed is gone. This turns it into an ordinary refusal.

export const NO_ANSWER = "No answer. Check your connection and try again.";
/** For an action that starts work (often paid): it may have been received, so trying again at once could do it twice. */
export const MAYBE_STARTED = "No answer. It may have started anyway: reload the page before you try again.";

export async function answered<T extends { ok: boolean }>(
  call: Promise<T>,
  message: string = NO_ANSWER
): Promise<T | { ok: false; error: string }> {
  try {
    return await call;
  } catch (error) {
    unstable_rethrow(error); // signed out / no access: Next's own redirect, not a failure
    return { ok: false, error: message };
  }
}
