// Credentials > Detach account: the words and rules, without any database or tool. Tested in tests/detach.test.ts.
// Detaching only ends the link between the project and its account in a tool; nothing is deleted in the tool.

export const DETACH_TOOLS = ["email", "calls", "whatsapp", "landing", "seo"] as const;
export type DetachTool = (typeof DETACH_TOOLS)[number];

export const DETACH_NAME: Record<DetachTool, string> = {
  email: "Email",
  calls: "AI calls",
  whatsapp: "WhatsApp",
  landing: "Landing Page",
  seo: "SEO Pages",
};

/** What the owner loses, per tool; shown before they confirm. */
export const DETACH_EFFECT: Record<DetachTool, string> = {
  email: "Its mailboxes are disconnected and removed from this page, so no email goes out until you add them again. Past results stay.",
  calls: "Your saved phone number and past results stay, but old call recordings can't be played while the account is detached.",
  whatsapp: "The linked phone is unlinked, so no message goes out until you link one again. Past results stay.",
  landing: "Published pages stay online, but the pages and their new enquiries no longer show in this project.",
  seo: "Published pages stay online, but they no longer show in this project.",
};

/** When each tool's account was detached (revenueos_brain_accounts.detached_accounts, 0028). */
export type Detached = Partial<Record<DetachTool, string>>;

export function parseDetached(raw: unknown): Detached {
  const saved = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(
    DETACH_TOOLS.flatMap((tool) => {
      const at = saved[tool];
      return typeof at === "string" && !Number.isNaN(Date.parse(at)) ? [[tool, at]] : [];
    })
  );
}

/** Whether what was seen at `seenAt` is about the detached account, so says nothing about an account now. */
export const isBeforeDetach = (seenAt: string | null, detachedAt: string | undefined) =>
  !!detachedAt && !(Date.parse(seenAt ?? "") > Date.parse(detachedAt));
