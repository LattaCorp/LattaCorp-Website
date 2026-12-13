/* Foreman AI in the top search bar. The ✨ button beside the search box turns the box into a prompt for owners and
   office staff: ask a question or say what to do, in plain words or by voice. The server (src/assistant.js) looks
   things up on its own and sends back an answer and any changes it proposes. Nothing changes until Confirm; then
   each change is saved here with the person's own login, the same way the buttons save it. Tap ✨ again to go back
   to normal search. (Crews keep the command bar on their Route screen: 35-command-bar.js.) */

var aiMode = false,
  aiHist = [],
  aiBusy = false,
  aiOpenRec = null;
var AI_SVG =
  '<svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor" aria-hidden="true"><path d="M10 2.5l1.6 4.6 4.6 1.6-4.6 1.6L10 14.9 8.4 10.3 3.8 8.7l4.6-1.6L10 2.5zm8 9l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9.9-2.6zM6.5 15l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8z"/></svg>';
var AI_PH = "Ask Foreman anything… “mark Oak St done”, “who owes us?”";

// the record that's open in the side panel, so "this client" works
function aiSeen(kind, id) {
  aiOpenRec = { kind: kind, id: id };
}
function aiScreen() {
  var s = { view: view };
  if (view === "schedule") s.day = selDate;
  if (aiOpenRec && $("detail").classList.contains("on")) s.open = aiOpenRec;
  return s;
}

(function () {
  var gs = $("gs"),
    wrap = $("gsearch"),
    res = $("gres");
  var tog = el("button", "gsai");
  tog.type = "button";
  tog.innerHTML = AI_SVG;
  tog.title = "Ask Foreman AI";
  tog.setAttribute("aria-label", "Ask Foreman AI");
  tog.setAttribute("aria-pressed", "false");
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition,
    mic = null;
  if (SR) {
    mic = el("button", "gsmic", "🎤");
    mic.type = "button";
    mic.title = "Speak";
    mic.setAttribute("aria-label", "Speak");
    mic.hidden = true;
    mic.addEventListener("click", function () {
      var rec = new SR();
      rec.lang = "en-US";
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      gs.placeholder = "Listening…";
      mic.disabled = true;
      rec.onresult = function (e) {
        gs.value = e.results[0][0].transcript;
        aiSend();
      };
      rec.onend = function () {
        mic.disabled = false;
        gs.placeholder = AI_PH;
      };
      try {
        rec.start();
      } catch (e) {
        mic.disabled = false;
      }
    });
    wrap.appendChild(mic);
  }
  wrap.appendChild(tog);
  var out = el("div", "gai");
  out.id = "gai";
  out.setAttribute("aria-live", "polite");
  wrap.appendChild(out);

  function setMode(on) {
    aiMode = on;
    wrap.classList.toggle("ai", on);
    tog.setAttribute("aria-pressed", on ? "true" : "false");
    tog.title = on ? "Back to search" : "Ask Foreman AI";
    gs.placeholder = on ? AI_PH : "Search clients, invoices, estimates, tasks, inventory...";
    gs.setAttribute("aria-label", on ? "Ask Foreman AI" : "Search everything");
    gs.setAttribute("enterkeyhint", on ? "send" : "search");
    if (mic) mic.hidden = !on;
    res.classList.remove("on");
    res.textContent = "";
    if (!on) out.classList.remove("on");
    else if (out.firstChild) out.classList.add("on");
    gs.focus();
  }
  tog.addEventListener("click", function () {
    setMode(!aiMode);
  });
  gs.addEventListener("keydown", function (e) {
    if (!aiMode) return;
    if (e.key === "Enter") {
      e.preventDefault();
      aiSend();
    } else if (e.key === "Escape") out.classList.remove("on");
  });
  gs.addEventListener("focus", function () {
    if (aiMode && out.firstChild) out.classList.add("on");
  });
  document.addEventListener("click", function (e) {
    if (aiMode && !wrap.contains(e.target)) out.classList.remove("on");
  });

  function bubble(cls, text) {
    var b = el("div", "gaimsg " + cls, text);
    out.appendChild(b);
    return b;
  }
  function header() {
    if (out.querySelector(".gaihead")) return;
    var h = el("div", "gaihead");
    h.appendChild(el("b", null, "Foreman AI"));
    h.appendChild(
      btn("New chat", "gailink", function () {
        aiHist = [];
        out.textContent = "";
        out.classList.remove("on");
        gs.focus();
      })
    );
    var x = btn("×", "gailink gaix", function () {
      out.classList.remove("on");
    });
    x.setAttribute("aria-label", "Close");
    h.appendChild(x);
    out.appendChild(h);
  }
  function scrollEnd() {
    out.scrollTop = out.scrollHeight;
  }
  function aiSend() {
    var text = gs.value.trim();
    if (!text || aiBusy) return;
    aiBusy = true;
    header();
    out.classList.add("on");
    // only the last few exchanges stay on screen
    var old = out.querySelectorAll(".gaimsg,.gaiplan");
    for (var i = 0; i < old.length - 8; i++) old[i].parentNode.removeChild(old[i]);
    bubble("me", text);
    var wait = bubble("bot wait", "Thinking…");
    gs.value = "";
    scrollEnd();
    callApi("/api/assistant", "ask", {
      text: text,
      history: aiHist.slice(-8),
      screen: aiScreen(),
      categories: typeof expCats === "function" ? expCats() : []
    }).then(function (r) {
      aiBusy = false;
      wait.parentNode.removeChild(wait);
      if (!r.ok) {
        bubble("bot err", r.error || "Could not reach the server.");
        scrollEnd();
        return;
      }
      var acts = r.data.actions || [],
        reply = r.data.reply || (acts.length ? "Here's what I'll do:" : "Done.");
      aiHist.push({ role: "user", text: text });
      aiHist.push({
        role: "assistant",
        text:
          reply +
          (acts.length
            ? "\nProposed: " +
              acts
                .map(function (a) {
                  return a.label;
                })
                .join("; ")
            : "")
      });
      bubble("bot", reply);
      var changes = acts.filter(function (a) {
          return a.type !== "open";
        }),
        opens = acts.filter(function (a) {
          return a.type === "open";
        });
      if (!changes.length) {
        // only going somewhere: no need to confirm
        if (opens.length) aiOpen(opens[0]);
        scrollEnd();
        return;
      }
      plan(changes, opens);
      scrollEnd();
    });
  }
  function plan(changes, opens) {
    var box = el("div", "gaiplan"),
      ul = el("div", "gailist");
    changes.forEach(function (a) {
      var row = el("div", "gaiact" + (a.type === "delete" ? " del" : ""));
      row.appendChild(el("div", null, a.label));
      ul.appendChild(row);
    });
    box.appendChild(ul);
    var acts = el("div", "gaibtns");
    var ok = btn("Confirm" + (changes.length > 1 ? " all " + changes.length : ""), "btn sm", function () {
      ok.disabled = true;
      no.disabled = true;
      ok.textContent = "Saving…";
      aiApply(changes).then(function (r) {
        box.removeChild(acts);
        var msg = r.ok + " ✓ saved" + (r.fail ? " · " + r.fail + " could not be saved" : "") + (r.notes.length ? " · " + r.notes.join(" ") : "");
        bubble(r.fail ? "bot err" : "bot ok", msg);
        aiHist.push({ role: "assistant", text: "(Confirmed. " + msg + ")" });
        scrollEnd();
        // reload everything so every screen shows the changes, then open what was asked for
        var after = function () {
          if (opens.length) aiOpen(opens[0]);
          if (r.moved && r.moved.length) offerRespace(r.moved, function () {});
        };
        var p = load();
        if (p && p.then) p.then(after);
        else after();
      });
    });
    var no = btn("Cancel", "btn alt sm", function () {
      box.removeChild(acts);
      bubble("bot", "Cancelled. Nothing was changed.");
      aiHist.push({ role: "assistant", text: "(Cancelled; nothing changed.)" });
    });
    acts.appendChild(ok);
    acts.appendChild(no);
    box.appendChild(acts);
    out.appendChild(box);
  }
})();

/* ---- going places ---- */
function aiOpen(a) {
  $("gai").classList.remove("on");
  if (a.kind === "view") {
    view = a.view;
    render();
    return;
  }
  var f = {
    client: function () {
      openClient(a.id);
    },
    job: function () {
      openJob(a.id);
    },
    invoice: function () {
      openInvoice(a.id);
    },
    estimate: function () {
      openEstimate(a.id);
    },
    lead: function () {
      openLead(a.id);
    },
    expense: function () {
      var e = byId(expenses, a.id);
      if (e) openExpense(e);
    },
    todo: function () {
      var t = byId(todos, a.id);
      if (t) openTodo(t);
    }
  }[a.kind];
  if (f) f();
}

/* ---- saving the confirmed changes, one at a time; returns { ok, fail, notes, moved } ---- */
var AI_VISIT = { visit_done: "complete", visit_undo: "undo", visit_skip: "skip", visit_move: "move", visit_note: "note" };
function aiVisits(ids) {
  var have = [],
    miss = [];
  ids.forEach(function (id) {
    var v = byId(visits, id);
    if (v) have.push(v);
    else miss.push(id);
  });
  if (!miss.length) return Promise.resolve(have);
  return sb
    .from("visits")
    .select("*")
    .in("id", miss)
    .then(function (r) {
      return have.concat(r.data || []);
    });
}
function aiApply(actions) {
  var res = { ok: 0, fail: 0, notes: [], moved: [] };
  function count(r) {
    res.ok += r.ok;
    res.fail += r.fail;
  }
  return actions
    .reduce(function (p, a) {
      return p.then(function () {
        return aiOne(a, res)
          .then(function (good) {
            if (good && typeof good === "object" && "ok" in good) count(good);
            else if (good === false) res.fail++;
            else if (good !== null) res.ok++;
          })
          .catch(function () {
            res.fail++;
          });
      });
    }, Promise.resolve())
    .then(function () {
      return res;
    });
}
function aiOne(a, res) {
  if (AI_VISIT[a.type])
    return aiVisits(a.visit_ids).then(function (vs) {
      if (!vs.length) return false;
      var ctx = {
        stops: vs.map(function (v) {
          return { ref: v };
        })
      };
      var act = {
        type: AI_VISIT[a.type],
        stops: vs.map(function (v, i) {
          return i + 1;
        }),
        date: a.date || "",
        text: a.text || ""
      };
      return applyStaff([act], ctx).then(function (r) {
        (r.moved || []).forEach(function (v) {
          res.moved.push(v);
        });
        if (r.ok + r.fail === 0) res.notes.push("(" + vs.length + " already that way)");
        return { ok: r.ok, fail: r.fail };
      });
    });
  if (a.type === "create_job") {
    var row = {
      client_id: a.client_id,
      property_id: a.property_id,
      service_id: a.service_id || null,
      title: a.title,
      price: a.price,
      frequency: a.frequency,
      start_date: a.start_date,
      end_date: a.frequency !== "once" ? a.end_date || null : null,
      instructions: a.instructions || ""
    };
    if (s3) row.crew_id = a.crew_id || null;
    return sb
      .from("jobs")
      .insert(row)
      .select()
      .single()
      .then(function (r) {
        if (r.error || !r.data) return false;
        jobs.push(r.data);
        return topUp();
      });
  }
  if (a.type === "bill_client")
    return loadUnbilled().then(function () {
      var vs = unbilled.filter(function (v) {
        return v.client_id === a.client_id && v.scheduled_date <= a.date && Number(v.price) > 0;
      });
      if (!vs.length) {
        res.notes.push("Nothing ready to bill for " + cname(a.client_id) + ".");
        return null;
      }
      var g = groupVisits(vs);
      return g.order.reduce(function (p, k) {
        return p.then(function () {
          return createInvoice(g.g[k].cid, g.g[k].vs, a.date, g.g[k].pid).then(function (inv) {
            res.notes.push("Made " + invNum(inv.number) + " (" + money(inv.total) + ").");
          });
        });
      }, Promise.resolve());
    });
  if (a.type === "record_payment") {
    var inv = a.invoice_id ? byId(invoices, a.invoice_id) : null;
    return sb
      .from("invoice_payments")
      .insert({
        invoice_id: a.invoice_id || null,
        client_id: a.client_id,
        paid_on: a.date,
        amount: a.amount,
        method: a.method,
        reference: a.reference || "",
        note: "Recorded with Foreman AI"
      })
      .select()
      .single()
      .then(function (r) {
        if (r.error || !r.data) return false;
        invPays.unshift(r.data);
        if (inv) return syncInvPaid(inv, a.date, a.method);
      });
  }
  if (a.type === "bank_record" || a.type === "bank_ignore")
    return bankTxnById(a.bank_txn_id).then(function (t) {
      if (!t || t.status !== "review") return false;
      return a.type === "bank_record"
        ? bankRecord(t, { vendor: a.vendor, category: a.category, note: a.note }, a.remember)
        : bankIgnore(t, a.remember);
    });
  if (a.type === "insert") {
    var v = Object.assign({}, a.values);
    if (["todos", "cal_events", "expenses", "bank_rules"].indexOf(a.table) > -1 && !v.created_by) v.created_by = myEmail || "";
    if (a.table === "todos" && !v.assigned_to) v.assigned_to = myEmail || "";
    if (a.table === "expenses" && v.tax == null) v.tax = 0;
    return sb
      .from(a.table)
      .insert(v)
      .then(function (r) {
        if (r.error) return false;
      });
  }
  if (a.type === "update") {
    var u = Object.assign({}, a.values);
    if (a.table === "todos" && "done" in u) {
      u.done_at = u.done ? new Date().toISOString() : null;
      u.done_by = u.done ? myEmail || "" : null;
    }
    return sb
      .from(a.table)
      .update(u)
      .eq("id", a.id)
      .then(function (r) {
        if (r.error) return false;
      });
  }
  if (a.type === "delete")
    return sb
      .from(a.table)
      .delete()
      .eq("id", a.id)
      .then(function (r) {
        if (r.error) return false;
      });
  return Promise.resolve(false);
}
