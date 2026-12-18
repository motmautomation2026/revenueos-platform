"use client";

import { ToolAccountCard } from "@/components/brain/tool-account-card";
import { ensurePseoAccount } from "@/app/(app)/projects/[id]/credentials/actions";

/** pSEO account row for the Credentials page (create/connect + link to the SEO Pages builder). */
export function PseoCredentialsCard({
  projectId,
  linked,
  accountEmail,
  login,
  clientReference,
}: {
  projectId: string;
  linked: boolean;
  accountEmail: string | null;
  login: string | null;
  clientReference: string | null;
}) {
  return (
    <ToolAccountCard
      linked={linked}
      accountEmail={accountEmail}
      login={login}
      clientReference={clientReference}
      builderHref={`/projects/${projectId}/execution/seo-pages`}
      builderLabel="Open SEO Pages builder"
      run={() => ensurePseoAccount({ projectId })}
    />
  );
}
