"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, ExternalLink, Loader2, Rocket, Sparkles, TriangleAlert, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { createPseoProject, ensurePseoAccount, generatePseoPlan, pollPseoEntry, publishPseoEntry } from "./actions";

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

/** Create a pSEO site FROM an existing website URL (the customer's live site, or a landing page). */
export function CreatePseoProject({ projectId, accountEmail }: { projectId: string; accountEmail: string | null }) {
  const router = useRouter();
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [aiProvider, setAiProvider] = useState("openai");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  const submit = () => {
    setError(null);
    setWarnings([]);
    startTransition(async () => {
      const r = await createPseoProject({ projectId, websiteUrl, companyName, aiProvider });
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
      <p className="text-sm text-muted-foreground">
        We build SEO pages onto an existing website — the customer&apos;s live site, or a landing page you published
        here. Paste its URL; we read it, then you plan and publish keyword pages below.
      </p>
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
      <button type="button" onClick={submit} disabled={pending} className={cn(primaryButton, "w-fit")}>
        {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Rocket className="size-4" aria-hidden />}
        Add site
      </button>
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

const LIVE = new Set(["live"]);
const FAILED = new Set(["failed", "verification_failed", "stopped"]);
const BUSY = new Set(["queued", "generating", "generated", "publishing", "verifying", "committed"]);

/** Publish one planned entry; polls generation_status until it goes live or fails. */
export function PublishEntryButton({
  projectId,
  targetProjectId,
  entryId,
  initialStatus,
}: {
  projectId: string;
  targetProjectId: string;
  entryId: string;
  initialStatus: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [gen, setGen] = useState<string | null>(initialStatus);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stop = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);
  useEffect(() => () => stop(), [stop]);

  const poll = useCallback(async () => {
    const r = await pollPseoEntry({ projectId, entryId });
    if (!r.ok || !r.status.found) return;
    const g = r.status.generationStatus;
    setGen(g);
    if (g && (LIVE.has(g) || FAILED.has(g))) {
      stop();
      router.refresh();
    }
  }, [projectId, entryId, router, stop]);

  const busy = pending || (gen ? BUSY.has(gen) : false);

  const run = () => {
    setError(null);
    startTransition(async () => {
      const r = await publishPseoEntry({ projectId, targetProjectId, entryId });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setGen("queued");
      stop();
      await poll();
      pollRef.current = setInterval(poll, 4000);
    });
  };

  if (gen && LIVE.has(gen)) {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600">
        <CheckCircle2 className="size-3.5" aria-hidden /> Published
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" onClick={run} disabled={busy} className={cn(buttonClass)}>
        {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Rocket className="size-3.5" aria-hidden />}
        {busy ? (gen && gen !== "queued" ? gen.replace(/_/g, " ") : "Publishing…") : gen && FAILED.has(gen) ? "Retry" : "Publish"}
      </button>
      {gen && FAILED.has(gen) && !error && <span className="text-xs text-destructive">{gen.replace(/_/g, " ")}</span>}
      {error && <span className="text-xs text-destructive">{error}</span>}
    </span>
  );
}
