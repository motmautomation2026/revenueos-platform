"use client";

import { ToolAccountCard } from "@/components/brain/tool-account-card";
import { createEmailAccount } from "@/app/(app)/projects/[id]/credentials/actions";

/** Credentials > Email while the project has no email-tool account: make it by hand. */
export function EmailAccountCard({ projectId, login }: { projectId: string; login: string | null }) {
  return <ToolAccountCard linked={false} accountEmail={null} login={login} run={() => createEmailAccount({ projectId })} />;
}
