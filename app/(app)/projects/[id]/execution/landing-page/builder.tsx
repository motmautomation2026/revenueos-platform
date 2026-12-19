"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Circle, ExternalLink, Loader2, Rocket, TriangleAlert, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { ensureLandingAccount, generateLandingPage, pollLandingGeneration } from "./actions";

type ProjectOption = { id: string; companyName: string | null };

const THEMES = [
  { value: "", label: "Match the website / default" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "warm", label: "Warm" },
];

const buttonClass =
  "inline-flex items-center gap-1.5 rounded-lg border bg-background px-3 py-1.5 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60";
const primaryButton =
  "inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60";
const inputClass =
  "rounded-lg border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

type Prefill = { companyName: string; websiteUrl: string; prompt: string };

export function LandingBuilder({
  projectId,
  linked,
  accountEmail,
  projects,
  stages,
  toolUrl,
  prefill,
}: {
  projectId: string;
  linked: boolean;
  accountEmail: string | null;
  projects: ProjectOption[];
  stages: readonly string[];
  toolUrl: string;
  /** Defaults pulled from the project (lib/brain/builder-prefill): the owner can still edit them. */
  prefill?: Prefill;
}) {
  if (!linked) return <SetupAccount projectId={projectId} toolUrl={toolUrl} />;
  return <BuildForm projectId={projectId} accountEmail={accountEmail} projects={projects} stages={stages} prefill={prefill} />;
}

function SetupAccount({ projectId, toolUrl }: { projectId: string; toolUrl: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const setup = () => {
    setError(null);
    startTransition(async () => {
      const r = await ensureLandingAccount({ projectId });
      if (r.ok) router.refresh();
      else setError(r.error);
    });
  };

  return (
    <div className="grid gap-3 rounded-xl border border-amber-500/50 bg-amber-500/5 p-4">
      <div className="flex items-center gap-2">
        <TriangleAlert className="size-4 text-amber-700" aria-hidden />
        <span className="font-semibold">Set up the Landing Page account</span>
      </div>
      <p className="text-sm text-muted-foreground">
        It uses this project&apos;s own email &amp; password — the same credentials as Email and Calls — so there is
        nothing new to create. Set it up once, then build landing pages below.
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
        Open Landing Page tool <ExternalLink className="size-3.5" aria-hidden />
      </a>
    </div>
  );
}

type Progress = { stage: string | null; subStage: string | null; stageStatus: string | null; error: string | null; liveUrl: string | null };

function BuildForm({
  projectId,
  accountEmail,
  projects,
  stages,
  prefill,
}: {
  projectId: string;
  accountEmail: string | null;
  projects: ProjectOption[];
  stages: readonly string[];
  prefill?: Prefill;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<"new" | "update">(projects.length ? "update" : "new");
  const [targetProjectId, setTargetProjectId] = useState(projects[0]?.id ?? "");
  const [prompt, setPrompt] = useState(prefill?.prompt ?? "");
  const [companyName, setCompanyName] = useState(prefill?.companyName ?? "");
  const [websiteUrl, setWebsiteUrl] = useState(prefill?.websiteUrl ?? "");
  const [theme, setTheme] = useState("");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const [generationId, setGenerationId] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);
  useEffect(() => () => stopPolling(), [stopPolling]);

  const poll = useCallback(
    async (id: string) => {
      const r = await pollLandingGeneration({ projectId, generationId: id });
      if (!r.ok || !r.status.found) return;
      const s = r.status;
      setProgress({ stage: s.stage, subStage: s.subStage, stageStatus: s.stageStatus, error: s.error, liveUrl: s.liveUrl });
      // The server/gen pipeline ends at preview_ready/done (publish is a later,
      // separate step); the old Replit path ends at live/done. Treat either as
      // terminal so polling stops instead of running forever.
      const done = s.stageStatus === "done" && (s.stage === "live" || s.stage === "preview_ready");
      const failed = s.stageStatus === "failed";
      if (done || failed || s.liveUrl) {
        stopPolling();
        router.refresh();
      }
    },
    [projectId, router, stopPolling]
  );

  const submit = () => {
    setError(null);
    setProgress(null);
    setGenerationId(null);
    startTransition(async () => {
      const r = await generateLandingPage({ projectId, prompt, companyName, websiteUrl, theme, mode, targetProjectId });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setGenerationId(r.generationId);
      if (r.generationId) {
        setProgress({ stage: stages[0], subStage: null, stageStatus: "running", error: null, liveUrl: null });
        stopPolling();
        await poll(r.generationId);
        pollRef.current = setInterval(() => poll(r.generationId!), 4000);
      } else {
        router.refresh();
      }
    });
  };

  const currentIndex = progress?.stage ? stages.indexOf(progress.stage) : -1;

  return (
    <div className="grid gap-4 rounded-xl border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden />
        <span className="font-semibold">Build a landing page</span>
        {accountEmail && <span className="text-sm text-muted-foreground">· {accountEmail}</span>}
      </div>

      {projects.length > 0 && (
        <div className="flex flex-wrap gap-2 text-sm">
          <button
            type="button"
            onClick={() => setMode("new")}
            className={cn(buttonClass, mode === "new" && "border-primary bg-primary/10 text-primary")}
          >
            New page
          </button>
          <button
            type="button"
            onClick={() => setMode("update")}
            className={cn(buttonClass, mode === "update" && "border-primary bg-primary/10 text-primary")}
          >
            Update an existing page
          </button>
        </div>
      )}

      <div className="grid gap-3">
        {mode === "update" ? (
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Page to update</span>
            <select value={targetProjectId} onChange={(e) => setTargetProjectId(e.target.value)} className={inputClass}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.companyName || p.id}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <>
            <label className="grid gap-1 text-sm">
              <span className="font-medium">Company name</span>
              <input
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                placeholder="Acme Corp"
                className={inputClass}
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1 text-sm">
                <span className="font-medium">
                  Website to match <span className="text-muted-foreground">(optional)</span>
                </span>
                <input
                  value={websiteUrl}
                  onChange={(e) => setWebsiteUrl(e.target.value)}
                  placeholder="https://acme.com"
                  className={inputClass}
                />
              </label>
              <label className="grid gap-1 text-sm">
                <span className="font-medium">Theme</span>
                <select value={theme} onChange={(e) => setTheme(e.target.value)} className={inputClass}>
                  {THEMES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </>
        )}

        <label className="grid gap-1 text-sm">
          <span className="font-medium">{mode === "update" ? "What to change" : "Describe the landing page"}</span>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={4}
            placeholder={
              mode === "update"
                ? "e.g. Change the hero headline, add a pricing section, make the CTA louder…"
                : "e.g. A landing page for our B2B logistics SaaS: hero, 3 benefits, testimonials, pricing, and a contact form."
            }
            className={inputClass}
          />
        </label>

        <button type="button" onClick={submit} disabled={pending} className={cn(primaryButton, "w-fit")}>
          {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Rocket className="size-4" aria-hidden />}
          {mode === "update" ? "Apply changes" : "Build landing page"}
        </button>
        {error && (
          <p className="flex items-center gap-2 text-sm text-destructive">
            <XCircle className="size-4 shrink-0" aria-hidden /> {error}
          </p>
        )}
      </div>

      {generationId && progress && (
        <BuildProgress stages={stages} progress={progress} currentIndex={currentIndex} />
      )}
    </div>
  );
}

function BuildProgress({
  stages,
  progress,
  currentIndex,
}: {
  stages: readonly string[];
  progress: Progress;
  currentIndex: number;
}) {
  const failed = progress.stageStatus === "failed";
  const published = (progress.stage === "live" && progress.stageStatus === "done") || !!progress.liveUrl;
  const previewReady = progress.stage === "preview_ready" && progress.stageStatus === "done";
  const done = published || previewReady;
  return (
    <div className="grid gap-2 rounded-lg border bg-muted/30 p-3">
      <div className="flex items-center gap-2 text-sm font-medium">
        {done ? (
          <CheckCircle2 className="size-4 text-emerald-600" aria-hidden />
        ) : failed ? (
          <XCircle className="size-4 text-destructive" aria-hidden />
        ) : (
          <Loader2 className="size-4 animate-spin text-primary" aria-hidden />
        )}
        {published ? "Published" : previewReady ? "Preview ready" : failed ? "Build failed" : "Building…"}
      </div>

      {/* Live within-stage detail: the server/gen pipeline keeps `stage` frozen at
          site_building for the whole run and reports real movement via sub_stage. */}
      {!done && !failed && progress.subStage && (
        <p className="text-xs text-muted-foreground">{progress.subStage}</p>
      )}

      {progress.liveUrl && (
        <a
          href={progress.liveUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex w-fit items-center gap-1.5 text-sm font-medium text-primary hover:underline"
        >
          {progress.liveUrl} <ExternalLink className="size-3.5" aria-hidden />
        </a>
      )}
      {failed && progress.error && <p className="text-sm text-destructive">{progress.error}</p>}

      <ol className="grid gap-1 pt-1">
        {stages.map((s, i) => {
          const isDone = currentIndex > i || done;
          const isCurrent = currentIndex === i && !done;
          return (
            <li
              key={s}
              className={cn(
                "flex items-center gap-2 text-xs",
                isCurrent ? "font-medium text-foreground" : isDone ? "text-muted-foreground" : "text-muted-foreground/60"
              )}
            >
              {isDone ? (
                <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600" aria-hidden />
              ) : isCurrent ? (
                failed ? (
                  <XCircle className="size-3.5 shrink-0 text-destructive" aria-hidden />
                ) : (
                  <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" aria-hidden />
                )
              ) : (
                <Circle className="size-3.5 shrink-0" aria-hidden />
              )}
              {s.replace(/_/g, " ")}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
