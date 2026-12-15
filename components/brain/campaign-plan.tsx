import { TriangleAlert } from "lucide-react";
import type { CampaignPlanView, Realism } from "@/lib/brain/requests";
import { dayMonth } from "@/lib/brain/view";
import { cn } from "@/lib/utils";

const CHANNEL_NAMES: Record<string, string> = {
  email: "Email",
  call: "AI calls",
  whatsapp: "WhatsApp",
};
const CTA_NAMES: Record<string, string> = {
  signup_link: "sign-up link",
  book_call: "book a call",
  reply: "reply",
};
const REALISM_TEXT: Record<Realism, { label: string; tone: string }> = {
  fits: {
    label: "Fits",
    tone: "border-emerald-500/50 bg-emerald-500/10 text-emerald-900",
  },
  stretch: {
    label: "Stretch",
    tone: "border-amber-500/50 bg-amber-500/10 text-amber-900",
  },
  wont_fit: {
    label: "Won't fit",
    tone: "border-destructive/40 bg-destructive/5 text-destructive",
  },
};

/** A campaign month plan for approval: realism, one card per campaign, and the steps people do. */
export function CampaignPlan({ plan }: { plan: CampaignPlanView }) {
  const weeks = plan.weekStarts.length || Math.max(0, ...plan.campaigns.map((c) => c.weeklyContacts.length));
  const realism = plan.realism.verdict ? REALISM_TEXT[plan.realism.verdict] : null;
  // Planned weeks, not batches yet: the batch number is only known once the weekly planner adds it.
  const week = (i: number) => (plan.weekStarts[i] ? `Week of ${dayMonth(plan.weekStarts[i])}` : `Planned week ${i + 1}`);

  return (
    <div className="grid gap-4">
      <div className="grid gap-1 text-sm">
        <p className="font-semibold">
          Goal: {plan.goal.target ?? "?"} {plan.goal.unit}
          {plan.goal.countedAs && (
            <span className="font-normal text-muted-foreground"> (counted as {plan.goal.countedAs})</span>
          )}
        </p>
        {plan.projectType === "own_product" && plan.signupUrl && (
          <p className="text-muted-foreground">Every message points to {plan.signupUrl}</p>
        )}
      </div>

      {realism && (
        <div className={cn("grid gap-2 rounded-lg border p-3 text-sm", realism.tone)}>
          <p className="flex items-center gap-2 font-semibold">
            {plan.realism.verdict !== "fits" && <TriangleAlert className="size-4" aria-hidden />}
            Realism: {realism.label}
          </p>
          {plan.realism.why && <p>{plan.realism.why}</p>}
          {plan.realism.options.length > 0 && (
            <div>
              <p className="font-medium">Options</p>
              <ul className="list-disc pl-5 leading-relaxed">
                {plan.realism.options.map((option, i) => (
                  <li key={i}>{option}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <div className="grid gap-3">
        <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Campaigns ({plan.campaigns.length})
        </h4>
        {plan.campaigns.map((c) => (
          <section key={c.id} aria-label={`Campaign ${c.id}`} className="grid gap-3 rounded-lg border p-3 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="font-semibold">
                {c.id} · {c.name}
              </p>
              {c.goal !== null && (
                <p className="text-muted-foreground">
                  Goal {c.goal} {plan.goal.unit}
                </p>
              )}
            </div>
            <dl className="grid gap-x-4 gap-y-1 md:grid-cols-[7rem_minmax(0,1fr)]">
              <dt className="text-muted-foreground">Who</dt>
              <dd>{c.who || "—"}</dd>
              <dt className="text-muted-foreground">Leads</dt>
              <dd>
                {c.accounts ?? "?"} companies, {c.contacts ?? "?"} people
              </dd>
              <dt className="text-muted-foreground">Messages</dt>
              <dd className="grid gap-0.5">
                {c.messages.map((m) => (
                  <span key={m.version}>
                    <span className="font-medium">{m.version}:</span> {m.angle || "—"}
                    {m.cta && <span className="text-muted-foreground"> → {CTA_NAMES[m.cta] ?? m.cta}</span>}
                  </span>
                ))}
              </dd>
              {c.changeRule && (
                <>
                  <dt className="text-muted-foreground">Change rule</dt>
                  <dd>{c.changeRule}</dd>
                </>
              )}
              {c.waiting.length > 0 && (
                <>
                  <dt className="text-muted-foreground">Waiting</dt>
                  <dd className="text-amber-900">
                    {c.waiting.join("; ")}: starts the Monday after it is connected (Credentials)
                  </dd>
                </>
              )}
            </dl>
            {weeks > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs tabular-nums">
                  <caption className="sr-only">Weekly schedule of {c.id}</caption>
                  <thead>
                    <tr className="text-muted-foreground">
                      <th scope="col" className="py-1 pr-3 font-medium">
                        Per week
                      </th>
                      {Array.from({ length: weeks }, (_, i) => (
                        <th key={i} scope="col" className="py-1 pr-3 font-medium">
                          {week(i)}
                        </th>
                      ))}
                      <th scope="col" className="py-1 font-medium">
                        Max/day
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    <tr>
                      <th scope="row" className="py-1 pr-3 font-normal">
                        New people
                      </th>
                      {Array.from({ length: weeks }, (_, i) => (
                        <td key={i} className="py-1 pr-3">
                          {c.weeklyContacts[i] ?? 0}
                        </td>
                      ))}
                      <td />
                    </tr>
                    {c.channels.map((ch) => (
                      <tr key={ch.channel}>
                        <th scope="row" className="py-1 pr-3 font-normal">
                          {CHANNEL_NAMES[ch.channel] ?? ch.channel} sends
                        </th>
                        {Array.from({ length: weeks }, (_, i) => (
                          <td key={i} className="py-1 pr-3">
                            {ch.weeklySends[i] ?? 0}
                          </td>
                        ))}
                        <td className="py-1">{ch.maxPerDay ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ))}
      </div>

      {plan.humanSteps.length > 0 && (
        <div className="grid content-start gap-2 text-sm">
          <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Steps people do</h4>
          <ul className="grid list-disc gap-1 pl-4 leading-relaxed">
            {plan.humanSteps.map((s, i) => (
              <li key={i}>
                <span className="font-medium">{s.who}:</span> {s.step}
                {s.when && <span className="text-muted-foreground"> ({s.when})</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {plan.reasoning && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">Why this plan</summary>
          <p className="mt-1 leading-relaxed text-muted-foreground">{plan.reasoning}</p>
        </details>
      )}
    </div>
  );
}
