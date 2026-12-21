"use client";

import { ToolAccountCard } from "@/components/brain/tool-account-card";
import { ensurePseoAccount } from "@/app/(app)/projects/[id]/credentials/actions";

/** pSEO account row for the Credentials page (create/connect + link to the SEO Pages builder). */
export function PseoCredentialsCard({
  projectId,
  linked,
  accountEmail,
  login,
}: {
  projectId: string;
  linked: boolean;
  accountEmail: string | null;
  login: string | null;
}) {
  return (
    <ToolAccountCard
      linked={linked}
      accountEmail={accountEmail}
      login={login}
      builderHref={`/projects/${projectId}/execution/seo-pages`}
      builderLabel="Go to SEO Pages"
      run={() => ensurePseoAccount({ projectId })}
    />
  );
}
