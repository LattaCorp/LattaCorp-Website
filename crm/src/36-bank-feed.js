/* Expenses > Bank feed: card purchases from the business Bank of America account, through Stripe Financial
   Connections (read-only). The website pulls new charges every day (src/worker.js, syncBank):
   - a charge that fits a rule ("SITEONE = SiteOne, Supplies") becomes an expense on its own;
   - a charge already typed in (same total within 3 days) is linked to that expense, so nothing is counted twice;
   - everything else waits here: Add it (and tick "Always" to make a rule), link it, or Ignore it.
   - a Zelle, Venmo, Cash App or check to a person can go to Payroll instead (owners only, since pay is owner-only).
   The description cleanup and rule matching are the same as src/bank.js; keep the two in step. */

var bankAccts = [],
  bankTxns = [],
  bankRules = [],
  bankErr = false,
  bankShown = 25;
// the Bank feed box can be folded down to one line; remembered on this device
function bankFolded() {
  try {
    return localStorage.getItem("lc-bank-folded") === "1";
  } catch (e) {
    return false;
  }
}
function setBankFolded(on) {
  try {
    localStorage.setItem("lc-bank-folded", on ? "1" : "0");
  } catch (e) {}
}
function loadBank() {
  return Promise.all([
    sb.from("bank_accounts").select("*").eq("status", "active").order("created_at", { ascending: true }),
    sb.from("bank_transactions").select("*").eq("status", "review").order("txn_date", { ascending: false }).limit(500),
    sb.from("bank_rules").select("*").order("created_at", { ascending: false }).limit(2000)
  ]).then(
    function (rs) {
      bankErr = !!rs[0].error;
      bankAccts = rs[0].error ? [] : rs[0].data || [];
      bankTxns = rs[1].error ? [] : rs[1].data || [];
      bankRules = rs[2].error ? [] : rs[2].data || [];
    },
    function () {
      bankErr = true;
    }
  );
}
// posted charges waiting for someone (pending ones wait for the bank to finish them)
function bankToReview() {
  return bankTxns.filter(function (t) {
    return t.status === "review" && t.bank_status === "posted";
  });
}

/* ---- the same text rules as src/bank.js ---- */
var BANK_PREFIX = /^(?:(?:checkcard|check card|debit card purchase|purchase authorized on|purchase|pos purchase|pos debit|pos|recurring|ckcd|dbt crd|debit|card purchase|bkofamerica|online)\s+)+/i;
var BANK_STATES = /\s+(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)$/;
function bankClean(desc) {
  var s = String(desc || "").replace(/\s+/g, " ").trim();
  s = s.replace(BANK_PREFIX, "").replace(/^\d{2}\/?\d{2}\s+/, "").replace(BANK_PREFIX, "");
  s = s
    .split(" ")
    .filter(function (w) {
      return !/\d{4,}/.test(w) && !/^#?\d+$/.test(w) && !/^x{2,}\d*$/i.test(w) && !/^\*+/.test(w);
    })
    .join(" ")
    .replace(/[*#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(BANK_STATES, "")
    .trim();
  if (!s) s = String(desc || "").trim();
  return s
    .toLowerCase()
    .replace(/\b[a-z]/g, function (c) {
      return c.toUpperCase();
    })
    .slice(0, 120);
}
function bankKey(desc) {
  // "zelle payment" would fit every Zelle, so a Zelle rule looks for the person instead
  var who = bankPayee(desc);
  if (who)
    return ("zelle " + who)
      .toLowerCase()
      .replace(/[^a-z0-9& ]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  return bankClean(desc)
    .toLowerCase()
    .replace(/[^a-z0-9& ]/g, " ")
    .split(/\s+/)
    .filter(function (w) {
      return w.length >= 2;
    })
    .slice(0, 2)
    .join(" ");
}
// who a Zelle went to: "Zelle payment to JERRY MILBRY for "gas"; Conf# abc" -> "JERRY MILBRY"
function bankPayee(desc) {
  var m = /^\s*zelle payment to\s+(.+?)\s*(?:\bfor\s+"|;|\bconf#|$)/i.exec(String(desc || "").replace(/\s+/g, " "));
  return m ? m[1].trim() : "";
}
function bankRuleFor(desc) {
  var hay = " " + String(desc || "").toLowerCase().replace(/[^a-z0-9& ]/g, " ").replace(/\s+/g, " ") + " ",
    best = null;
  bankRules.forEach(function (r) {
    var words = String(r.match || "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (!words.length) return;
    var ok = words.every(function (w) {
      return hay.indexOf(" " + w + " ") > -1;
    });
    if (ok && (!best || String(r.match).length > String(best.match).length)) best = r;
  });
  return best;
}
function bankDay(d) {
  return Math.round(pd(String(d).slice(0, 10)).getTime() / 86400000);
}
function bankTaken() {
  var t = {};
  bankTxns.forEach(function (x) {
    if (x.expense_id) t[x.expense_id] = 1;
  });
  return t;
}
// expenses already typed in that could be this charge: same total within 3 days
function bankSame(t) {
  var taken = bankTaken();
  return expenses.filter(function (e) {
    return !taken[e.id] && Math.abs(Number(e.amount) - Number(t.amount)) < 0.005 && Math.abs(bankDay(e.spent_on) - bankDay(t.txn_date)) <= 3;
  });
}
// a guess from a rule, or from a past expense whose vendor name is in the description
function bankGuess(t) {
  var r = bankRuleFor(t.description);
  if (r && r.action === "record") return { vendor: r.vendor, category: r.category, note: r.note };
  var hay = String(t.description || "").toLowerCase(),
    seen = {};
  for (var i = 0; i < expenses.length; i++) {
    var e = expenses[i],
      w = String(e.vendor || "")
        .toLowerCase()
        .replace(/[^a-z0-9 ]/g, " ")
        .split(/\s+/)
        .filter(function (x) {
          return x.length >= 4 && ["store", "shop", "the", "supply", "station", "market", "center", "depot"].indexOf(x) < 0;
        })[0];
    if (!w || seen[w]) continue;
    seen[w] = 1;
    if (hay.indexOf(w) > -1) return { vendor: e.vendor, category: e.category, note: "" };
  }
  return null;
}
function bankAcct(t) {
  return byId(bankAccts, t.account_id) || {};
}
function bankAcctName(a) {
  return (a.name || a.institution || "Bank account") + (a.last4 ? " ··" + a.last4 : "");
}

/* ---- saving (also used by Foreman AI) ---- */
function bankRecord(t, f, remember, match) {
  var a = bankAcct(t);
  var row = {
    spent_on: t.txn_date,
    amount: Number(t.amount),
    tax: 0,
    vendor: f.vendor || bankClean(t.description),
    category: f.category || "Other",
    note: f.note || bankClean(t.description),
    payment: a.subcategory === "credit_card" ? "Credit" : "Debit",
    created_by: myEmail || ""
  };
  return sb
    .from("expenses")
    .insert(row)
    .select()
    .single()
    .then(function (r) {
      if (r.error || !r.data) return false;
      expenses.unshift(r.data);
      return sb
        .from("bank_transactions")
        .update({ status: "recorded", expense_id: r.data.id, reason: "Added by " + (myEmail || "staff") })
        .eq("id", t.id)
        .then(function (r2_) {
          if (r2_.error) return false;
          t.status = "recorded";
          t.expense_id = r.data.id;
          if (remember) return bankAddRule({ match: match || bankKey(t.description), action: "record", vendor: row.vendor, category: row.category });
        });
    });
}
function bankIgnore(t, remember, match) {
  return sb
    .from("bank_transactions")
    .update({ status: "ignored", reason: "Ignored by " + (myEmail || "staff") })
    .eq("id", t.id)
    .then(function (r) {
      if (r.error) return false;
      t.status = "ignored";
      if (remember) return bankAddRule({ match: match || bankKey(t.description), action: "ignore" });
    });
}
function bankLink(t, e) {
  return sb
    .from("bank_transactions")
    .update({ status: "linked", expense_id: e.id, reason: "Linked by " + (myEmail || "staff") })
    .eq("id", t.id)
    .then(function (r) {
      if (r.error) return false;
      t.status = "linked";
      t.expense_id = e.id;
    });
}
function bankAddRule(rule) {
  rule.match = String(rule.match || "")
    .toLowerCase()
    .replace(/[^a-z0-9& ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!rule.match) return Promise.resolve();
  rule.created_by = myEmail || "";
  return sb
    .from("bank_rules")
    .insert(rule)
    .select()
    .single()
    .then(function (r) {
      if (!r.error && r.data) bankRules.unshift(r.data);
    });
}
// finds a bank charge by id, from what's loaded or from the database
function bankTxnById(id) {
  var t = byId(bankTxns, id);
  if (t) return Promise.resolve(t);
  return sb
    .from("bank_transactions")
    .select("*")
    .eq("id", id)
    .then(function (r) {
      var x = r.data && r.data[0];
      if (x) bankTxns.push(x);
      return x || null;
    });
}

/* ---- employee pay: a Zelle (or Venmo, Cash App, check) to a person goes to Personnel > Payroll ---- */
function bankPayMethod(t) {
  var d = String(t.description || "");
  if (/\bzelle\b/i.test(d)) return "zelle";
  if (/\bvenmo\b/i.test(d)) return "venmo";
  if (/\bcash ?app\b/i.test(d)) return "cashapp";
  if (/^\s*check\s*#?\s*[\dx]+/i.test(d)) return "check";
  return "";
}
function bankMemo(t) {
  var m = /\bfor\s+"(.*?)"\s*(?:;|conf#|$)/i.exec(String(t.description || "").replace(/\s+/g, " "));
  return m ? m[1].trim() : "";
}
function bankConf(t) {
  var m = /conf#\s*([a-z0-9]+)/i.exec(String(t.description || ""));
  return m ? m[1].toLowerCase() : "";
}
function bankPerson(t) {
  function words(s) {
    return String(s || "").toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean);
  }
  var w = words(bankPayee(t.description));
  if (w.length < 2) return null;
  var hits = people.filter(function (p) {
    var n = words(p.full_name);
    return n.length > 1 && n[0] === w[0] && n[n.length - 1] === w[w.length - 1];
  });
  return hits.length === 1 ? hits[0] : null;
}
// payroll entries already typed in for this payment: the same confirmation number in the note,
// or (when the entry has no confirmation number) the same person and amount within 3 days
function bankPaid(t) {
  var conf = bankConf(t);
  var byConf = conf
    ? payRows.filter(function (r) {
        return String(r.note || "").toLowerCase().split(/[^a-z0-9]+/).indexOf(conf) > -1;
      })
    : [];
  if (byConf.length) return byConf;
  var who = bankPerson(t);
  if (!who) return [];
  return payRows
    .filter(function (r) {
      return (
        r.person_id === who.id &&
        !/\b(?=[a-z]*\d)(?=\d*[a-z])[a-z0-9]{9}\b/i.test(r.note || "") &&
        Math.abs(Number(r.amount) - Number(t.amount)) < 0.005 &&
        Math.abs(bankDay(r.paid_on) - bankDay(t.txn_date)) <= 3
      );
    })
    .slice(0, 1);
}
// the starting split: "320 for you + 220 for ari" on a $540 Zelle to Jerry -> Jerry 320, Ari 220
function bankPayLines(t) {
  var who = bankPerson(t),
    total = Number(t.amount),
    lines = [],
    sum = 0,
    ok = true,
    re = /\$?(\d+(?:\.\d{1,2})?)\s+for\s+([a-z]+)/gi,
    memo = bankMemo(t),
    m;
  while ((m = re.exec(memo))) {
    var w = m[2].toLowerCase(),
      hits =
        w === "you" || w === "u"
          ? who
            ? [who]
            : []
          : people.filter(function (p) {
              return p.status !== "inactive" && String(p.full_name).toLowerCase().split(/\s+/)[0] === w;
            });
    if (hits.length !== 1) ok = false;
    else lines.push({ id: hits[0].id, amount: Number(m[1]) });
    sum += Number(m[1]);
  }
  if (ok && lines.length > 1 && Math.abs(sum - total) < 0.005) return lines;
  return [{ id: who ? who.id : "", amount: total }];
}
function bankMarkPaid(t, names) {
  return sb
    .from("bank_transactions")
    .update({ status: "recorded", reason: "Payroll: " + names })
    .eq("id", t.id)
    .then(function (r) {
      if (r.error) return false;
      t.status = "recorded";
    });
}
function personName(id) {
  return (byId(people, id) || {}).full_name || "Employee";
}
function bankPay(t, rows) {
  // someone else may have handled it on another device
  return sb
    .from("bank_transactions")
    .select("status")
    .eq("id", t.id)
    .then(function (c) {
      if (c.error || !c.data || !c.data[0]) return "Could not save the payment.";
      if (c.data[0].status !== "review") return "This payment was already handled. Press Refresh to update the list.";
      return sb
        .from("personnel_pay")
        .insert(rows)
        .select()
        .then(function (r) {
          if (r.error || !r.data || !r.data.length) return "Could not save the payment.";
          payRows = r.data.concat(payRows);
          repData = null;
          return bankMarkPaid(
            t,
            rows
              .map(function (x) {
                return personName(x.person_id);
              })
              .join(", ")
          ).then(function (bad) {
            if (bad === false)
              return "The pay was saved, but the bank line is still in the list. Use its “Already in Payroll” button, don't add it again.";
          });
        });
    });
}
function openBankPay(t) {
  var p = panel(),
    total = Number(t.amount),
    lines = [];
  p.appendChild(el("h2", null, "Add to Payroll"));
  p.appendChild(
    el("p", "note", dlabel(t.txn_date) + " · " + m2(t.amount) + " · " + bankAcctName(bankAcct(t)) + "\n" + t.description)
  ).style.whiteSpace = "pre-line";
  var opts = [["", "Pick a person…"]].concat(
    people
      .filter(function (x) {
        return x.status !== "inactive";
      })
      .map(function (x) {
        return [x.id, x.full_name];
      })
  );
  var host = el("div"),
    left = el("div", "note");
  p.appendChild(host);
  function leftOver() {
    var s = 0;
    lines.forEach(function (l) {
      s += Number(l.am.input.value) || 0;
    });
    return r2(total - s);
  }
  function tally() {
    var d = leftOver();
    left.textContent = !d ? "✓ Adds up to " + m2(total) : d > 0 ? m2(d) + " left to assign" : m2(-d) + " too much";
  }
  function addLine(id, amount) {
    var who = byId(people, id),
      o = who && who.status === "inactive" ? opts.concat([[who.id, who.full_name + " (former)"]]) : opts,
      g = el("div", "grid2"),
      l = { pe: fld("Employee", "select", id || "", o), am: fld("Amount ($)", "number", amount ? Number(amount).toFixed(2) : "") };
    l.am.input.step = "0.01";
    l.am.input.min = "0";
    l.am.input.inputMode = "decimal";
    l.am.input.addEventListener("input", tally);
    g.appendChild(l.pe);
    g.appendChild(l.am);
    host.appendChild(g);
    if (lines.length) {
      // "Undo split", not "Remove": buttons named Remove are tucked under the panel's gear
      var undo = btn("Undo split", "btn alt sm", function () {
        lines.splice(lines.indexOf(l), 1);
        g.remove();
        undo.remove();
        tally();
      });
      undo.style.margin = "0 8px 8px 0";
      host.appendChild(undo);
    }
    lines.push(l);
    tally();
  }
  bankPayLines(t).forEach(function (l) {
    addLine(l.id, l.amount);
  });
  p.appendChild(
    btn("+ Split with another person", "btn alt sm", function () {
      addLine("", Math.max(0, leftOver()));
    })
  );
  p.appendChild(left);
  var pd = fld("Date paid", "date", String(t.txn_date).slice(0, 10)),
    nt = fld("Note", "text", [bankConf(t), bankMemo(t)].filter(Boolean).join(" · "));
  p.appendChild(pd);
  p.appendChild(nt);
  var acts = el("div", "acts");
  var sv = btn("Save to Payroll", "btn", function () {
    var bad = lines.some(function (l) {
      return !l.pe.input.value || !(Number(l.am.input.value) > 0);
    });
    if (bad) return alert("Pick a person and an amount on every line.");
    if (leftOver()) return alert("The amounts need to add up to " + m2(total) + ".");
    if (!pd.input.value) return alert("Pick the date paid.");
    sv.disabled = true;
    // keep the confirmation number even if the note was rewritten: it is how a payment is spotted as already entered
    var note = nt.input.value.trim(),
      conf = bankConf(t);
    if (conf && note.toLowerCase().indexOf(conf) < 0) note = [conf, note].filter(Boolean).join(" · ");
    bankPay(
      t,
      lines.map(function (l) {
        return {
          person_id: l.pe.input.value,
          paid_on: pd.input.value,
          amount: Number(l.am.input.value),
          rate: (byId(people, l.pe.input.value) || {}).hourly_rate || null,
          method: bankPayMethod(t) || "zelle",
          note: note
        };
      })
    ).then(
      function (msg) {
        if (msg) alert(msg);
        if (msg === "Could not save the payment.") {
          sv.disabled = false;
          return;
        }
        closeDetail();
        render();
      },
      function () {
        sv.disabled = false;
        alert("Could not save the payment.");
      }
    );
  });
  acts.appendChild(sv);
  p.appendChild(acts);
}

/* ---- the box on the Expenses page ---- */
function bankInbox(list) {
  [].forEach.call(document.querySelectorAll(".bankbox"), function (x) {
    x.parentNode.removeChild(x);
  });
  if (view !== "expenses" || !list || expErr) return;
  var box = el("div", "bankbox"),
    head = el("div", "bankhead");
  if (bankErr) {
    if (role !== "owner") return;
    box.appendChild(el("h3", null, "Bank feed"));
    box.appendChild(el("div", "note", "To record card purchases on their own, run the Stage 59 SQL in Supabase, then press Refresh."));
    list.insertBefore(box, list.firstChild);
    return;
  }
  var todo = bankToReview(),
    folded = bankFolded();
  var tg = el("button", "banktoggle");
  tg.type = "button";
  tg.setAttribute("aria-expanded", folded ? "false" : "true");
  tg.title = folded ? "Show the bank feed" : "Fold the bank feed away";
  tg.appendChild(el("span", "bankchev", folded ? "▸" : "▾"));
  tg.appendChild(el("h3", null, "Bank feed" + (todo.length ? " · " + todo.length + " to review" : "")));
  tg.addEventListener("click", function () {
    setBankFolded(!bankFolded());
    bankInbox($("list"));
  });
  head.appendChild(tg);
  if (folded) {
    box.classList.add("folded");
    box.appendChild(head);
    list.insertBefore(box, list.firstChild);
    return;
  }
  var hb = el("span", "bankbtns");
  if (bankAccts.length)
    hb.appendChild(
      btn("Sync now", "btn alt sm", function () {
        this.disabled = true;
        this.textContent = "Syncing…";
        callApi("/api/bank", "sync", {}).then(function (r) {
          if (!r.ok) alert(r.error);
          else {
            var d = r.data;
            alert(
              [d.added ? d.added + " new" : "No new charges", d.recorded ? d.recorded + " recorded" : "", d.linked ? d.linked + " linked to receipts" : "", d.errors && d.errors.length ? d.errors.join(" ") : ""]
                .filter(Boolean)
                .join(" · ") + (d.added ? "" : ". The bank updates about once a day.")
            );
          }
          loadBank().then(render);
        });
      })
    );
  hb.appendChild(btn("Rules", "btn alt sm", openBankRules));
  if (role === "owner") hb.appendChild(btn(bankAccts.length ? "Accounts" : "Connect bank cards", bankAccts.length ? "btn alt sm" : "btn sm", openBankAccounts));
  head.appendChild(hb);
  box.appendChild(head);
  if (!bankAccts.length) {
    box.appendChild(
      el(
        "div",
        "note",
        role === "owner"
          ? "Connect the business bank account and every card purchase shows up here on its own, ready to record."
          : "An owner can connect the business bank account here."
      )
    );
    list.insertBefore(box, list.firstChild);
    return;
  }
  var synced = bankAccts
    .map(function (a) {
      return bankAcctName(a) + (a.last_sync_at ? " · checked " + ago(a.last_sync_at) : " · waiting for the first sync") + (a.last_error ? " · ⚠ " + a.last_error : "");
    })
    .join("\n");
  var sn = el("div", "note", synced);
  sn.style.whiteSpace = "pre-line";
  box.appendChild(sn);
  if (!todo.length) {
    box.appendChild(el("div", "note bankok", "✓ Nothing to review. New charges are checked every day."));
    list.insertBefore(box, list.firstChild);
    return;
  }
  var ul = el("div", "banklist");
  todo.slice(0, bankShown).forEach(function (t) {
    ul.appendChild(bankRow(t));
  });
  box.appendChild(ul);
  if (todo.length > bankShown)
    box.appendChild(
      btn("Show more (" + (todo.length - bankShown) + ")", "btn alt sm", function () {
        bankShown += 50;
        render();
      })
    );
  list.insertBefore(box, list.firstChild);
}
function bankRow(t) {
  var row = el("div", "bankrow"),
    g = bankGuess(t),
    same = bankSame(t);
  var top = el("div", "banktop");
  top.appendChild(el("span", "bankdate", dshort(t.txn_date)));
  top.appendChild(el("b", "bankdesc", bankClean(t.description)));
  top.appendChild(el("span", "bankamt", m2(t.amount)));
  row.appendChild(top);
  var sub = [t.description];
  if (g) sub.unshift("Looks like " + g.vendor + " · " + g.category);
  row.appendChild(el("div", "note", sub.join(" · ")));
  var acts = el("div", "qacts");
  if (same.length)
    same.slice(0, 3).forEach(function (e) {
      acts.appendChild(
        btn("Same as " + (e.vendor || "expense") + " " + dshort(e.spent_on), "btn alt sm", function () {
          bankLink(t, e).then(function (bad) {
            if (bad === false) alert("Could not save.");
            render();
          });
        })
      );
    });
  // money sent to a person: Payroll comes first, unless the memo says it was for gas, supplies...
  var canPay = isOwner() && !persErr && people.length && bankPayMethod(t),
    paid = canPay ? bankPaid(t) : [],
    notPay = /\b(gas|fuel|diesel|reimburse\w*|supplies|materials?|parts)\b/i.test(bankMemo(t)),
    payFirst = canPay && !notPay;
  if (paid.length)
    acts.appendChild(
      btn("Already in Payroll · " + personName(paid[0].person_id) + " " + dshort(paid[0].paid_on), "btn sm", function () {
        var names = paid
          .map(function (r) {
            return personName(r.person_id);
          })
          .join(", ");
        bankMarkPaid(t, names).then(function (bad) {
          if (bad === false) alert("Could not save.");
          render();
        });
      })
    );
  // hidden once payroll already covers the whole payment under its confirmation number, so it can't be paid twice
  if (canPay && !(paid.length && sumAmt(paid) >= Number(t.amount) - 0.005 && bankConf(t) && String(paid[0].note || "").toLowerCase().indexOf(bankConf(t)) > -1))
    acts.appendChild(
      btn("Payroll", payFirst && !paid.length ? "btn sm" : "btn alt sm", function () {
        openBankPay(t);
      })
    );
  acts.appendChild(
    btn(canPay ? "Expense" : "Add", payFirst ? "btn alt sm" : "btn sm", function () {
      openBankAdd(t);
    })
  );
  acts.appendChild(
    btn("Ignore", "btn alt sm", function () {
      openBankIgnore(t);
    })
  );
  row.appendChild(acts);
  return row;
}
function openBankAdd(t) {
  var g = bankGuess(t) || {},
    p = panel();
  p.appendChild(el("h2", null, "Add bank charge"));
  p.appendChild(el("p", "note", dlabel(t.txn_date) + " · " + m2(t.amount) + " · " + bankAcctName(bankAcct(t)) + "\n" + t.description)).style.whiteSpace = "pre-line";
  var vd = fld("Vendor", "text", g.vendor || bankClean(t.description));
  var cats = expCats();
  var ct = fld(
    "Category",
    "select",
    g.category || "",
    [["", "Pick a category…"]].concat(
      cats.map(function (c) {
        return [c, c];
      })
    )
  );
  var nt = fld("Description", "text", g.note || "");
  nt.input.placeholder = "e.g. Mulch for the Oak Grove job";
  p.appendChild(vd);
  p.appendChild(ct);
  p.appendChild(nt);
  var al = checkRow("Always record charges like this on their own", !bankPayMethod(t) && !bankRuleFor(t.description));
  var mk = fld("Look for these words in the bank description", "text", bankKey(t.description));
  p.appendChild(al);
  p.appendChild(mk);
  al.box.addEventListener("change", function () {
    mk.style.display = al.box.checked ? "" : "none";
  });
  mk.style.display = al.box.checked ? "" : "none";
  var acts = el("div", "acts");
  var sv = btn("Save expense", "btn", function () {
    if (!vd.input.value.trim()) return alert("Enter the vendor.");
    if (!ct.input.value) return alert("Pick a category.");
    sv.disabled = true;
    bankRecord(t, { vendor: vd.input.value.trim(), category: ct.input.value, note: nt.input.value.trim() }, al.box.checked, mk.input.value).then(function (bad) {
      if (bad === false) {
        sv.disabled = false;
        alert("Could not save the expense.");
        return;
      }
      closeDetail();
      render();
    });
  });
  acts.appendChild(sv);
  p.appendChild(acts);
}
function openBankIgnore(t) {
  var p = panel();
  p.appendChild(el("h2", null, "Ignore bank charge"));
  p.appendChild(el("p", "note", dlabel(t.txn_date) + " · " + m2(t.amount) + "\n" + t.description)).style.whiteSpace = "pre-line";
  p.appendChild(el("p", "note", "Ignored charges never become expenses (for example transfers, owner draws, or the card bill payment)."));
  var al = checkRow("Always ignore charges like this", false);
  var mk = fld("Look for these words in the bank description", "text", bankKey(t.description));
  p.appendChild(al);
  p.appendChild(mk);
  mk.style.display = "none";
  al.box.addEventListener("change", function () {
    mk.style.display = al.box.checked ? "" : "none";
  });
  var acts = el("div", "acts");
  var sv = btn("Ignore", "btn", function () {
    sv.disabled = true;
    bankIgnore(t, al.box.checked, mk.input.value).then(function (bad) {
      if (bad === false) {
        sv.disabled = false;
        alert("Could not save.");
        return;
      }
      closeDetail();
      render();
    });
  });
  acts.appendChild(sv);
  p.appendChild(acts);
}
function openBankRules() {
  var p = panel();
  p.appendChild(el("h2", null, "Bank feed rules"));
  p.appendChild(
    el("p", "note", "When a bank description contains these words, the charge is recorded with that vendor and category (or ignored) on its own. Foreman adds rules when you tick “Always” on a charge.")
  );
  if (role === "owner" && biz && "bank_auto" in biz) {
    var au = checkRow("Record rule matches on their own (off: everything waits here for review)", biz.bank_auto !== false);
    au.box.addEventListener("change", function () {
      var on = au.box.checked;
      sb.from("business")
        .update({ bank_auto: on })
        .eq("id", 1)
        .then(function (r) {
          if (r.error) alert("Could not save.");
          else biz.bank_auto = on;
        });
    });
    p.appendChild(au);
  }
  if (!bankRules.length) p.appendChild(el("div", "empty", "No rules yet."));
  bankRules.forEach(function (r) {
    var c = el("div", "pcard bankrule");
    var top = el("div", "banktop");
    top.appendChild(el("b", null, "“" + r.match + "”"));
    var g = gearMenu("Rule options");
    g.menu.appendChild(
      btn("Delete", "btn alt sm", function () {
        if (!confirm("Delete the rule “" + r.match + "”? Charges already recorded stay as they are.")) return;
        sb.from("bank_rules")
          .delete()
          .eq("id", r.id)
          .then(function (x) {
            if (x.error) return alert("Could not delete.");
            bankRules = bankRules.filter(function (y) {
              return y.id !== r.id;
            });
            openBankRules();
          });
      })
    );
    top.appendChild(g);
    c.appendChild(top);
    c.appendChild(el("div", "note", r.action === "ignore" ? "Always ignore" : "→ " + (r.vendor || "(vendor from the bank)") + " · " + (r.category || "Other")));
    p.appendChild(c);
  });
}
function openBankAccounts() {
  var p = panel();
  p.appendChild(el("h2", null, "Bank feed accounts"));
  p.appendChild(
    el(
      "p",
      "note",
      "Connect the business Bank of America account through Stripe (read-only: it can only see transactions, never move money). Stripe charges about $0.30 a month per bank for the daily transaction feed."
    )
  );
  bankAccts.forEach(function (a) {
    var c = el("div", "pcard");
    var top = el("div", "banktop");
    top.appendChild(el("b", null, bankAcctName(a)));
    var g = gearMenu("Account options");
    g.menu.appendChild(
      btn("Remove", "btn alt sm", function () {
        if (!confirm("Stop the bank feed for " + bankAcctName(a) + "? Expenses already recorded stay.")) return;
        callApi("/api/bank", "remove", { id: a.id }).then(function (r) {
          if (!r.ok) return alert(r.error);
          loadBank().then(function () {
            openBankAccounts();
            render();
          });
        });
      })
    );
    top.appendChild(g);
    c.appendChild(top);
    c.appendChild(el("div", "note", (a.institution || "") + " · " + (a.subcategory || "").replace("_", " ") + " · recording charges from " + dshort(a.import_from)));
    p.appendChild(c);
  });
  var fromF = fld("Record charges starting", "date", today());
  p.appendChild(fromF);
  p.appendChild(el("div", "note", "Charges before this day are left out, so expenses you already typed in aren't brought in again."));
  var st = el("div", "note");
  var go = btn(bankAccts.length ? "Connect another account" : "Connect bank account", "btn", function () {
    go.disabled = true;
    st.textContent = "Opening Stripe…";
    callApi("/api/bank", "connect", {}).then(function (r) {
      if (!r.ok) {
        go.disabled = false;
        st.textContent = r.error;
        return;
      }
      bankStripe()
        .then(function () {
          return window.Stripe(r.data.pk).collectFinancialConnectionsAccounts({ clientSecret: r.data.client_secret });
        })
        .then(function (res) {
          var s = res && res.financialConnectionsSession;
          if (res && res.error) throw new Error(res.error.message);
          if (!s || !s.accounts || !s.accounts.length) {
            go.disabled = false;
            st.textContent = "No account was connected.";
            return;
          }
          st.textContent = "Saving…";
          return callApi("/api/bank", "link", { session_id: s.id, import_from: fromF.input.value || today() }).then(function (x) {
            if (!x.ok) throw new Error(x.error);
            return loadBank().then(function () {
              render();
              openBankAccounts();
              alert("Connected. The first charges show up here within a day (the bank sends them once Stripe finishes its first refresh).");
            });
          });
        })
        .catch(function (e) {
          go.disabled = false;
          st.textContent = (e && e.message) || "Could not connect.";
        });
    });
  });
  p.appendChild(go);
  p.appendChild(st);
}
var bankStripeJs = null;
function bankStripe() {
  return (
    bankStripeJs ||
    (bankStripeJs = new Promise(function (ok, no) {
      if (window.Stripe) return ok();
      var s = document.createElement("script");
      s.src = "https://js.stripe.com/v3/";
      s.onload = ok;
      s.onerror = function () {
        bankStripeJs = null;
        no(new Error("Could not load Stripe."));
      };
      document.head.appendChild(s);
    }))
  );
}
