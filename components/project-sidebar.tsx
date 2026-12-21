"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  Activity,
  FileSearch,
  FileText,
  FileUp,
  KeyRound,
  LayoutDashboard,
  LayoutTemplate,
  ListChecks,
  Lock,
  Mail,
  MessageCircle,
  PanelLeftClose,
  PanelLeftOpen,
  Phone,
  Search,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import { credentialsHref } from "@/lib/credentials";
import { SIDEBAR_COOKIE } from "@/lib/sidebar";
import { cn } from "@/lib/utils";

export type SidebarBadges = {
  /** Decisions waiting for a person, shown on Dashboard. */
  waiting: number;
  /** Of those, the ones that are tasks for a person, shown on People's tasks. */
  waitingPeople: number;
  running: boolean;
  /** A tool's result so far in words, e.g. "147 companies · 60 contacts". Null: not in this month's plan. */
  research: string | null;
  email: string | null;
  calls: string | null;
  /** Tool-confirmed WhatsApp messages sent, e.g. "175 sent". Null: none. */
  whatsapp: string | null;
};

type Item = {
  key: string;
  href: string;
  label: string;
  hint: string;
  icon: LucideIcon;
  state: "open" | "done" | "locked";
  /** A live result shown in place of the hint, e.g. "147 companies". */
  result?: string | null;
  badge?: { text: string; tone: "attention" } | null;
  live?: boolean;
};

/**
 * The project's left panel: Planning (how the plan is built), then Execution (the Brain's
 * live work) with one entry per tool. On large screens it can be collapsed to a rail of icons;
 * on small screens it is a scrolling strip.
 */
export function ProjectSidebar({
  projectId,
  reached,
  planReady,
  badges,
  initiallyCollapsed = false,
  isOwner = false,
}: {
  projectId: string;
  /** Highest planning step reached: 1 inputs, 2 checklist, 3 plan, 4 plan finished. */
  reached: number;
  planReady: boolean;
  badges: SidebarBadges | null;
  initiallyCollapsed?: boolean;
  /** The Credentials tab is the owner's only. */
  isOwner?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    document.cookie = `${SIDEBAR_COOKIE}=${next ? "collapsed" : "open"}; path=/; max-age=31536000; samesite=lax`;
  };
  // Text that only shows on large screens while the panel is open.
  const wide = collapsed ? "lg:hidden" : "";
  const pathname = usePathname();
  const run = useSearchParams().get("run");
  const base = `/projects/${projectId}`;
  const runQuery = run ? `?run=${encodeURIComponent(run)}` : "";
  const execution = planReady ? "open" : "locked";
  // Before any run, a tool says what it is; once there is a run, what it has done so far.
  const toolHint = (name: string, result: string | null | undefined) =>
    badges ? { hint: name, result: result ?? "Not in this month's plan" } : { hint: name };

  const groups: { title: string; note?: string; items: Item[] }[] = [
    {
      title: "Planning",
      items: [
        {
          key: "upload",
          href: `${base}/upload`,
          label: "Inputs",
          hint: "Customer documents",
          icon: FileUp,
          state: reached > 1 ? "done" : "open",
        },
        {
          key: "checklist",
          href: `${base}/checklist`,
          label: "Checklist",
          hint: "Discovery questions",
          icon: ListChecks,
          state: reached < 2 ? "locked" : reached > 2 ? "done" : "open",
        },
        {
          key: "plan",
          href: `${base}/plan`,
          label: "GTM plan",
          hint: "Diagnosis, strategy, execution plan",
          icon: FileText,
          state: reached < 3 ? "locked" : planReady ? "done" : "open",
        },
      ],
    },
    {
      title: "Execution",
      note: planReady ? undefined : "Opens when the plan is ready",
      items: [
        {
          key: "dashboard",
          href: `${base}/execution${runQuery}`,
          label: "Dashboard",
          hint: "Live progress and analysis",
          icon: LayoutDashboard,
          state: execution,
          badge: badges?.waiting ? { text: String(badges.waiting), tone: "attention" } : null,
          live: badges?.running,
        },
        {
          key: "people",
          href: `${base}/execution/people${runQuery}`,
          label: "People's tasks",
          hint: "Work done by the team",
          icon: UsersRound,
          state: execution,
          badge: badges?.waitingPeople ? { text: String(badges.waitingPeople), tone: "attention" } : null,
        },
      ],
    },
    {
      title: "Tools",
      items: [
        {
          key: "research",
          href: `${base}/execution/research${runQuery}`,
          label: "Data research",
          ...toolHint("Finds companies and people", badges?.research),
          icon: Search,
          state: execution,
        },
        {
          key: "email",
          href: `${base}/execution/email${runQuery}`,
          label: "Email",
          ...toolHint("Writes and sends emails", badges?.email),
          icon: Mail,
          state: execution,
        },
        {
          key: "calls",
          href: `${base}/execution/calls${runQuery}`,
          label: "Calls",
          ...toolHint("Calls made by the AI", badges?.calls),
          icon: Phone,
          state: execution,
        },
        {
          key: "whatsapp",
          href: `${base}/execution/whatsapp${runQuery}`,
          label: "WhatsApp",
          // Not a Brain plan task, so no "Not in this month's plan" fallback: just what it does until something is sent.
          ...(badges?.whatsapp ? toolHint("Messages from your phone", badges.whatsapp) : { hint: "Messages from your phone" }),
          icon: MessageCircle,
          state: execution,
        },
        {
          key: "landing-page",
          href: `${base}/execution/landing-page${runQuery}`,
          label: "Landing Page",
          hint: "Your web page and its leads",
          icon: LayoutTemplate,
          state: execution,
        },
        {
          key: "seo-pages",
          href: `${base}/execution/seo-pages${runQuery}`,
          label: "SEO Pages",
          hint: "Pages for Google searches",
          icon: FileSearch,
          state: execution,
        },
        {
          key: "activity",
          href: `${base}/execution/activity${runQuery}`,
          label: "Activity log",
          hint: "Everything that has happened",
          icon: Activity,
          state: execution,
        },
      ],
    },
    ...(isOwner
      ? [
          {
            title: "Setup",
            items: [
              {
                key: "credentials",
                href: credentialsHref(projectId),
                label: "Credentials",
                hint: "Mailboxes, WhatsApp, calling account",
                icon: KeyRound,
                state: "open" as const,
              },
            ],
          },
        ]
      : []),
  ];

  return (
    <nav
      aria-label="Project sections"
      className={cn(
        "flex gap-1 overflow-x-auto rounded-xl border bg-background p-2 lg:sticky lg:top-18 lg:grid lg:max-h-[calc(100dvh-5.5rem)] lg:gap-0 lg:overflow-y-auto lg:p-2 lg:transition-[width] print:hidden",
        collapsed ? "lg:w-[3.75rem]" : "lg:w-[15.5rem] xl:w-[17rem]"
      )}
    >
      <button
        type="button"
        onClick={toggle}
        aria-expanded={!collapsed}
        title={collapsed ? "Show the panel" : "Collapse the panel"}
        className={cn(
          "hidden items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 lg:flex",
          collapsed ? "justify-center" : "justify-end"
        )}
      >
        {collapsed ? <PanelLeftOpen className="size-4" aria-hidden /> : <PanelLeftClose className="size-4" aria-hidden />}
        <span className={wide}>Collapse</span>
        {collapsed && <span className="sr-only">Show the panel</span>}
      </button>
      {groups.map((group, index) => (
        <div
          key={group.title}
          className={cn(
            "flex shrink-0 gap-1 lg:grid lg:min-w-0 lg:gap-0.5 lg:px-1 lg:py-3",
            index > 0 && "lg:border-t",
            collapsed && "lg:px-0"
          )}
        >
          <p
            className={cn(
              "hidden px-2 pb-1.5 text-[0.6875rem] font-semibold tracking-wider text-muted-foreground uppercase lg:block",
              collapsed && "lg:hidden"
            )}
          >
            {group.title}
          </p>
          {group.items.map((item) => {
            const path = item.href.split("?")[0];
            const active = pathname === path;
            const locked = item.state === "locked";
            const Icon = locked ? Lock : item.icon;

            const body = (
              <>
                <span
                  className={cn(
                    "relative flex size-7 shrink-0 items-center justify-center rounded-lg",
                    active ? "bg-primary text-primary-foreground" : locked ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary"
                  )}
                >
                  <Icon className="size-4" aria-hidden />
                  {/* Collapsed: the count and the live dot sit on the icon instead. */}
                  {collapsed && item.badge && (
                    <span className="absolute -top-1.5 -right-1.5 hidden h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[0.625rem] font-semibold text-white tabular-nums lg:flex">
                      {item.badge.text}
                    </span>
                  )}
                  {collapsed && item.live && !item.badge && (
                    <span className="absolute -top-0.5 -right-0.5 hidden size-2 animate-pulse rounded-full bg-emerald-600 ring-2 ring-background lg:block" />
                  )}
                </span>
                <span className={cn("min-w-0 lg:flex-1", wide)}>
                  <span
                    className={cn(
                      "block truncate text-sm leading-tight whitespace-nowrap",
                      active ? "font-semibold text-primary" : "font-medium"
                    )}
                  >
                    {item.label}
                  </span>
                  <span
                    className="hidden truncate text-xs leading-snug text-muted-foreground lg:block"
                    title={item.result ? `${item.hint}: ${item.result}` : item.hint}
                  >
                    {item.result ?? item.hint}
                  </span>
                </span>
                {item.live && (
                  <span className={cn("size-2 shrink-0 animate-pulse rounded-full bg-emerald-600", wide)} title="Running now" />
                )}
                {item.badge && (
                  <span
                    className={cn(
                      "flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-amber-500 px-1.5 text-xs font-semibold text-white tabular-nums",
                      wide
                    )}
                    title="Waiting for a person"
                  >
                    {item.badge.text}
                  </span>
                )}
              </>
            );
            // Collapsed, the name (and anything waiting) is the tooltip.
            const tooltip = collapsed
              ? [item.label, item.result ?? item.hint, item.badge ? `${item.badge.text} waiting` : ""].filter(Boolean).join(" · ")
              : undefined;
            const className = cn(
              "relative flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 outline-none",
              collapsed && "lg:justify-center",
              // The current page: tinted, with a bar on the left edge.
              active && "bg-primary/10 lg:before:absolute lg:before:inset-y-1.5 lg:before:-left-1 lg:before:w-1 lg:before:rounded-full lg:before:bg-primary",
              locked ? "cursor-not-allowed opacity-60" : "hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
            );

            return locked ? (
              <span
                key={item.key}
                className={className}
                aria-disabled
                title={[collapsed ? item.label : "", group.note ?? "Finish the previous step first"].filter(Boolean).join(" · ")}
              >
                {body}
              </span>
            ) : (
              <Link
                key={item.key}
                href={item.href}
                className={className}
                aria-current={active ? "page" : undefined}
                aria-label={collapsed ? item.label : undefined}
                title={tooltip}
              >
                {body}
              </Link>
            );
          })}
          {group.note && (
            <p className={cn("hidden px-2 pt-1 text-xs text-muted-foreground lg:block", collapsed && "lg:hidden")}>{group.note}</p>
          )}
        </div>
      ))}
    </nav>
  );
}
