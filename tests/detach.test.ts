import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { LANDING_CHANNEL } from "../lib/checklist-channels";
import { isBeforeDetach, parseDetached, type DetachTool } from "../lib/brain/detach";

// The real detach code against a stand-in database and tools.

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let broken: Set<string>;
let asked: string[]; // what reached a tool, without the questions whether it can detach
let bodies: Row[];
let old: boolean; // the tools do not have the detach request yet
let refuse: string | null;
let applied: boolean;

const row = () => tables.revenueos_brain_accounts[0];
const marks = () => (row().detached_accounts ?? {}) as Row;
const mailbox = (address: string) => tables.revenueos_project_credentials.find((r) => r.address === address)!;

beforeEach(() => {
  tables = {
    revenueos_projects: [{ id: ID, brain_customer_key: "acme-1", customer_email: "a@b.example", customer_name: "Acme", seo_automation: null }],
    revenueos_brain_accounts: [
      {
        project_id: ID, workspace_password: "longenough", email_client_reference: "acme-1", email_user_email: "a@b.example",
        calls_client_reference: null, calls_account_status: "created", calls_account_checked_at: "2026-12-01T00:00:00Z",
        detached_accounts: {},
      },
    ],
    revenueos_project_credentials: [
      {
        id: "m1", project_id: ID, channel: "email", address: "sales@b.example", status: "connected", removed_at: null, created_at: "1",
        public: { email: "sales@b.example", workspaceId: "ws1", mailboxId: "mb1", workspaceName: "Acme Old Name" }, secret: "x",
      },
    ],
    revenueos_brain_requests: [],
    brain_customer_runs: [],
    landingpage_accounts: [{ client_reference: "acme-1", user_id: "u1", email: "a@b.example" }],
    pseo_accounts: [{ client_reference: "acme-1", user_id: "u1", email: "a@b.example" }],
    whatsapp_devices: [{ client_reference: "acme-1", status: "connected" }, { client_reference: "other-1", status: "connected" }],
  };
  broken = new Set();
  asked = [];
  bodies = [];
  old = false;
  refuse = null;
  applied = true;
});

const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const url = new URL(req.url ?? "/", "http://fake");
  const send = (status: number, data: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  const table = url.pathname.match(/^\/rest\/v1\/(\w+)$/)?.[1];
  if (!table) {
    const isDetach = url.pathname.endsWith("/detach");
    if (isDetach && old) return send(404, { detail: "Not Found" });
    if (isDetach && req.method === "GET") return send(405, {});
    if (isDetach && url.pathname.startsWith("/wa") && !url.searchParams.get("client_reference")) return send(400, { error: "client_reference is required" });
    const tool = url.pathname.split("/")[1];
    asked.push(`${tool} ${isDetach ? "detach" : req.method === "GET" ? "look" : "make"}`);
    bodies.push(body ? JSON.parse(body) : {});
    if (isDetach && refuse) return send(409, tool === "mail" ? { error: { message: refuse } } : { detail: refuse });
    if (tool === "mail") return send(200, isDetach ? { detached: true } : { workspace_id: "ws1" });
    if (tool === "wa" && req.method === "GET") return send(404, {});
    return send(200, { exists: true, email: "a@b.example", detached: true });
  }
  if (broken.has(table)) return send(500, { message: "connection lost" });
  if (!applied && url.searchParams.get("select")?.includes("detached_accounts")) {
    return send(400, { code: "42703", message: "column revenueos_brain_accounts.detached_accounts does not exist" });
  }
  let rows = tables[table] ?? [];
  for (const [column, filter] of url.searchParams) {
    if (["select", "order", "limit", "on_conflict", "columns"].includes(column)) continue;
    rows = rows.filter((r) => {
      const [name, key] = column.split("->>");
      const v = key ? ((r[name] as Row | null)?.[key] ?? null) : (r[name] ?? null);
      if (filter.startsWith("eq.")) return String(v) === filter.slice(3);
      if (filter.startsWith("neq.")) return v !== null && String(v) !== filter.slice(4);
      if (filter === "is.null") return v === null;
      if (filter === "not.is.null") return v !== null;
      if (filter.startsWith("in.")) return filter.slice(4, -1).replaceAll('"', "").split(",").includes(String(v));
      throw new Error(`filter not known to the test: ${column}=${filter}`);
    });
  }
  if (req.method === "PATCH") for (const r of rows) Object.assign(r, JSON.parse(body));
  if (req.method === "DELETE") tables[table] = tables[table].filter((r) => !rows.includes(r));
  if (req.method === "POST") {
    const next = JSON.parse(body) as Row;
    tables[table] ??= [];
    const keys = (url.searchParams.get("on_conflict") ?? "").split(",");
    const there = tables[table].find((r) => keys.every((k) => r[k] === next[k]));
    if (there) Object.assign(there, next);
    else tables[table].push(next);
    return send(201, null);
  }
  if (!req.headers.accept?.includes("vnd.pgrst.object")) return send(200, rows);
  return rows.length === 1 ? send(200, rows[0]) : send(406, { code: "PGRST116", message: "no rows", details: "0 rows" });
});

let store: typeof import("../lib/brain/detach-store");
let accounts: typeof import("../lib/brain/tool-accounts");
let credentials: typeof import("../lib/brain/credentials-store");
let lock: typeof import("../lib/brain/client-email-store");
let status: typeof import("../lib/brain/account-status");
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
    QUICKHOWL_URL: `${address}/calls`,
    QUICKHOWL_KEY: "test",
    CREDENTIALS_KEY: Buffer.alloc(32, 1).toString("base64"),
  });
  store = await import("../lib/brain/detach-store");
  accounts = await import("../lib/brain/tool-accounts");
  credentials = await import("../lib/brain/credentials-store");
  lock = await import("../lib/brain/client-email-store");
  status = await import("../lib/brain/account-status");
});
after(() => {
  server.close();
  server.closeAllConnections();
});

const detach = (tool: DetachTool) => store.detachAccount(ID, USER, tool);
const refused = async (tool: DetachTool, why: RegExp) => {
  const before = JSON.stringify(tables);
  const result = await detach(tool);
  assert.ok(!result.ok && why.test(result.error), JSON.stringify(result));
  assert.equal(JSON.stringify(tables), before, "nothing may have changed");
};

// First: a yes is remembered for as long as the server runs.
test("a tool without the detach request gets no button and is not asked", async () => {
  old = true;
  assert.deepEqual([...(await store.detachable(["email", "calls", "whatsapp", "landing", "seo"]))], ["landing", "seo"]);
  for (const tool of ["email", "calls", "whatsapp"] as const) await refused(tool, /needs its latest version/);
  assert.deepEqual(asked, []);
  old = false;
  assert.equal((await store.detachable(["email", "calls", "whatsapp"])).size, 3);
});

test("email: mailboxes gone here, nothing makes it again by itself, and the same account comes back", async () => {
  assert.deepEqual(await detach("email"), { ok: true, message: "Email account detached." });
  assert.ok(mailbox("sales@b.example").removed_at);
  assert.deepEqual(mailbox("sales@b.example").public, { email: "sales@b.example" });
  assert.equal(row().email_client_reference, null);
  assert.equal(await credentials.emailAccountMade(ID), false);

  asked = [];
  assert.deepEqual(await accounts.makeToolAccounts(ID, ["Email"]), []);
  assert.deepEqual(asked, []);

  assert.deepEqual(await credentials.ensureEmailAccount(ID), { problem: null });
  assert.equal(bodies.at(-1)?.workspace_name, "Acme Old Name", "the tool gives it back only under the name it was made with");
  assert.equal(marks().email, undefined);
  assert.equal(await credentials.emailAccountMade(ID), true);
});

test("email: with another client email the new account gets the project's present name", async () => {
  await detach("email");
  tables.revenueos_projects[0].customer_email = "new@b.example";
  await credentials.ensureEmailAccount(ID);
  assert.deepEqual([bodies.at(-1)?.email, bodies.at(-1)?.workspace_name], ["new@b.example", "Acme"]);
});

test("email: a failed save can be finished by pressing it again", async () => {
  broken.add("revenueos_project_credentials");
  assert.ok(!(await detach("email")).ok);
  broken.clear();
  assert.ok((await detach("email")).ok);
});

test("all accounts detached = the client email is free", async () => {
  assert.deepEqual((await lock.loadEmailLock(ID))?.tools, ["Email", "AI calls", "Landing Page", "SEO Pages"]);
  for (const tool of ["email", "calls", "landing", "seo"] as const) assert.ok((await detach(tool)).ok, tool);
  assert.deepEqual((await lock.loadEmailLock(ID))?.tools, []);
});

test("calls: an account made later counts again", async () => {
  assert.ok((await detach("calls")).ok);
  assert.equal((await status.loadAccountStatus(ID)).calls.status, "unknown");
  row().calls_account_checked_at = new Date(Date.now() + 1000).toISOString();
  assert.equal((await status.loadAccountStatus(ID)).calls.status, "created");
});

test("whatsapp: only this project's phones are forgotten, and no account is made by itself", async () => {
  assert.ok((await detach("whatsapp")).ok);
  assert.deepEqual(tables.whatsapp_devices.map((d) => d.client_reference), ["other-1"]);
  asked = [];
  const { projectWaAccount } = await import("../lib/brain/whatsapp-account");
  assert.equal((await projectWaAccount(ID, "acme-1")).detached, true);
  assert.deepEqual(asked, ["wa look"]);
});

test("landing and SEO: each on its own; one that is linked again counts as there", async () => {
  tables.revenueos_projects[0].seo_automation = { enabled: false, landingGenerationId: "g1", updatedAt: "2026-12-01T00:00:00.000Z" };
  assert.ok((await detach("landing")).ok);
  assert.deepEqual([tables.landingpage_accounts.length, tables.pseo_accounts.length], [0, 1]);
  assert.equal((tables.revenueos_projects[0].seo_automation as Row).landingGenerationId, null);
  asked = [];
  await accounts.makeToolAccounts(ID, [LANDING_CHANNEL]);
  assert.deepEqual(asked, ["seo make"]);
  tables.landingpage_accounts.push({ client_reference: "acme-1", user_id: "u1", email: "a@b.example" });
  const { loadDetached } = await import("../lib/brain/detached");
  assert.deepEqual((await loadDetached(ID)).tools, {});
});

test("refused, and nothing changed: in use, shared, unreadable, or the tool says no", async () => {
  tables.brain_customer_runs = [{ id: 1, customer: "acme-1", status: "waiting_human", run_key: "r", created_at: "2026-12-01T00:00:00Z" }];
  for (const tool of ["email", "calls", "whatsapp"] as const) await refused(tool, /Execution is in progress/);
  tables.brain_customer_runs = [];

  tables.revenueos_projects[0].seo_automation = { enabled: true };
  for (const tool of ["landing", "seo"] as const) await refused(tool, /Auto-build is on/);
  tables.revenueos_projects[0].seo_automation = null;

  tables.revenueos_brain_accounts.push({ project_id: OTHER, email_client_reference: "acme-1", calls_client_reference: "acme-1" });
  for (const tool of ["email", "calls"] as const) await refused(tool, /Another project also uses/);
  tables.revenueos_brain_accounts.pop();

  row().calls_client_reference = "other-1";
  await refused("calls", /uses another project's account/);
  row().calls_client_reference = null;

  for (const table of ["brain_customer_runs", "revenueos_brain_requests"]) {
    broken = new Set([table]);
    await refused("email", /could not be checked/);
  }
  broken = new Set(["landingpage_accounts"]);
  await refused("landing", /could not be checked/);
  broken = new Set();
  assert.deepEqual(asked, []);

  refuse = "A campaign is still running.";
  for (const tool of ["email", "calls", "whatsapp"] as const) await refused(tool, /still running/);
});

test("before the database update: no detach, and accounts are made as before", async () => {
  applied = false;
  assert.ok(/0028/.test(((await detach("email")) as { error: string }).error));
  tables.landingpage_accounts = [];
  assert.deepEqual(await accounts.makeToolAccounts(ID, [LANDING_CHANNEL]), []);
  assert.deepEqual(asked, ["lp make", "seo make"]);
  assert.equal((await status.loadAccountStatus(ID)).calls.status, "created");
});

test("an unreadable mark makes no account", async () => {
  broken.add("revenueos_brain_accounts");
  assert.match((await accounts.makeToolAccounts(ID, ["WhatsApp"]))[0], /could not be checked/);
  assert.deepEqual(asked, []);
});

test("what was seen before the detach, or at no known time, does not count", () => {
  const at = "2027-01-02T10:00:00Z";
  assert.equal(isBeforeDetach("2027-01-02T09:00:00+00:00", at), true);
  assert.equal(isBeforeDetach(null, at), true);
  assert.equal(isBeforeDetach("2027-01-02T11:00:00Z", at), false);
  assert.equal(isBeforeDetach(null, undefined), false);
  assert.deepEqual(parseDetached({ email: at, calls: "x", other: at }), { email: at });
  assert.deepEqual(parseDetached(null), {});
});
