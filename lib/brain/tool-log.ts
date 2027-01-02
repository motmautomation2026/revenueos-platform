import "server-only";

// One line in the server log for every refused or unanswered call to a tool, so a failure can be found without asking
// the person what they saw. Never the request body (it holds passwords); ids in the address are fine, its query is not.

/** A tool did not answer within the time limit (fetch aborted by AbortSignal.timeout). */
export const isTimeout = (error: unknown) => error instanceof Error && error.name === "TimeoutError";

export function logToolFailure(tool: string, path: string, status: number, reply?: unknown): void {
  const text = reply instanceof Error ? `${reply.name}: ${reply.message}` : typeof reply === "string" ? reply : "";
  console.error(`[tool ${tool}] ${path.split("?")[0]} -> ${status || "no answer"}${text ? `: ${text.slice(0, 300)}` : ""}`);
}
