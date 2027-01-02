import "server-only";
import { loadDetached } from "./detached";
import { loadWaCredentials } from "./whatsapp";
import { waAccount, waEnsureAccount, type WaAccount } from "./whatsapp-tool";

/** The project's WhatsApp account, made when it is missing, unless the owner detached it (or that cannot be read). */
export async function projectWaAccount(projectId: string, reference: string): Promise<WaAccount & { detached?: boolean }> {
  const detached = await loadDetached(projectId).catch(() => null);
  if (!detached || detached.tools.whatsapp) {
    const account = await waAccount(reference);
    return { ...account, detached: !!detached && account.known && !account.exists };
  }
  const { email, password } = await loadWaCredentials(projectId);
  return waEnsureAccount(reference, email, password);
}
