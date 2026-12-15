import { ArrowRight, Check, FileSearch, Globe, Loader2, Rocket, TriangleAlert } from "lucide-react";
import { Pill, number } from "@/components/brain/parts";
import type { SeoChannelView, SeoStage } from "@/lib/brain/seo-channel";
import { cn } from "@/lib/utils";

// Advisory card on the Execution dashboard for the "Landing page + pSEO" channel. Shown ONLY when that
// channel is ticked. Read-only: it reflects where the customer is across the two tools and points to the
// single next step — it never starts a build or publishes a page (both tools stay human-driven).

type StepTone = "done" | "current" | "todo";

const NEXT: Record<SeoStage, { pill: { label: string; tone: string }; cta: string | null; target: "landing" | "seoPages" | null; note: string }> = {
  no_landing: {
    pill: { label: "Action needed", tone: "bg-amber-500/20 text-amber-900 dark:text-amber-400" },
    cta: "Build your landing page",
    target: "landing",
    note: "Start by building the landing page your SEO pages will be published onto.",
  },
  landing_building: {
    pill: { label: "In progress", tone: "bg-primary/10 text-primary" },
    cta: "View the build",
    target: "landing",
    note: "Your landing page is building. SEO pages can be added once it's live.",
  },
  landing_failed: {
    pill: { label: "Needs attention", tone: "bg-destructive/15 text-destructive" },
    cta: "Open the Landing Page tab",
    target: "landing",
    note: "The landing page build hit an error — open the Landing Page tab to retry.",
  },
  landing_live_no_site: {
    pill: { label: "Action needed", tone: "bg-amber-500/20 text-amber-900 dark:text-amber-400" },
    cta: "Add SEO pages",
    target: "seoPages",
    note: "Your landing page is live. Now add an SEO site onto it and plan keyword pages.",
  },
  site_no_pages: {
    pill: { label: "Action needed", tone: "bg-amber-500/20 text-amber-900 dark:text-amber-400" },
    cta: "Plan SEO pages",
    target: "seoPages",
    note: "Your SEO site is set up — generate a keyword plan, then publish the pages.",
  },
  pages_unpublished: {
    pill: { label: "Action needed", tone: "bg-amber-500/20 text-amber-900 dark:text-amber-400" },
    cta: "Publish SEO pages",
    target: "seoPages",
    note: "Pages are planned but not live yet — publish them from the SEO Pages tab.",
  },
  pages_live: {
    pill: { label: "Live", tone: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" },
    cta: "View SEO pages",
    target: "seoPages",
    note: "Your SEO pages are live. Plan more any time from the SEO Pages tab.",
  },
};

export function SeoChannelCard({ view }: { view: SeoChannelView }) {
  const { stage, landing, pseo, hrefs } = view;
  const spec = NEXT[stage];
  const landingLive = stage === "landing_live_no_site" || stage === "site_no_pages" || stage === "pages_unpublished" || stage === "pages_live";

  const steps: { label: string; tone: StepTone; icon: typeof Globe }[] = (() => {
    const done = { landing: landingLive, plan: pseo.entries > 0, publish: pseo.published > 0 };
    const order: StepTone[] = [];
    // current = first not-done step
    const flags = [done.landing, done.plan, done.publish];
    const currentIndex = flags.findIndex((d) => !d);
    flags.forEach((d, i) => order.push(d ? "done" : i === currentIndex ? "current" : "todo"));
    return [
      { label: "Landing page", tone: order[0], icon: Globe },
      { label: "Plan pages", tone: order[1], icon: FileSearch },
      { label: "Publish", tone: order[2], icon: Rocket },
    ];
  })();

  const counts: string[] = [];
  if (landing.live > 0) counts.push(`${number.format(landing.live)} landing page${landing.live === 1 ? "" : "s"} live`);
  if (pseo.sites > 0) counts.push(`${number.format(pseo.sites)} SEO site${pseo.sites === 1 ? "" : "s"}`);
  if (pseo.entries > 0) counts.push(`${number.format(pseo.entries)} page${pseo.entries === 1 ? "" : "s"} planned, ${number.format(pseo.published)} live`);

  const ctaHref = spec.target ? hrefs[spec.target] : null;

  return (
    <section aria-label="Landing page + SEO pages channel" className="grid gap-4 rounded-xl border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Globe className="size-4" aria-hidden />
        </span>
        <h2 className="font-semibold">Landing page + SEO pages</h2>
        <Pill className={spec.pill.tone}>{spec.pill.label}</Pill>
      </div>

      <ol className="flex flex-wrap items-center gap-2">
        {steps.map((s, i) => {
          const Icon = s.tone === "done" ? Check : s.tone === "current" && stage === "landing_building" ? Loader2 : s.icon;
          return (
            <li
              key={s.label}
              className={cn(
                "flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm",
                s.tone === "done" && "border-emerald-500/40 bg-emerald-500/5",
                s.tone === "current" && "border-primary/50 bg-primary/5"
              )}
            >
              <span
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-full",
                  s.tone === "done"
                    ? "bg-emerald-600 text-white"
                    : s.tone === "current"
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground"
                )}
              >
                <Icon className={cn("size-3", s.tone === "current" && stage === "landing_building" && "animate-spin")} aria-hidden />
              </span>
              <span className={cn("font-medium whitespace-nowrap", s.tone === "todo" && "text-muted-foreground")}>{s.label}</span>
              {i < steps.length - 1 && <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
            </li>
          );
        })}
      </ol>

      <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
        {stage === "landing_failed" && <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />}
        {spec.note}
      </p>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {ctaHref && (
          <a
            href={ctaHref}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
              stage === "pages_live" || stage === "landing_building"
                ? "border bg-background hover:bg-muted"
                : "bg-primary text-primary-foreground hover:bg-primary/90"
            )}
          >
            {spec.cta}
            <ArrowRight className="size-3.5" aria-hidden />
          </a>
        )}
        {counts.length > 0 && <p className="text-xs text-muted-foreground">{counts.join(" · ")}</p>}
      </div>
    </section>
  );
}
