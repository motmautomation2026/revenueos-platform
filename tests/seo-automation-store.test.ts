import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";

// The real auto-build code against a small stand-in for the database's REST API and the two tools: what is counted is
// how often a (paid) step really reaches a tool.

const ID = "11111111-1111-4111-8111-111111111111";
type Row = Record<string, unknown>;
type Saved = { updatedAt?: string | null; claim?: unknown; landingGenerationId?: string | null; error?: string | null; enabled?: boolean };

let tables: Record<string, Row[]>;
let broken: Set<string>;
let calls: Record<string, number>;
let saves: number;
let failSavesAfter: number;
let refusePage: string | null;

const saved = () => tables.revenueos_projects[0].seo_automation as Saved | null;

beforeEach(() => {
  tables = {
    revenueos_projects: [
      { id: ID, brain_customer_key: "acme-1", customer_email: "a@b.example", customer_name: "Acme", seo_automation: { enabled: true } },
    ],
    revenueos_brain_accounts: [{ project_id: ID, workspace_password: "longenough" }],
    landingpage_accounts: [{ client_reference: "acme-1", user_id: "u1", email: "a@b.example" }],
    landingpage_projects: [],
    landingpage_generations: [],
    pseo_accounts: [{ client_reference: "acme-1", user_id: "u1", email: "a@b.example" }],
    pseo_projects: [],
    pseo_entries: [],
    pseo_plans: [],
    pseo_publish_targets: [],
  };
  broken = new Set();
  calls = {};
  saves = 0;
  failSavesAfter = Infinity;
  refusePage = null;
});

const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const url = new URL(req.url ?? "/", "http://fake");
  const send = (status: number, data: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  const rest = url.pathname.match(/^\/rest\/v1\/(\w+)$/);
  if (!rest) {
    const path = url.pathname.replace("/api/v1/integrations/revenueos", "").replace(/\/generations\/\w+/, "");
    calls[path] = (calls[path] ?? 0) + 1;
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (path === "/generate") {
      const id = `g${calls[path]}`;
      tables.landingpage_generations.push({ id, user_id: "u1", stage: "scraping", stage_status: "running", error_message: null });
      return send(200, { generationId: id });
    }
    const entryId = body ? (JSON.parse(body).entryId as string | undefined) : undefined;
    if (path === "/publish" && entryId && entryId === refusePage) return send(402, { error: "Not enough credits" });
    const entry = tables.pseo_entries.find((e) => e.id === entryId);
    if (path === "/publish" && entry) entry.generation_status = "queued";
    return send(200, {});
  }
  const table = rest[1];
  if (broken.has(table)) return send(500, { message: "connection lost" });
  const value = (row: Row, column: string) => {
    const [name, key] = column.split("->>");
    return key ? ((row[name] as Row | null)?.[key] ?? null) : (row[name] ?? null);
  };
  let rows = tables[table] ?? [];
  for (const [column, filter] of url.searchParams) {
    if (["select", "order", "limit"].includes(column)) continue;
    rows = rows.filter((row) => {
      const v = value(row, column);
      if (filter.startsWith("eq.")) return String(v) === filter.slice(3);
      if (filter === "is.null") return v === null;
      if (filter === "not.is.null") return v !== null;
      if (filter.startsWith("in.")) return filter.slice(4, -1).replaceAll('"', "").split(",").includes(String(v));
      throw new Error(`filter not known to the test: ${column}=${filter}`);
    });
  }
  if (req.method === "PATCH") {
    if (++saves > failSavesAfter) return send(500, { message: "connection lost" });
    for (const row of rows) Object.assign(row, JSON.parse(body));
  }
  if (!req.headers.accept?.includes("vnd.pgrst.object")) return send(200, rows);
  return rows.length === 1 ? send(200, rows[0]) : send(406, { code: "PGRST116", message: "no rows", details: "0 rows" });
});
let store: typeof import("../lib/brain/seo-automation-store");
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: address,
    SUPABASE_SERVICE_ROLE_KEY: "test",
    LANDINGPAGE_TOOL_URL: address,
    LANDINGPAGE_TOOL_KEY: "test",
    PSEO_TOOL_URL: address,
    PSEO_TOOL_KEY: "test",
  });
  store = await import("../lib/brain/seo-automation-store");
});
after(() => {
  server.close();
  server.closeAllConnections();
});
const advanceSeoAutomation = (id: string) => store.advanceSeoAutomation(id);
const loadSeoAutomation = (id: string) => store.loadSeoAutomation(id);
const retrySeoAutomation = (id: string) => store.retrySeoAutomation(id);
const setSeoAutomationEnabled = (id: string, on: boolean) => store.setSeoAutomationEnabled(id, on);

test("two tabs at once start ONE build, and its id is saved", async () => {
  await Promise.all([advanceSeoAutomation(ID), advanceSeoAutomation(ID), advanceSeoAutomation(ID)]);
  assert.equal(calls["/generate"], 1);
  assert.equal(saved()?.landingGenerationId, "g1");
  assert.equal(saved()?.claim, null);
});

test("a failed read starts nothing and says so", async () => {
  for (const table of ["landingpage_accounts", "landingpage_projects", "pseo_accounts", "pseo_projects"]) {
    broken = new Set([table]);
    const r = await advanceSeoAutomation(ID);
    assert.ok(r.ok && r.view.decision.phase === "unreadable" && r.view.decision.waiting, table);
  }
  assert.deepEqual(calls, {});
  broken = new Set(["revenueos_projects"]);
  const r = await advanceSeoAutomation(ID);
  assert.ok(!r.ok && /Couldn't read/.test(r.error));
  assert.equal((await loadSeoAutomation(ID)).available, false);
});

test("a build whose id could not be saved is never built a second time by itself", async () => {
  failSavesAfter = 1; // the claim is saved, the result is not
  const r = await advanceSeoAutomation(ID);
  assert.equal(r.ok, false);
  failSavesAfter = Infinity;
  await advanceSeoAutomation(ID);
  assert.equal(calls["/generate"], 1);
  (saved() as { claim: { at: string } }).claim.at = new Date(Date.now() - 20 * 60_000).toISOString();
  const later = await advanceSeoAutomation(ID);
  assert.ok(later.ok && /interrupted/.test(later.view.label));
  assert.equal(calls["/generate"], 1);
});

test("try again after a failed build really builds again", async () => {
  await advanceSeoAutomation(ID);
  Object.assign(tables.landingpage_generations[0], { stage: "site_building", stage_status: "failed", error_message: "AI was busy" });
  const failed = await loadSeoAutomation(ID);
  assert.match(failed.label, /build failed: AI was busy\. Try again builds a new page/);
  await retrySeoAutomation(ID);
  assert.equal(calls["/generate"], 2);
  assert.equal(saved()?.landingGenerationId, "g2");
});

test("turning auto-build off while a step runs stays off, and the step's result is kept", async () => {
  const step = advanceSeoAutomation(ID);
  while (!calls["/generate"]) await new Promise((resolve) => setTimeout(resolve, 5));
  await setSeoAutomationEnabled(ID, false);
  await step;
  assert.equal(saved()?.enabled, false);
  assert.equal(saved()?.landingGenerationId, "g1");
});

test("SEO pages: failed and stopped ones are not sent again, other sites are left alone, refusals are told", async () => {
  tables.revenueos_projects[0].seo_automation = { enabled: true, approved: true, pseoSiteId: "s1" };
  tables.pseo_projects = [{ id: "s2", user_id: "u1" }, { id: "s1", user_id: "u1" }];
  tables.pseo_plans = [{ project_id: "s1" }];
  tables.pseo_entries = [
    { id: "e1", project_id: "s1", status: "pending", generation_status: "idle" },
    { id: "e2", project_id: "s1", status: "pending", generation_status: "idle" },
    { id: "e3", project_id: "s1", status: "approved", generation_status: "failed" },
    { id: "e4", project_id: "s1", status: "pending", generation_status: "stopped" },
    { id: "e5", project_id: "s2", status: "pending", generation_status: "idle" },
  ];
  refusePage = "e2";
  const sent = await advanceSeoAutomation(ID);
  assert.equal(calls["/publish"], 2);
  assert.ok(sent.ok && /1 of 2 pages could not be sent.*Not enough credits/.test(sent.view.label));
  refusePage = null;
  await retrySeoAutomation(ID); // the refused one and the failed one
  assert.equal(calls["/publish"], 4);
  Object.assign(tables.pseo_entries[0], { generation_status: "live" });
  Object.assign(tables.pseo_entries[1], { generation_status: "live" });
  Object.assign(tables.pseo_entries[2], { generation_status: "failed" });
  for (let i = 0; i < 3; i++) await advanceSeoAutomation(ID);
  assert.equal(calls["/publish"], 4);
  assert.match((await loadSeoAutomation(ID)).label, /1 of 4 SEO pages could not be published/);
});
