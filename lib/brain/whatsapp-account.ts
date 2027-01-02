import "server-only";
import { loadDetached } from "./detached";
import { loadWaCredentials } from "./whatsapp";
import { waAccount, waEnsureAccount, type WaAccount } from "./whatsapp-tool";

/** A page waits this long for the tool, then shows its last answer: a slow tool must not make our pages slow. */
const PAGE_WAIT_MS = 5_000;
/** An older answer says nothing about now. */
const LAST_ANSWER_MS = 60 * 60_000;

// shortcut: in this server's memory, so after a restart a tool that is down shows "did not answer".
const lastAnswers = new Map<string, { account: WaAccount; at: number }>();

/** The project's WhatsApp account, made when it is missing, unless the owner detached it (or that cannot be read). */
export async function projectWaAccount(projectId: string, reference: string): Promise<WaAccount & { detached?: boolean }> {
  const detached = await loadDetached(projectId).catch(() => null);
  const looked = await waAccount(reference, PAGE_WAIT_MS);
  if (!detached || detached.tools.whatsapp) {
    lastAnswers.delete(reference); // from before the detach
    return { ...looked, detached: !!detached && looked.known && !looked.exists };
  }
  let account = looked;
  if (looked.known && !looked.exists) {
    const { email, password } = await loadWaCredentials(projectId);
    account = await waEnsureAccount(reference, email, password, PAGE_WAIT_MS);
  }
  if (account.known) {
    lastAnswers.set(reference, { account, at: Date.now() });
    return account;
  }
  const last = lastAnswers.get(reference);
  if (!last?.account.exists || Date.now() - last.at > LAST_ANSWER_MS) return account;
  return { ...last.account, asOf: new Date(last.at).toISOString() };
}
