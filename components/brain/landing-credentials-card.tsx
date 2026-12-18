"use client";

import { ToolAccountCard } from "@/components/brain/tool-account-card";
import { ensureLandingAccount } from "@/app/(app)/projects/[id]/credentials/actions";

/** Landing Page account row for the Credentials page (create/connect + link to the builder). */
export function LandingCredentialsCard({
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
      builderHref={`/projects/${projectId}/execution/landing-page`}
      builderLabel="Open Landing Page builder"
      run={() => ensureLandingAccount({ projectId })}
    />
  );
}
