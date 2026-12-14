// Moves the old plain-text secrets into the encrypted Credentials store (revenueos_project_credentials, 0023):
//   - a project's complete checklist sender (SENDER-* answers) -> one email mailbox row, status "saved" (not tested)
//   - revenueos_brain_accounts.calls_user_password / calls_vobiz_auth_token -> the project's 'call' row
//   - SENDER-STYLE -> revenueos_projects.email_style (when not chosen yet)
// workspace_password is NOT moved (every tool, the landing page tool included, reads it).
//
//   npx tsx scripts/migrate-credentials.mts --dry-run     lists what would move; writes nothing
//   npx tsx scripts/migrate-credentials.mts               moves it, then reads every new row back and compares
//
// Needs 0023 applied and CREDENTIALS_KEY (the same key as the app and the Brain worker), the Supabase URL and server
// key, from the environment or .env.local / .env. Prints names and counts only, never a value. Never overwrites: a
// project that already has a row for that mailbox / its calls is skipped. The old fields are left as they are
// (overwriting them is a separate, later step).

import { existsSync, readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { credentialsKey, decryptSecret, encryptSecret } from "../lib/credentials-crypto.ts";

const SECURITY = ["STARTTLS (port 587)", "SSL/TLS (port 465)"]; // lib/checklist-sender.ts SENDER_SECURITY
const STYLE: Record<string, string> = { "Personalised for each recipient": "HYPER_PERSONALIZED", "Same email for everyone": "STANDARD" };
const TABLE = "revenueos_project_credentials";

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
const key = credentialsKey(env.CREDENTIALS_KEY) ?? stop("CREDENTIALS_KEY is missing or not 32 bytes (base64).");
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) stop("No Supabase URL or server key.");
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

const must = <T>(reply: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (reply.error) stop(`${what}: ${reply.error.message}`);
  return (reply.data ?? []) as T;
};

type Project = { id: string; customer_name: string; email_style: string | null };
type Item = { checklist_id: string; code: string; answer: string | null };
type Existing = { project_id: string; channel: string; address: string };

const projects = must<Project[]>(await db.from("revenueos_projects").select("id, customer_name, email_style"), "projects (is 0023 applied?)");
const existing = must<Existing[]>(await db.from(TABLE).select("project_id, channel, address"), `${TABLE} (is 0023 applied?)`);
const checklists = must<{ id: string; project_id: string }[]>(
  await db.from("revenueos_checklists").select("id, project_id").eq("is_active", true),
  "checklists"
);
const items = must<Item[]>(
  await db.from("revenueos_checklist_items").select("checklist_id, code, answer").like("code", "SENDER-%"),
  "checklist items"
);
const accounts = must<{ project_id: string; calls_user_password: string | null; calls_vobiz_auth_token: string | null }[]>(
  await db.from("revenueos_brain_accounts").select("project_id, calls_user_password, calls_vobiz_auth_token"),
  "brain accounts"
);

const has = (projectId: string, channel: string, address: string) =>
  existing.some((row) => row.project_id === projectId && row.channel === channel && row.address === address);

type Planned = { project: Project; channel: "email" | "call"; address: string; public: object; secret: Record<string, string>; style?: string };
const planned: Planned[] = [];
const styles: { project: Project; style: string }[] = [];

for (const project of projects) {
  const checklist = checklists.find((c) => c.project_id === project.id);
  const answer = (code: string) =>
    (items.find((i) => i.checklist_id === checklist?.id && i.code === code)?.answer ?? "").trim();
  const sender = {
    name: answer("SENDER-NAME"),
    email: answer("SENDER-EMAIL").toLowerCase(),
    host: answer("SENDER-SMTP-HOST"),
    security: answer("SENDER-SMTP-SECURITY"),
    imapHost: answer("SENDER-IMAP-HOST"),
  };
  const password = answer("SENDER-SMTP-PASSWORD");
  if (password || sender.email) {
    // The same rule as the Brain's sender_of: a half-filled sender was never used, so it is not moved either.
    if (!(sender.name && sender.email && sender.host && password && SECURITY.includes(sender.security))) {
      console.log(`SKIP  ${project.customer_name}: checklist sender incomplete, not moved`);
    } else if (has(project.id, "email", sender.email)) {
      console.log(`SKIP  ${project.customer_name}: mailbox ${sender.email} already in the store`);
    } else {
      planned.push({ project, channel: "email", address: sender.email, public: sender, secret: { password } });
    }
  }
  if (!project.email_style && STYLE[answer("SENDER-STYLE")]) styles.push({ project, style: STYLE[answer("SENDER-STYLE")] });

  const account = accounts.find((a) => a.project_id === project.id);
  const secret = Object.fromEntries(
    (["calls_user_password", "calls_vobiz_auth_token"] as const)
      .map((column) => [column, (account?.[column] ?? "").trim()])
      .filter(([, value]) => value)
  );
  if (Object.keys(secret).length) {
    if (has(project.id, "call", "calls")) console.log(`SKIP  ${project.customer_name}: calls secrets already in the store`);
    else planned.push({ project, channel: "call", address: "calls", public: {}, secret });
  }
}

for (const p of planned) {
  console.log(`${dryRun ? "WOULD MOVE" : "MOVE"}  ${p.project.customer_name}: ${p.channel} ${p.channel === "email" ? p.address : ""} [${Object.keys(p.secret).join(", ")}]`);
}
for (const s of styles) console.log(`${dryRun ? "WOULD SET" : "SET"}  ${s.project.customer_name}: email_style ${s.style}`);
if (dryRun) {
  console.log(`\nDry run: ${planned.length} row(s) and ${styles.length} email style(s) would move. Nothing was written.`);
  process.exit(0);
}

let ok = 0;
let bad = 0;
for (const p of planned) {
  const inserted = await db
    .from(TABLE)
    .insert({ project_id: p.project.id, channel: p.channel, address: p.address, public: p.public, secret: encryptSecret(JSON.stringify(p.secret), key), status: "saved" })
    .select("secret")
    .single<{ secret: string }>();
  // Read back from the database and compare with the source: the old field stays the fallback until this says OK.
  const back = inserted.data ? await db.from(TABLE).select("secret").eq("project_id", p.project.id).eq("channel", p.channel).eq("address", p.address).single<{ secret: string }>() : null;
  let same = false;
  try {
    same = !!back?.data && JSON.stringify(JSON.parse(decryptSecret(back.data.secret, key))) === JSON.stringify(p.secret);
  } catch {
    same = false;
  }
  console.log(`${same ? "OK      " : "MISMATCH"}  ${p.project.customer_name}: ${p.channel}${inserted.error ? ` (${inserted.error.message})` : ""}`);
  if (same) ok += 1;
  else bad += 1;
}
for (const s of styles) {
  const { error } = await db.from("revenueos_projects").update({ email_style: s.style }).eq("id", s.project.id).is("email_style", null);
  console.log(`${error ? "FAILED" : "OK    "}  ${s.project.customer_name}: email_style${error ? ` (${error.message})` : ""}`);
}
console.log(`\n${ok} moved and read back OK, ${bad} mismatch(es). The old plain-text fields are unchanged.`);
process.exit(bad ? 1 : 0);
