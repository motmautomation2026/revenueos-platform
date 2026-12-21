"use client";

import { ToolAccountCard } from "@/components/brain/tool-account-card";
import { ensureLandingAccount } from "@/app/(app)/projects/[id]/credentials/actions";

/** Landing Page account row for the Credentials page (create/connect + link to the builder). */
export function LandingCredentialsCard({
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
      builderHref={`/projects/${projectId}/execution/landing-page`}
      builderLabel="Go to Landing Page"
      run={() => ensureLandingAccount({ projectId })}
    />
  );
}
