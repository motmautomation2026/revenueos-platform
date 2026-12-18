"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, ExternalLink, Loader2, Plug, RefreshCw, Rocket, ShieldCheck, Sparkles, TriangleAlert, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  connectLandingTarget,
  connectPublishTarget,
  createPseoOnLanding,
  createPseoProject,
  ensurePseoAccount,
  generatePseoPlan,
  pollPseoEntry,
  publishPseoEntry,
  verifyPublishTarget,
} from "./actions";
import type { PseoLandingOption, PseoPublishTarget } from "@/lib/brain/pseo";

const buttonClass =
  "inline-flex items-center gap-1.5 rounded-lg border bg-background px-3 py-1.5 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60";
const primaryButton =
  "inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60";
const inputClass =
  "rounded-lg border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

/** Shown when the project has no pSEO account linked yet — one click, reusing the project creds. */
export function SetupPseoAccount({ projectId, toolUrl }: { projectId: string; toolUrl: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const setup = () => {
    setError(null);
    startTransition(async () => {
      const r = await ensurePseoAccount({ projectId });
      if (r.ok) router.refresh();
      else setError(r.error);
    });
  };

  return (
    <div className="grid gap-3 rounded-xl border border-amber-500/50 bg-amber-500/5 p-4">
      <div className="flex items-center gap-2">
        <TriangleAlert className="size-4 text-amber-700" aria-hidden />
        <span className="font-semibold">Set up the SEO Pages account</span>
      </div>
      <p className="text-sm text-muted-foreground">
        It uses this project&apos;s own email &amp; password — the same credentials as Email, Calls and Landing Page —
        so there is nothing new to create. Set it up once, then add a site below.
      </p>
      <button type="button" onClick={setup} disabled={pending} className={cn(primaryButton, "w-fit")}>
        {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Rocket className="size-4" aria-hidden />}
        Create account
      </button>
      {error && (
        <p className="flex items-center gap-2 text-sm text-destructive">
          <XCircle className="size-4 shrink-0" aria-hidden /> {error}
        </p>
      )}
      <a href={toolUrl} target="_blank" rel="noreferrer" className={cn(buttonClass, "w-fit")}>
        Open SEO Pages tool <ExternalLink className="size-3.5" aria-hidden />
      </a>
    </div>
  );
}

/**
 * Add an SEO site. Primary path: build onto a landing page published here — one click wires the
 * whole thing (create + connect GitHub publishing + deploy slug), nothing to type. Fallback: paste
 * any other website URL (the customer's own live site), which creates the site only; publishing is
 * then connected per-site below.
 */
export function CreatePseoProject({
  projectId,
  accountEmail,
  landings,
  prefill,
}: {
  projectId: string;
  accountEmail: string | null;
  landings: PseoLandingOption[];
  /** Defaults pulled from the project (lib/brain/builder-prefill): the owner can still edit them. */
  prefill?: { companyName: string; websiteUrl: string };
}) {
  const router = useRouter();
  const hasLandings = landings.length > 0;
  const [mode, setMode] = useState<"landing" | "url">(hasLandings ? "landing" : "url");
  const [landingId, setLandingId] = useState(landings[0]?.id ?? "");
  const [websiteUrl, setWebsiteUrl] = useState(prefill?.websiteUrl ?? "");
  const [companyName, setCompanyName] = useState(prefill?.companyName ?? "");
  const [aiProvider, setAiProvider] = useState("openai");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  const submit = () => {
    setError(null);
    setWarnings([]);
    startTransition(async () => {
      const r =
        mode === "landing"
          ? await createPseoOnLanding({ projectId, landingId, aiProvider })
          : await createPseoProject({ projectId, websiteUrl, companyName, aiProvider });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setWebsiteUrl("");
      setCompanyName("");
      setWarnings(r.warnings);
      router.refresh();
    });
  };

  return (
    <div className="grid gap-4 rounded-xl border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden />
        <span className="font-semibold">Add an SEO site</span>
        {accountEmail && <span className="text-sm text-muted-foreground">· {accountEmail}</span>}
      </div>

      {mode === "landing" ? (
        <>
          <p className="text-sm text-muted-foreground">
            Build SEO pages onto a <span className="font-medium text-foreground">landing page you published here</span>. The
            pages are committed to the landing&apos;s own site and go live under its domain — no hosting or credentials to set
            up. Publishing is wired automatically.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">
              <span className="font-medium">Landing page</span>
              <select value={landingId} onChange={(e) => setLandingId(e.target.value)} className={inputClass}>
                {landings.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.companyName || l.id} — {l.liveUrl.replace(/^https?:\/\//, "")}
                  </option>
                ))}
              </select>
              <span className="text-xs text-muted-foreground">We read this site, then plan and publish keyword pages onto it.</span>
            </label>
            <label className="grid gap-1 text-sm">
              <span className="font-medium">AI provider</span>
              <select value={aiProvider} onChange={(e) => setAiProvider(e.target.value)} className={inputClass}>
                <option value="openai">OpenAI</option>
                <option value="claude">Claude</option>
              </select>
              <span className="text-xs text-muted-foreground">Writes the pages. Pick the one whose API key is set on the tool.</span>
            </label>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Build SEO pages onto an existing website — the customer&apos;s own live site. Paste its URL; we read it, then you
            plan pages below. You&apos;ll connect publishing for it from the Publishing card.
          </p>
          {hasLandings && (
            <p className="flex items-start gap-1.5 rounded-lg bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-500">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              Pages only confirm as <span className="font-medium">Live</span> when they&apos;re published onto the exact domain
              you enter here. If you&apos;ll publish onto a landing page you built here, use{" "}
              <span className="font-medium">Build onto a landing page instead</span> — it wires everything and avoids a
              domain mismatch.
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">
              <span className="font-medium">Website URL</span>
              <input
                value={websiteUrl}
                onChange={(e) => setWebsiteUrl(e.target.value)}
                placeholder="https://acme.com"
                className={inputClass}
              />
            </label>
            <label className="grid gap-1 text-sm">
              <span className="font-medium">
                Company name <span className="text-muted-foreground">(optional)</span>
              </span>
              <input
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                placeholder="Acme Corp"
                className={inputClass}
              />
            </label>
            <label className="grid gap-1 text-sm">
              <span className="font-medium">AI provider</span>
              <select value={aiProvider} onChange={(e) => setAiProvider(e.target.value)} className={inputClass}>
                <option value="openai">OpenAI</option>
                <option value="claude">Claude</option>
              </select>
              <span className="text-xs text-muted-foreground">Writes the pages. Pick the one whose API key is set on the tool.</span>
            </label>
          </div>
        </>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={submit}
          disabled={pending || (mode === "landing" && !landingId)}
          className={cn(primaryButton, "w-fit")}
        >
          {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Rocket className="size-4" aria-hidden />}
          Add site
        </button>
        {hasLandings && (
          <button
            type="button"
            onClick={() => {
              setMode((m) => (m === "landing" ? "url" : "landing"));
              setError(null);
              setWarnings([]);
            }}
            className="text-sm text-primary hover:underline"
          >
            {mode === "landing" ? "Use another website URL instead" : "Build onto a landing page instead"}
          </button>
        )}
      </div>
      {error && (
        <p className="flex items-center gap-2 text-sm text-destructive">
          <XCircle className="size-4 shrink-0" aria-hidden /> {error}
        </p>
      )}
      {warnings.length > 0 && (
        <ul className="grid gap-1 text-xs text-amber-700 dark:text-amber-500">
          {warnings.map((w, i) => (
            <li key={i} className="flex items-start gap-1.5">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {w}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Generate the keyword plan for one pSEO site. */
export function GeneratePlanButton({
  projectId,
  targetProjectId,
  hasPlan,
}: {
  projectId: string;
  targetProjectId: string;
  hasPlan: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const run = () => {
    setError(null);
    startTransition(async () => {
      const r = await generatePseoPlan({ projectId, targetProjectId });
      if (r.ok) router.refresh();
      else setError(r.error);
    });
  };

  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" onClick={run} disabled={pending} className={cn(buttonClass)}>
        {pending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Sparkles className="size-3.5" aria-hidden />}
        {hasPlan ? "Plan more pages" : "Generate plan"}
      </button>
      {error && <span className="text-xs text-destructive">{error}</span>}
    </span>
  );
}

// Per-method config fields. `secret: true` is the credential (sent as `token`,
// stored encrypted by the tool); everything else goes in `config`.
type Field = { key: string; label: string; placeholder?: string; secret?: boolean; optional?: boolean; hint?: string };
const METHODS: { value: string; label: string; blurb: string; fields: Field[] }[] = [
  {
    value: "github",
    label: "GitHub repo",
    blurb:
      "Commit pages into the site's repo. For a landing page we host, add its deploy slug so we redeploy it after each commit; otherwise it goes live only if the repo auto-deploys.",
    fields: [
      { key: "owner", label: "Owner / org", placeholder: "revenueos-sites" },
      { key: "repo", label: "Repository", placeholder: "client-acme" },
      { key: "branch", label: "Branch", placeholder: "main", optional: true },
      { key: "pseoOutputFolder", label: "Output folder", placeholder: "pseo-pages", optional: true },
      { key: "deploySlug", label: "VPS deploy slug", placeholder: "acme", optional: true, hint: "The landing page's id — set it to redeploy our VPS after each commit." },
      { key: "deployAppDir", label: "Build sub-directory", placeholder: "(repo root)", optional: true, hint: "Leave blank for a repo-root static site." },
      { key: "token", label: "GitHub token", secret: true, hint: "A token with write (push) access to this repo." },
    ],
  },
  {
    value: "vps",
    label: "Our VPS (SFTP)",
    blurb: "Write pages over SFTP into a site whose files are served directly (not rebuilt from git on deploy).",
    fields: [
      { key: "sshHost", label: "SSH host", placeholder: "srv.forgegrowth.agency" },
      { key: "sshUsername", label: "SSH username", placeholder: "deploy" },
      { key: "remotePath", label: "Served folder (absolute path)", placeholder: "/var/www/<site>/pseo-pages" },
      { key: "pageUrlTemplate", label: "Public URL template", placeholder: "https://<site>/{slug}", hint: "Must contain {slug}." },
      { key: "hostKeyFingerprint", label: "Host key fingerprint", placeholder: "SHA256:…", hint: "ssh-keyscan <host> | ssh-keygen -lf -" },
      { key: "token", label: "SSH private key", secret: true, hint: "Key-only auth; kept encrypted." },
    ],
  },
  {
    value: "wordpress",
    label: "WordPress",
    blurb: "Publish into a WordPress site via its REST API.",
    fields: [
      { key: "url", label: "Site URL", placeholder: "https://acme.com" },
      { key: "username", label: "WP username", placeholder: "editor" },
      { key: "token", label: "Application password", secret: true },
    ],
  },
  {
    value: "vercel",
    label: "Vercel",
    blurb: "Deploy pages to a Vercel project.",
    fields: [
      { key: "projectId", label: "Project ID", placeholder: "prj_…" },
      { key: "projectName", label: "Project name", placeholder: "acme", optional: true },
      { key: "token", label: "Vercel token", secret: true },
    ],
  },
];

function targetStatusTone(status: string) {
  if (status === "verified") return "text-emerald-600";
  if (status === "failed") return "text-destructive";
  return "text-muted-foreground";
}

/** The hostname of a URL, lower-cased and without a leading www., or null if unparseable. */
function hostOf(url: string | null | undefined): string | null {
  const raw = (url ?? "").trim();
  if (!raw) return null;
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Connect / show a site's publishing target. A verified target is required before Publish deploys. */
export function ConnectPublishTarget({
  projectId,
  targetProjectId,
  sourceUrl,
  targets,
  landings,
}: {
  projectId: string;
  targetProjectId: string;
  sourceUrl: string | null;
  targets: PseoPublishTarget[];
  landings: PseoLandingOption[];
}) {
  const router = useRouter();
  const hasLandings = landings.length > 0;
  const [open, setOpen] = useState(targets.length === 0);
  const [manual, setManual] = useState(!hasLandings);
  const [landingId, setLandingId] = useState(landings[0]?.id ?? "");
  const [method, setMethod] = useState(METHODS[0].value);
  const [values, setValues] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const spec = METHODS.find((m) => m.value === method) ?? METHODS[0];
  const set = (k: string, v: string) => setValues((prev) => ({ ...prev, [k]: v }));
  const chosenLanding = landings.find((l) => l.id === landingId) ?? null;

  // The live-check is keyed to the site's own source URL. If we publish onto a landing on a
  // DIFFERENT domain, pages commit + deploy fine but never confirm "Live" (the check keeps probing
  // the old domain). Connecting here can't realign the source, so warn and point to the reliable path.
  const sourceHost = hostOf(sourceUrl);
  const landingHost = hostOf(chosenLanding?.liveUrl);
  const domainMismatch = Boolean(sourceHost && landingHost && sourceHost !== landingHost);

  const connectLanding = () => {
    setError(null);
    setOk(null);
    startTransition(async () => {
      const r = await connectLandingTarget({ projectId, targetProjectId, landingId });
      if (r.ok) {
        setOpen(false);
        router.refresh();
      } else setError(r.error);
    });
  };

  // Split the entered values into config vs. the single secret `token`.
  const build = () => {
    const config: Record<string, string> = {};
    let token: string | undefined;
    for (const f of spec.fields) {
      const v = (values[f.key] ?? "").trim();
      if (f.secret) token = v || undefined;
      else if (v) config[f.key] = v;
    }
    return { config, token };
  };

  const missing = spec.fields.some((f) => !f.optional && !(values[f.key] ?? "").trim());

  const test = () => {
    setError(null);
    setOk(null);
    const { config, token } = build();
    startTransition(async () => {
      const r = await verifyPublishTarget({ projectId, targetProjectId, method, config, token });
      if (r.ok) setOk(r.repository || r.host ? `Reachable — ${r.repository || r.host}` : "Connection looks good.");
      else setError(r.error);
    });
  };

  const connect = () => {
    setError(null);
    setOk(null);
    const { config, token } = build();
    startTransition(async () => {
      const r = await connectPublishTarget({ projectId, targetProjectId, method, config, token });
      if (r.ok) {
        setValues({});
        setOpen(false);
        router.refresh();
      } else setError(r.error);
    });
  };

  return (
    <div className="grid gap-2 rounded-lg border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Plug className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="text-sm font-medium">Publishing</span>
        {targets.length > 0 ? (
          <span className="flex flex-wrap items-center gap-2 text-xs">
            {targets.map((t) => (
              <span key={t.id} className={cn("inline-flex items-center gap-1", targetStatusTone(t.status))}>
                {t.status === "verified" ? <ShieldCheck className="size-3.5" aria-hidden /> : <TriangleAlert className="size-3.5" aria-hidden />}
                {t.method}
                {t.label ? ` · ${t.label}` : ""} ({t.status})
              </span>
            ))}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">Not connected — pages can be generated but not published live yet.</span>
        )}
        <button type="button" onClick={() => setOpen((o) => !o)} className={cn(buttonClass, "ml-auto py-1 text-xs")}>
          {open ? "Hide" : targets.length ? "Add / change" : "Connect"}
        </button>
      </div>

      {open && !manual && hasLandings && (
        <div className="grid gap-3 pt-1">
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Publish onto a landing page</span>
            <select value={landingId} onChange={(e) => { setLandingId(e.target.value); setError(null); setOk(null); }} className={inputClass}>
              {landings.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.companyName || l.id} — {l.liveUrl.replace(/^https?:\/\//, "")}
                </option>
              ))}
            </select>
            {chosenLanding && !domainMismatch && (
              <span className="text-xs text-muted-foreground">
                Commits pages to <span className="font-medium text-foreground">{chosenLanding.owner}/{chosenLanding.repo}</span> and
                redeploys it — no repo or token to enter.
              </span>
            )}
          </label>
          {domainMismatch && chosenLanding && (
            <div className="grid gap-1.5 rounded-lg border border-amber-500/50 bg-amber-500/5 p-3 text-xs">
              <p className="flex items-start gap-1.5 font-medium text-amber-700 dark:text-amber-500">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                This site was built from <span className="font-semibold">{sourceHost}</span>, but this landing serves{" "}
                <span className="font-semibold">{landingHost}</span>.
              </p>
              <p className="text-muted-foreground">
                Pages would commit and deploy, but never show as <span className="font-medium text-foreground">Live</span> — the
                live-check keeps looking at {sourceHost}. The reliable fix is to add the site fresh with{" "}
                <span className="font-medium text-foreground">Add an SEO site → Build onto a landing page</span>, which sets the
                source to the landing&apos;s own URL.
              </p>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={connectLanding}
              disabled={pending || !landingId || domainMismatch}
              className={cn(primaryButton, "py-1.5")}
            >
              {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Plug className="size-4" aria-hidden />}
              Connect this landing page
            </button>
            <button type="button" onClick={() => { setManual(true); setError(null); setOk(null); }} className="text-sm text-primary hover:underline">
              Connect a different site manually
            </button>
            {error && <span className="inline-flex items-center gap-1 text-xs text-destructive"><XCircle className="size-3.5" aria-hidden /> {error}</span>}
          </div>
        </div>
      )}

      {open && (manual || !hasLandings) && (
        <div className="grid gap-3 pt-1">
          <label className="grid gap-1 text-sm">
            <span className="font-medium">How to publish</span>
            <select value={method} onChange={(e) => { setMethod(e.target.value); setValues({}); setError(null); setOk(null); }} className={inputClass}>
              {METHODS.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
            <span className="text-xs text-muted-foreground">{spec.blurb}</span>
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            {spec.fields.map((f) => (
              <label key={f.key} className="grid gap-1 text-sm">
                <span className="font-medium">
                  {f.label} {f.optional && <span className="text-muted-foreground">(optional)</span>}
                </span>
                <input
                  type={f.secret ? "password" : "text"}
                  value={values[f.key] ?? ""}
                  onChange={(e) => set(f.key, e.target.value)}
                  placeholder={f.placeholder}
                  autoComplete="off"
                  className={inputClass}
                />
                {f.hint && <span className="text-xs text-muted-foreground">{f.hint}</span>}
              </label>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={test} disabled={pending || missing} className={cn(buttonClass)}>
              {pending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <ShieldCheck className="size-3.5" aria-hidden />}
              Test connection
            </button>
            <button type="button" onClick={connect} disabled={pending || missing} className={cn(primaryButton, "py-1.5")}>
              {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Plug className="size-4" aria-hidden />}
              Connect
            </button>
            {hasLandings && (
              <button type="button" onClick={() => { setManual(false); setError(null); setOk(null); }} className="text-sm text-primary hover:underline">
                Back to landing pages
              </button>
            )}
            {ok && <span className="inline-flex items-center gap-1 text-xs text-emerald-600"><CheckCircle2 className="size-3.5" aria-hidden /> {ok}</span>}
            {error && <span className="inline-flex items-center gap-1 text-xs text-destructive"><XCircle className="size-3.5" aria-hidden /> {error}</span>}
          </div>
        </div>
      )}
    </div>
  );
}

// Map the tool's many generation_status values onto four user-facing states.
const FAILED = new Set(["failed", "verification_failed", "stopped"]);
const PUBLISHING = new Set(["queued", "generating", "generated", "publishing", "verifying", "committed"]);

type UiState = "live" | "publishing" | "attention" | "draft";

function uiStateOf(gen: string | null, status: string | null): UiState {
  if (gen === "live" || status === "published") return "live";
  if (gen && FAILED.has(gen)) return "attention";
  if (gen && PUBLISHING.has(gen)) return "publishing";
  return "draft";
}

/** Friendly label for an in-progress publish, from the raw generation_status. */
function stepLabel(gen: string | null): string {
  switch (gen) {
    case "queued":
      return "Queued";
    case "generating":
    case "generated":
      return "Writing";
    case "publishing":
      return "Publishing";
    case "verifying":
      return "Verifying";
    case "committed":
      return "Going live";
    default:
      return "Working";
  }
}

/** A plain-language status pill: Live / Publishing… / Needs attention / Draft. */
function StatusBadge({ gen, status, stalled }: { gen: string | null; status: string | null; stalled?: boolean }) {
  const s = uiStateOf(gen, status);
  if (s === "publishing" && stalled) {
    return <Pill label="Still processing" tone="bg-amber-500/15 text-amber-700 dark:text-amber-500" dot="bg-amber-500" />;
  }
  switch (s) {
    case "live":
      return <Pill label="Live" tone="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" dot="bg-emerald-500" />;
    case "publishing":
      return <Pill label={`${stepLabel(gen)}…`} tone="bg-primary/10 text-primary" dot="bg-primary animate-pulse" />;
    case "attention":
      return <Pill label="Needs attention" tone="bg-destructive/15 text-destructive" dot="bg-destructive" />;
    default:
      return <Pill label="Draft" tone="bg-muted text-muted-foreground" dot="bg-muted-foreground/50" />;
  }
}

function Pill({ label, tone, dot }: { label: string; tone: string; dot: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap", tone)}>
      <span className={cn("size-1.5 shrink-0 rounded-full", dot)} aria-hidden />
      {label}
    </span>
  );
}

type EntryLite = {
  id: string;
  keyword: string | null;
  topic: string | null;
  pageType: string | null;
  status: string | null;
  generationStatus: string | null;
  liveUrl: string | null;
};

type LiveCell = { gen: string | null; liveUrl: string | null };
const POLL_MS = 4000;
const POLL_DEADLINE_MS = 12 * 60 * 1000;

/**
 * The pages of one site: a live-updating list plus single and bulk publish.
 * Owns the generation_status of every row so statuses change in place (no full
 * page reload) while pages are building, and a shared progress bar + "Publish all"
 * drive the whole batch. Polling is capped so a page stuck "committed" can't spin forever.
 */
export function SitePublishing({
  projectId,
  targetProjectId,
  hasPlan,
  entries,
}: {
  projectId: string;
  targetProjectId: string;
  hasPlan: boolean;
  entries: EntryLite[];
}) {
  const router = useRouter();
  const [live, setLive] = useState<Record<string, LiveCell>>(() =>
    Object.fromEntries(entries.map((e) => [e.id, { gen: e.generationStatus, liveUrl: e.liveUrl }]))
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [stalled, setStalled] = useState(false);
  const [bulk, setBulk] = useState(false);
  const liveRef = useRef(live);
  liveRef.current = live;
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const deadlineRef = useRef(0);

  const stopPoll = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);
  useEffect(() => () => stopPoll(), [stopPoll]);

  const tick = useCallback(async () => {
    const busyIds = Object.entries(liveRef.current)
      .filter(([, v]) => uiStateOf(v.gen, null) === "publishing")
      .map(([id]) => id);
    if (busyIds.length === 0) {
      stopPoll();
      setBulk(false);
      router.refresh();
      return;
    }
    if (Date.now() > deadlineRef.current) {
      stopPoll();
      setBulk(false);
      setStalled(true);
      return;
    }
    const results = await Promise.all(
      busyIds.map(async (id) => ({ id, r: await pollPseoEntry({ projectId, entryId: id }) }))
    );
    setLive((prev) => {
      const next = { ...prev };
      for (const { id, r } of results) {
        if (r.ok && r.status.found) next[id] = { gen: r.status.generationStatus, liveUrl: r.status.liveUrl };
      }
      liveRef.current = next;
      return next;
    });
  }, [projectId, router, stopPoll]);

  const startPoll = useCallback(() => {
    stopPoll();
    setStalled(false);
    deadlineRef.current = Date.now() + POLL_DEADLINE_MS;
    void tick();
    pollRef.current = setInterval(() => void tick(), POLL_MS);
  }, [stopPoll, tick]);

  const mark = (id: string, cell: LiveCell) => {
    const next = { ...liveRef.current, [id]: cell };
    liveRef.current = next;
    setLive(next);
  };

  const publishOne = (id: string) => {
    setErrors((e) => {
      const n = { ...e };
      delete n[id];
      return n;
    });
    void (async () => {
      const r = await publishPseoEntry({ projectId, targetProjectId, entryId: id });
      if (!r.ok) {
        setErrors((e) => ({ ...e, [id]: r.error }));
        return;
      }
      mark(id, { gen: "queued", liveUrl: liveRef.current[id]?.liveUrl ?? null });
      startPoll();
    })();
  };

  const rows = entries.map((e) => {
    const cell = live[e.id] ?? { gen: e.generationStatus, liveUrl: e.liveUrl };
    return { ...e, gen: cell.gen, liveUrl: cell.liveUrl, ui: uiStateOf(cell.gen, e.status) };
  });
  const total = rows.length;
  const liveCount = rows.filter((r) => r.ui === "live").length;
  const publishingCount = rows.filter((r) => r.ui === "publishing").length;
  const pending = rows.filter((r) => r.ui === "draft" || r.ui === "attention");
  const percent = total ? Math.round((liveCount / total) * 100) : 0;

  const publishAll = () => {
    if (pending.length === 0) return;
    setErrors({});
    setBulk(true);
    void (async () => {
      for (const row of pending) {
        const r = await publishPseoEntry({ projectId, targetProjectId, entryId: row.id });
        if (r.ok) mark(row.id, { gen: "queued", liveUrl: liveRef.current[row.id]?.liveUrl ?? null });
        else setErrors((e) => ({ ...e, [row.id]: r.error }));
      }
      startPoll();
    })();
  };

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-[8rem] flex-1 items-center gap-2">
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-emerald-500 transition-[width] duration-500" style={{ width: `${percent}%` }} />
          </div>
          <span className="text-xs whitespace-nowrap text-muted-foreground">
            {liveCount} / {total} live
          </span>
        </div>
        <div className="flex items-center gap-2">
          <GeneratePlanButton projectId={projectId} targetProjectId={targetProjectId} hasPlan={hasPlan} />
          {pending.length > 0 && (
            <button type="button" onClick={publishAll} disabled={bulk} className={cn(primaryButton, "py-1.5")}>
              {bulk || publishingCount > 0 ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : (
                <Rocket className="size-4" aria-hidden />
              )}
              Publish all ({pending.length})
            </button>
          )}
        </div>
      </div>

      <ul className="grid gap-2">
        {rows.map((row) => {
          const title = row.keyword || row.topic || row.id;
          const err = errors[row.id];
          return (
            <li key={row.id} className="grid gap-2 rounded-lg border bg-background p-3 sm:flex sm:items-center sm:gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 truncate text-sm font-medium">{title}</span>
                  {row.pageType && (
                    <span className="hidden shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground sm:inline">
                      {row.pageType}
                    </span>
                  )}
                </div>
                {row.topic && row.keyword && row.topic !== row.keyword && (
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{row.topic}</p>
                )}
                {err && (
                  <p className="mt-1 flex items-start gap-1 text-xs text-destructive">
                    <XCircle className="mt-px size-3.5 shrink-0" aria-hidden /> {err}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-3">
                <StatusBadge gen={row.gen} status={row.status} stalled={stalled && row.ui === "publishing"} />

                {row.ui === "live" && row.liveUrl && (
                  <a
                    href={row.liveUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                  >
                    View <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                )}

                {row.ui === "publishing" && stalled && (
                  <button type="button" onClick={() => startPoll()} className={cn(buttonClass, "py-1 text-xs")}>
                    <RefreshCw className="size-3.5" aria-hidden /> Check again
                  </button>
                )}

                {(row.ui === "draft" || row.ui === "attention") && (
                  <button type="button" onClick={() => publishOne(row.id)} disabled={bulk} className={cn(buttonClass, "py-1 text-xs")}>
                    <Rocket className="size-3.5" aria-hidden />
                    {row.ui === "attention" ? "Retry" : "Publish"}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
