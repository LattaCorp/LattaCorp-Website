// node test/assistant.test.mjs — checks Foreman AI's server side without calling the real AI.
import assert from "node:assert";
import { buildQuery, cleanFinish, buildMessages, makeReader, runAgent, buildSystem, tools, handleAssistant, READ, directory } from "../src/assistant.js";

// ---- reading: only allowed tables and columns, private ones never ----
let q = buildQuery({ table: "clients", where: [{ col: "name", op: "ilike", value: "oak st" }], limit: 500 });
assert(q.path.startsWith("clients?select="));
assert(q.path.includes("name=ilike.*oak*st*"), q.path);
assert.equal(q.limit, 200);
assert(!decodeURIComponent(q.path).includes("stripe_customer_id"));
assert.equal(buildQuery({ table: "app_secrets" }).error, "That table isn't available.");
assert(buildQuery({ table: "personnel", select: "full_name,ssn" }).error);
assert(buildQuery({ table: "personnel_pay", select: "amount,personnel(*)" }).error, "no embedding personnel");
assert(buildQuery({ table: "invoices", select: "id,share_token" }).error);
assert(buildQuery({ table: "clients", select: "id,secret_col" }).error);
q = buildQuery({ table: "visits", select: "id,scheduled_date,clients(*),properties!inner(address)", where: [{ col: "properties.address", op: "ilike", value: "oak" }, { col: "status", op: "eq", value: "scheduled" }], order: "scheduled_date.asc" });
assert(!q.error, q.error);
const sel = decodeURIComponent(q.path.split("&")[0].slice("visits?select=".length));
assert(sel.includes("clients(id,created_at,name"), "clients(*) becomes the allowed columns");
assert(!sel.includes("stripe"));
assert(q.path.includes("properties.address=ilike.*oak*"));
assert(q.path.includes("order=scheduled_date.asc"));
q = buildQuery({ table: "invoices", where: [{ col: "status", op: "in", value: ["open", "paid"] }, { col: "paid_at", op: "is", value: "null" }] });
assert(q.path.includes('status=in.("open","paid")') || q.path.includes("status=in.(%22open%22,%22paid%22)"), q.path);
assert(q.path.includes("paid_at=is.null"));
assert(buildQuery({ table: "clients", where: [{ col: "name; drop", op: "eq", value: 1 }] }).error);

// ---- what comes back is checked again ----
const T = "2026-12-13";
const C = "11111111-1111-1111-1111-111111111111", V1 = "22222222-2222-2222-2222-222222222222", V2 = "33333333-3333-3333-3333-333333333333";
let f = cleanFinish({
  reply: "Done",
  actions: [
    { type: "visit_done", label: "Mark done", visit_ids: [V1, V1, "bad", V2], date: "2026-12-12", text: "Gate locked" },
    { type: "visit_done", label: "future", visit_ids: [V1], date: "2026-12-20" },
    { type: "visit_move", label: "past", visit_ids: [V1], date: "2026-12-01" },
    { type: "update", label: "Phone", table: "clients", id: C, values: { phone: "407-555-0101", account_no: 5, stripe_customer_id: "x" } },
    { type: "update", label: "Nope", table: "personnel", id: C, values: { hourly_rate: 99 } },
    { type: "delete", label: "No deleting clients", table: "clients", id: C },
    { type: "delete", label: "Delete to-do", table: "todos", id: C },
    { type: "insert", label: "To-do", table: "todos", values: { title: "Call Zach", due_date: "2026-12-15" } },
    { type: "record_payment", label: "Pay", client_id: C, amount: "120.5", method: "Zelle" },
    { type: "record_payment", label: "Zero", client_id: C, amount: 0 },
    { type: "create_job", label: "Job", client_id: C, property_id: C, title: "Weekly mowing", frequency: "weekly", price: 45, start_date: "2026-12-15" },
    { type: "create_job", label: "Bad freq", client_id: C, property_id: C, title: "x", frequency: "daily", price: 45, start_date: "2026-12-15" },
    { type: "open", label: "Open", kind: "view", view: "billing" },
    { type: "open", label: "Bad", kind: "view", view: "secret" },
    { type: "hack", label: "x" },
  ],
}, T);
const types = f.actions.map((a) => a.type + (a.table ? ":" + a.table : ""));
assert.deepEqual(types, ["visit_done", "update:clients", "delete:todos", "insert:todos", "record_payment", "create_job", "open"]);
assert.deepEqual(f.actions[0].visit_ids, [V1, V2]);
assert.equal(f.actions[0].text, "Gate locked");
assert.deepEqual(f.actions[1].values, { phone: "407-555-0101" });
assert.equal(f.actions[4].amount, 120.5);
assert.equal(f.actions[4].date, T);

// ---- conversation history ----
assert.deepEqual(buildMessages([{ role: "assistant", text: "hi" }, { role: "user", text: "a" }, { role: "assistant", text: "b" }], "c"),
  [{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }]);
assert.deepEqual(buildMessages(null, "x"), [{ role: "user", content: "x" }]);

// ---- the system prompt and tools ----
const sys = buildSystem({ todayStr: T, email: "matteo@x.com", name: "Matteo", role: "owner", screen: { view: "schedule", day: "2026-12-12" }, categories: ["Fuel"], directory: "Active clients" });
assert(sys[0].text.includes("Foreman"));
assert(sys[0].cache_control);
assert.equal(sys[1].text, "Active clients");
assert(sys[1].cache_control, "the client list is cached too");
assert(sys[2].text.includes("Sunday, December 13, 2026"));
assert(sys[2].text.includes("Saturday, December 12, 2026"));
assert(sys[2].text.includes("Expense categories: Fuel"));
assert.deepEqual(tools().map((t) => t.name), ["find", "totals", "finish"]);

// ---- a full run: the AI looks something up, then proposes a change ----
const calls = [];
const fakeDb = (url) => {
  if (url.includes("/rest/v1/visits")) return [{ id: V1, scheduled_date: "2026-12-12", status: "scheduled", properties: { address: "112 Oak St" } }];
  if (url.includes("/rest/v1/expenses")) return [{ amount: 10, category: "Fuel" }, { amount: 5.5, category: "Fuel" }, { amount: 7, category: "Meal" }];
  return [];
};
let turn = 0;
const fakeFetch = async (url, opts = {}) => {
  url = String(url);
  calls.push([url, opts]);
  if (url.includes("api.anthropic.com")) {
    const body = JSON.parse(opts.body);
    turn++;
    if (turn === 1) {
      assert.equal(body.tool_choice.type, "auto");
      return new Response(JSON.stringify({ content: [
        { type: "tool_use", id: "t1", name: "find", input: { table: "visits", select: "id,scheduled_date,status,properties!inner(address)", where: [{ col: "properties.address", op: "ilike", value: "oak" }] } },
        { type: "tool_use", id: "t2", name: "totals", input: { table: "expenses", sum: "amount", group_by: "category" } },
      ] }));
    }
    const last = body.messages[body.messages.length - 1];
    assert.equal(last.role, "user");
    assert(last.content[0].content.includes("112 Oak St"));
    assert(last.content[1].content.includes("sum of amount 22.5"), last.content[1].content);
    assert(last.content[1].content.includes("Fuel = 15.5 (2)"));
    return new Response(JSON.stringify({ content: [{ type: "tool_use", id: "t3", name: "finish", input: { reply: "Marking 112 Oak St done.", actions: [{ type: "visit_done", label: "Mark done: 112 Oak St", visit_ids: [V1] }] } }] }));
  }
  if (url.includes("/rest/v1/")) {
    assert.equal(opts.headers.Authorization, "Bearer user-token", "reads use the person's own login");
    return new Response(JSON.stringify(fakeDb(url)));
  }
  return new Response("{}", { status: 404 });
};
const reader = makeReader(fakeFetch, "https://db", "pk", "user-token");
const r = await runAgent({ env: { ANTHROPIC_API_KEY: "k" }, fetchImpl: fakeFetch, reader, system: sys, messages: buildMessages([], "mark oak st done"), todayStr: T, model: "m" });
assert.equal(r.reply, "Marking 112 Oak St done.");
assert.deepEqual(r.actions, [{ type: "visit_done", label: "Mark done: 112 Oak St", visit_ids: [V1], date: "", text: "" }]);
assert.equal(r.looked, 2);

// a plain text answer (no tools) is just the reply
turn = 0;
const textOnly = async (url, opts) => String(url).includes("anthropic") ? new Response(JSON.stringify({ content: [{ type: "text", text: "You have 3 open invoices." }] })) : new Response("[]");
const r2 = await runAgent({ env: { ANTHROPIC_API_KEY: "k" }, fetchImpl: textOnly, reader: makeReader(textOnly, "https://db", "pk", "t"), system: sys, messages: buildMessages([], "?"), todayStr: T, model: "m" });
assert.equal(r2.reply, "You have 3 open invoices.");

// ---- who may use it ----
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
const req = (body) => new Request("https://x/api/assistant", { method: "POST", headers: { authorization: "Bearer user-token" }, body: JSON.stringify(body) });
const deps = (role) => ({ json, callerUser: async () => ({ id: "u", email: "a@b.c" }), staffRow: async () => (role ? { role, name: "A" } : null), publishableKey: "pk", baseUrl: "https://db" });
const env = { ANTHROPIC_API_KEY: "k", SUPABASE_SECRET_KEY: "s" };
assert.equal((await handleAssistant(req({ text: "hi" }), env, deps(null), fakeFetch)).status, 403, "crews and strangers can't use it");
assert.equal((await handleAssistant(req({ text: "" }), env, deps("office"), fakeFetch)).status, 400);
assert.equal((await handleAssistant(req({ text: "hi" }), {}, deps("owner"), fakeFetch)).status, 500);
turn = 0;
const ok = await handleAssistant(req({ text: "mark oak st done", screen: { view: "schedule", day: "2026-12-12", open: { kind: "client", id: "nope" } } }), env, deps("owner"), fakeFetch);
assert.equal(ok.status, 200);
const j = await ok.json();
assert.equal(j.actions[0].type, "visit_done");
assert(Object.keys(READ).length > 20);

// ---- the open visits list comes with every request, so "Smith, Lopez and Oak St are done" needs no lookups ----
const fakeReader = { get: async (path) => {
  if (path.startsWith("clients")) return { rows: [{ id: "c1", name: "Smith, John", type: "residential" }, { id: "c2", name: "Lopez, Ana", type: "residential" }] };
  if (path.startsWith("properties")) return { rows: [{ id: "p1", client_id: "c1", label: "Main", address: "112 Oak St" }, { id: "p2", client_id: "c2", label: "Main", address: "5 Pine Ave" }] };
  if (path.startsWith("visits")) {
    assert(path.includes("scheduled_date=gte.2026-11-22") && path.includes("scheduled_date=lte.2026-12-20"), path);
    assert(path.includes("or=(status.eq.scheduled,and(status.eq.done,scheduled_date.gte.2026-12-11))"), path);
    return { rows: [{ id: V1, job_id: "j1", client_id: "c1", property_id: "p1", scheduled_date: "2026-12-12", status: "scheduled" }, { id: V2, job_id: "j1", client_id: "c2", property_id: "p2", scheduled_date: "2026-12-15", status: "scheduled" }] };
  }
  if (path.startsWith("jobs")) return { rows: [{ id: "j1", title: "Biweekly mowing" }] };
  return { rows: [] };
} };
const dirs = await directory(fakeReader, T);
assert(dirs.dir.includes("Smith, John"));
assert(dirs.visits.includes(`[${V1}] Sat, Dec 12 · Smith, John · 112 Oak St · Biweekly mowing`), dirs.visits);
assert(dirs.visits.includes(`[${V2}] Tue, Dec 15 · Lopez, Ana · 5 Pine Ave`));
const sys2 = buildSystem({ todayStr: T, email: "a", role: "owner", directory: dirs.dir, visits: dirs.visits });
assert(sys2[2].text.includes("Open visits"), "visits go in the uncached part (they change all day)");
assert(sys2[0].text.includes("One request often covers many clients"));
// one call, both clients, no lookups
const oneShot = async (url, opts) => String(url).includes("anthropic")
  ? new Response(JSON.stringify({ content: [{ type: "tool_use", id: "f", name: "finish", input: { reply: "Marking Smith and Lopez done.", actions: [{ type: "visit_done", label: "Mark done: Smith (112 Oak St), Lopez (5 Pine Ave)", visit_ids: [V1, V2] }] } }] }))
  : new Response("[]");
const r3 = await runAgent({ env: { ANTHROPIC_API_KEY: "k" }, fetchImpl: oneShot, reader: makeReader(oneShot, "https://db", "pk", "t"), system: sys2, messages: buildMessages([], "smith and lopez are done"), todayStr: T, model: "m" });
assert.deepEqual(r3.actions[0].visit_ids, [V1, V2]);
assert.equal(r3.looked, 0);

console.log("assistant tests passed");
