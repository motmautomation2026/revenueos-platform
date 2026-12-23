import { CircleCheck, CircleDashed, CircleDot, CircleMinus, CircleSlash, CircleX, Hand, type LucideIcon } from "lucide-react";
import type { WorkState } from "@/lib/brain/work";
import { cn } from "@/lib/utils";

// One icon and one colour per state, everywhere the work is shown. Always next to the word, never colour alone.
const LOOK: Record<WorkState, { icon: LucideIcon; tone: string }> = {
  person: { icon: Hand, tone: "text-amber-700" },
  failed: { icon: CircleX, tone: "text-destructive" },
  running: { icon: CircleDot, tone: "text-primary" },
  next: { icon: CircleDashed, tone: "text-muted-foreground" },
  done: { icon: CircleCheck, tone: "text-emerald-700" },
  stopped: { icon: CircleSlash, tone: "text-muted-foreground" },
  empty: { icon: CircleMinus, tone: "text-muted-foreground" },
};

export function StateIcon({ state, className }: { state: WorkState; className?: string }) {
  const { icon: Icon, tone } = LOOK[state];
  return <Icon className={cn("size-4 shrink-0", tone, className)} aria-hidden />;
}
