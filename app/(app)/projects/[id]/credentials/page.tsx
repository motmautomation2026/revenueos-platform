import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CircleCheck, FileSearch, Gauge, Globe, KeyRound, Mail, MessageCircle, Phone } from "lucide-react";
import { requireProject } from "@/lib/auth";
import { StepPlaceholder } from "@/components/step-placeholder";
import { MailboxesCard } from "@/components/brain/mailboxes-card";
import { CallerCard } from "@/components/brain/caller-card";
import { AccountStatusCard } from "@/components/brain/account-status-card";
import { TestCallCard } from "@/components/brain/test-call-card";
import { EmailTestCard } from "@/components/brain/email-test-card";
import { ServiceRow } from "@/components/brain/service-card";
import { Notice, ToolHeader } from "@/components/brain/tool-page";
import { ProjectPasswordCard } from "@/components/brain/project-password-card";
import { LandingCredentialsCard } from "@/components/brain/landing-credentials-card";
import { EmailAccountCard } from "@/components/brain/email-account-card";
import { ToolAccountsStarter } from "@/components/brain/tool-accounts-starter";
import { PseoCredentialsCard } from "@/components/brain/pseo-credentials-card";
import { loadCredentials, loadSendingLimits } from "@/lib/brain/credentials-store";
import { SendingLimitsCard } from "@/components/brain/sending-limits-card";
import { loadChannels } from "@/lib/brain/channels-store";
import { LANDING_CHANNEL } from "@/lib/checklist-channels";
import { loadPlanNeeds } from "@/lib/brain/request-store";
import { loadCaller } from "@/lib/brain/caller-store";
import { loadAccountStatus } from "@/lib/brain/account-status";
import { loadWhatsApp } from "@/lib/brain/whatsapp";
import { projectWaAccount } from "@/lib/brain/whatsapp-account";
import { DetachButton } from "@/components/brain/detach-button";
import type { DetachTool } from "@/lib/brain/detach";
import { detachable } from "@/lib/brain/detach-store";
import { loadDetached } from "@/lib/brain/detached";
import { loadLandingPage } from "@/lib/brain/landingpage";
import { loadPseo } from "@/lib/brain/pseo";
import { callsReadiness, emailReadiness, whatsappReadiness, type ChannelReadiness } from "@/lib/brain/credentials-view";
import { effectiveLimit } from "@/lib/sending-limits";
import { WhatsAppLinkCard } from "../execution/whatsapp/link-card";

export const metadata: Metadata = { title: "Credentials" };

const WA_TOOL_URL = process.env.WHATSAPP_TOOL_URL ?? "https://revenueoswhatsapp.forgegrowth.agency";

/** The project's sending credentials: a row per TICKED channel with how it stands, then the settings. Owner only. */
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
    ? `This project sends through another project's email account (${credentials.reusedReference}). Add mailboxes there.`
    : !credentials.login
      ? "Add the customer's email on the project's Edit page first: it is the email account's login."
      : null;

  const [accountStatus, caller, wa, lp, ps, detached] = await Promise.all([
    email || calls ? loadAccountStatus(project.id) : null,
    calls ? loadCaller(project.id, project.owner_id) : null,
    // WhatsApp: the same account check + QR flow as the WhatsApp page.
    whatsapp ? loadWhatsAppAccount(project.id) : null,
    landingPseo ? loadLandingPage(project.id) : null,
    landingPseo ? loadPseo(project.id) : null,
    loadDetached(project.id).catch(() => null),
  ]);
  // Only when really read as missing: an unreadable table is not "no account".
  const missing = (tool: { linked: boolean; readFailed?: boolean } | null) => !!tool && !tool.linked && !tool.readFailed;
  // Not for a project still on its old checklist sender: there Test & connect makes it (ensureEmailAccount).
  const usedBy = (tool: "email" | "calls") => ["created", "reused"].includes(accountStatus?.[tool].status ?? "");
  const emailMade = credentials.accountMade || usedBy("email");
  const emailMissing = email && !emailMade && !credentials.legacySender && credentials.emailTool;
  const makeAccounts = !!credentials.login && ((missing(lp) && !detached?.tools.landing) || (missing(ps) && !detached?.tools.seo) || (emailMissing && !detached?.tools.email));
  // Only accounts that are there and the project's own, and only in a tool that can do it.
  const own: [DetachTool, boolean][] = [
    ["email", email && emailMade && !credentials.reusedReference],
    ["calls", !!caller && caller.view.mode !== "existing" && usedBy("calls")],
    ["whatsapp", !!wa?.account.exists],
    ["landing", !!lp?.linked],
    ["seo", !!ps?.linked],
  ];
  const canDetach = detached?.available ? await detachable(own.filter(([, made]) => made).map(([tool]) => tool)) : new Set<DetachTool>();
  const account = (tool: DetachTool, made: boolean, notYet = "No account yet") => ({
    made,
    text: made ? "Account created by Brain" : detached?.tools[tool] ? "Account detached" : notYet,
    action: made && canDetach.has(tool) ? <DetachButton projectId={project.id} tool={tool} /> : undefined,
  });
  const shared = { made: true, text: "Uses another project's account" };
  const sending = email || whatsapp ? await loadSendingLimits(project.id, wa?.reference ?? null) : null;

  const emailStatus = emailReadiness({
    mailboxes: credentials.mailboxes,
    legacySender: credentials.legacySender,
    blocked: !!blocked,
    reused: !!credentials.reusedReference,
  });
  const callsStatus = caller?.available ? callsReadiness(caller.view, accountStatus?.calls ?? null) : null;
  const waStatus = wa ? whatsappReadiness(!!wa.reference, wa.account) : null;
  const toolStatus = ({ linked, readFailed }: { linked: boolean; readFailed?: boolean }): ChannelReadiness =>
    readFailed ? { state: "unknown", line: "Could not be read just now. Reload in a minute." } : linked ? { state: "ready", line: "Nothing more to set up" } : { state: "setup", line: "Needs its account" };

  const shown = [
    email && { name: "Email", ...emailStatus },
    callsStatus && { name: "AI calls", ...callsStatus },
    waStatus && { name: "WhatsApp", ...waStatus },
    lp && { name: "Landing Page", ...toolStatus(lp) },
    ps && { name: "SEO Pages", ...toolStatus(ps) },
  ].filter((c) => !!c);
  const open = shown.filter((c) => c.state === "setup" || c.state === "problem");

  // Whatever is broken, else the first thing to set up: one step at a time on a new project.
  const startOpen = (name: string) => open.some((c) => c.name === name && c.state === "problem") || open[0]?.name === name;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
      <ToolHeader title="Credentials">
        What your messages and calls are sent from. Passwords are stored encrypted and never shown again.
      </ToolHeader>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 empty:hidden">
        {open.length > 0 ? (
          <Notice title={`${list(open.map((c) => c.name))} ${open.length === 1 ? "needs" : "need"} your attention`}>
            {open.length < shown.length ? "Everything else keeps working in the meantime." : "Finish at least one channel, so that something can be sent."}
          </Notice>
        ) : (
          shown.length > 0 &&
          shown.every((c) => c.state === "ready") && (
            <p className="flex items-center gap-2 text-sm font-medium">
              <CircleCheck className="size-4 text-emerald-700" aria-hidden />
              Everything is set up.
            </p>
          )
        )}
        {makeAccounts && <ToolAccountsStarter projectId={project.id} />}
        {needs && (needs.lines.length > 0 || needs.stale) && (
          <p role="status" className="max-w-[75ch] text-sm">
            {needs.lines.length > 0 && (
              <>
                To reach this month&apos;s target your plan could use{" "}
                <span className="font-medium">{needs.lines.join(", ")}</span>.{" "}
                <span className="text-muted-foreground">This is advice: the plan also runs with what is connected.</span>
              </>
            )}
            {needs.stale && <span className="text-muted-foreground"> Updating after your last change…</span>}
          </p>
        )}
      </div>

      <section aria-labelledby="channels" className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <h3 id="channels" className="text-base font-semibold">
          Your channels
        </h3>
        <div className="divide-y overflow-hidden rounded-xl border">
          {email && (
            <ServiceRow icon={<Mail />} name="Email" status={emailStatus} account={credentials.reusedReference ? shared : account("email", emailMade)} startOpen={startOpen("Email")}>
              {emailMissing && <EmailAccountCard projectId={project.id} login={credentials.login || null} />}
              <MailboxesCard
                projectId={project.id}
                mailboxes={credentials.mailboxes}
                emailStyle={credentials.emailStyle}
                canConnect={credentials.emailTool}
                blocked={blocked}
                legacySender={credentials.legacySender}
              />
              {emailStatus.state !== "setup" && <EmailTestCard projectId={project.id} />}
              {accountStatus?.available && accountStatus.email.status !== "unknown" && (
                <div className="border-t pt-4">
                  <AccountStatusCard projectId={project.id} status={accountStatus} only="email" />
                </div>
              )}
            </ServiceRow>
          )}

          {caller && callsStatus && (
            <ServiceRow
              icon={<Phone />}
              name="AI calls"
              status={callsStatus}
              account={caller.view.mode === "existing" ? shared : account("calls", usedBy("calls"), "Account is created with the first test call or campaign")}
              startOpen={startOpen("AI calls")}
            >
              <CallerCard projectId={project.id} view={caller.view} />
              {caller.view.ready && (
                <div className="grid grid-cols-[minmax(0,1fr)] gap-3 border-t pt-4">
                  <h4 className="text-sm font-medium">Make a test call</h4>
                  <TestCallCard projectId={project.id} />
                </div>
              )}
              {accountStatus?.available && (
                <div className="border-t pt-4">
                  <AccountStatusCard projectId={project.id} status={accountStatus} only="calls" />
                </div>
              )}
            </ServiceRow>
          )}

          {wa && waStatus && (
            <ServiceRow icon={<MessageCircle />} name="WhatsApp" status={waStatus} account={wa.account.known ? account("whatsapp", wa.account.exists) : undefined} startOpen={startOpen("WhatsApp")}>
              {wa.reference ? (
                <WhatsAppLinkCard projectId={project.id} account={wa.account} toolUrl={WA_TOOL_URL} />
              ) : (
                <p className="text-sm">Start execution on the Dashboard first. Then you can link the phone here.</p>
              )}
            </ServiceRow>
          )}

          {lp && (
            <ServiceRow icon={<Globe />} name="Landing Page" status={toolStatus(lp)} account={lp.readFailed ? undefined : account("landing", lp.linked)} startOpen={startOpen("Landing Page")}>
              <LandingCredentialsCard
                projectId={project.id}
                linked={lp.linked}
                accountEmail={lp.accountEmail}
                login={credentials.login || null}
              />
            </ServiceRow>
          )}

          {ps && (
            <ServiceRow icon={<FileSearch />} name="SEO Pages" status={toolStatus(ps)} account={ps.readFailed ? undefined : account("seo", ps.linked)} startOpen={startOpen("SEO Pages")}>
              <PseoCredentialsCard
                projectId={project.id}
                linked={ps.linked}
                accountEmail={ps.accountEmail}
                login={credentials.login || null}
              />
            </ServiceRow>
          )}
        </div>
      </section>

      <section aria-labelledby="settings" className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <h3 id="settings" className="text-base font-semibold">
          Settings
        </h3>
        <div className="divide-y overflow-hidden rounded-xl border">
          {sending?.available && (
            <ServiceRow
              icon={<Gauge />}
              name="Sending limits"
              line={[
                email && `${sending.email.perDay} emails per mailbox`,
                whatsapp && `${effectiveLimit(sending.limits.whatsapp_per_phone_day, sending.whatsapp)} WhatsApp messages per phone`,
              ]
                .filter(Boolean)
                .join(" and ")
                .concat(" a day")}
            >
              <SendingLimitsCard
                projectId={project.id}
                limits={sending.limits}
                email={sending.email}
                whatsapp={sending.whatsapp}
                showEmail={email}
                showWhatsApp={whatsapp}
              />
            </ServiceRow>
          )}
          <ServiceRow icon={<KeyRound />} name="Login and password" line={credentials.login || "The customer's email is missing"}>
            <ProjectPasswordCard projectId={project.id} login={credentials.login || null} />
          </ServiceRow>
        </div>
      </section>
    </div>
  );
}

/** "Email, AI calls and WhatsApp" */
const list = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]);

async function loadWhatsAppAccount(projectId: string) {
  const { clientReference: reference } = await loadWhatsApp(projectId);
  if (!reference) return { reference, account: { exists: false, known: false, email: null, connected: false, devices: [] } };
  return { reference, account: await projectWaAccount(projectId, reference) };
}
