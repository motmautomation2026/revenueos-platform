// The Credentials tab in plain words: per ticked channel whether it can work, and why not. Pure, no React.

import type { MailboxView } from "@/lib/credentials";
import type { ToolAccountStatus } from "./account-status";
import type { CallerView } from "./caller";

export type Readiness = "ready" | "setup" | "problem" | "unknown";
export type ChannelReadiness = { state: Readiness; line: string };

export const READINESS_LABEL: Record<Readiness, string> = {
  ready: "Ready",
  setup: "Needs setup",
  problem: "Problem",
  unknown: "Could not be checked",
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A failed mailbox is a problem even while another one sends: it is part of what the plan counts on. */
export function emailReadiness(input: {
  mailboxes: Pick<MailboxView, "email" | "status" | "toolState">[];
  legacySender: string | null;
  blocked: boolean;
  reused: boolean;
}): ChannelReadiness {
  const by = (status: MailboxView["status"]) => input.mailboxes.filter((m) => m.status === status);
  const working = [...by("connected"), ...by("saved")];
  const failed = by("failed");
  // The email tool's own word on a mailbox that was connected before.
  const halted = by("connected").filter((m) => m.toolState && /^(Safety hold|Not connected)/.test(m.toolState));
  if (failed.length) {
    return {
      state: "problem",
      line: `${plural(failed.length, "mailbox does", "mailboxes do")} not work${working.length ? `, ${working.length} can send` : ""}`,
    };
  }
  if (halted.length) return { state: "problem", line: `${halted[0].email}: ${halted[0].toolState!.toLowerCase()}` };
  if (working.length) return { state: "ready", line: working.length === 1 ? working[0].email : `${working.length} mailboxes` };
  if (input.reused) return { state: "ready", line: "Uses another project's email account" };
  if (input.legacySender) return { state: "ready", line: input.legacySender };
  return { state: "setup", line: input.blocked ? "The customer's email is missing" : "No mailbox yet" };
}

/** The account itself is made by the first campaign, so "not created yet" is no reason to call it unfinished. */
export function callsReadiness(
  caller: Pick<CallerView, "ready" | "mode" | "did" | "existingReference">,
  account: Pick<ToolAccountStatus, "status"> | null
): ChannelReadiness {
  if (!caller.ready) return { state: "setup", line: "No number to call from yet" };
  if (account?.status === "error") return { state: "problem", line: "The calling account could not be set up" };
  return { state: "ready", line: caller.mode === "existing" ? "Uses another project's calling account" : `Calls from ${caller.did}` };
}

export function whatsappReadiness(
  hasReference: boolean,
  account: { known: boolean; connected: boolean; asOf?: string; devices: { name: string; phone: string | null; status: string }[] }
): ChannelReadiness {
  if (!hasReference) return { state: "setup", line: "Can be linked once execution has started" };
  // Only its last answer is known: not "Ready", nobody knows if the phone is still linked.
  if (account.asOf) return { state: "unknown", line: "The WhatsApp tool did not answer" };
  if (account.connected) {
    const phones = account.devices.filter((d) => d.status === "connected").map((d) => d.phone || d.name).filter(Boolean);
    return { state: "ready", line: phones.join(", ") || "Phone linked" };
  }
  return account.known ? { state: "setup", line: "No phone linked yet" } : { state: "unknown", line: "The WhatsApp tool did not answer" };
}

/** The mail server's refusal, said so that a person knows what to do; null when it is not one we know. */
export function mailboxProblem(error: string): string | null {
  if (/\b535\b|not accepted|authenticat|invalid (credentials|login)|username and password/i.test(error)) {
    return "The email address or the password was not accepted. Press Edit and enter the password again. Gmail and Microsoft 365 need an app password, not the normal one.";
  }
  if (/ENOTFOUND|getaddrinfo|timed? ?out|ECONNREFUSED|unreachable/i.test(error)) {
    return "The mail server could not be reached. Press Edit and check the server names.";
  }
  return null;
}

/** Why the email tool paused a mailbox and what to do about it. Its own words are shown under this. */
export function holdProblem(hold: { reason: string; resumeAt: string | null }): string {
  const release = "open this mailbox in the email tool and press \"Release and allow sending\".";
  if (hold.resumeAt) return "The mail provider's daily sending limit was reached. Nothing to do: it goes on by itself.";
  if (/bounce rate/i.test(hold.reason)) {
    return `Too many emails came back because the address is wrong. Check the list first, then ${release}`;
  }
  if (/looks blocked/i.test(hold.reason)) {
    return `Several companies refused its emails at once, so it may be blocked. Check that it can still send a normal email, then ${release}`;
  }
  if (/is blocking this mailbox/i.test(hold.reason)) {
    return `The mail provider blocks this mailbox. Log in at the provider and look for a warning, then ${release}`;
  }
  if (/resync/i.test(hold.reason)) return "The email tool is reading the inbox again. It goes on by itself when that is done.";
  return `The email tool paused it. When the reason below is solved, ${release}`;
}
