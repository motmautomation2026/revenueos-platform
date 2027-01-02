import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { LANDING_CHANNEL, type Channel } from "../lib/checklist-channels";

// The real code against a stand-in database and tools. Like the real ones, the Landing Page and SEO tools share one set
// of logins, and creating a login takes a moment: two at once for the same new email = one fails.

const ID = "11111111-1111-4111-8111-111111111111";
const ALL: Channel[] = ["Email", "WhatsApp", "AI calls", LANDING_CHANNEL];
let password: string | null;
let login: string | null; // the password of the shared login, null = no login yet
let creating: boolean;
let broken: string | null;
let down: string | null;
let made: string[];
let stored: Record<string, unknown>[]; // the credentials store
let sender: string | null; // the old checklist sender

beforeEach(() => {
  password = "longenough";
  login = broken = down = null;
  creating = false;
  made = [];
  stored = [];
  sender = null;
});

const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const send = (status: number, data: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  const path = new URL(req.url ?? "/", "http://fake").pathname;
  const table = path.match(/^\/rest\/v1\/(\w+)$/)?.[1];
  if (table === "revenueos_project_credentials") {
    if (req.method === "POST") stored.push(JSON.parse(body));
    return send(200, stored);
  }
  if (table === "revenueos_checklists") return send(200, { id: "c1" });
  if (table === "revenueos_checklist_items") return send(200, { answer: sender });
  if (table) {
    if (table === broken) return send(500, { message: "connection lost" });
    return send(200, table === "revenueos_projects" ? { brain_customer_key: "acme-1", customer_email: "a@b.example", customer_name: "Acme" } : { workspace_password: password });
  }
  const tool = path.split("/")[1];
  if (tool === down) return send(503, { error: "down" });
  assert.equal(JSON.parse(body).client_reference ?? JSON.parse(body).reference, "acme-1");
  if (tool !== "wa") {
    if (creating) return send(500, { error: "could not create account" });
    if (login === null) {
      creating = true;
      await new Promise((resolve) => setTimeout(resolve, 50));
      creating = false;
      login = JSON.parse(body).password;
    } else if (tool !== "mail" && login !== JSON.parse(body).password) {
      return send(403, { error: "An account with this email already exists, and this password does not open it" });
    }
  }
  made.push(tool);
  send(200, tool === "mail" ? { workspace_id: "ws1" } : { exists: true, email: "a@b.example" });
});

let make: (typeof import("../lib/brain/tool-accounts"))["makeToolAccounts"];
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: address,
    SUPABASE_SERVICE_ROLE_KEY: "test",
    LANDINGPAGE_TOOL_URL: `${address}/lp`,
    LANDINGPAGE_TOOL_KEY: "test",
    PSEO_TOOL_URL: `${address}/seo`,
    PSEO_TOOL_KEY: "test",
    WHATSAPP_TOOL_URL: `${address}/wa`,
    WHATSAPP_TOOL_KEY: "test",
    EMAIL_TOOL_URL: `${address}/mail`,
    EMAIL_TOOL_KEY: "test",
    CREDENTIALS_KEY: Buffer.alloc(32, 1).toString("base64"),
  });
  make = (await import("../lib/brain/tool-accounts")).makeToolAccounts;
});
after(() => {
  server.close();
  server.closeAllConnections();
});

test("every ticked tool gets its account, those that share a login one after the other", async () => {
  assert.deepEqual(await make(ID, ALL), []);
  assert.deepEqual([...made].sort(), ["lp", "mail", "seo", "wa"]);
  assert.deepEqual(made.filter((tool) => tool !== "wa"), ["lp", "seo", "mail"]);
});

test("an unticked channel gets no account", async () => {
  assert.deepEqual(await make(ID, ["AI calls"]), []);
  assert.deepEqual(made, []);
  await make(ID, ["WhatsApp"]);
  assert.deepEqual(made, ["wa"]);
});

test("a login with another password is said in plain words, and WhatsApp is still made", async () => {
  login = "somethingelse";
  const problems = await make(ID, ALL);
  assert.equal(problems.length, 2);
  for (const problem of problems) assert.match(problem, /^(Landing Page|SEO Pages): .*different password.*Change password/);
  assert.deepEqual([...made].sort(), ["mail", "wa"]);
});

test("one tool down does not stop the others", async () => {
  down = "lp";
  assert.deepEqual(await make(ID, ALL), ["Landing Page: The tool did not answer. Try again in a minute."]);
  assert.deepEqual([...made].sort(), ["mail", "seo", "wa"]);
});

test("no password is said; an unreadable one is never called missing", async () => {
  password = null;
  assert.match((await make(ID, ALL))[0], /password is missing/);
  broken = "revenueos_brain_accounts";
  assert.match((await make(ID, ALL))[0], /could not be checked/);
  assert.deepEqual(made, []);
});

test("the email account is made once, its name is kept, and it is never taken for a mailbox", async () => {
  await make(ID, ["Email"]);
  await make(ID, ["Email"]);
  assert.deepEqual(made, ["mail"]);
  assert.equal(stored.length, 1);
  assert.deepEqual(stored[0].public, { workspaceId: "ws1", workspaceName: "Acme" });
  assert.ok(stored[0].removed_at);
});

test("a project still sending from its old checklist sender is left alone", async () => {
  sender = "sales@b.example";
  assert.deepEqual(await make(ID, ["Email"]), []);
  assert.deepEqual([made, stored], [[], []]);
});
