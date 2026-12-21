// The Projects page in plain words: where one client stands, in one label and one line. Pure functions, no React.

import { planningNextStep, reachedStep, statusLabel, type ProjectStatus } from "@/lib/projects";
import type { RunStatus } from "./view";
import type { WorkState } from "./work";

export const PLANNING_STEPS = ["Inputs", "Checklist", "GTM plan"];

const DAY = 24 * 60 * 60 * 1000;

/** "5 min", "3 h", "2 days": how long ago something happened, or how long it has been waiting. */
export function since(at: string | null, now = Date.now()): string {
  const minutes = at ? Math.max(0, Math.round((now - Date.parse(at)) / 60_000)) : NaN;
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "under 1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`;
}

export type Standing = { state: WorkState; label: string; line: string; quiet?: boolean };

/** What is happening with a client, for a person who has to decide which one to open. */
export function standing(
  input: {
    status: ProjectStatus;
    /** What waits for a person, the most urgent first. */
    needs: { title: string; since: string | null }[];
    /** A month was just started and the Brain is planning it. */
    planningMonth?: boolean;
    /** The latest month, once execution has started. */
    run: { status: RunStatus; allDone: boolean; lastActivity: string | null } | null;
  },
  now = Date.now()
): Standing {
  const { status, needs, run } = input;
  if (needs.length) {
    const more = needs.length - 1;
    const waited = since(needs[0].since, now);
    return {
      state: "person",
      label: needs[0].title,
      line: [waited && `Waiting ${waited}`, more > 0 && `${more} more ${more === 1 ? "question" : "questions"}`].filter(Boolean).join(" · "),
    };
  }
  if (input.planningMonth) return { state: "running", label: "Planning the month", line: "You will be asked to approve the plan" };
  if (run) {
    const at = since(run.lastActivity, now);
    const line = at ? `Last activity ${at} ago` : "";
    if (run.status === "done") return { state: "done", label: "Month finished", line };
    if (run.status === "stopped") return { state: "stopped", label: "Stopped", line };
    if (run.status === "planning") return { state: "running", label: "Being set up", line };
    // A month with work left, nobody to wait for, and no movement for a day: a stall worth a look.
    const quiet = !run.allDone && !!run.lastActivity && now - Date.parse(run.lastActivity) > DAY;
    return quiet ? { state: "running", label: "Running", line: `Nothing has happened for ${at}`, quiet } : { state: "running", label: "Running", line };
  }
  if (status === "plan_ready") return { state: "next", label: "Ready to start", line: "The plan is finished. Start when you want to" };
  return { state: planningNextStep(status) ? "next" : "running", label: statusLabel(status), line: "RevenueOS is working on it" };
}

/** "Step 2 of 3: Checklist" while the plan is being made, and how many of the three are finished. */
export function planningStep(status: ProjectStatus) {
  const step = Math.min(3, reachedStep(status));
  return { done: step - 1, text: `Step ${step} of 3: ${PLANNING_STEPS[step - 1]}` };
}
