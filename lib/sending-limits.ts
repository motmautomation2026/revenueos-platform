import { z } from "zod";
import CONFIG from "../brain/sending_limits.json";

// The owner's Sending limits (Credentials tab, revenueos_projects.sending_limits, 0024). Defaults and the tools'
// fallback ceilings come from brain/sending_limits.json: the same file the Brain reads, so no number lives here.
// WhatsApp: the Brain plans at the lower of the owner's setting and the tool's ceiling (weekly/caps.py). Email: the
// Brain plans with the email tool's own per-mailbox cap only; email_per_mailbox_day is kept in saved data but unused.

export type SendingLimits = { email_per_mailbox_day: number; whatsapp_per_phone_day: number; skip_warmup: boolean };

export const LIMIT_DEFAULTS: SendingLimits = CONFIG.owner_defaults;
const MAX = CONFIG.owner_max;

export const sendingLimitsSchema = z.object({
  email_per_mailbox_day: z.number().int().min(0).max(MAX.email_per_mailbox_day),
  whatsapp_per_phone_day: z.number().int().min(0).max(MAX.whatsapp_per_phone_day),
  skip_warmup: z.boolean(),
});

/** A saved value over the defaults; anything missing or invalid = the default (as brain/sending_limits.owner_limits). */
export function readLimits(saved: unknown): SendingLimits {
  const out = { ...LIMIT_DEFAULTS };
  if (!saved || typeof saved !== "object") return out;
  const value = saved as Record<string, unknown>;
  for (const key of ["email_per_mailbox_day", "whatsapp_per_phone_day"] as const) {
    const n = value[key];
    if (typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MAX[key]) out[key] = n;
  }
  if (typeof value.skip_warmup === "boolean") out.skip_warmup = value.skip_warmup;
  return out;
}

/** The tool's ceiling per day, or the config fallback when it could not be read (`fromTool` false: the card says so). */
export type Ceiling = { perDay: number; fromTool: boolean };

/** Email: the tightest daily_cap of the project's mailboxes (brain_email_mailboxes, 0024); none read = the fallback. */
export function emailCeiling(caps: (number | null | undefined)[] | null): Ceiling {
  const read = (caps ?? []).filter((n): n is number => typeof n === "number" && n > 0);
  return read.length ? { perDay: Math.min(...read), fromTool: true } : { perDay: CONFIG.tool_fallback.email_per_mailbox_day, fromTool: false };
}

/** WhatsApp: the devices' own limit per 25 h as a day (50 -> 48; whatsapp_devices.daily_limit, 0 = not set). */
export function whatsappCeiling(limits25h: (number | null | undefined)[] | null): Ceiling {
  const read = (limits25h ?? []).filter((n): n is number => typeof n === "number" && n > 0);
  const perDay = (n: number) => Math.floor((n * 24) / CONFIG.whatsapp.window_hours);
  return read.length
    ? { perDay: perDay(Math.min(...read)), fromTool: true }
    : { perDay: perDay(CONFIG.tool_fallback.whatsapp_per_phone_25h), fromTool: false };
}

/** What the Brain plans with: the lower of the owner's setting and the tool's ceiling. */
export const effectiveLimit = (owner: number, ceiling: Ceiling) => Math.min(owner, ceiling.perDay);
