// node test/bank.test.mjs — checks the bank feed (description cleanup, rules, matching, and a full sync against fakes).
import assert from "node:assert";
import { cleanDesc, ruleKey, findRule, expenseMatches, fromStripe, decide } from "../src/bank.js";
import { syncBank } from "../src/worker.js";

// cleaning bank descriptions
assert.equal(cleanDesc("CHECKCARD 1205 SITEONE LANDSCAPE 00123 KISSIMMEE FL 24801975338001234567890"), "Siteone Landscape Kissimmee");
assert.equal(cleanDesc("PURCHASE 1203 WAWA #5321 ST CLOUD FL"), "Wawa St Cloud");
assert.equal(cleanDesc("CHECKCARD 1201 THE HOME DEPOT #6318 KISSIMMEE FL XXXX1234"), "The Home Depot Kissimmee");
assert.equal(ruleKey("CHECKCARD 1205 SITEONE LANDSCAPE 00123 KISSIMMEE FL"), "siteone landscape");
assert.equal(ruleKey("PURCHASE 1203 WAWA #5321"), "wawa");
assert.equal(ruleKey('Zelle payment to    JANE DOE   for   "gas money";   Conf# abc123xyz'), "zelle jane doe", "never just 'zelle payment'");

// rules: every word must be there; the longest rule wins
const rules = [
  { id: "r1", match: "wawa", action: "record", vendor: "Wawa", category: "Fuel" },
  { id: "r2", match: "online banking transfer", action: "ignore" },
  { id: "r3", match: "home depot", action: "record", vendor: "Home Depot", category: "Supplies" },
  { id: "r4", match: "home depot pro", action: "record", vendor: "Home Depot Pro", category: "Equipment" },
];
assert.equal(findRule("PURCHASE 1203 WAWA #5321 ST CLOUD FL", rules).id, "r1");
assert.equal(findRule("Online Banking transfer to SAV 4411", rules).id, "r2");
assert.equal(findRule("CHECKCARD THE HOME DEPOT PRO #12", rules).id, "r4");
assert.equal(findRule("CHECKCARD THE HOME DEPOT #6318", rules).id, "r3");
assert.equal(findRule("CHECKCARD WAWAHOLDINGS", rules), null, "part of a word doesn't count");

// already typed in: same total within 3 days, not tied to another charge
const exps = [
  { id: "e1", spent_on: "2026-12-04", amount: 45.2, vendor: "SiteOne" },
  { id: "e2", spent_on: "2026-12-20", amount: 45.2, vendor: "SiteOne" },
  { id: "e3", spent_on: "2026-12-05", amount: 12, vendor: "Wawa" },
];
assert.deepEqual(expenseMatches({ amount: 45.2, txn_date: "2026-12-06" }, exps, []).map((e) => e.id), ["e1"]);
assert.deepEqual(expenseMatches({ amount: 45.2, txn_date: "2026-12-06" }, exps, ["e1"]), []);

// Stripe -> our row: only money going out; dates in Eastern time
const et = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
assert.equal(fromStripe({ id: "fctxn_1", amount: 5000, status: "posted", transacted_at: 1765000000 }, "A", et), null);
const row = fromStripe({ id: "fctxn_2", amount: -4520, status: "posted", description: "SITEONE", transacted_at: Date.UTC(2026, 11, 6, 3) / 1000 }, "A", et);
assert.deepEqual(row, { stripe_txn: "fctxn_2", account_id: "A", txn_date: "2026-12-05", amount: 45.2, description: "SITEONE", bank_status: "posted" });

// deciding
const base = { rules, expenses: exps, takenIds: [], auto: true, payment: "Debit" };
assert.equal(decide({ bank_status: "pending", description: "WAWA" }, base), null, "pending charges wait");
assert.equal(decide({ bank_status: "void", description: "WAWA" }, base).status, "ignored");
assert.equal(decide({ bank_status: "posted", description: "Online Banking transfer", amount: 500, txn_date: "2026-12-05" }, base).status, "ignored");
let d = decide({ bank_status: "posted", description: "PURCHASE WAWA #5321", amount: 12, txn_date: "2026-12-06" }, base);
assert.equal(d.status, "linked", "a receipt already typed in wins over the rule");
assert.equal(d.expense_id, "e3");
d = decide({ bank_status: "posted", description: "PURCHASE WAWA #5321 ST CLOUD FL", amount: 31.07, txn_date: "2026-12-06" }, base);
assert.equal(d.status, "recorded");
assert.deepEqual(d.expense, { spent_on: "2026-12-06", amount: 31.07, tax: 0, vendor: "Wawa", category: "Fuel", note: "Wawa St Cloud", payment: "Debit", created_by: "Bank feed" });
assert.equal(decide({ bank_status: "posted", description: "WAWA", amount: 31.07, txn_date: "2026-12-06" }, { ...base, auto: false }), null, "auto off: waits");
assert.equal(decide({ bank_status: "posted", description: "NEW PLACE", amount: 9, txn_date: "2026-12-06" }, base), null, "no rule: waits");
assert.equal(decide({ bank_status: "posted", description: "NEW PLACE", amount: 45.2, txn_date: "2026-12-18" }, { ...base, expenses: exps.concat([{ id: "e9", spent_on: "2026-12-19", amount: 45.2 }]) }), null, "two possible receipts: a person picks");

// ---------- a full sync against fake Stripe + database ----------
const db = {
  bank_accounts: [{ id: "a1", stripe_account: "fca_1", status: "active", import_from: "2026-12-01", name: "Business Adv", subcategory: "checking" }],
  bank_transactions: [{ id: "t-old", stripe_txn: "fctxn_old", account_id: "a1", status: "review", bank_status: "pending", amount: 20, description: "WAWA", txn_date: "2026-12-02" }],
  bank_rules: rules,
  business: [{ id: 1, bank_auto: true }],
  expenses: [{ id: "e3", spent_on: "2026-12-05", amount: 12, vendor: "Wawa" }],
};
const pushes = [];
let n = 0;
const sec = (y, m, dd) => Date.UTC(y, m - 1, dd, 17) / 1000;
globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  const method = opts.method || "GET";
  if (url.startsWith("https://api.stripe.com/v1/financial_connections/transactions")) {
    assert(url.includes("account=fca_1"));
    return new Response(JSON.stringify({ has_more: false, data: [
      { id: "fctxn_old", amount: -2000, status: "posted", description: "WAWA", transacted_at: sec(2026, 12, 2) },
      { id: "fctxn_a", amount: -3107, status: "posted", description: "PURCHASE WAWA #5321 ST CLOUD FL", transacted_at: sec(2026, 12, 6) },
      { id: "fctxn_b", amount: -1200, status: "posted", description: "CHECKCARD WAWA 777", transacted_at: sec(2026, 12, 5) },
      { id: "fctxn_c", amount: -8899, status: "posted", description: "CHECKCARD NEW NURSERY LLC", transacted_at: sec(2026, 12, 7) },
      { id: "fctxn_in", amount: 50000, status: "posted", description: "Zelle from client", transacted_at: sec(2026, 12, 7) },
      { id: "fctxn_early", amount: -500, status: "posted", description: "BEFORE START", transacted_at: sec(2026, 11, 20) },
    ] }));
  }
  if (url.includes("/push_devices")) return new Response("[]");
  if (url.includes("/push_prefs") || url.includes("/app_secrets")) return new Response("[]");
  const m = url.match(/\/rest\/v1\/([a-z_]+)\??(.*)$/);
  if (!m) return new Response("{}", { status: 404 });
  const [, table, qs] = m;
  const q = new URLSearchParams(qs);
  let list = db[table] || [];
  const filt = (rows) => rows.filter((r) => [...q.entries()].every(([k, v]) => {
    if (["select", "order", "limit", "on_conflict"].includes(k)) return true;
    if (v.startsWith("eq.")) return String(r[k]) === v.slice(3);
    if (v.startsWith("in.(")) return v.slice(4, -1).split(",").includes(String(r[k]));
    if (v === "not.is.null") return r[k] != null;
    if (v.startsWith("gte.")) return String(r[k]) >= v.slice(4);
    return true;
  }));
  if (method === "GET") return new Response(JSON.stringify(filt(list)));
  const body = opts.body ? JSON.parse(opts.body) : null;
  if (method === "POST") {
    const add = (Array.isArray(body) ? body : [body]).map((x) => ({ id: `${table}-${++n}`, status: table === "bank_transactions" ? "review" : undefined, ...x }));
    db[table] = list.concat(add);
    return new Response(JSON.stringify(add), { status: 201 });
  }
  if (method === "PATCH") { for (const r of filt(list)) Object.assign(r, body); return new Response(null, { status: 204 }); }
  return new Response("{}");
};
const env = { STRIPE_SECRET_KEY: "sk_test_x", SUPABASE_SECRET_KEY: "s" };
const out = await syncBank(env);
const T = (id) => db.bank_transactions.find((t) => t.stripe_txn === id);
assert.equal(out.added, 3, "three new charges (money in and charges before the start day are left out)");
assert.equal(T("fctxn_in"), undefined);
assert.equal(T("fctxn_early"), undefined);
assert.equal(T("fctxn_old").bank_status, "posted", "pending -> posted is picked up");
assert.equal(T("fctxn_b").status, "linked", "the receipt typed in for $12");
assert.equal(T("fctxn_b").expense_id, "e3");
assert.equal(T("fctxn_a").status, "recorded");
assert.equal(T("fctxn_old").status, "recorded");
assert.equal(T("fctxn_c").status, "review", "no rule: waits for a person");
const rec = db.expenses.find((e) => e.id === T("fctxn_a").expense_id);
assert.equal(rec.vendor, "Wawa");
assert.equal(rec.amount, 31.07);
assert.equal(rec.payment, "Debit");
assert.equal(out.review, 1);
assert.equal(db.bank_accounts[0].last_error, "");
assert(db.bank_accounts[0].last_sync_at);
// running again changes nothing and records nothing twice
const before = db.expenses.length;
const again = await syncBank(env);
assert.equal(again.added, 0);
assert.equal(db.expenses.length, before);

console.log("bank tests passed");
