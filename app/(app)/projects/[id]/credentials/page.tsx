import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { KeyRound } from "lucide-react";
import { requireProject } from "@/lib/auth";
import { StepPlaceholder } from "@/components/step-placeholder";
import { MailboxesCard } from "@/components/brain/mailboxes-card";
import { CallerCard } from "@/components/brain/caller-card";
import { AccountStatusCard } from "@/components/brain/account-status-card";
import { TestCallCard } from "@/components/brain/test-call-card";
import { loadCredentials, loadSendingLimits } from "@/lib/brain/credentials-store";
import { SendingLimitsCard } from "@/components/brain/sending-limits-card";
import { loadChannels } from "@/lib/brain/channels-store";
import { loadPlanNeeds } from "@/lib/brain/request-store";
import { loadCaller } from "@/lib/brain/caller-store";
import { loadAccountStatus } from "@/lib/brain/account-status";
import { loadWaCredentials, loadWhatsApp } from "@/lib/brain/whatsapp";
import { waEnsureAccount } from "@/lib/brain/whatsapp-tool";
import { WhatsAppLinkCard } from "../execution/whatsapp/link-card";

export const metadata: Metadata = { title: "Credentials" };

const WA_TOOL_URL = process.env.WHATSAPP_TOOL_URL ?? "https://revenueoswhatsapp.forgegrowth.agency";

/** The project's sending credentials, one card per TICKED channel. Owner only. */
export default async function CredentialsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { project, user } = await requireProject(id);
  if (project.owner_id !== user.id) notFound();

  const [credentials, { channels }, needs] = await Promise.all([
    loadCredentials(project.id),
    loadChannels(project.id),
    loadPlanNeeds(project.id),
  ]);

  if (!credentials.available || !credentials.configured) {
    return (
      <StepPlaceholder icon={KeyRound} title="Credentials not configured">
        {!credentials.available
          ? "The database update that adds them has not been applied: supabase/migrations/0023_project_credentials.sql."
          : "The server has no CREDENTIALS_KEY. Until it is set, the Email and Calls pages keep working as before."}
      </StepPlaceholder>
    );
  }

  const email = channels.includes("Email");
  const whatsapp = channels.includes("WhatsApp");
  const calls = channels.includes("AI calls");

  const blocked = credentials.reusedReference
    ? `This project uses an existing email account (${credentials.reusedReference}): add mailboxes on the project that owns it.`
    : !credentials.login
      ? "Add the client's email on the project's Edit page first: it is the email account's login."
      : null;

  const [caller, callsStatus] = calls
    ? await Promise.all([loadCaller(project.id, project.owner_id), loadAccountStatus(project.id)])
    : [null, null];

  let waCard: React.ReactNode = null;
  const wa = whatsapp ? await loadWhatsApp(project.id) : null;
  const sending = email || whatsapp ? await loadSendingLimits(project.id, wa?.clientReference ?? null) : null;
  if (wa) {
    // The same account check and QR flow as the WhatsApp page.
    const creds = wa.clientReference ? await loadWaCredentials(project.id) : { email: null, password: null };
    const account = wa.clientReference
      ? await waEnsureAccount(wa.clientReference, creds.email, creds.password)
      : { exists: false, known: false, email: null, connected: false, devices: [] };
    waCard = <WhatsAppLinkCard projectId={project.id} account={account} toolUrl={WA_TOOL_URL} />;
  }

  return (
    <div className="grid gap-6">
      <header className="grid gap-1">
        <h2 className="text-xl font-semibold tracking-tight">Credentials</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">
          The accounts your ticked channels send from. Passwords are stored encrypted and never shown again. Fewer than
          the plan needs is fine: the plan uses what is connected.
        </p>
        {needs && (needs.lines.length > 0 || needs.stale) && (
          <p role="status" className="max-w-3xl text-sm">
            {needs.lines.length > 0 && (
              <>
                <span className="font-medium">Your plan needs</span> {needs.lines.join(", ")}.{" "}
                <span className="text-muted-foreground">Advice only: the plan runs with what is connected.</span>
              </>
            )}
            {needs.stale && <span className="text-muted-foreground"> Updating after your last change…</span>}
          </p>
        )}
      </header>

      {email && (
        <MailboxesCard
          projectId={project.id}
          mailboxes={credentials.mailboxes}
          emailStyle={credentials.emailStyle}
          login={credentials.login}
          canConnect={credentials.emailTool}
          blocked={blocked}
          legacySender={credentials.legacySender}
        />
      )}

      {whatsapp && (
        <section aria-label="WhatsApp" className="grid gap-3">
          <h3 className="font-semibold">WhatsApp</h3>
          {waCard}
        </section>
      )}

      {sending?.available && (
        <SendingLimitsCard
          projectId={project.id}
          limits={sending.limits}
          email={sending.email}
          whatsapp={sending.whatsapp}
          showEmail={email}
          showWhatsApp={whatsapp}
        />
      )}

      {calls && caller && (
        <section aria-label="AI calls" className="grid gap-3">
          <h3 className="font-semibold">AI calls</h3>
          {caller.available && <CallerCard projectId={project.id} view={caller.view} />}
          {callsStatus?.available && <AccountStatusCard projectId={project.id} status={callsStatus} only="calls" />}
          {caller.available && <TestCallCard projectId={project.id} />}
        </section>
      )}
    </div>
  );
}
