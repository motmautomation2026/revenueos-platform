"use server";

import { requireProject } from "@/lib/auth";
import { brainCustomerFor } from "@/lib/brain/read";
import { waConnectDevice, waDeviceState, type WaDeviceState } from "@/lib/brain/whatsapp-tool";

export type WaLinkResult =
  | { ok: true; state: WaDeviceState }
  | { ok: false; error: string };

/** Owner-only: start linking a new phone for this project. Returns the device id to poll. */
export async function startWhatsAppLink(input: unknown): Promise<WaLinkResult> {
  const { projectId } = (input ?? {}) as { projectId?: string };
  if (!projectId) return { ok: false, error: "Missing project." };
  await requireProject(projectId); // notFound() if the user doesn't own/belong to it
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ok: false, error: "This project is not linked to a Brain account yet." };
  const state = await waConnectDevice(ref);
  if (!state.deviceId) {
    return {
      ok: false,
      error:
        state.status === "error"
          ? "Couldn't reach the WhatsApp tool, or no account exists for this project yet."
          : "Couldn't start linking.",
    };
  }
  return { ok: true, state };
}

/** Owner-only: poll one device's live status + QR. */
export async function pollWhatsAppDevice(input: unknown): Promise<WaLinkResult> {
  const { projectId, deviceId } = (input ?? {}) as { projectId?: string; deviceId?: number };
  if (!projectId || !deviceId) return { ok: false, error: "Missing project or device." };
  await requireProject(projectId);
  const ref = await brainCustomerFor(projectId);
  if (!ref) return { ok: false, error: "This project is not linked to a Brain account yet." };
  const state = await waDeviceState(ref, deviceId);
  return { ok: true, state };
}
