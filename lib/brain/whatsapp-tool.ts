import "server-only";
import { isTimeout, logToolFailure } from "@/lib/brain/tool-log";

// Live, server-side calls to the WhatsApp tool's RevenueOS integration API. The key never reaches the
// browser: the page and the whatsapp server actions call these; the client only ever talks to our own
// actions. Base + key come from env so they can change without a code edit.

function base(): string {
  return (process.env.WHATSAPP_TOOL_URL ?? "https://revenueoswhatsapp.forgegrowth.agency").replace(/\/+$/, "");
}

function key(): string {
  return process.env.WHATSAPP_TOOL_KEY ?? "";
}

const ANSWER_MS = 60_000;

type WaResult<T> = { ok: boolean; status: number; data: T };

async function waFetch<T = Record<string, unknown>>(path: string, init?: RequestInit, answerMs = ANSWER_MS): Promise<WaResult<T>> {
  if (!key()) return { ok: false, status: 503, data: { error: "WhatsApp tool key not configured" } as T };
  try {
    const res = await fetch(`${base()}/api/v1/integrations/revenueos${path}`, {
      ...init,
      headers: { "X-RevenueOS-Key": key(), "Content-Type": "application/json", ...(init?.headers ?? {}) },
      cache: "no-store",
      signal: AbortSignal.timeout(answerMs),
    });
    const data = (await res.json().catch((e) => {
      if (isTimeout(e)) throw e;
      return {};
    })) as T & { error?: unknown };
    // 404 = no account yet, a normal answer.
    if (!res.ok && res.status !== 404) logToolFailure("whatsapp", path, res.status, data?.error);
    return { ok: res.ok, status: res.status, data };
  } catch (error) {
    logToolFailure("whatsapp", path, 0, error);
    const text = isTimeout(error) ? "The WhatsApp tool did not answer in time. Try again in a minute." : "WhatsApp tool unreachable";
    return { ok: false, status: 0, data: { error: text } as T };
  }
}

export type WaDeviceLite = { id: number; name: string; phone: string | null; status: string };

export type WaAccount = {
  /** The tool has an account for this project (created with the project's own credentials). */
  exists: boolean;
  /** null when the tool is unreachable or not configured — i.e. we genuinely don't know. */
  known: boolean;
  email: string | null;
  devices: WaDeviceLite[];
  connected: boolean;
  /** The tool did not answer now: this is its last answer, from this time. */
  asOf?: string;
  /** Why the tool refused to create the account (shown on the card), when it did. */
  error?: string | null;
};

/** The tool's create-account refusal in plain words. 403/409 = this email is already another project's account. */
export function waAccountError(status: number, error: unknown): string {
  if (status === 403 || status === 409) return "This login email already has a WhatsApp account from another project.";
  return `${typeof error === "string" && error ? error : "The WhatsApp tool refused to create the account"} (HTTP ${status}).`;
}

/** Live account + device status for the acknowledgement card. Never throws. */
export async function waAccount(clientRef: string, answerMs?: number): Promise<WaAccount> {
  const r = await waFetch<{ exists?: boolean; email?: string | null; devices?: WaDeviceLite[]; connected?: boolean }>(
    `/account?client_reference=${encodeURIComponent(clientRef)}`,
    undefined,
    answerMs
  );
  if (r.status === 404) return { exists: false, known: true, email: null, devices: [], connected: false };
  if (!r.ok) return { exists: false, known: false, email: null, devices: [], connected: false };
  return {
    exists: Boolean(r.data.exists),
    known: true,
    email: r.data.email ?? null,
    devices: r.data.devices ?? [],
    connected: Boolean(r.data.connected),
  };
}

/**
 * Ensure the project's account exists in the tool — created from the project's own email + password, the
 * same way Email/Calls auto-provision. Idempotent; returns the account + device status. Never throws.
 */
export async function waEnsureAccount(
  clientRef: string,
  email: string | null,
  password: string | null,
  answerMs?: number
): Promise<WaAccount> {
  const r = await waFetch<{ exists?: boolean; email?: string | null; devices?: WaDeviceLite[]; connected?: boolean }>(`/account`, {
    method: "POST",
    body: JSON.stringify({ client_reference: clientRef, email, password }),
  }, answerMs);
  if (r.ok) {
    return {
      exists: Boolean(r.data.exists),
      known: true,
      email: r.data.email ?? email ?? null,
      devices: r.data.devices ?? [],
      connected: Boolean(r.data.connected),
    };
  }
  // 0/503 = tool unreachable or not configured → we don't know. 4xx (e.g. missing creds) = known, not set up.
  const unreachable = r.status === 0 || r.status === 503;
  const error = unreachable ? null : waAccountError(r.status, (r.data as { error?: unknown }).error);
  return { exists: false, known: !unreachable, email: null, devices: [], connected: false, error };
}

export type WaDeviceState = { deviceId: number | null; status: string; qr: string | null; phone: string | null };

/** Start linking a new phone; returns the device id to poll. */
export async function waConnectDevice(clientRef: string): Promise<WaDeviceState> {
  const r = await waFetch<{ device_id?: number; status?: string }>(`/devices`, {
    method: "POST",
    body: JSON.stringify({ client_reference: clientRef }),
  });
  return { deviceId: r.ok ? r.data.device_id ?? null : null, status: r.ok ? r.data.status ?? "connecting" : "error", qr: null, phone: null };
}

/** One device's live status + QR (a data URL). */
export async function waDeviceState(clientRef: string, deviceId: number): Promise<WaDeviceState> {
  const r = await waFetch<{ device_id?: number; status?: string; qr?: string | null; phone?: string | null }>(
    `/devices/${deviceId}?client_reference=${encodeURIComponent(clientRef)}`
  );
  if (!r.ok) return { deviceId, status: "error", qr: null, phone: null };
  return { deviceId: r.data.device_id ?? deviceId, status: r.data.status ?? "connecting", qr: r.data.qr ?? null, phone: r.data.phone ?? null };
}

/** Send one test WhatsApp message from a connected device. Returns the tool's message or null on success. */
export async function waSendTest(
  clientRef: string,
  deviceId: number,
  phone: string,
  message: string
): Promise<{ ok: boolean; error?: string }> {
  const r = await waFetch<{ ok?: boolean; error?: string }>(`/devices/${deviceId}/test`, {
    method: "POST",
    body: JSON.stringify({ client_reference: clientRef, phone, message }),
  });
  if (r.ok && r.data.ok) return { ok: true };
  return { ok: false, error: r.data.error ?? (r.status === 0 ? "WhatsApp tool unreachable" : "Couldn't send the test message") };
}
