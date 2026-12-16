// Bank feed helpers: turning a bank description like "CHECKCARD 1205 SITEONE LANDSCAPE 00123 KISSIMMEE FL 2480197..."
// into "Siteone Landscape", finding the rule that fits it, and spotting an expense that was already typed in for the
// same charge. Plain text work only (the database and Stripe calls are in worker.js), so it is easy to test.
// The same rules run in the browser (crm/src/36-bank-feed.js), so keep the two in step.

const PREFIX = /^(?:(?:checkcard|check card|debit card purchase|purchase authorized on|purchase|pos purchase|pos debit|pos|recurring|ckcd|dbt crd|debit|card purchase|bkofamerica|online)\s+)+/i;
const STATES = /\s+(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)$/;

// "CHECKCARD 1205 SITEONE LANDSCAPE #123 KISSIMMEE FL 24801975..." -> "Siteone Landscape Kissimmee"
export function cleanDesc(desc) {
  let s = String(desc || "").replace(/\s+/g, " ").trim();
  s = s.replace(PREFIX, "").replace(/^\d{2}\/?\d{2}\s+/, "").replace(PREFIX, "");
  s = s
    .split(" ")
    .filter((w) => !/\d{4,}/.test(w) && !/^#?\d+$/.test(w) && !/^x{2,}\d*$/i.test(w) && !/^\*+/.test(w))
    .join(" ")
    .replace(/[*#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(STATES, "").trim();
  if (!s) s = String(desc || "").trim();
  return s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).slice(0, 120);
}

// the words a new rule looks for: the first two real words ("siteone landscape"), or one if that's all there is
// (a Zelle uses the person's name: "zelle payment" would fit every Zelle)
export function ruleKey(desc) {
  const z = /^\s*zelle payment to\s+(.+?)\s*(?:\bfor\s+"|;|\bconf#|$)/i.exec(String(desc || "").replace(/\s+/g, " "));
  if (z) return `zelle ${z[1]}`.toLowerCase().replace(/[^a-z0-9& ]/g, " ").replace(/\s+/g, " ").trim();
  const words = cleanDesc(desc).toLowerCase().replace(/[^a-z0-9& ]/g, " ").split(/\s+/).filter((w) => w.length >= 2);
  return words.slice(0, 2).join(" ");
}

// a rule fits when every one of its words is in the description; the most specific (longest) rule wins
export function findRule(desc, rules) {
  const hay = " " + String(desc || "").toLowerCase().replace(/[^a-z0-9& ]/g, " ").replace(/\s+/g, " ") + " ";
  let best = null;
  for (const r of rules || []) {
    const words = String(r.match || "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    if (!words.every((w) => hay.includes(" " + w + " "))) continue;
    if (!best || String(r.match).length > String(best.match).length) best = r;
  }
  return best;
}

const dayNum = (d) => Math.round(new Date(String(d).slice(0, 10) + "T12:00:00Z").getTime() / 86400000);

// expenses already typed in for this charge: same total, within 3 days, not already tied to another bank charge
export function expenseMatches(txn, expenses, takenIds) {
  const taken = new Set(takenIds || []);
  const amt = Number(txn.amount);
  return (expenses || []).filter(
    (e) => !taken.has(e.id) && Math.abs(Number(e.amount) - amt) < 0.005 && Math.abs(dayNum(e.spent_on) - dayNum(txn.txn_date)) <= 3
  );
}

// Stripe transaction -> our row (only money going out). Returns null for money coming in.
export function fromStripe(t, accountId, etDayOf) {
  if (!t || typeof t.amount !== "number" || t.amount >= 0) return null;
  return {
    stripe_txn: t.id,
    account_id: accountId,
    txn_date: etDayOf(new Date((t.transacted_at || t.created || 0) * 1000)),
    amount: Math.round(-t.amount) / 100,
    description: String(t.description || "").slice(0, 300),
    bank_status: ["pending", "posted", "void"].includes(t.status) ? t.status : "posted",
  };
}

// what to do with a posted charge waiting for review: { status, expense?, expense_id?, rule_id?, reason } or null to leave it
export function decide(txn, { rules, expenses, takenIds, auto, payment }) {
  if (txn.bank_status === "void") return { status: "ignored", reason: "The bank cancelled this charge." };
  if (txn.bank_status !== "posted") return null;
  const rule = findRule(txn.description, rules);
  if (rule && rule.action === "ignore") return { status: "ignored", rule_id: rule.id, reason: `Ignored by the rule “${rule.match}”.` };
  const same = expenseMatches(txn, expenses, takenIds);
  if (same.length === 1) return { status: "linked", expense_id: same[0].id, reason: `Already entered: ${same[0].vendor || "an expense"} on ${same[0].spent_on}.` };
  if (same.length > 1) return null; // more than one could be it: a person picks
  if (rule && rule.action === "record" && auto)
    return {
      status: "recorded",
      rule_id: rule.id,
      reason: `Recorded by the rule “${rule.match}”.`,
      expense: {
        spent_on: txn.txn_date,
        amount: Number(txn.amount),
        tax: 0,
        vendor: rule.vendor || cleanDesc(txn.description),
        category: rule.category || "Other",
        note: rule.note || cleanDesc(txn.description),
        payment: payment || "Debit",
        created_by: "Bank feed",
      },
    };
  return null;
}
