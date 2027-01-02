// The client email is the login every tool account is made with, and the tools cannot move an account to another email
// (Email and AI calls refuse the project, Landing Page and SEO Pages sign in as somebody else). So once an account is
// there the email stays. Pure, tested in tests/client-email.test.ts; the facts are read in client-email-store.ts.

/** An account the project has of its own. `email` = the login it was made with, null when the tool does not tell. */
export type MadeAccount = { tool: string; email: string | null };

export type EmailLock = {
  /** Tools that have an account; [] = the email can still be changed. */
  tools: string[];
  /** The email the accounts were made with, when it is NOT the project's present one: the only change allowed. */
  goBackTo: string | null;
};

const clean = (email: string | null | undefined) => (email ?? "").trim().toLowerCase();

export function emailLock(current: string | null | undefined, accounts: MadeAccount[]): EmailLock {
  const logins = accounts.map((a) => clean(a.email)).filter(Boolean);
  return {
    tools: accounts.map((a) => a.tool),
    goBackTo: logins.length && !logins.includes(clean(current)) ? logins[0] : null,
  };
}

const list = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]);

/** Why the email cannot become `next`, or null when it can. A project with no email yet can always get one. */
export function emailChangeProblem(current: string | null | undefined, next: string, lock: EmailLock): string | null {
  if (!lock.tools.length || clean(next) === clean(current) || clean(next) === lock.goBackTo) return null;
  if (!clean(current) && !lock.goBackTo) return null;
  const stay = lock.goBackTo ?? clean(current);
  return `The client email can't be changed: the ${list(lock.tools)} ${lock.tools.length === 1 ? "account was" : "accounts were"} made with ${stay}.`;
}
