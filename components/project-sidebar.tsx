"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  Activity,
  Check,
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
 * live work) with one entry per tool, one line each so that all of them fit without scrolling (600 px high and up);
 * what a tool has done so far is its tooltip and its own page. On large screens it can be collapsed to a rail of icons;
 * on small screens it is a strip that starts at the current page.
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
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    const current = strip.current?.querySelector<HTMLElement>("[aria-current]");
    if (strip.current && current) strip.current.scrollLeft = current.offsetLeft - 16;
  }, [pathname]);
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
                hint: "Accounts you send from",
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
      ref={strip}
      aria-label="Project sections"
      className={cn(
        "relative flex [scrollbar-width:none] gap-1 overflow-x-auto rounded-xl border bg-background p-1.5 lg:sticky lg:top-18 lg:grid lg:max-h-[calc(100dvh-5rem)] lg:gap-0 lg:overflow-y-auto lg:transition-[width] print:hidden",
        collapsed ? "lg:w-14" : "lg:w-56 lg:[scrollbar-width:thin]"
      )}
    >
      <button
        type="button"
        onClick={toggle}
        aria-expanded={!collapsed}
        title={collapsed ? "Show the panel" : "Collapse the panel"}
        className={cn(
          "hidden size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 lg:flex",
          // Open, it shares the first heading's line.
          collapsed ? "mx-auto" : "absolute top-1.5 right-1.5 z-10"
        )}
      >
        {collapsed ? <PanelLeftOpen className="size-4" aria-hidden /> : <PanelLeftClose className="size-4" aria-hidden />}
        <span className="sr-only">{collapsed ? "Show the panel" : "Collapse the panel"}</span>
      </button>
      {groups.map((group, index) => (
        <div
          key={group.title}
          className={cn(
            "flex shrink-0 gap-1 lg:grid lg:min-w-0 lg:gap-0 lg:py-0.5 lg:[@media(min-height:44rem)]:py-1.5",
            index > 0 && "lg:border-t"
          )}
        >
          <p
            className={cn(
              "hidden px-2 py-1 text-xs font-medium text-muted-foreground lg:block",
              // A group of one (Credentials) needs no heading.
              (collapsed || group.items.length === 1) && "lg:hidden"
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
                    "relative flex size-5 shrink-0 items-center justify-center",
                    active ? "text-primary" : "text-muted-foreground"
                  )}
                >
                  <Icon className="size-4" aria-hidden />
                  {/* Collapsed: the count and the live dot sit on the icon instead. */}
                  {collapsed && item.badge && (
                    <span className="absolute -top-2 -right-2.5 hidden h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[0.625rem] font-semibold text-white tabular-nums lg:flex">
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
                </span>
                {item.state === "done" && (
                  <Check className={cn("hidden size-3.5 shrink-0 text-emerald-700 lg:block", wide)} aria-label="Done" />
                )}
                {item.live && !item.badge && (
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
            // What it is, or what it has done so far; collapsed, the name and anything waiting too.
            const tooltip = [collapsed ? item.label : "", item.result ?? item.hint, collapsed && item.badge ? `${item.badge.text} waiting` : ""]
              .filter(Boolean)
              .join(" · ");
            const className = cn(
              "relative flex h-8.5 min-w-0 items-center gap-2.5 rounded-md px-2 outline-none lg:h-7 lg:[@media(min-height:44rem)]:h-9",
              collapsed && "lg:justify-center",
              // The current page: tinted, its icon and name in the brand colour.
              active && "bg-primary/10",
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
