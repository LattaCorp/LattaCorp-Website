/* Leads tab: requests from the website, their status, and turning a lead into a client. */

/* Leads page: website requests AND the quotes / estimates you send, as one board of the same cards, in columns:
   New Requests | Pending Quotes | Approved by Client. A quote made from a website request is one card, not two.
   Filter pills (tap to turn on, tap again to turn off): New, Pending, Approved, Declined. No pills on = the three
   working columns. Making the job from an approved card keeps it under Approved for two weeks with a "View job"
   link (all of them show when the Approved pill is on). Declined holds declined, expired and lost ones. */
var PIPE_COLS = [
  ["client", "Client Requests", "Clients"],
  ["new", "New Requests", "New"],
  ["quoted", "Pending Quotes", "Pending"],
  ["approved", "Approved by Client", "Approved"],
  ["lost", "Declined", "Declined"],
  ["archived", "Archived", "Archived"]
];
/* Archive: tidies a request, quote, estimate or approval off the board without deleting it.
   A card is archived when its request or its quote is; archiving a card archives both. */
function pipeArchived(it) {
  return !!((it.lead && it.lead.archived_at) || (it.est && it.est.archived_at));
}
function archiveItem(it, on, cb) {
  var at = on ? new Date().toISOString() : null,
    steps = [];
  if (it.lead) steps.push(sb.from("leads").update({ archived_at: at }).eq("id", it.lead.id));
  if (it.est) steps.push(sb.from("estimates").update({ archived_at: at }).eq("id", it.est.id));
  Promise.all(steps).then(function (rs) {
    var bad = rs.filter(function (r) {
      return r.error;
    })[0];
    if (bad) {
      alert(/archived_at/.test(bad.error.message || "") ? "Run the Stage 51 SQL in Supabase first." : "Could not save that.");
      return;
    }
    if (it.lead) it.lead.archived_at = at;
    if (it.est) it.est.archived_at = at;
    if (on && it.est && it.est.response_seen === false) markRespSeen(it.est);
    render();
    if (cb) cb();
  });
}
function archiveBtn(it, after) {
  var on = pipeArchived(it);
  return btn(on ? "Unarchive" : "Archive", "btn alt", function () {
    archiveItem(it, !on, after);
  });
}
var LF = [];
function pipeItems() {
  var byLead = {},
    items = [];
  estimates.forEach(function (e) {
    if (e.lead_id && (!byLead[e.lead_id] || e.number > byLead[e.lead_id].number)) byLead[e.lead_id] = e;
  });
  leads.forEach(function (l) {
    items.push({ lead: l, est: byLead[l.id] || null });
  });
  estimates.forEach(function (e) {
    if (e.lead_id && byId(leads, e.lead_id) && byLead[e.lead_id] === e) return;
    if (e.lead_id && byId(leads, e.lead_id)) return; // an older quote for the same request
    items.push({ lead: null, est: e });
  });
  return items;
}
function pipeJob(it) {
  var id = (it.est && it.est.job_id) || (it.lead && it.lead.job_id);
  return id ? byId(jobs, id) || { id: id } : null;
}
function pipeStage(it) {
  var e = it.est,
    l = it.lead;
  if (pipeJob(it)) return "won";
  if (e) {
    if (e.status === "accepted") return "approved";
    if (e.status === "declined" || estExpired(e)) return "lost";
    return "quoted";
  }
  if (l.status === "won") return "approved";
  if (l.status === "lost") return "lost";
  if (l.status === "quoted") return "quoted";
  return "new";
}
var STAGE_CHIP = { new: ["New", "new"], quoted: ["Pending", "quoted"], approved: ["Approved", "won"], won: ["Job made", "won"], lost: ["Declined", "lost"] };
function pipeWhen(it) {
  var e = it.est,
    l = it.lead;
  return String((e && (e.responded_at || e.sent_at || e.created_at || e.issue_date)) || (l && l.created_at) || "");
}
function pipeName(it) {
  if (it.est) return cname(it.est.client_id);
  var c = it.lead.client_id && byId(clients, it.lead.client_id);
  return c ? c.name : it.lead.name || "(no name)";
}
/* residential / hoa / commercial: from the linked client, or for a new website request from what they picked on the form */
function pipeType(it) {
  var cid = (it.est && it.est.client_id) || (it.lead && it.lead.client_id),
    c = cid && byId(clients, cid);
  if (c) return c.type || "residential";
  var l = it.lead;
  if (!l) return "residential";
  var txt = [l.kind, l.service]
    .concat(
      (Array.isArray(l.fields) ? l.fields : []).map(function (f) {
        return f && f.value;
      })
    )
    .join(" ");
  return /\bHOA\b/i.test(txt) ? "hoa" : /commercial/i.test(txt) ? "commercial" : "residential";
}
function pipeAddr(it) {
  if (it.est && it.est.property_id) return paddr(it.est.property_id);
  if (it.lead && it.lead.address) return it.lead.address;
  var cid = (it.est && it.est.client_id) || (it.lead && it.lead.client_id);
  var ps = cid ? clientProps(cid) : [];
  return ps[0] ? ps[0].address : "";
}
/* Client Requests: a new request from someone who is already a client (sent from the portal, matched to a client by
   email or phone, or who answered "Yes" to "Are you a current client?") gets its own column, first on the board,
   so it can be handled before new leads. Once it gets a quote or a job it moves along like any other card. */
function digits(x) {
  return String(x || "").replace(/\D/g, "").slice(-10);
}
function leadClientMatch(l) {
  if (l.client_id && byId(clients, l.client_id)) return true;
  var said = (Array.isArray(l.fields) ? l.fields : []).some(function (f) {
    return f && /current client/i.test(f.label || "") && /^(yes|s[ií])/i.test(String(f.value || ""));
  });
  if (said) return true;
  var em = String(l.email || "").trim().toLowerCase(),
    ph = digits(l.phone);
  return clients.some(function (c) {
    if (c.archived) return false;
    if (em && String(c.email || "").trim().toLowerCase() === em) return true;
    return ph.length === 10 && (digits(c.phone) === ph || digits(c.phone2) === ph);
  });
}
function pipeCol(it) {
  if (it.archived) return "archived";
  if (it.stage === "new" && it.lead && !it.est && leadClientMatch(it.lead)) return "client";
  return it.stage === "won" ? "approved" : it.stage;
}
function recentJob(it) {
  var j = pipeJob(it);
  return j && j.created_at && String(j.created_at).slice(0, 10) >= addDays(today(), -14);
}
function renderLeads() {
  var tabs = $("tabs");
  tabs.textContent = "";
  var items = pipeItems();
  items.forEach(function (it) {
    it.stage = pipeStage(it);
    it.archived = pipeArchived(it);
  });
  var counts = { client: 0, new: 0, quoted: 0, approved: 0, lost: 0, archived: 0 };
  items.forEach(function (it) {
    counts[pipeCol(it)]++;
  });
  var bar = el("div", "fbar lbar"),
    grp = el("div", "fgrp");
  PIPE_COLS.slice()
    .sort(function (x, y) {
      var o = ["client", "approved", "lost", "new", "quoted", "archived"];
      return o.indexOf(x[0]) - o.indexOf(y[0]);
    })
    .forEach(function (c) {
      var on = LF.indexOf(c[0]) > -1,
        b = el("button", "tab fpill" + (on ? " on" : ""), c[2]);
      b.type = "button";
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.appendChild(el("span", null, "(" + counts[c[0]] + ")"));
      b.addEventListener("click", function () {
        var k = LF.indexOf(c[0]);
        if (k > -1) LF.splice(k, 1);
        else LF.push(c[0]);
        render();
      });
      grp.appendChild(b);
    });
  if (LF.length) {
    var clr = el("button", "tab fpill fclear", "Clear");
    clr.type = "button";
    clr.addEventListener("click", function () {
      LF = [];
      render();
    });
    grp.appendChild(clr);
  }
  bar.appendChild(grp);
  tabs.appendChild(bar);
  $("topbtns").appendChild(
    btn("+ New quote", "btn", function () {
      openEstimateForm(null);
    })
  );
  $("topbtns").appendChild(document.createTextNode(" "));
  $("topbtns").appendChild(btn("Price calculator", "btn alt", openCalc));
  $("topbtns").appendChild(document.createTextNode(" "));
  $("topbtns").appendChild(btn("Open days", "btn alt", openOpenDays));
  var list = $("list");
  list.textContent = "";
  var cols = PIPE_COLS.filter(function (c) {
    return LF.length ? LF.indexOf(c[0]) > -1 : c[0] !== "lost" && c[0] !== "archived";
  });
  var shown = items
    .filter(function (it) {
      if (!query) return true;
      var l = it.lead || {},
        e = it.est || {};
      return [pipeName(it), l.email, l.phone, l.address, l.service, l.kind, l.notes, e.title, e.number ? estNum(e.number, e.doc_type) : "", pipeAddr(it)]
        .join(" ")
        .toLowerCase()
        .indexOf(query) > -1;
    })
    .sort(function (a, b) {
      return pipeWhen(b).localeCompare(pipeWhen(a));
    });
  var board = el("div", "board n" + cols.length);
  cols.forEach(function (c) {
    var set = shown.filter(function (it) {
      if (pipeCol(it) !== c[0]) return false;
      // with no pills on, a job made more than two weeks ago drops off the Approved column
      if (it.stage === "won" && !LF.length && !recentJob(it)) return false;
      return true;
    });
    if (c[0] === "approved")
      set.sort(function (a, b) {
        return (a.stage === "won") - (b.stage === "won");
      });
    var col = el("div", "pcol c-" + c[0]),
      hd = el("div", "pchead");
    hd.appendChild(el("b", null, c[1]));
    hd.appendChild(el("span", null, String(set.length)));
    col.appendChild(hd);
    if (!set.length)
      col.appendChild(
        el(
          "div",
          "pempty",
          query
            ? "Nothing matches."
            : { client: "No requests from clients.", new: "No new requests.", quoted: "No quotes waiting.", approved: "Nothing approved right now.", lost: "Nothing declined.", archived: "Nothing archived." }[c[0]]
        )
      );
    set.forEach(function (it) {
      col.appendChild(pipeCard(it));
    });
    board.appendChild(col);
  });
  list.appendChild(board);
}

// one card, the same for a website request and a quote
function pipeCard(it) {
  var e = it.est,
    l = it.lead,
    st = it.stage,
    fresh = e && e.response_seen === false;
  var b = el("div", "row pipe st-" + st + " ty-" + pipeType(it) + (fresh ? " fresh" : ""));
  b.tabIndex = 0;
  b.setAttribute("role", "button");
  if (e) b.dataset.eid = e.id;
  var left = el("div");
  left.appendChild(el("b", null, pipeName(it)));
  var what = (e && e.title) || (l && l.service) || (e ? "" : l.kind) || "";
  var src = [l ? (/portal/i.test(JSON.stringify(l.fields || "")) ? "Portal " : "Website ") + (l.kind || "request").toLowerCase() : "", e ? estNum(e.number, e.doc_type) : ""].filter(Boolean).join(" · ");
  left.appendChild(el("div", "sub", [what, src].filter(Boolean).join(" · ")));
  var ad = pipeAddr(it);
  if (ad) left.appendChild(el("div", "sub", ad));
  var right = el("div");
  right.style.textAlign = "right";
  if (e) right.appendChild(el("b", null, money(e.total)));
  var chip = STAGE_CHIP[st];
  right.appendChild(el("div")).appendChild(el("span", "chip " + chip[1], chip[0]));
  if (fresh && !it.archived) right.lastChild.appendChild(el("span", "chip newresp", "New"));
  if (it.archived) {
    right.lastChild.appendChild(el("span", "chip arch", "Archived"));
    b.classList.add("isarch");
  }
  // a quote that hasn't been sent to the client yet
  if (e && e.status === "draft" && st === "quoted") {
    right.lastChild.appendChild(el("span", "chip draft", "DRAFT"));
    b.classList.add("isdraft");
  }
  var w = pipeWhen(it);
  if (w) right.appendChild(el("div", "sub", ago(w)));
  b.appendChild(left);
  b.appendChild(right);
  if (st !== "lost" && !it.archived) b.appendChild(makeJobBar(it, true));
  // quick archive / unarchive right on the card
  var qa = el("button", "parch", it.archived ? "Unarchive" : "Archive");
  qa.type = "button";
  qa.title = it.archived ? "Put this back on the board" : "Move this off the board (it isn't deleted)";
  qa.addEventListener("click", function (ev) {
    ev.stopPropagation();
    archiveItem(it, !it.archived);
  });
  b.appendChild(qa);
  function open() {
    if (e) openEstimate(e.id);
    else openLead(l.id);
  }
  b.addEventListener("click", function (ev) {
    if (ev.target.closest(".mkjob") || ev.target.closest(".parch")) return;
    open();
  });
  b.addEventListener("keydown", function (ev) {
    if ((ev.key === "Enter" || ev.key === " ") && ev.target === b) {
      ev.preventDefault();
      open();
    }
  });
  return b;
}
// the Make job (and Make quote, for a new request) buttons; once a job exists, a link to it instead
function makeJobBar(it, small) {
  var bar = el("div", "mkjob"),
    jb = pipeJob(it);
  if (jb) {
    bar.appendChild(
      btn("View job →", "btn alt sm", function () {
        if (byId(jobs, jb.id)) openJob(jb.id);
        else alert("That job was deleted.");
      })
    );
    return bar;
  }
  var st = pipeStage(it),
    mkJob = function (cls) {
      return btn("Make job", cls, function () {
        makeJobFrom(it);
      });
    };
  // pending quotes wait on the client: no buttons yet
  if (st === "quoted") return bar;
  // a new request: Make quote is the main (green) button; Make job is the rare one (white, second)
  if (st === "new" && it.lead && !it.est) {
    bar.appendChild(
      btn("Make quote", "btn sm", function () {
        makeQuoteFrom(it.lead);
      })
    );
    bar.appendChild(mkJob("btn alt sm"));
  } else bar.appendChild(mkJob("btn sm"));
  if (!small) bar.classList.add("big");
  return bar;
}
// a website request needs to be a client first; this makes (or links) the client, then carries on
function leadClient(l, then) {
  var c = l.client_id && byId(clients, l.client_id);
  if (c) return then(c);
  convertLead(l, null, then);
}
function makeQuoteFrom(l) {
  leadClient(l, function (c) {
    openEstimateForm(c.id, l.id);
  });
}
function makeJobFrom(it) {
  var e = it.est,
    l = it.lead;
  function go(c) {
    var title = (e && e.title) || (l && l.service) || "",
      lawn = /lawn maintenance/i.test(title),
      ins = (l && l.notes) || "";
    openJobForm(c, null, {
      from: "From " + (e ? estNum(e.number, e.doc_type) : "the website request") + ". Check the details, then Save job.",
      title: title,
      price: e ? Number(e.total) : undefined,
      frequency: lawn ? undefined : "once",
      property_id: (e && e.property_id) || undefined,
      instructions: ins,
      onSaved: function (j) {
        if (e) {
          e.job_id = j.id;
          sb.from("estimates").update({ job_id: j.id }).eq("id", e.id).then(function () {});
        }
        if (l) {
          l.job_id = j.id;
          l.status = "won";
          sb.from("leads").update({ job_id: j.id, status: "won" }).eq("id", l.id).then(function () {});
        }
      }
    });
  }
  if (e) {
    var c = byId(clients, e.client_id);
    if (!c) return alert("This quote's client is missing.");
    // a quote with several lines: each line can become its own job
    return sb
      .from("estimate_items")
      .select("*")
      .eq("estimate_id", e.id)
      .order("id", { ascending: true })
      .then(function (r) {
        var items = r.error ? [] : r.data || [];
        if (items.length > 1) makeJobsFromLines(it, c, items, function () {
          go(c);
        });
        else go(c);
      });
  }
  leadClient(l, go);
}
// Make job on a quote with several lines: one job per line (pick which lines, how often and when each starts)
function makeJobsFromLines(it, c, items, oneJob) {
  var e = it.est,
    l = it.lead,
    p = panel();
  p.appendChild(el("h2", null, "Make jobs from " + estNum(e.number, e.doc_type)));
  p.appendChild(el("p", "note", "Each line of the quote becomes its own job, so it lands on the schedule and bills on its own. Untick any line you don't want as a job."));
  var eps = clientProps(c.id),
    pf = fld(
      "Property",
      "select",
      e.property_id || (eps[0] && eps[0].id) || "",
      eps.map(function (x) {
        return [x.id, (x.label ? x.label + ": " : "") + x.address];
      })
    );
  p.appendChild(pf);
  var rows = [];
  items.forEach(function (x) {
    var title = x.title || x.description || "Work",
      lawn = /lawn maintenance/i.test(title),
      card = el("div", "pcard mjline"),
      top = el("label", "mjtop"),
      ck = document.createElement("input");
    ck.type = "checkbox";
    ck.checked = true;
    top.appendChild(ck);
    top.appendChild(el("b", null, title));
    card.appendChild(top);
    if (x.title && x.description) card.appendChild(el("div", "note", x.description + (x.qty ? " \u00b7 QTY " + x.qty : "")));
    var g = el("div", "grid2"),
      ti = fld("Job name", "text", title),
      pr = fld("Price ($)", "number", String(x.amount)),
      fq = fld("How often", "select", lawn ? "weekly" : "once", FREQ),
      sd = fld("Start date", "date", today());
    pr.input.step = "0.01";
    g.appendChild(ti);
    g.appendChild(pr);
    g.appendChild(fq);
    g.appendChild(sd);
    card.appendChild(g);
    ck.addEventListener("change", function () {
      g.hidden = !ck.checked;
      card.classList.toggle("off", !ck.checked);
    });
    p.appendChild(card);
    rows.push({ ck: ck, ti: ti, pr: pr, fq: fq, sd: sd, x: x });
  });
  var a = el("div", "actions");
  var go = btn("Create jobs", "btn", function () {
    var pick = rows.filter(function (r) {
      return r.ck.checked;
    });
    if (!pick.length) return alert("Tick at least one line.");
    if (!pf.input.value) return alert("This client needs a property first. Add one on the client page.");
    var bad = pick.filter(function (r) {
      return !r.ti.input.value.trim() || !r.sd.input.value || isNaN(parseFloat(r.pr.input.value));
    });
    if (bad.length) return alert("Each job needs a name, a price and a start date.");
    go.disabled = true;
    var rowsIn = pick.map(function (r) {
      var sv = services.filter(function (s) {
        return String(s.name).toLowerCase() === r.ti.input.value.trim().toLowerCase();
      })[0];
      return {
        client_id: c.id,
        property_id: pf.input.value,
        service_id: sv ? sv.id : null,
        title: r.ti.input.value.trim(),
        price: parseFloat(r.pr.input.value),
        frequency: r.fq.input.value,
        start_date: r.sd.input.value,
        end_date: null,
        instructions: (l && l.notes) || ""
      };
    });
    sb.from("jobs")
      .insert(rowsIn)
      .select()
      .then(function (r) {
        if (r.error || !r.data || !r.data.length) {
          go.disabled = false;
          alert("Could not create the jobs.");
          return;
        }
        r.data.forEach(function (j) {
          jobs.push(j);
        });
        var first = r.data[0];
        e.job_id = first.id;
        sb.from("estimates").update({ job_id: first.id }).eq("id", e.id).then(function () {});
        if (l) {
          l.job_id = first.id;
          l.status = "won";
          sb.from("leads").update({ job_id: first.id, status: "won" }).eq("id", l.id).then(function () {});
        }
        topUp().then(function () {
          render();
          openClient(c.id);
          alert("Created " + r.data.length + " job" + (r.data.length > 1 ? "s" : "") + ". They're on the schedule.");
        });
      });
  });
  a.appendChild(go);
  a.appendChild(btn("Make one job instead", "btn alt", oneJob));
  p.appendChild(a);
}

/* ---- lead detail ---- */
function openLead(id) {
  aiSeen("lead", id);
  var l = byId(leads, id);
  if (!l) return;
  var p = panel();
  p.appendChild(el("h2", null, l.name || "(no name)"));
  p.appendChild(
    el(
      "div",
      "note",
      l.kind +
        " · " +
        new Date(l.created_at).toLocaleString() +
        (l.lang === "es" ? " · Spanish page" : "") +
        (l.photo_count ? " · " + l.photo_count + " photo(s) were sent by email" : "")
    )
  );
  p.appendChild(contactRow(l.phone, l.email));
  // Quoted and Won are set for you (making a quote / making the job); these are the ones you set by hand
  var st = el("div", "status");
  STATUSES.filter(function (s) {
    return s[0] === "new" || s[0] === "contacted" || s[0] === "lost" || s[0] === l.status;
  }).forEach(function (s) {
    st.appendChild(
      btn(s[1], l.status === s[0] ? "on" : "", function () {
        setStatus(l, s[0]);
      })
    );
  });
  p.appendChild(st);
  var cl = l.client_id && byId(clients, l.client_id);
  var cbox = el("div", "contact");
  if (cl) {
    cbox.appendChild(
      btn("View client: " + cl.name, "btn", function () {
        openClient(cl.id);
      })
    );
  } else {
    var cb = btn("Convert to client", "btn", function () {
      convertLead(l, cb);
    });
    cbox.appendChild(cb);
  }
  p.appendChild(cbox);
  p.appendChild(makeJobBar({ lead: l, est: null }));
  var t = document.createElement("table");
  (Array.isArray(l.fields) ? l.fields : []).forEach(function (f) {
    if (!f || !f.value) return;
    var tr = document.createElement("tr");
    tr.appendChild(el("td", null, f.label));
    tr.appendChild(el("td", null, f.value));
    t.appendChild(tr);
  });
  p.appendChild(t);
  p.appendChild(el("label", null, "Notes"));
  var ta = document.createElement("textarea");
  ta.value = l.notes || "";
  ta.setAttribute("aria-label", "Notes");
  p.appendChild(ta);
  var a = el("div", "actions");
  var save = btn("Save notes", "btn", function () {
    save.disabled = true;
    sb.from("leads")
      .update({ notes: ta.value })
      .eq("id", l.id)
      .then(function (r) {
        save.disabled = false;
        if (r.error) {
          alert("Could not save notes.");
          return;
        }
        l.notes = ta.value;
        save.textContent = "Saved";
        setTimeout(function () {
          save.textContent = "Save notes";
        }, 1500);
      });
  });
  var del = btn("Delete lead", "btn danger", function () {
    if (!confirm("Delete this lead for good?")) return;
    sb.from("leads")
      .delete()
      .eq("id", l.id)
      .then(function (r) {
        if (r.error) {
          alert("Could not delete.");
          return;
        }
        leads = leads.filter(function (z) {
          return z.id !== l.id;
        });
        closeDetail();
        render();
      });
  });
  a.appendChild(save);
  var lit = { lead: l, est: null };
  estimates.forEach(function (x) {
    if (x.lead_id === l.id && (!lit.est || x.number > lit.est.number)) lit.est = x;
  });
  a.appendChild(archiveBtn(lit, function () {
    openLead(l.id);
  }));
  a.appendChild(del);
  p.appendChild(a);
}
function setStatus(l, s) {
  sb.from("leads")
    .update({ status: s })
    .eq("id", l.id)
    .then(function (r) {
      if (r.error) {
        alert("Could not change status.");
        return;
      }
      l.status = s;
      render();
      openLead(l.id);
    });
}

function convertLead(l, b, cb) {
  if (clientsErr) {
    alert("Run the Stage 1 SQL in Supabase first (see the setup steps), then press Refresh.");
    return;
  }
  var addr = (l.address || "").trim();
  if (!addr) {
    addr = (prompt("This lead has no address. Enter the service address:") || "").trim();
    if (!addr) {
      alert("A service address is required to make a client.");
      return;
    }
  }
  var dup = clients.filter(function (c) {
    return (
      (l.email && c.email && c.email.toLowerCase() === l.email.toLowerCase()) ||
      (d10(l.phone).length >= 7 && (d10(c.phone) === d10(l.phone) || d10(c.phone2) === d10(l.phone)))
    );
  })[0];
  if (dup) {
    if (
      !confirm('"' + dup.name + '" already has this phone or email. Link this lead to that existing client?')
    )
      return;
    if (b) b.disabled = true;
    linkLead(l, dup, addr, cb);
    return;
  }
  if (b) b.disabled = true;
  var type = /proposal|hoa/i.test(l.kind || "") ? "hoa" : "residential";
  sb.from("clients")
    .insert({
      name: l.name || "(no name)",
      email: l.email || "",
      phone: l.phone || "",
      type: type,
      source: l.kind || "",
      notes: ""
    })
    .select()
    .single()
    .then(function (r) {
      if (r.error || !r.data) {
        if (b) b.disabled = false;
        alert("Could not create the client.");
        return;
      }
      clients.push(r.data);
      clients.sort(function (x, y) {
        return x.name.localeCompare(y.name);
      });
      linkLead(l, r.data, addr, cb);
    });
}
function linkLead(l, c, addr, cb) {
  function done() {
    sb.from("leads")
      .update({ client_id: c.id })
      .eq("id", l.id)
      .then(function (r) {
        if (r.error) {
          alert("Client saved, but linking the lead failed.");
        } else {
          l.client_id = c.id;
        }
        render();
        if (cb) cb(c);
        else openClient(c.id);
      });
  }
  var has = clientProps(c.id).some(function (p) {
    return p.address.toLowerCase() === addr.toLowerCase();
  });
  if (!has) {
    sb.from("properties")
      .insert({ client_id: c.id, label: clientProps(c.id).length ? "" : "Main", address: addr })
      .select()
      .single()
      .then(function (r) {
        if (r.data) props.push(r.data);
        done();
      });
  } else done();
}
