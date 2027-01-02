// Whose login is it? The platform, the CRM, the Landing Page tool and the pSEO tool share one set of logins, and a
// project's client email can be any address. So before a project's password is put on the login with that email, this
// decides whether the login is only the client's tool login, or a person's own account. Pure, tested in
// tests/login-owner.test.ts; the facts are read in lib/brain/auth-admin.ts.

export type LoginFacts = {
  loginId: string;
  /** The owner of the project whose password is being set. */
  ownerId: string;
  /** Projects this login owns or is a member of (archived ones too). CRM access comes from the same membership. */
  ownsProject: boolean;
  isMember: boolean;
  invited: boolean;
  /** Made by a sign-up form, not by a tool: those logins carry their own email / id / name. */
  signedUp: boolean;
  /** Owners of the ACTIVE projects with this client email. */
  clientOfOwners: string[];
  /** Owners of the projects whose Landing Page / pSEO account is this login; null = project not found. */
  linkedOwners: (string | null)[];
};

export type LoginOwner = "own" | "someone_else" | "client";

/** "client" is the only answer that lets a project set the password without asking; "own" is the owner's own login. */
export function loginOwner(f: LoginFacts): LoginOwner {
  if (f.loginId === f.ownerId) return "own";
  if (f.ownsProject || f.isMember || f.invited) return "someone_else";
  if ([...f.clientOfOwners, ...f.linkedOwners].some((owner) => owner !== f.ownerId)) return "someone_else";
  // A sign-up is a person, unless this owner's project already opened it with its password (the tools only link then).
  if (f.signedUp && !f.linkedOwners.length) return "someone_else";
  return "client";
}

/** True for the metadata Supabase stores on a self sign-up (a tool-made login only has `email_verified`). */
export const isSignUp = (meta: Record<string, unknown> | null | undefined) =>
  Boolean(meta && (meta.sub || meta.email || meta.full_name));

export const LOGIN_NOT_YOURS =
  "This client email is another person's login, so its password can't be changed from a project. " +
  "Enter the password that login already has, or use a different client email.";

const OTHER_PASSWORD =
  "This client email already has a login with a different password. The project's owner can fix it in " +
  "Credentials > Login and password > Change password, then try again.";

/** A tool's own error, with its two "wrong password" refusals said in plain words; anything else is kept as it is. */
export const plainToolError = (reply: string) =>
  /this password does not open it|did not authenticate/i.test(reply) ? OTHER_PASSWORD : reply;

/** Why the Landing Page / pSEO tool did not open the account, in plain words. `reply` = the tool's own error. */
export function toolAccountProblem(status: number, reply: unknown): string {
  const text = typeof reply === "string" ? reply : "";
  if (status === 403 && /already exists/i.test(text)) return OTHER_PASSWORD;
  if (status === 409) return "This client email's account is already used by another project. Use a different client email.";
  if (status === 400 && /password/i.test(text)) return "The project's client password must have 8 to 200 characters.";
  if (status === 400 && /email/i.test(text)) return "The project's client email is not valid. Correct it on the Edit page.";
  if (status === 401) return "The tool refused the platform's key. Ask the administrator.";
  return "The tool could not create the account. Try again in a minute.";
}
