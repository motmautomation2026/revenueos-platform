import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { KeyRound, Mail, MessageCircle, Phone, Globe, FileSearch } from "lucide-react";
import { requireProject } from "@/lib/auth";
import { StepPlaceholder } from "@/components/step-placeholder";
import { MailboxesCard } from "@/components/brain/mailboxes-card";
import { CallerCard } from "@/components/brain/caller-card";
import { AccountStatusCard } from "@/components/brain/account-status-card";
import { TestCallCard } from "@/components/brain/test-call-card";
import { EmailTestCard } from "@/components/brain/email-test-card";
import { ServiceCard, SubSection, type ServiceTone } from "@/components/brain/service-card";
import { ProjectPasswordCard } from "@/components/brain/project-password-card";
import { LandingCredentialsCard } from "@/components/brain/landing-credentials-card";
import { PseoCredentialsCard } from "@/components/brain/pseo-credentials-card";
import { loadCredentials, loadSendingLimits } from "@/lib/brain/credentials-store";
import { SendingLimitsCard } from "@/components/brain/sending-limits-card";
import { loadChannels } from "@/lib/brain/channels-store";
import { LANDING_CHANNEL } from "@/lib/checklist-channels";
import { loadPlanNeeds } from "@/lib/brain/request-store";
import { loadCaller } from "@/lib/brain/caller-store";
import { loadAccountStatus, type AccountStatusValue } from "@/lib/brain/account-status";
import { loadWaCredentials, loadWhatsApp } from "@/lib/brain/whatsapp";
import { waEnsureAccount } from "@/lib/brain/whatsapp-tool";
import { loadLandingPage } from "@/lib/brain/landingpage";
import { loadPseo } from "@/lib/brain/pseo";
import { brainCustomerFor } from "@/lib/brain/read";
import { WhatsAppLinkCard } from "../execution/whatsapp/link-card";

export const metadata: Metadata = { title: "Credentials" };

const WA_TOOL_URL = process.env.WHATSAPP_TOOL_URL ?? "https://revenueoswhatsapp.forgegrowth.agency";

/** Account-status value → header pill. */
function accountPill(status: AccountStatusValue): { label: string; tone: ServiceTone } {
  switch (status) {
    case "created":
      return { label: "Account created", tone: "ok" };
    case "reused":
      return { label: "Using existing", tone: "ok" };
    case "error":
      return { label: "Error", tone: "error" };
    default:
      return { label: "Not created yet", tone: "muted" };
  }
}

/** The project's sending credentials, one framed card per TICKED channel. Owner only. */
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
  const landingPseo = channels.includes(LANDING_CHANNEL);

  const blocked = credentials.reusedReference
    ? `This project uses an existing email account (${credentials.reusedReference}): add mailboxes on the project that owns it.`
    : !credentials.login
      ? "Add the client's email on the project's Edit page first: it is the email account's login."
      : null;

  // Account status (Email + Calls) comes from one read, used by both cards.
  const accountStatus = email || calls ? await loadAccountStatus(project.id) : null;
  const caller = calls ? await loadCaller(project.id, project.owner_id) : null;

  // WhatsApp: the same account check + QR flow as the WhatsApp page.
  const wa = whatsapp ? await loadWhatsApp(project.id) : null;
  let waCard: React.ReactNode = null;
  let waTone: { label: string; tone: ServiceTone } = { label: "Not linked", tone: "muted" };
  if (wa) {
    const creds = wa.clientReference ? await loadWaCredentials(project.id) : { email: null, password: null };
    const account = wa.clientReference
      ? await waEnsureAccount(wa.clientReference, creds.email, creds.password)
      : { exists: false, known: false, email: null, connected: false, devices: [] };
    waCard = <WhatsAppLinkCard projectId={project.id} account={account} toolUrl={WA_TOOL_URL} />;
    waTone = account.connected
      ? { label: "Phone connected", tone: "ok" }
      : account.known
        ? { label: "No phone linked", tone: "warn" }
        : { label: "Tool unreachable", tone: "muted" };
  }

  // Landing + pSEO (one shared reference + login).
  const [lp, ps, ref] = landingPseo
    ? await Promise.all([loadLandingPage(project.id), loadPseo(project.id), brainCustomerFor(project.id)])
    : [null, null, null];

  const sending = email || whatsapp ? await loadSendingLimits(project.id, wa?.clientReference ?? null) : null;

  // Email header pill: sending readiness first (a connected mailbox), else the account status.
  const hasConnectedMailbox = credentials.mailboxes.some((m) => m.status === "connected");
  const emailTone: { label: string; tone: ServiceTone } = hasConnectedMailbox
    ? { label: "Ready to send", tone: "ok" }
    : blocked
      ? { label: "Needs attention", tone: "warn" }
      : { label: "No mailbox yet", tone: "muted" };

  return (
    <div className="grid gap-6">
      <header className="grid gap-1">
        <h2 className="text-xl font-semibold tracking-tight">Credentials</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">
          The accounts your ticked channels send from — one card per service. Passwords are stored encrypted and never
          shown again. Fewer than the plan needs is fine: the plan uses what is connected.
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

      <ProjectPasswordCard projectId={project.id} login={credentials.login || null} />

      {email && (
        <ServiceCard icon={Mail} name="Email" description="Mailboxes emails are sent from." status={emailTone}>
          <SubSection step="Details" title="Sending mailboxes" hint="Who emails come from, and the writing style.">
            <MailboxesCard
              projectId={project.id}
              mailboxes={credentials.mailboxes}
              emailStyle={credentials.emailStyle}
              login={credentials.login}
              canConnect={credentials.emailTool}
              blocked={blocked}
              legacySender={credentials.legacySender}
            />
          </SubSection>
          {accountStatus?.available && (
            <SubSection step="Account" title="Tool account" hint="Whether the email account was created on the tool.">
              <AccountStatusCard projectId={project.id} status={accountStatus} only="email" />
            </SubSection>
          )}
          <SubSection step="Test" title="Verify sending" hint="Send a real test email to an address you type.">
            <EmailTestCard projectId={project.id} />
          </SubSection>
        </ServiceCard>
      )}

      {calls && (
        <ServiceCard icon={Phone} name="AI calls" description="The calling line and account." status={accountStatus ? accountPill(accountStatus.calls.status) : undefined}>
          {caller?.available && (
            <SubSection step="Details" title="Caller line" hint="The number this project's calls come from.">
              <CallerCard projectId={project.id} view={caller.view} />
            </SubSection>
          )}
          {accountStatus?.available && (
            <SubSection step="Account" title="Tool account" hint="Whether the calling account was created on the tool.">
              <AccountStatusCard projectId={project.id} status={accountStatus} only="calls" />
            </SubSection>
          )}
          {caller?.available && (
            <SubSection step="Test" title="Test call" hint="Dial a number you type to check the line and hear the agent.">
              <TestCallCard projectId={project.id} />
            </SubSection>
          )}
        </ServiceCard>
      )}

      {whatsapp && (
        <ServiceCard icon={MessageCircle} name="WhatsApp" description="The phone messages are sent from." status={waTone}>
          <SubSection step="Account" title="Connect a phone" hint="Scan the QR with WhatsApp to link this project's number.">
            {waCard}
          </SubSection>
        </ServiceCard>
      )}

      {landingPseo && (
        <>
          <ServiceCard
            icon={Globe}
            name="Landing Page"
            description="The account that builds and publishes landing pages."
            status={lp?.linked ? { label: "Account ready", tone: "ok" } : { label: "No account yet", tone: "muted" }}
          >
            <SubSection step="Account" title="Tool account" hint="Created from this project's email + password.">
              <LandingCredentialsCard
                projectId={project.id}
                linked={!!lp?.linked}
                accountEmail={lp?.accountEmail ?? null}
                login={credentials.login || null}
                clientReference={ref}
              />
            </SubSection>
          </ServiceCard>

          <ServiceCard
            icon={FileSearch}
            name="pSEO"
            description="The account that builds programmatic SEO pages."
            status={ps?.linked ? { label: "Account ready", tone: "ok" } : { label: "No account yet", tone: "muted" }}
          >
            <SubSection step="Account" title="Tool account" hint="Created from this project's email + password.">
              <PseoCredentialsCard
                projectId={project.id}
                linked={!!ps?.linked}
                accountEmail={ps?.accountEmail ?? null}
                login={credentials.login || null}
                clientReference={ref}
              />
            </SubSection>
          </ServiceCard>
        </>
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
    </div>
  );
}
