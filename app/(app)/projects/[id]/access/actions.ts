"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { requireProject } from "@/lib/auth";
import { addProjectMemberByEmail, removeProjectMember, type InviteOutcome, type ProjectRole } from "@/lib/project-access";

/** Only the project's owner (the admin who created it) may give or remove access. */
async function requireOwner(projectId: unknown) {
  if (typeof projectId !== "string") return null;
  const { user, project } = await requireProject(projectId);
  return project.owner_id === user.id ? { user, project } : null;
}

async function siteOrigin() {
  const h = await headers();
  const origin = h.get("origin");
  if (origin) return origin;
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto = h.get("x-forwarded-proto") ?? "http";
  return `${proto}://${host}`;
}

export async function giveAccess(
  projectId: unknown,
  email: unknown,
  role: unknown
): Promise<{ error?: string; invite?: InviteOutcome; already?: ProjectRole; changedFrom?: ProjectRole }> {
  const ctx = await requireOwner(projectId);
  if (!ctx) return { error: "Only the project owner can manage access." };
  if (typeof email !== "string") return { error: "Enter an email address." };
  const memberRole: ProjectRole = role === "client" ? "client" : "salesperson";

  const result = await addProjectMemberByEmail(ctx.project.id, ctx.user.id, email, memberRole, await siteOrigin());
  if (!result.ok) return { error: result.error };
  revalidatePath(`/projects/${ctx.project.id}/access`);
  const { invite, already, changedFrom } = result;
  return { invite, already, changedFrom };
}

export async function revokeAccess(projectId: unknown, userId: unknown): Promise<{ error?: string }> {
  const ctx = await requireOwner(projectId);
  if (!ctx) return { error: "Only the project owner can manage access." };
  if (typeof userId !== "string") return { error: "Invalid request." };

  const result = await removeProjectMember(ctx.project.id, userId);
  if (!result.ok) return { error: result.error };
  revalidatePath(`/projects/${ctx.project.id}/access`);
  return {};
}
