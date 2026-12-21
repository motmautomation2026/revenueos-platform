"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LiveIndicator } from "@/components/brain/live-indicator";
import { cn } from "@/lib/utils";

/**
 * Beside the client's name: where the project stands (a link to the page that explains it), and on the live pages the
 * refresh switch. The Dashboard says the first itself, so there the pill is left out.
 */
export function ProjectStatusPill({ href, label, tone }: { href: string; label: string; tone: string }) {
  if (usePathname() === href) return null;
  return (
    <Link
      href={href}
      className={cn(
        "inline-flex shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50",
        tone
      )}
    >
      {label}
    </Link>
  );
}

/** Only the pages under Execution show live data. */
export function ProjectLive({ projectId }: { projectId: string }) {
  return usePathname().startsWith(`/projects/${projectId}/execution`) ? <LiveIndicator /> : null;
}
