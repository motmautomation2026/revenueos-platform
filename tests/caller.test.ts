import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCallerView,
  callerOptionLabel,
  callerOptions,
  callerSchema,
  normaliseDid,
  projectWithNumber,
  sharedAccountColumns,
  type AccountRow,
  type OwnerProject,
} from "../lib/brain/caller";

test("accepts a valid Indian number written every common way", () => {
  for (const input of ["+918065382389", "918065382389", "08065382389", "8065382389", "+91 80 6538 2389", "+91-806-538-2389"]) {
    assert.equal(normaliseDid(input), "+918065382389", input);
  }
});

test("accepts a mobile number too", () => {
  assert.equal(normaliseDid("+919876543210"), "+919876543210");
  assert.equal(normaliseDid("9876543210"), "+919876543210");
});

test("rejects a national number that starts with 0", () => {
  assert.equal(normaliseDid("+910065382389"), null);
  assert.equal(normaliseDid("0065382389"), null);
});

test("rejects the wrong number of national digits", () => {
  assert.equal(normaliseDid("+9180653823"), null); // 8 national digits
  assert.equal(normaliseDid("+91806538238900"), null); // 12 national digits
  assert.equal(normaliseDid("806538238"), null); // 9 digits
});

test("rejects non-numeric and empty input", () => {
  for (const input of ["", "   ", "not a number", "+91abcdefghij", "++918065382389"]) {
    assert.equal(normaliseDid(input), null, input);
  }
});

test("rejects a bare number with no country code that the old rule would have mangled", () => {
  // 8 to 15 digits used to pass and become "+<digits>"; now a non-Indian-shaped number is refused.
  assert.equal(normaliseDid("12345678"), null);
  assert.equal(normaliseDid("+14155552671"), null); // a US number: not an Indian DID
});

// ---- Sharing another project's number (the owner's projects; fake data) ----

const project = (id: string, name: string, extra: Partial<OwnerProject> = {}): OwnerProject => ({
  id,
  customer_name: name,
  customer_email: `${id}@client.test`,
  brain_customer_key: `${id}-key`,
  archived_at: null,
  ...extra,
});
const line = (id: string, did: string, extra: Record<string, string | null> = {}): AccountRow => ({
  project_id: id,
  calls_did: did,
  calls_vobiz_auth_id: "MA_" + id,
  calls_vobiz_auth_token: "tok-secret-" + id,
  ...extra,
});
const shares = (id: string, reference: string, email: string): AccountRow => ({
  project_id: id,
  calls_client_reference: reference,
  calls_user_email: email,
  calls_user_password: "pw-secret",
});

test("a project with its own complete line is offered, shown by number and project name", () => {
  const projects = [project("cur", "This one"), project("anv", "Anvixa Ai Version2")];
  const options = callerOptions("cur", projects, [line("anv", "+917965861049")]);
  assert.equal(options.length, 1);
  assert.deepEqual(options[0], {
    projectId: "anv",
    name: "Anvixa Ai Version2",
    reference: "anv-key",
    email: "anv@client.test",
    number: "+917965861049",
  });
  assert.equal(callerOptionLabel(options[0]), "+917965861049 · Anvixa Ai Version2");
  assert.ok(!JSON.stringify(options).includes("tok-secret"), "no secret in the options sent to the browser");
});

test("an incomplete own line, or one the Brain cannot open an account for, is not offered", () => {
  const projects = [project("cur", "This one"), project("a", "No token"), project("b", "No email", { customer_email: " " }),
    project("c", "No key", { brain_customer_key: null }), project("d", "No number")];
  const rows = [line("a", "+917965861041", { calls_vobiz_auth_token: "" }), line("b", "+917965861042"),
    line("c", "+917965861043"), line("d", "")];
  assert.deepEqual(callerOptions("cur", projects, rows), []);
});

test("a shared account with no known number keeps reference · email; one option per account", () => {
  const projects = [project("cur", "This one"), project("anv", "Anvixa"), project("p1", "Durel"), project("p2", "Other")];
  const rows = [line("anv", "+917965861049"), shares("p1", "anv-key", "anv@client.test"), shares("p2", "motm-tech", "ops@motm.test")];
  const options = callerOptions("cur", projects, rows);
  assert.deepEqual(options.map(callerOptionLabel), ["+917965861049 · Anvixa", "motm-tech · ops@motm.test"],
    "Durel shares Anvixa's account: listed once, with its number");
  assert.deepEqual(options.map((option) => option.projectId), ["anv", "p2"]);
});

test("archived projects and the project's own account are never offered", () => {
  const archived = "2026-12-01T00:00:00Z";
  const projects = [project("cur", "This one"), project("old", "Archived line", { archived_at: archived }),
    project("olds", "Archived share", { archived_at: archived }), project("back", "Shares this one")];
  const rows = [line("old", "+917965861049"), shares("olds", "motm-tech", "ops@motm.test"), shares("back", "cur-key", "cur@client.test")];
  assert.deepEqual(callerOptions("cur", projects, rows), []);
});

test("sharing an own line copies the account the Brain opens for it (run_for.py)", () => {
  const source = project("anv", "Anvixa Ai Version2", { customer_email: " Owner@Client.TEST " });
  assert.deepEqual(sharedAccountColumns(source, line("anv", "+917965861049", { workspace_password: "ws-pass" })), {
    calls_client_reference: "anv-key",
    calls_user_email: "owner@client.test",
    calls_user_password: "ws-pass",
    calls_user_full_name: "Anvixa Ai Version2",
    calls_user_company: "Anvixa Ai Version2",
  });
  assert.equal(sharedAccountColumns(source, line("anv", "+917965861049"))?.calls_user_password, "owner@client.test",
    "no workspace password = the email, as the Brain does");
  assert.equal(sharedAccountColumns(source, line("anv", "+917965861049", { calls_vobiz_auth_id: "" })), null);
  assert.equal(sharedAccountColumns(source, undefined), null);
});

test("sharing a project that itself shares an account copies that account as it is", () => {
  const copied = sharedAccountColumns(project("p1", "Durel"), shares("p1", "motm-tech", "ops@motm.test"));
  assert.deepEqual(copied, {
    calls_client_reference: "motm-tech",
    calls_user_email: "ops@motm.test",
    calls_user_password: "pw-secret",
    calls_user_full_name: null,
    calls_user_company: null,
  });
});

test("a number another active project already calls from is found, however it is written", () => {
  const projects = [project("cur", "This one"), project("anv", "Anvixa"), project("old", "Old", { archived_at: "2026-12-01" }),
    project("p1", "Shares")];
  const rows = [line("anv", "+917965861049"), line("old", "+917965861050"),
    { ...shares("p1", "motm-tech", "ops@motm.test"), calls_did: "+917965861051" }, line("cur", "+917965861052")];
  assert.equal(projectWithNumber("07965861049", "cur", projects, rows)?.customer_name, "Anvixa");
  assert.equal(projectWithNumber("+91 79 6586 1049", "cur", projects, rows)?.id, "anv");
  assert.equal(projectWithNumber("+917965861050", "cur", projects, rows), undefined, "archived: free to reuse");
  assert.equal(projectWithNumber("+917965861051", "cur", projects, rows), undefined, "a shared account's row has no own line");
  assert.equal(projectWithNumber("+917965861052", "cur", projects, rows), undefined, "its own number is not a clash");
  assert.equal(projectWithNumber("not a number", "cur", projects, rows), undefined);
});

test("a project that already has a number another project also has may keep it (re-save, new token)", () => {
  const projects = [project("cur", "QuickICP Main"), project("anv", "Anvixa")];
  const rows = [line("anv", "+917965861049"), line("cur", "+917965861049")];
  assert.equal(projectWithNumber("+917965861049", "cur", projects, rows), undefined, "unchanged number: kept");
  const sharing = [line("anv", "+917965861049"), shares("cur", "motm-tech", "ops@motm.test")];
  assert.equal(projectWithNumber("+917965861049", "cur", projects, sharing)?.id, "anv", "new to this project: refused");
});

test("a project sharing an own line shows that number and project as its source", () => {
  const options = callerOptions("cur", [project("cur", "This one"), project("anv", "Anvixa Ai Version2")], [line("anv", "+917965861049")]);
  const view = buildCallerView({ calls_client_reference: "anv-key", calls_user_password: "pw-secret" }, true, options);
  assert.deepEqual([view.mode, view.ready, view.sourceProjectId, view.existingNumber, view.existingName],
    ["existing", true, "anv", "+917965861049", "Anvixa Ai Version2"]);
  assert.ok(!JSON.stringify(view).includes("pw-secret"));
});

test("the same number on a second project needs the owner's yes; it is never assumed", () => {
  const own = { mode: "own", authId: "MA_1", authToken: "tok", did: "+917965861049", sourceProjectId: "", tokenSaved: false };
  assert.equal(callerSchema.parse(own).sameNumberOk, false, "no answer = not confirmed: the server warns first");
  assert.equal(callerSchema.parse({ ...own, sameNumberOk: true }).sameNumberOk, true);
});
