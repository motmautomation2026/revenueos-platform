import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

// Layout-only shell for the Credentials page: one framed card per service (Email, AI calls, WhatsApp,
// Landing Page, pSEO), each with the SAME labelled rows inside — Details → Account → Test — so every
// channel reads identically. No hooks: these render on the server and wrap the existing client cards.

export type ServiceTone = "ok" | "warn" | "error" | "muted";

const PILL: Record<ServiceTone, string> = {
  ok: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400",
  warn: "bg-amber-500/20 text-amber-900 dark:text-amber-300",
  error: "bg-destructive/15 text-destructive",
  muted: "bg-muted text-muted-foreground",
};

const DOT: Record<ServiceTone, string> = {
  ok: "bg-emerald-500",
  warn: "bg-amber-500",
  error: "bg-destructive",
  muted: "bg-muted-foreground/50",
};

export function ServiceCard({
  icon: Icon,
  name,
  description,
  status,
  children,
}: {
  icon: LucideIcon;
  name: string;
  description?: string;
  status?: { label: string; tone: ServiceTone };
  children: React.ReactNode;
}) {
  return (
    <section aria-label={name} className="min-w-0 overflow-hidden rounded-2xl border bg-card shadow-sm">
      <header className="flex flex-wrap items-center gap-3 border-b bg-muted/30 px-5 py-4">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Icon className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">{name}</h3>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {status && (
          <span
            className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium", PILL[status.tone])}
          >
            <span className={cn("size-1.5 rounded-full", DOT[status.tone])} aria-hidden />
            {status.label}
          </span>
        )}
      </header>
      <div className="grid gap-5 p-5">{children}</div>
    </section>
  );
}

/**
 * One labelled step inside a ServiceCard. The `step` is the small chip ("Details" / "Account" / "Test");
 * the child is the existing card/control for that step, which keeps its own border.
 */
export function SubSection({
  step,
  title,
  hint,
  children,
}: {
  step: string;
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
          {step}
        </span>
        <span className="text-sm font-semibold">{title}</span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </div>
      {children}
    </div>
  );
}
