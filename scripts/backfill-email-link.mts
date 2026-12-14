// Backfill the email-tool link for projects that connected a mailbox on the Credentials tab (Test & connect) before
// it was saved: revenueos_brain_accounts.email_client_reference (= the project's brain key, the reference Test &
// connect provisions under) and email_user_email (= the customer email, the account's login) where they are empty.
// Same rule as Test & connect now (lib/credentials.ts emailAccountLink): a set reference is never changed (a project
// reusing another project's account keeps it).
//
//   npx tsx scripts/backfill-email-link.mts --dry-run     lists what would be written; writes nothing
//   npx tsx scripts/backfill-email-link.mts               writes it, then reads every row back and compares
//
// Needs the Supabase URL and server key (environment or .env.local / .env). Prints project names and references only.
// The view brain_email_mailboxes lists a connected mailbox's workspace by itself once 0024 is applied.

import { existsSync, readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { emailAccountLink } from "../lib/credentials.ts";

const dryRun = process.argv.includes("--dry-run");
const stop = (message: string): never => {
  console.error(`STOPPED: ${message}`);
  process.exit(1);
};

function envFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  return Object.fromEntries(
    readFileSync(path, "utf8")
      .split(/\r?\n/)
      .map((line) => line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/))
      .filter((m): m is RegExpMatchArray => !!m)
      .map((m) => [m[1], m[2].trim().replace(/^(['"])(.*)\1$/, "$2")])
  );
}
const env = { ...envFile(".env"), ...envFile(".env.local"), ...process.env } as Record<string, string | undefined>;
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) stop("No Supabase URL or server key.");
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

const must = <T>(reply: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (reply.error) stop(`${what}: ${reply.error.message}`);
  return (reply.data ?? []) as T;
};

type Stored = { project_id: string; public: { workspaceId?: string; mailboxId?: string } | null };
type Project = { id: string; customer_name: string; customer_email: string | null; brain_customer_key: string | null };
type Account = { project_id: string; email_client_reference: string | null; email_user_email: string | null };

const stored = must<Stored[]>(
  await db.from("revenueos_project_credentials").select("project_id, public").eq("channel", "email").eq("status", "connected").is("removed_at", null),
  "revenueos_project_credentials (is 0023 applied?)"
);
const connected = [...new Set(stored.filter((r) => r.public?.workspaceId && r.public?.mailboxId).map((r) => r.project_id))];
const projects = connected.length
  ? must<Project[]>(await db.from("revenueos_projects").select("id, customer_name, customer_email, brain_customer_key").in("id", connected), "projects")
  : [];
const accounts = connected.length
  ? must<Account[]>(await db.from("revenueos_brain_accounts").select("project_id, email_client_reference, email_user_email").in("project_id", connected), "accounts")
  : [];
const byProject = new Map(accounts.map((a) => [a.project_id, a]));

const writes = projects
  .map((p) => ({ project: p, link: emailAccountLink(byProject.get(p.id) ?? null, (p.brain_customer_key ?? "").trim(), (p.customer_email ?? "").trim().toLowerCase()) }))
  .filter((w): w is { project: Project; link: NonNullable<typeof w.link> } => w.link !== null);

console.log(`${connected.length} project(s) with a connected mailbox; ${writes.length} need the link:`);
for (const { project, link } of writes) console.log(`  ${project.customer_name}: email_client_reference -> ${link.email_client_reference}`);
if (dryRun || !writes.length) {
  console.log(dryRun ? "Dry run: nothing written." : "Nothing to do.");
  process.exit(0);
}

let bad = 0;
for (const { project, link } of writes) {
  must(await db.from("revenueos_brain_accounts").upsert({ project_id: project.id, ...link }, { onConflict: "project_id" }).select("project_id"), project.customer_name);
  const back = must<Account[]>(
    await db.from("revenueos_brain_accounts").select("project_id, email_client_reference, email_user_email").eq("project_id", project.id),
    "read back"
  )[0];
  const ok = back?.email_client_reference === link.email_client_reference && back?.email_user_email === link.email_user_email;
  if (!ok) bad += 1;
  console.log(`  ${ok ? "OK  " : "DIFF"} ${project.customer_name}`);
}
if (bad) stop(`${bad} row(s) did not read back as written.`);
console.log("Done.");
