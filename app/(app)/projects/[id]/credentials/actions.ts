"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireProject } from "@/lib/auth";
import { mailboxSchema } from "@/lib/credentials";
import { SENDER_STYLE } from "@/lib/checklist-sender";
import { removeMailbox, saveEmailStyle, saveSendingLimits, testAndConnectMailbox } from "@/lib/brain/credentials-store";
import { sendingLimitsSchema } from "@/lib/sending-limits";

// The Credentials tab: owner only. Passwords come in here and go only to the encrypted store and the email tool.

type Result = { ok: true; message: string } | { ok: false; error: string };

async function ownedProject(projectId: string) {
  const { user, project } = await requireProject(projectId);
  return project.owner_id === user.id ? { user, project } : null;
}

const NOT_OWNER: Result = { ok: false, error: "Only the project owner can change credentials." };

/** Test & connect a mailbox (new, or `id` to edit one: an empty password keeps the saved one). */
export async function connectMailbox(input: unknown): Promise<Result> {
  const id = (input as { id?: unknown } | null)?.id;
  const parsed = z
    .object({ projectId: z.uuid(), id: z.uuid().optional(), mailbox: mailboxSchema(typeof id !== "string") })
    .safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const owned = await ownedProject(parsed.data.projectId);
  if (!owned) return NOT_OWNER;
  const result = await testAndConnectMailbox(owned.project.id, owned.user.id, parsed.data.mailbox, parsed.data.id);
  if (result.ok) revalidatePath(`/projects/${owned.project.id}`, "layout");
  return result;
}

export async function disconnectMailbox(input: unknown): Promise<Result> {
  const parsed = z.object({ projectId: z.uuid(), id: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const owned = await ownedProject(parsed.data.projectId);
  if (!owned) return NOT_OWNER;
  const result = await removeMailbox(owned.project.id, owned.user.id, parsed.data.id);
  if (result.ok) revalidatePath(`/projects/${owned.project.id}`, "layout");
  return result;
}

export async function chooseEmailStyle(input: unknown): Promise<Result> {
  const parsed = z
    .object({ projectId: z.uuid(), style: z.enum(Object.values(SENDER_STYLE) as [string, ...string[]]) })
    .safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const owned = await ownedProject(parsed.data.projectId);
  if (!owned) return NOT_OWNER;
  const result = await saveEmailStyle(owned.project.id, parsed.data.style as (typeof SENDER_STYLE)[keyof typeof SENDER_STYLE]);
  if (result.ok) revalidatePath(`/projects/${owned.project.id}`, "layout");
  return result;
}

/** The owner's Sending limits (email per mailbox per day, WhatsApp per phone per day, skip warm-up). */
export async function saveLimits(input: unknown): Promise<Result> {
  const parsed = z.object({ projectId: z.uuid(), limits: sendingLimitsSchema }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Enter whole numbers within the allowed range." };
  const owned = await ownedProject(parsed.data.projectId);
  if (!owned) return NOT_OWNER;
  const result = await saveSendingLimits(owned.project.id, parsed.data.limits);
  if (result.ok) revalidatePath(`/projects/${owned.project.id}`, "layout");
  return result;
}
