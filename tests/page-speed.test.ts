import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

// The real readers against a stand-in database and WhatsApp tool.

const ID = "11111111-1111-4111-8111-111111111111";
type Call = { id: number; task_row_id: number; finished_at: string; output: unknown };
let calls: Call[] = [];
let outputsRead: number[] = [];
let detachedAt: string | null = null;
let wa: "linked" | "none" | "down" = "linked";
let asked: string[] = [];

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://fake");
  const send = (status: number, data: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  const one = (data: unknown) => send(200, req.headers.accept?.includes("vnd.pgrst.object") ? data : [data]);
  if (url.pathname.startsWith("/wa")) {
    asked.push(req.method ?? "");
    if (wa === "down") return send(503, {});
    if (wa === "none" && req.method === "GET") return send(404, {});
    wa = "linked";
    return send(200, { exists: true, email: "a@b.example", connected: true, devices: [{ id: 1, name: "x", phone: "91", status: "connected" }] });
  }
  if (url.pathname.endsWith("/brain_tool_calls")) {
    const list = (name: string) => url.searchParams.get(name)?.match(/\d+/g)?.map(Number);
    const rows = calls
      .filter((c) => (list("id") ?? [c.id]).includes(c.id) && (list("task_row_id") ?? [c.task_row_id]).includes(c.task_row_id))
      .sort((a, b) => b.id - a.id);
    if (!url.searchParams.get("select")?.includes("output")) return send(200, rows.map((c) => ({ ...c, output: undefined })));
    outputsRead.push(...rows.map((c) => c.id));
    return send(200, rows);
  }
  if (url.pathname.endsWith("/revenueos_projects")) {
    return one({ id: ID, brain_customer_key: "acme-1", customer_email: "a@b.example", customer_name: "Acme", seo_automation: null });
  }
  if (url.pathname.endsWith("/revenueos_brain_accounts")) {
    return one({ project_id: ID, workspace_password: "longenough", detached_accounts: detachedAt ? { whatsapp: detachedAt } : {} });
  }
  return send(200, []);
});

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: address,
    SUPABASE_SERVICE_ROLE_KEY: "test",
    WHATSAPP_TOOL_URL: `${address}/wa`,
    WHATSAPP_TOOL_KEY: "test",
  });
});
after(() => {
  server.close();
  server.closeAllConnections();
});

const output = (name: string) => ({ body: { campaign: { name } } });

test("a stored campaign is read once, and again only when it was written again", async () => {
  const { loadEmailPlans } = await import("../lib/brain/read");
  const names = async () => [...(await loadEmailPlans([7, 8]))].map(([task, plan]) => `${task} ${plan.name}`).sort();
  calls = [
    { id: 1, task_row_id: 7, finished_at: "t1", output: output("old") },
    { id: 2, task_row_id: 7, finished_at: "t2", output: output("new") },
    { id: 3, task_row_id: 8, finished_at: "t3", output: null },
  ];
  assert.deepEqual(await names(), ["7 new"]);
  assert.deepEqual(outputsRead.sort(), [1, 2, 3]);
  outputsRead = [];
  assert.deepEqual(await names(), ["7 new"]);
  assert.deepEqual(outputsRead, []);
  calls[1] = { ...calls[1], finished_at: "t4", output: output("newer") };
  calls.push({ id: 4, task_row_id: 8, finished_at: "t5", output: output("other") });
  assert.deepEqual(await names(), ["7 newer", "8 other"]);
  assert.deepEqual(outputsRead.sort(), [2, 4]);
  assert.equal((await loadEmailPlans([])).size, 0);
});

test("WhatsApp: a tool that does not answer shows its last answer, with the time", async () => {
  const { projectWaAccount } = await import("../lib/brain/whatsapp-account");
  wa = "down";
  assert.deepEqual([(await projectWaAccount(ID, "acme-1")).known, (await projectWaAccount(ID, "acme-1")).asOf], [false, undefined]);
  assert.ok(!asked.includes("POST"), "no account is made while it is not known whether there is one");

  wa = "none";
  asked = [];
  assert.equal((await projectWaAccount(ID, "acme-1")).connected, true);
  assert.deepEqual(asked, ["GET", "POST"]);
  asked = [];
  assert.equal((await projectWaAccount(ID, "acme-1")).asOf, undefined);
  assert.deepEqual(asked, ["GET"]);

  wa = "down";
  const last = await projectWaAccount(ID, "acme-1");
  assert.ok(last.connected && last.asOf);
  const { whatsappReadiness } = await import("../lib/brain/credentials-view");
  assert.equal(whatsappReadiness(true, last).state, "unknown");
  assert.equal((await projectWaAccount(ID, "other-1")).known, false);

  // Detached: what was true before says nothing any more.
  detachedAt = "2027-01-01T00:00:00Z";
  assert.equal((await projectWaAccount(ID, "acme-1")).known, false);
  detachedAt = null;
  assert.equal((await projectWaAccount(ID, "acme-1")).known, false);
});
