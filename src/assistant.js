// Foreman AI (the ✨ button in the top search bar). Owners and office staff type or say anything:
// "mark everything on Oak St done", "what did we spend on fuel in November?", "who still owes us money?",
// "add a weekly mowing job for the Lopez house at $45 starting Monday", "change Zach's phone to 407-555-0101".
//
// The AI can LOOK things up on its own (find / totals), reading the database with the person's own login, so it
// only ever sees what that person could see in Foreman. It can't change anything by itself: it hands back a list of
// proposed changes, Foreman shows them, and nothing is saved until the person taps Confirm. Then the browser saves
// each change with the person's own login, the same way the buttons do (see crm/src/35-command-bar.js).
//
// Needs the secret ANTHROPIC_API_KEY in Cloudflare. The model is ASSISTANT_MODEL (a Cloudflare variable) or Haiku.

export const ASSISTANT_MODEL = "claude-haiku-5-5"; // about $0.003 a request; set ASSISTANT_MODEL=claude-sonnet-5-5 for the bigger model
export const MAX_TEXT = 1500;
const MAX_STEPS = 8;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// What the AI may read: table -> columns. Columns left out here (SSNs, birthdates, private links) are never sent.
export const READ = {
  clients: "id,created_at,name,company,email,phone,phone2,type,archived,source,notes,last_name,nickname,bill_by_property,portal_access,account_no",
  properties: "id,client_id,label,address,notes",
  client_contacts: "id,client_id,name,role,phone,email,notes,portal_access,gets_invoices",
  services: "id,name,default_price,active",
  jobs: "id,created_at,client_id,property_id,service_id,title,instructions,price,frequency,start_date,end_date,status,crew_id,winter_break",
  visits: "id,job_id,client_id,property_id,orig_date,scheduled_date,status,price,completed_at,notes,crew_id,invoice_id,paid_at,kind,title,done_note,weather_from",
  crew: "id,name,phone,active,kind,email",
  invoices: "id,number,created_at,client_id,property_id,issue_date,due_date,period_start,period_end,status,reference,total,sent_at,emailed_at,paid_at,paid_method,notes,title",
  invoice_items: "id,invoice_id,visit_id,service_date,address,description,amount,title,qty",
  invoice_payments: "id,created_at,invoice_id,client_id,paid_on,amount,method,reference,note",
  estimates: "id,number,created_at,client_id,property_id,title,scope,issue_date,valid_until,status,total,doc_type,sent_at,responded_at,job_id,lead_id",
  estimate_items: "id,estimate_id,description,amount,title,qty",
  todos: "id,created_at,title,notes,due_date,client_id,assigned_to,created_by,done,done_at",
  cal_events: "id,event_date,start_time,title,kind,notes,client_id,done",
  expenses: "id,created_at,spent_on,amount,tax,category,vendor,note,client_id,payment,receipt_no,code,tax_note,created_by",
  leads: "id,created_at,kind,name,email,phone,address,service,status,notes,client_id,job_id,archived_at",
  inventory_cats: "id,name,columns,kind",
  inventory_items: "id,cat_id,data,updated_at",
  personnel: "id,emp_no,full_name,job_title,status,start_date,end_date,phone,email,hourly_rate,notes",
  personnel_pay: "id,person_id,paid_on,amount,hours,rate,method,note",
  zelle_payments: "id,received_on,amount,sender,memo,status,invoice_id,client_id,reason",
  bank_accounts: "id,institution,name,last4,subcategory,status,import_from,last_sync_at",
  bank_transactions: "id,account_id,txn_date,amount,description,bank_status,status,expense_id,reason",
  bank_rules: "id,match,action,vendor,category,note",
  business: "name,phone,email,address,zelle,terms_days,accepts,autopay_on,zelle_auto,card_on,card_fee_pct,card_start,winter_start,winter_end,bank_auto",
};

// What a proposed change may touch, field by field. Anything else is dropped before Foreman even shows it.
const CLIENT_F = ["name", "company", "email", "phone", "phone2", "type", "notes", "last_name", "nickname", "source"];
const EXP_F = ["spent_on", "amount", "tax", "category", "vendor", "note", "payment", "receipt_no", "client_id", "code", "tax_note"];
export const WRITE = {
  clients: { insert: CLIENT_F, update: CLIENT_F.concat(["archived"]) },
  properties: { insert: ["client_id", "label", "address", "notes"], update: ["label", "address", "notes"] },
  client_contacts: { insert: ["client_id", "name", "role", "phone", "email", "notes"], update: ["name", "role", "phone", "email", "notes"], delete: true },
  jobs: { update: ["title", "instructions", "crew_id"] },
  services: { insert: ["name", "default_price"], update: ["name", "default_price", "active"] },
  todos: { insert: ["title", "notes", "due_date", "client_id", "assigned_to"], update: ["title", "notes", "due_date", "client_id", "assigned_to", "done"], delete: true },
  cal_events: { insert: ["event_date", "start_time", "title", "kind", "notes", "client_id"], update: ["event_date", "start_time", "title", "kind", "notes", "client_id", "done"], delete: true },
  expenses: { insert: EXP_F, update: EXP_F, delete: true },
  leads: { update: ["status", "notes"] },
  invoices: { update: ["notes", "reference", "title", "due_date"] },
  bank_rules: { insert: ["match", "action", "vendor", "category", "note"], update: ["match", "action", "vendor", "category", "note"], delete: true },
};

const ACTIONS = ["visit_done", "visit_undo", "visit_skip", "visit_move", "visit_note", "create_job", "bill_client", "record_payment", "bank_record", "bank_ignore", "insert", "update", "delete", "open"];
const OPEN_KINDS = ["client", "job", "invoice", "estimate", "lead", "expense", "todo", "view"];
const VIEWS = ["leads", "clients", "jobs", "schedule", "billing", "todo", "reports", "expenses", "photos", "inventory", "personnel", "team"];

const clip = (s, n) => String(s == null ? "" : s).replace(/[ \t]+/g, " ").trim().slice(0, n);

const RULES = `You are Foreman's assistant for Latta Corp of Central Florida, a landscaping company (lawn care for homes, HOAs and commercial properties) in Kissimmee, FL. Foreman is their own CRM. Staff type or speak short, casual commands; work out what they mean the way a sharp office manager would, and do it.

How to work:
- Look things up with find and totals before answering or proposing changes. Never guess ids, names, amounts or dates: find them. Several lookups are fine.
- One request often covers many clients: "Smith, Lopez and everything on Oak St are done", "all of Shingle Creek is done except 114", "Oak, Pine and Elm done, gate locked at 118 Oak". Handle every name in the same answer: one visit_done action can hold all their visit_ids (use separate actions only when they need different dates or notes). If one name matches nothing, still do the rest and say which one you couldn't find.
- The open visits list below already has what you need to mark lawns done, skip or move them: use it directly instead of looking visits up, unless a visit you need isn't in it.
- Questions ("who owes us money?", "how much did we spend on fuel in November?", "what's Zach's number?"): answer in reply, with the numbers.
- Requests to change things: call finish with the actions. The person sees them and taps Confirm, so propose the complete change; don't ask "should I?". Ask a short question in reply (with no actions) only when it's truly ambiguous, for example two clients match and nothing tells them apart.
- Each action has a label: one short line a person can check, with names and addresses, never ids ("Mark done: Smith, 112 Oak St (Dec 12)").
- If something can't be done here, say so plainly and use open to take them to the right screen.
- Reply in the language of the request (English or Spanish), short and plain. Use $ amounts and dates like "Dec 12".

The data (all dates are YYYY-MM-DD, Eastern time):
- clients: type residential | hoa | commercial. archived = no longer a client. A client's properties are their service addresses (label "Main" for the home). People often name a client by last name, nickname, street, or community (e.g. "Shingle Creek").
- client_contacts: extra people on an account (spouse, HOA board member, property manager).
- jobs: recurring or one-time work at a property. frequency once | weekly | biweekly; status active | paused | ended. price is per visit.
- visits: each scheduled visit of a job. status scheduled | done | skipped. scheduled_date is the day it's planned (or was done). done visits that have no invoice_id are "ready to bill". done_note is a note for the client that prints on the invoice. The schedule often doesn't match when lawns are really done, so when someone says a street or client "is done", use that job's open (scheduled) visit closest to the day they mean, even if it's planned for another day.
- invoices: number shows as LC-0042 (zero-padded). status open | paid | void. Balance = total minus the sum of invoice_payments for it. Overdue = open and due_date before today.
- invoice_payments: method Zelle | Check | Cash | Other | Bank autopay. A payment with no invoice_id is credit on the client's account.
- expenses: amount is the TOTAL paid including tax; tax is the tax part. payment is usually Debit (the business debit cards). Categories: see the list below; use one of them.
- bank_transactions: card charges from the business bank account (bank feed). amount is money out. status review = waiting for someone to add it as an expense or ignore it.
- bank_rules: "anything whose bank description contains these words = this vendor and category" (action record), or always ignore it.
- todos: the office to-do list (assigned_to and created_by are staff emails). cal_events: calendar notes for a day.
- personnel / personnel_pay: employees and their pay (owners only).

Looking things up (find):
- where filters: op eq | neq | gt | gte | lt | lte | ilike | in | is. ilike matches anywhere in the text, ignoring case ("oak" finds "112 Oak St"). is takes null, true or false. in takes a list.
- select can pull related rows: visits with select "id,scheduled_date,status,clients(name),properties!inner(address)" and a where on "properties.address" ilike "oak" finds visits on Oak St. invoices with "clients(name)", expenses, todos the same way.
- Use limit and order ("scheduled_date.asc"). Use totals for sums and counts ("expenses", sum "amount", group_by "category").

Actions you can propose:
- visit_done / visit_undo / visit_skip / visit_move / visit_note: visit_ids (scheduled visits for done/skip/move). visit_done date = the day the work was actually done when they say one (today or earlier), else leave empty; text = optional short note for the client (it prints on the invoice, so keep it polite and about that stop). visit_move date = the new day (today or later). visit_note text required (for done visits).
- create_job: client_id, property_id, title, frequency, price, start_date, optional service_id, crew_id, instructions, end_date. Foreman fills in the visits.
- bill_client: client_id, optional date (bill done visits up to that day; default today). Makes the invoice(s) the same way Billing > Ready to bill does.
- record_payment: client_id, amount, date, method, optional invoice_id (pay that invoice; leave empty to put it on the account), reference.
- bank_record: bank_txn_id, vendor, category, optional note, optional remember (true = make a rule so this vendor is recorded on its own next time).
- bank_ignore: bank_txn_id, optional remember.
- insert / update / delete: table, values (insert/update), id (update/delete). Allowed tables and fields:
TABLES_HERE
- open: kind client | job | invoice | estimate | lead | expense | todo (with id), or kind view with view leads | clients | jobs | schedule | billing | todo | reports | expenses | photos | inventory | personnel | team.`;

function writeHelp() {
  return Object.entries(WRITE)
    .map(([t, w]) => `  ${t}: ${[w.insert ? "insert " + w.insert.join(",") : "", w.update ? "update " + w.update.join(",") : "", w.delete ? "delete" : ""].filter(Boolean).join("; ")}`)
    .join("\n");
}

export function tools() {
  const where = {
    type: "array",
    items: {
      type: "object",
      properties: {
        col: { type: "string" },
        op: { type: "string", enum: ["eq", "neq", "gt", "gte", "lt", "lte", "ilike", "in", "is"] },
        value: {},
      },
      required: ["col", "op", "value"],
    },
  };
  return [
    {
      name: "find",
      description: "Read rows from one table (only what this person is allowed to see).",
      input_schema: {
        type: "object",
        properties: {
          table: { type: "string", enum: Object.keys(READ) },
          select: { type: "string", description: "Columns, comma-separated; may include related rows like clients(name). Default: all allowed columns." },
          where,
          order: { type: "string", description: "column.asc or column.desc" },
          limit: { type: "integer", description: "1-200, default 30" },
        },
        required: ["table"],
      },
    },
    {
      name: "totals",
      description: "Count rows and add up a number column, optionally grouped (up to 5000 rows).",
      input_schema: {
        type: "object",
        properties: {
          table: { type: "string", enum: Object.keys(READ) },
          where,
          sum: { type: "string", description: "number column to add up, e.g. amount or total" },
          group_by: { type: "string", description: "optional column to group by, e.g. category or client_id" },
        },
        required: ["table"],
      },
    },
    {
      name: "finish",
      description: "Your answer: a short reply, plus any proposed changes (the person confirms them first).",
      input_schema: {
        type: "object",
        properties: {
          reply: { type: "string" },
          actions: {
            type: "array",
            items: {
              type: "object",
              properties: {
                type: { type: "string", enum: ACTIONS },
                label: { type: "string", description: "One line a person can check, with names not ids" },
                visit_ids: { type: "array", items: { type: "string" } },
                date: { type: "string" },
                text: { type: "string" },
                table: { type: "string" },
                id: { type: "string" },
                values: { type: "object" },
                client_id: { type: "string" },
                property_id: { type: "string" },
                invoice_id: { type: "string" },
                bank_txn_id: { type: "string" },
                amount: { type: "number" },
                method: { type: "string" },
                reference: { type: "string" },
                title: { type: "string" },
                frequency: { type: "string" },
                price: { type: "number" },
                start_date: { type: "string" },
                end_date: { type: "string" },
                service_id: { type: "string" },
                crew_id: { type: "string" },
                instructions: { type: "string" },
                vendor: { type: "string" },
                category: { type: "string" },
                note: { type: "string" },
                remember: { type: "boolean" },
                kind: { type: "string" },
                view: { type: "string" },
              },
              required: ["type", "label"],
            },
          },
        },
        required: ["reply"],
      },
      cache_control: { type: "ephemeral" },
    },
  ];
}

// ---------- reading, with the person's own login ----------
const COL_RE = /^[a-z_]+(?:\.[a-z_]+)?$/;
const SELECT_RE = /^[a-z0-9_,()*:!. ]+$/i;
function allowedSelect(table, select) {
  const all = READ[table];
  let s = String(select || "").replace(/\s+/g, "");
  if (!s || s === "*") return all;
  if (!SELECT_RE.test(s) || /personnel\(|ssn|birthdate|share_token|signature|stripe_|bank_customer|app_secrets/i.test(s)) return null;
  // a bare * at the top level means "every allowed column"
  s = s.split(",").map((p) => (p === "*" ? all : p)).join(",");
  // related tables must be readable too, and never with every column of a table that has private ones
  for (const m of s.matchAll(/([a-z_]+)(?:![a-z_]+)?\(([^()]*)\)/gi)) {
    if (!READ[m[1]]) return null;
    if (m[2].includes("*")) s = s.replace(m[0], m[0].replace(/\(\*\)/, `(${READ[m[1]]})`));
  }
  // top-level columns must be allowed ones
  const top = s.replace(/(?:[a-z_]+:)?[a-z_]+(?:![a-z_]+)?\([^()]*\)/gi, "").split(",").filter(Boolean);
  const ok = new Set(all.split(","));
  if (top.some((c) => !ok.has(c.split(":").pop()))) return null;
  return s;
}
function encVal(op, v) {
  if (op === "in") {
    const list = (Array.isArray(v) ? v : String(v).split(",")).slice(0, 100).map((x) => `"${String(x).replace(/"/g, "")}"`);
    return `in.(${list.join(",")})`;
  }
  if (op === "is") return `is.${["null", "true", "false"].includes(String(v)) ? String(v) : "null"}`;
  if (op === "ilike") {
    const t = String(v).replace(/[%*]/g, " ").trim();
    return `ilike.*${t.replace(/\s+/g, "*")}*`;
  }
  return `${op}.${String(v)}`;
}
export function buildQuery(input, maxLimit = 200) {
  const table = input && input.table;
  if (!READ[table]) return { error: "That table isn't available." };
  const sel = allowedSelect(table, input.select);
  if (!sel) return { error: "Those columns aren't available. Use plain column names from the table." };
  const parts = [`select=${encodeURIComponent(sel)}`];
  for (const w of Array.isArray(input.where) ? input.where.slice(0, 12) : []) {
    if (!w || !COL_RE.test(String(w.col || "")) || !["eq", "neq", "gt", "gte", "lt", "lte", "ilike", "in", "is"].includes(w.op)) return { error: `Bad filter on ${w && w.col}.` };
    if (/ssn|birthdate|token|signature/.test(w.col)) return { error: "Not allowed." };
    parts.push(`${encodeURIComponent(w.col)}=${encodeURIComponent(encVal(w.op, w.value)).replace(/%2C/g, ",").replace(/%2A/g, "*").replace(/%28/g, "(").replace(/%29/g, ")")}`);
  }
  if (input.order && /^[a-z_]+(\.(asc|desc))?$/.test(input.order)) parts.push(`order=${input.order}`);
  const lim = Math.max(1, Math.min(maxLimit, Number(input.limit) || 30));
  return { path: `${table}?${parts.join("&")}`, limit: lim };
}

function shrink(v) {
  if (typeof v === "string") return v.length > 300 ? v.slice(0, 300) + "…" : v;
  if (Array.isArray(v)) return v.slice(0, 20).map(shrink);
  if (v && typeof v === "object") {
    const o = {};
    for (const [k, x] of Object.entries(v)) if (x !== null && x !== "" && !(Array.isArray(x) && !x.length)) o[k] = shrink(x);
    return o;
  }
  return v;
}

export function makeReader(fetchImpl, base, apikey, token) {
  const get = async (path, from, to) => {
    const r = await fetchImpl(`${base}/rest/v1/${path}`, {
      headers: { apikey, Authorization: `Bearer ${token}`, Range: `${from}-${to}`, "Range-Unit": "items" },
    });
    if (r.status === 416) return { rows: [] }; // asked past the last row
    if (!r.ok) {
      let m = String(r.status);
      try { const j = await r.json(); m = j.message || j.hint || m; } catch {}
      return { error: m };
    }
    return { rows: (await r.json()) || [] };
  };
  return {
    async find(input) {
      const q = buildQuery(input);
      if (q.error) return q.error;
      const r = await get(q.path, 0, q.limit - 1);
      if (r.error) return `Error: ${r.error}`;
      const txt = JSON.stringify(r.rows.map(shrink));
      return `${r.rows.length} row${r.rows.length === 1 ? "" : "s"}${r.rows.length === q.limit ? " (limit reached; there may be more)" : ""}: ${txt.length > 14000 ? txt.slice(0, 14000) + "…(cut)" : txt}`;
    },
    async totals(input) {
      const col = String(input.sum || ""), by = String(input.group_by || "");
      if ((col && !/^[a-z_]+$/.test(col)) || (by && !/^[a-z_]+$/.test(by))) return "Bad column.";
      const cols = [...new Set([col, by].filter(Boolean))];
      const q = buildQuery({ ...input, select: cols.join(",") || "id" }, 1000);
      if (q.error) return q.error;
      let all = [];
      for (let p = 0; p < 5; p++) {
        const r = await get(q.path, p * 1000, p * 1000 + 999);
        if (r.error) return `Error: ${r.error}`;
        all = all.concat(r.rows);
        if (r.rows.length < 1000) break;
      }
      const r2 = (n) => Math.round(n * 100) / 100;
      const total = r2(all.reduce((s, x) => s + (Number(x[col]) || 0), 0));
      let out = `count ${all.length}${col ? `, sum of ${col} ${total}` : ""}`;
      if (by) {
        const g = {};
        for (const x of all) {
          const k = String(x[by] ?? "(none)");
          g[k] = g[k] || { n: 0, s: 0 };
          g[k].n++;
          g[k].s += Number(x[col]) || 0;
        }
        out += "; by " + by + ": " + Object.entries(g).sort((a, b) => b[1].s - a[1].s || b[1].n - a[1].n).slice(0, 60)
          .map(([k, v]) => `${k} = ${col ? r2(v.s) + " (" + v.n + ")" : v.n}`).join("; ");
      }
      return all.length === 5000 ? out + " (stopped at 5000 rows)" : out;
    },
    get,
  };
}

// ---------- checking what comes back ----------
function cleanValues(table, kind, values) {
  const allowed = (WRITE[table] || {})[kind];
  if (!allowed || !values || typeof values !== "object") return null;
  const out = {};
  for (const [k, v] of Object.entries(values)) {
    if (!allowed.includes(k)) continue;
    if (v === null || typeof v === "boolean" || (typeof v === "number" && isFinite(v))) out[k] = v;
    else if (typeof v === "string") out[k] = v.slice(0, 2000);
  }
  for (const k of ["client_id", "property_id", "crew_id"]) if (k in out && out[k] !== null && !UUID.test(String(out[k]))) delete out[k];
  return Object.keys(out).length ? out : null;
}
const uid = (x) => (UUID.test(String(x || "")) ? String(x) : "");
const num = (x) => (typeof x === "number" && isFinite(x) ? Math.round(x * 100) / 100 : Number.isFinite(Number(x)) && x !== "" && x != null ? Math.round(Number(x) * 100) / 100 : NaN);
const day = (x) => (DATE_RE.test(String(x || "")) ? String(x) : "");

export function cleanFinish(input, todayStr) {
  const out = [];
  for (const a of Array.isArray(input && input.actions) ? input.actions.slice(0, 40) : []) {
    if (!a || !ACTIONS.includes(a.type)) continue;
    const label = clip(a.label, 200) || a.type;
    const t = a.type;
    if (t.startsWith("visit_")) {
      const ids = [...new Set((Array.isArray(a.visit_ids) ? a.visit_ids : []).map(uid).filter(Boolean))].slice(0, 300);
      if (!ids.length) continue;
      const x = { type: t, label, visit_ids: ids };
      if (t === "visit_done") { const d = day(a.date); if (d && d > todayStr) continue; x.date = d; x.text = clip(a.text, 300); }
      if (t === "visit_move") { x.date = day(a.date); if (!x.date || x.date < todayStr) continue; }
      if (t === "visit_note") { x.text = clip(a.text, 300); if (!x.text) continue; }
      out.push(x);
    } else if (t === "create_job") {
      const x = { type: t, label, client_id: uid(a.client_id), property_id: uid(a.property_id), title: clip(a.title, 120), frequency: a.frequency,
        price: num(a.price), start_date: day(a.start_date), end_date: day(a.end_date) || null, service_id: uid(a.service_id) || null,
        crew_id: uid(a.crew_id) || null, instructions: clip(a.instructions, 1000) };
      if (!x.client_id || !x.property_id || !x.title || !["once", "weekly", "biweekly"].includes(x.frequency) || !(x.price >= 0) || !x.start_date) continue;
      out.push(x);
    } else if (t === "bill_client") {
      const x = { type: t, label, client_id: uid(a.client_id), date: day(a.date) || todayStr };
      if (!x.client_id) continue;
      out.push(x);
    } else if (t === "record_payment") {
      const x = { type: t, label, client_id: uid(a.client_id), invoice_id: uid(a.invoice_id) || null, amount: num(a.amount), date: day(a.date) || todayStr,
        method: ["Zelle", "Check", "Cash", "Other", "Bank autopay"].includes(a.method) ? a.method : "Other", reference: clip(a.reference, 200) };
      if (!x.client_id || !(x.amount > 0) || x.date > todayStr) continue;
      out.push(x);
    } else if (t === "bank_record" || t === "bank_ignore") {
      const x = { type: t, label, bank_txn_id: uid(a.bank_txn_id), remember: a.remember === true };
      if (!x.bank_txn_id) continue;
      if (t === "bank_record") { x.vendor = clip(a.vendor, 120); x.category = clip(a.category, 80); x.note = clip(a.note, 300); if (!x.vendor || !x.category) continue; }
      out.push(x);
    } else if (t === "insert" || t === "update") {
      const values = cleanValues(a.table, t, a.values);
      if (!values) continue;
      const x = { type: t, label, table: a.table, values };
      if (t === "update") { x.id = uid(a.id); if (!x.id) continue; }
      if (t === "insert" && a.table === "expenses" && !(Number(values.amount) >= 0 && values.amount !== undefined)) continue;
      out.push(x);
    } else if (t === "delete") {
      if (!(WRITE[a.table] || {}).delete || !uid(a.id)) continue;
      out.push({ type: t, label, table: a.table, id: uid(a.id) });
    } else if (t === "open") {
      if (!OPEN_KINDS.includes(a.kind)) continue;
      if (a.kind === "view") { if (!VIEWS.includes(a.view)) continue; out.push({ type: t, label, kind: "view", view: a.view }); }
      else if (uid(a.id)) out.push({ type: t, label, kind: a.kind, id: uid(a.id) });
    }
  }
  return { reply: clip(input && input.reply, 4000), actions: out };
}

// ---------- the conversation ----------
const wd = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

export async function directory(reader, todayStr) {
  const addD = (d, n) => new Date(new Date(d + "T12:00:00Z").getTime() + n * 86400000).toISOString().slice(0, 10);
  const [cl, pr, cc, cw, sv, vs, jb] = await Promise.all([
    reader.get("clients?select=id,name,nickname,last_name,company,type,account_no&archived=is.false&order=name.asc", 0, 499),
    reader.get("properties?select=id,client_id,label,address", 0, 1999),
    reader.get("client_contacts?select=client_id,name,role", 0, 1999),
    reader.get("crew?select=id,name,active", 0, 99),
    reader.get("services?select=id,name,active", 0, 199),
    todayStr
      ? reader.get(`visits?select=id,job_id,client_id,property_id,scheduled_date,status&scheduled_date=gte.${addD(todayStr, -21)}&scheduled_date=lte.${addD(todayStr, 7)}&or=(status.eq.scheduled,and(status.eq.done,scheduled_date.gte.${addD(todayStr, -2)}))&order=scheduled_date.asc`, 0, 299)
      : { rows: [] },
    reader.get("jobs?select=id,title&status=eq.active", 0, 999),
  ]);
  const props = pr.rows || [], cons = cc.rows || [];
  const lines = (cl.rows || []).map((c) => {
    const ps = props.filter((p) => p.client_id === c.id).map((p) => `${p.label ? p.label + ": " : ""}${p.address} [${p.id}]`);
    const people = cons.filter((x) => x.client_id === c.id).map((x) => x.name + (x.role ? ` (${x.role})` : ""));
    return `- ${c.name}${c.nickname ? ` "${c.nickname}"` : ""}${c.company ? `, ${c.company}` : ""} · ${c.type}${c.account_no ? ` · acct ${c.account_no}` : ""} [${c.id}]` +
      (ps.length ? `\n  properties: ${ps.join("; ")}` : "") + (people.length ? `\n  contacts: ${people.join(", ")}` : "");
  });
  const dir =
    `Active clients (id in brackets):\n${lines.join("\n") || "(none)"}\n\n` +
    `Crew: ${(cw.rows || []).filter((c) => c.active !== false).map((c) => `${c.name} [${c.id}]`).join(", ") || "(none)"}\n` +
    `Services: ${(sv.rows || []).filter((s) => s.active !== false).map((s) => `${s.name} [${s.id}]`).join(", ") || "(none)"}`;
  // open visits from 3 weeks back to a week ahead (plus ones done in the last 2 days, for undo), so marking lawns done needs no lookups
  const cname = Object.fromEntries((cl.rows || []).map((c) => [c.id, c.name]));
  const paddr = Object.fromEntries(props.map((p) => [p.id, p.address]));
  const jt = Object.fromEntries((jb.rows || []).map((j) => [j.id, j.title]));
  const wd3 = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const vl = (vs.rows || []).map((v) => `[${v.id}] ${wd3(v.scheduled_date)} · ${cname[v.client_id] || "client"} · ${paddr[v.property_id] || ""}${jt[v.job_id] ? " · " + jt[v.job_id] : ""}${v.status === "done" ? " (done)" : ""}`);
  const visits = `Open visits (scheduled, earliest first; ${todayStr ? "a date before today means overdue" : ""}):\n${vl.join("\n") || "(none)"}`;
  return { dir, visits };
}

export function buildSystem(ctx) {
  const stat = RULES.replace("TABLES_HERE", writeHelp());
  const screen = ctx.screen || {};
  const dyn =
    `Today is ${wd(ctx.todayStr)} (${ctx.todayStr}). Work out "Friday", "yesterday", "last month" from today.\n` +
    `You're helping ${ctx.name || ctx.email} (${ctx.role}; email ${ctx.email}). "Me" / "remind me" means them.\n` +
    (screen.view ? `They're on the ${screen.view} screen${screen.day ? `, looking at ${wd(screen.day)} (${screen.day})` : ""}${screen.open ? `, with ${screen.open.kind} ${screen.open.id} open` : ""}. "This", "here" and "today's" can mean what's on that screen.\n` : "") +
    (ctx.categories && ctx.categories.length ? `Expense categories: ${ctx.categories.join(", ")}.\n` : "") +
    (ctx.role !== "owner" ? "This person is office staff: personnel and pay are owner-only.\n" : "") +
    (ctx.visits ? `\n${ctx.visits}` : "");
  // the rules and the client list barely change, so both are cached (repeat requests read them at a tenth of the price)
  return [
    { type: "text", text: stat, cache_control: { type: "ephemeral" } },
    { type: "text", text: ctx.directory || "(no clients)", cache_control: { type: "ephemeral" } },
    { type: "text", text: dyn },
  ];
}

// history: [{ role: "user" | "assistant", text }] from earlier in this chat (oldest first)
export function buildMessages(history, text) {
  const msgs = [];
  for (const h of (Array.isArray(history) ? history : []).slice(-8)) {
    const role = h && h.role === "assistant" ? "assistant" : "user";
    const t = clip(h && h.text, 2000);
    if (!t) continue;
    if (msgs.length && msgs[msgs.length - 1].role === role) msgs[msgs.length - 1].content += "\n" + t;
    else msgs.push({ role, content: t });
  }
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  if (msgs.length && msgs[msgs.length - 1].role === "user") msgs.pop();
  msgs.push({ role: "user", content: text });
  return msgs;
}

export async function runAgent({ env, fetchImpl, reader, system, messages, todayStr, model }) {
  const call = async (forceFinish) => {
    const res = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: 3000, system, tools: tools(), tool_choice: forceFinish ? { type: "tool", name: "finish" } : { type: "auto" }, messages }),
    });
    if (!res.ok) {
      let msg = String(res.status);
      try { msg = (await res.json()).error?.message || msg; } catch {}
      return { error: msg, status: res.status };
    }
    return { msg: await res.json() };
  };
  let looked = 0;
  for (let step = 0; step < MAX_STEPS; step++) {
    const r = await call(step === MAX_STEPS - 1);
    if (r.error) return r;
    const content = (r.msg && r.msg.content) || [];
    const fin = content.find((c) => c.type === "tool_use" && c.name === "finish");
    if (fin) return { ...cleanFinish(fin.input, todayStr), looked };
    const uses = content.filter((c) => c.type === "tool_use");
    if (!uses.length) return { reply: clip(content.filter((c) => c.type === "text").map((c) => c.text).join("\n"), 4000), actions: [], looked };
    messages.push({ role: "assistant", content });
    const results = [];
    for (const u of uses) {
      looked++;
      let out;
      try { out = u.name === "find" ? await reader.find(u.input || {}) : u.name === "totals" ? await reader.totals(u.input || {}) : "Unknown tool."; }
      catch (e) { out = "Error reading the data."; }
      results.push({ type: "tool_result", tool_use_id: u.id, content: String(out) });
    }
    messages.push({ role: "user", content: results });
  }
  return { reply: "That took too many steps. Try asking in smaller pieces.", actions: [], looked };
}

// deps: { callerUser, staffRow, json, publishableKey, baseUrl }
export async function handleAssistant(request, env, deps, fetchImpl = fetch) {
  const { json } = deps;
  if (!env.ANTHROPIC_API_KEY) return json({ error: "Foreman AI isn't set up yet (ANTHROPIC_API_KEY is missing in Cloudflare)." }, 500);
  if (!env.SUPABASE_SECRET_KEY) return json({ error: "The CRM key is not set up on the server." }, 500);
  const user = await deps.callerUser(request, env);
  if (!user) return json({ error: "Please sign in again." }, 401);
  const st = user.email ? await deps.staffRow(env, user.email) : null;
  if (!st || !["owner", "office"].includes(st.role)) return json({ error: "Foreman AI is for owners and office staff." }, 403);
  let d; try { d = await request.json(); } catch { return json({ error: "bad request" }, 400); }
  const text = clip(d && d.text, MAX_TEXT);
  if (!text) return json({ error: "Type what you need first." }, 400);
  const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const reader = makeReader(fetchImpl, deps.baseUrl, deps.publishableKey, token);
  const todayStr = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const s = d.screen && typeof d.screen === "object" ? d.screen : {};
  const screen = {
    view: VIEWS.includes(s.view) ? s.view : "",
    day: day(s.day),
    open: s.open && OPEN_KINDS.includes(s.open.kind) && uid(s.open.id) ? { kind: s.open.kind, id: uid(s.open.id) } : null,
  };
  const categories = (Array.isArray(d.categories) ? d.categories : []).slice(0, 60).map((c) => clip(c, 60)).filter(Boolean);
  const dirs = await directory(reader, todayStr);
  const system = buildSystem({ todayStr, email: user.email, name: st.name, role: st.role, screen, categories, directory: dirs.dir, visits: dirs.visits });
  const r = await runAgent({ env, fetchImpl, reader, system, messages: buildMessages(d.history, text), todayStr, model: env.ASSISTANT_MODEL || ASSISTANT_MODEL });
  if (r.error) {
    console.log("assistant failed", r.status || "", String(r.error).slice(0, 200));
    return json({ error: r.status === 429 ? "Too many requests at once. Try again in a minute." : /credit|billing/i.test(r.error) ? "The AI account is out of credit. Add credit in the Claude Console." : "The AI couldn't answer. Try again." }, 502);
  }
  return json({ ok: true, reply: r.reply, actions: r.actions });
}
