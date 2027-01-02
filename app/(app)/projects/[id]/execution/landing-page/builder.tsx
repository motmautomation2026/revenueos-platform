"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Circle, ExternalLink, Loader2, Rocket, TriangleAlert, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { answered, MAYBE_STARTED } from "@/lib/answered";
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

/** The tool's build steps, said the way a person would. */
const STAGE_WORDS: Record<string, string> = {
  scraping: "Reading your website",
  prompt_compilation: "Planning the page",
  site_building: "Building the page",
  image_manifest: "Choosing the pictures",
  image_generation: "Making the pictures",
  image_injection: "Placing the pictures",
  preview_ready: "Ready to look at",
  github_sync: "Saving the page",
  validation: "Checking the page",
  image_verification: "Checking the pictures",
  deployment: "Putting it online",
  live: "Online",
};

type Prefill = { companyName: string; websiteUrl: string; prompt: string };

export function LandingBuilder({
  projectId,
  linked,
  projects,
  stages,
  toolUrl,
  prefill,
}: {
  projectId: string;
  linked: boolean;
  projects: ProjectOption[];
  stages: readonly string[];
  toolUrl: string;
  /** Defaults pulled from the project (lib/brain/builder-prefill): the owner can still edit them. */
  prefill?: Prefill;
}) {
  if (!linked) return <SetupAccount projectId={projectId} toolUrl={toolUrl} />;
  return <BuildForm projectId={projectId} projects={projects} stages={stages} prefill={prefill} />;
}

function SetupAccount({ projectId, toolUrl }: { projectId: string; toolUrl: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const setup = () => {
    setError(null);
    startTransition(async () => {
      const r = await answered(ensureLandingAccount({ projectId }));
      if (r.ok) router.refresh();
      else setError(r.error);
    });
  };

  return (
    <div className="grid gap-3 rounded-xl border border-amber-500/50 bg-amber-500/5 p-4">
      <div className="flex items-center gap-2">
        <TriangleAlert className="size-4 text-amber-700" aria-hidden />
        <span className="font-semibold">Switch on landing pages</span>
      </div>
      <p className="text-sm text-muted-foreground">
        One click, once. It uses this project&apos;s own email and password, so there is nothing new to remember.
      </p>
      <button type="button" onClick={setup} disabled={pending} className={cn(primaryButton, "w-fit")}>
        {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Rocket className="size-4" aria-hidden />}
        Switch on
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

/** Checks in a row (one every 4 seconds) without an answer before we stop showing progress. */
const MAX_MISSES = 15;
const LOST_TRACK = "The progress could not be read for a minute. The build may still be running: reload the page to see it.";

type Progress = { stage: string | null; subStage: string | null; stageStatus: string | null; error: string | null; liveUrl: string | null };

function BuildForm({
  projectId,
  projects,
  stages,
  prefill,
}: {
  projectId: string;
  projects: ProjectOption[];
  stages: readonly string[];
  prefill?: Prefill;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<"new" | "update">(projects.length ? "update" : "new");
  const [targetProjectId, setTargetProjectId] = useState(projects[0]?.id ?? "");
  // The project's own description is for a new page; as "what to change" it would ask to build the page all over.
  const [prompt, setPrompt] = useState(projects.length ? "" : (prefill?.prompt ?? ""));
  const [companyName, setCompanyName] = useState(prefill?.companyName ?? "");
  const [websiteUrl, setWebsiteUrl] = useState(prefill?.websiteUrl ?? "");
  const [theme, setTheme] = useState("");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const [generationId, setGenerationId] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const missesRef = useRef(0);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);
  useEffect(() => () => stopPolling(), [stopPolling]);

  const poll = useCallback(
    async (id: string) => {
      const r = await answered(pollLandingGeneration({ projectId, generationId: id }));
      if (!r.ok || !r.status.found) {
        missesRef.current += 1;
        if (missesRef.current < MAX_MISSES) return;
        stopPolling();
        setProgress(null);
        setError(LOST_TRACK);
        return;
      }
      missesRef.current = 0;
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
      const r = await answered(generateLandingPage({ projectId, prompt, companyName, websiteUrl, theme, mode, targetProjectId }), MAYBE_STARTED);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setGenerationId(r.generationId);
      if (r.generationId) {
        setProgress({ stage: stages[0], subStage: null, stageStatus: "running", error: null, liveUrl: null });
        stopPolling();
        missesRef.current = 0;
        await poll(r.generationId);
        pollRef.current = setInterval(() => poll(r.generationId!), 4000);
      } else {
        router.refresh();
      }
    });
  };

  const currentIndex = progress?.stage ? stages.indexOf(progress.stage) : -1;

  return (
    <div className={cn("grid gap-4", !projects.length && "rounded-xl border p-4")}>
      {!projects.length && <h3 className="font-semibold">Build your page</h3>}

      {projects.length > 0 && (
        <div className="flex flex-wrap gap-2 text-sm">
          <button
            type="button"
            onClick={() => {
              setMode("new");
              setPrompt((p) => p || (prefill?.prompt ?? ""));
            }}
            className={cn(buttonClass, mode === "new" && "border-primary bg-primary/10 text-primary")}
          >
            Build a new page
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("update");
              setPrompt((p) => (p === prefill?.prompt ? "" : p));
            }}
            className={cn(buttonClass, mode === "update" && "border-primary bg-primary/10 text-primary")}
          >
            Change a page
          </button>
        </div>
      )}

      <div className="grid gap-3">
        {mode === "update" ? (
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Which page</span>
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
                <span className="font-medium">Colours</span>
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
                ? "e.g. Change the main headline, add a section with prices, make the contact button bigger…"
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
              {STAGE_WORDS[s] ?? s.replace(/_/g, " ")}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
