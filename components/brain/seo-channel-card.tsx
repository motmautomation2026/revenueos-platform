import { Check, ChevronRight, FileSearch, Globe, Loader2, Rocket, TriangleAlert } from "lucide-react";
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
    <section
      aria-label="Landing page + SEO pages channel"
      className="grid items-center gap-x-4 gap-y-3 px-4 py-4 sm:px-5 @2xl:grid-cols-[minmax(8.5rem,1fr)_minmax(0,3fr)_auto]"
    >
      <p className="flex items-center gap-3 font-medium">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Globe className="size-4" aria-hidden />
        </span>
        Landing page + SEO
      </p>

      <div className="grid min-w-0 gap-2 text-sm">
        <p className="flex flex-wrap items-center gap-2">
          <Pill className={spec.pill.tone}>{spec.pill.label}</Pill>
          {counts.length > 0 && <span>{counts.join(" · ")}</span>}
        </p>
        {/* Once pages are live there is nothing left to do, so the steps and the hint would only be noise. */}
        {stage !== "pages_live" && (
          <>
            <ol className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {steps.map((s) => {
                const Icon = s.tone === "done" ? Check : s.tone === "current" && stage === "landing_building" ? Loader2 : s.icon;
                return (
                  <li
                    key={s.label}
                    className={cn("flex items-center gap-1.5", s.tone === "current" ? "font-medium" : "text-muted-foreground")}
                  >
                    <Icon
                      className={cn(
                        "size-4",
                        s.tone === "done" && "text-emerald-700",
                        s.tone === "current" && "text-primary",
                        s.tone === "current" && stage === "landing_building" && "animate-spin"
                      )}
                      aria-hidden
                    />
                    {s.label}
                    {s.tone === "done" && <span className="sr-only"> (done)</span>}
                  </li>
                );
              })}
            </ol>
            <p className="flex items-start gap-1.5 text-muted-foreground">
              {stage === "landing_failed" && <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />}
              {spec.note}
            </p>
          </>
        )}
      </div>

      {ctaHref && (
        <a
          href={ctaHref}
          className="inline-flex w-fit items-center gap-0.5 rounded-md text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {stage === "pages_live" ? "Open" : spec.cta}
          <ChevronRight className="size-4" aria-hidden />
        </a>
      )}
    </section>
  );
}
