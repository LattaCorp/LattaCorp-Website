/* Command bar: type or say "mark everything on Oak St done", "mark 112 Oak done, gate was locked on 118",
   "move Shingle Creek to Friday", "remind me Tuesday to call Zach". The server asks the AI which stops and actions
   that means (src/command.js). Nothing changes until the person taps Confirm; then each change is saved with
   their own login, the same way the Done / Skip / Move buttons save it. Shown on the crew's Route screen (crews can
   only complete, undo and add notes to their own stops). Owners and office use Foreman AI in the top search bar
   instead (37-ai-search.js); applyStaff below is shared with it. */

var CMD_ES = {
  "Tell Foreman what to do…": "Dile a Foreman qué hacer…",
  "e.g. “mark everything on Oak St done”": "ej. “marca todo en Oak St como listo”",
  Go: "Ir",
  "Thinking…": "Pensando…",
  Confirm: "Confirmar",
  Cancel: "Cancelar",
  "Saving…": "Guardando…",
  "Nothing to change.": "Nada que cambiar.",
  "Mark done": "Marcar listo",
  "Undo done": "Deshacer listo",
  "Add note": "Agregar nota",
  "Could not reach the server.": "No se pudo conectar con el servidor.",
  "Speak": "Hablar",
  "Listening…": "Escuchando…",
  "done": "listo",
  "could not be saved": "no se pudieron guardar",
  "Note for the client (shows on the invoice)": "Nota para el cliente (aparece en la factura)"
};
function cmdT(s, es) {
  return es && CMD_ES[s] ? CMD_ES[s] : s;
}

// ctx: { day, crew: bool, es: bool, stops: [{ id, name, address, status, title, ref }], after: fn }
function cmdBar(host, ctx) {
  var es = !!ctx.es,
    box = el("div", "cmdbar"),
    row = el("div", "cmdrow"),
    inp = document.createElement("input"),
    out = el("div", "cmdout");
  inp.type = "text";
  inp.maxLength = 400;
  inp.placeholder = cmdT("Tell Foreman what to do…", es);
  inp.setAttribute("aria-label", cmdT("Tell Foreman what to do…", es));
  inp.setAttribute("enterkeyhint", "go");
  row.appendChild(inp);
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR) {
    var mic = btn("🎤", "btn alt sm cmdmic", function () {
      var rec = new SR();
      rec.lang = es ? "es-US" : "en-US";
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      inp.placeholder = cmdT("Listening…", es);
      mic.disabled = true;
      rec.onresult = function (e) {
        inp.value = e.results[0][0].transcript;
        go();
      };
      rec.onend = function () {
        mic.disabled = false;
        inp.placeholder = cmdT("Tell Foreman what to do…", es);
      };
      try {
        rec.start();
      } catch (e) {
        mic.disabled = false;
      }
    });
    mic.setAttribute("aria-label", cmdT("Speak", es));
    row.appendChild(mic);
  }
  var gb = btn(cmdT("Go", es), "btn sm", go);
  row.appendChild(gb);
  inp.addEventListener("keydown", function (e) {
    if (e.key === "Enter") go();
  });
  box.appendChild(row);
  box.appendChild(out);
  host.appendChild(box);

  function say(text, cls) {
    out.textContent = "";
    if (text) out.appendChild(el("div", "note " + (cls || ""), text));
  }
  function go() {
    var text = inp.value.trim();
    if (!text || gb.disabled) return;
    gb.disabled = true;
    say(cmdT("Thinking…", es));
    callApi("/api/command", "plan", {
      text: text,
      day: ctx.day,
      stops: ctx.stops.map(function (s) {
        return { name: s.name, address: s.address, status: s.status, title: s.title, other: !!s.other, date: s.date || "" };
      })
    }).then(function (r) {
      gb.disabled = false;
      if (!r.ok) {
        say(r.error || cmdT("Could not reach the server.", es), "cmderr");
        return;
      }
      preview(r.data.actions || [], r.data.reply || "");
    });
  }
  function stopLine(n) {
    var s = ctx.stops[n - 1];
    return s ? [s.name, s.address].filter(Boolean).join(" · ") + (s.other ? " (was scheduled " + dshort(s.date) + ")" : "") : "";
  }
  function preview(actions, reply) {
    out.textContent = "";
    if (reply) out.appendChild(el("div", "cmdreply", reply));
    if (!actions.length) {
      if (!reply) out.appendChild(el("div", "note", cmdT("Nothing to change.", es)));
      return;
    }
    var ul = el("div", "cmdlist");
    actions.forEach(function (a) {
      var h =
        a.type === "complete"
          ? cmdT("Mark done", es)
          : a.type === "undo"
          ? cmdT("Undo done", es)
          : a.type === "note"
          ? cmdT("Add note", es)
          : a.type === "skip"
          ? "Skip"
          : a.type === "move"
          ? "Move to " + longDate(a.date)
          : "New to-do" + (a.date ? " · due " + dshort(a.date) : "");
      var g = el("div", "cmdact");
      g.appendChild(el("b", null, h + (a.stops.length > 1 ? " (" + a.stops.length + ")" : "")));
      if (a.type === "complete" && !ctx.crew) {
        var days = {};
        a.stops.forEach(function (n) {
          var s = ctx.stops[n - 1];
          if (s) days[cmdDoneDay(a, s.ref)] = 1;
        });
        g.appendChild(el("div", "note", "Done on " + Object.keys(days).sort().map(dshort).join(", ")));
      }
      if (a.type === "todo") g.appendChild(el("div", null, a.text));
      else if (a.text) g.appendChild(el("div", "note", cmdT("Note for the client (shows on the invoice)", es) + ": “" + a.text + "”"));
      a.stops.forEach(function (n) {
        g.appendChild(el("div", "cmdstop", "• " + stopLine(n)));
      });
      ul.appendChild(g);
    });
    out.appendChild(ul);
    var acts = el("div", "acts");
    var ok = btn(cmdT("Confirm", es), "btn", function () {
      ok.disabled = true;
      ok.textContent = cmdT("Saving…", es);
      (ctx.crew ? applyCrew : applyStaff)(actions, ctx).then(function (res) {
        inp.value = "";
        var msg = res.ok + " ✓ " + cmdT("done", es) + (res.fail ? " · " + res.fail + " " + cmdT("could not be saved", es) : "");
        // done on a different day than planned: offer to line up each job's next visits from that day
        if (res.moved && res.moved.length)
          offerRespace(res.moved, function () {
            ctx.after(msg);
          });
        else ctx.after(msg);
      });
    });
    acts.appendChild(ok);
    acts.appendChild(
      btn(cmdT("Cancel", es), "btn alt", function () {
        say("");
      })
    );
    out.appendChild(acts);
  }
  if (ctx.flash) say(ctx.flash, "cmdok");
  return box;
}

// one change at a time, in order, so a failure doesn't stop the rest; returns { ok, fail }
function cmdRun(jobsList) {
  var res = { ok: 0, fail: 0 };
  return jobsList
    .reduce(function (p, fn) {
      return p.then(function () {
        return Promise.resolve()
          .then(fn)
          .then(
            function (good) {
              if (good === false) res.fail++;
              else if (good !== null) res.ok++;
            },
            function () {
              res.fail++;
            }
          );
      });
    }, Promise.resolve())
    .then(function () {
      return res;
    });
}

/* ---- crews: through the same crew_set_done the Done button uses (only their own stops) ---- */
function applyCrew(actions, ctx) {
  var list = [];
  actions.forEach(function (a) {
    a.stops.forEach(function (n) {
      var s = ctx.stops[n - 1];
      if (!s) return;
      var x = s.ref;
      if (a.type === "complete" && x.status !== "done")
        list.push(function () {
          return sb
            .rpc("crew_set_done", { p_visit: x.visit_id, p_done: true, p_extras: null, p_note: a.text || null })
            .then(function (r) {
              if (r.error) return false;
              x.status = "done";
              callApi("/api/push", "client-visit", { id: x.visit_id });
            });
        });
      else if (a.type === "undo" && x.status === "done")
        list.push(function () {
          return sb.rpc("crew_set_done", { p_visit: x.visit_id, p_done: false }).then(function (r) {
            if (r.error) return false;
            x.status = "scheduled";
          });
        });
      else if (a.type === "note")
        // a crew note is saved with the check-off, so it only goes on a stop that's already done
        list.push(function () {
          if (x.status !== "done") return false;
          return sb
            .rpc("crew_set_done", { p_visit: x.visit_id, p_done: true, p_extras: null, p_note: a.text })
            .then(function (r) {
              if (r.error) return false;
            });
        });
    });
  });
  return cmdRun(list);
}

// the day a stop counts as done: the day the command named, else its own day if that has come, else today
function cmdDoneDay(a, v) {
  if (a.date) return a.date;
  return v.scheduled_date <= today() ? v.scheduled_date : today();
}

/* ---- owners and office: the same saves as the Done / Skip / Move buttons on a visit card ---- */
function applyStaff(actions, ctx) {
  var list = [],
    moved = [],
    touchedBilling = false;
  function save(v, p) {
    return sb
      .from("visits")
      .update(p)
      .eq("id", v.id)
      .then(function (r) {
        if (r.error) return false;
        Object.assign(v, p);
        var j = byId(jobs, v.job_id);
        // a one-time job ends when its visit is done or skipped, like tapping Done
        if (j && j.frequency === "once" && (p.status === "done" || p.status === "skipped") && j.status === "active")
          return sb
            .from("jobs")
            .update({ status: "ended" })
            .eq("id", j.id)
            .then(function () {
              j.status = "ended";
            });
        if (j && j.frequency === "once" && p.status === "scheduled" && j.status === "ended")
          return sb
            .from("jobs")
            .update({ status: "active" })
            .eq("id", j.id)
            .then(function () {
              j.status = "active";
            });
      });
  }
  actions.forEach(function (a) {
    if (a.type === "todo") {
      var about = a.stops
        .map(function (n) {
          var s = ctx.stops[n - 1];
          return s ? [s.name, s.address].filter(Boolean).join(", ") : "";
        })
        .filter(Boolean)
        .join("; ");
      list.push(function () {
        return sb
          .from("todos")
          .insert({
            title: (a.text + (about ? " (" + about + ")" : "")).slice(0, 300),
            due_date: a.date || null,
            created_by: myEmail || "",
            assigned_to: myEmail || ""
          })
          .select()
          .single()
          .then(function (r) {
            if (r.error) return false;
            if (r.data) todos.unshift(r.data);
          });
      });
      return;
    }
    a.stops.forEach(function (n) {
      var s = ctx.stops[n - 1];
      if (!s) return;
      var v = s.ref;
      if (a.type === "complete" && v.status === "scheduled") {
        var day = cmdDoneDay(a, v);
        // a day that hasn't happened yet can't be marked done
        if (day > today()) {
          list.push(function () {
            return false;
          });
          return;
        }
        // done on another day than planned: the visit moves to that day, like the Done button's "Done on" picker
        var p = { status: "done", completed_at: doneStamp(day) },
          shifted = day !== v.scheduled_date;
        if (shifted) {
          p.scheduled_date = day;
          if (wxOn()) {
            p.weather_from = null;
            p.weather_batch = null;
          }
        }
        if (a.text) p.done_note = a.text;
        touchedBilling = true;
        list.push(function () {
          return save(v, p).then(function (good) {
            if (good === false) return false;
            if (shifted) moved.push(v);
            callApi("/api/push", "client-visit", { id: v.id });
          });
        });
      } else if (a.type === "undo" && v.status !== "scheduled") {
        if (v.invoice_id || v.paid_at) {
          list.push(function () {
            return false; // already on an invoice or paid: change it from the visit itself
          });
          return;
        }
        touchedBilling = true;
        list.push(function () {
          return save(v, { status: "scheduled", completed_at: null });
        });
      } else if (a.type === "skip" && v.status === "scheduled") {
        touchedBilling = true;
        list.push(function () {
          return save(v, wxOn() ? { status: "skipped", weather_from: null, weather_batch: null } : { status: "skipped" });
        });
      } else if (a.type === "move" && v.status === "scheduled" && a.date && a.date !== v.scheduled_date) {
        var mp = { scheduled_date: a.date };
        if (wxOn()) {
          mp.weather_from = null;
          mp.weather_batch = null;
        }
        if (remOn()) mp.reminded_at = null;
        list.push(function () {
          return save(v, mp);
        });
      } else if (a.type === "note") {
        list.push(function () {
          return save(v, { done_note: a.text });
        });
      }
    });
  });
  return cmdRun(list).then(function (res) {
    res.moved = moved;
    return (touchedBilling && !billErr ? loadUnbilled() : Promise.resolve()).then(function () {
      return res;
    });
  });
}

/* Owners and office do lawns as needed, so the schedule doesn't always match. Besides the day's stops, the
   command bar also gets each active job's next open visit (overdue first), so "mark Putter done for Saturday"
   works from any day. */
function cmdOtherStops(onDayList, room) {
  var t = today(),
    from = addDays(t, -90),
    to = addDays(t, 45),
    taken = {},
    best = {};
  onDayList.forEach(function (v) {
    taken[v.job_id] = 1;
  });
  visits.forEach(function (v) {
    if (v.status !== "scheduled" || vKind(v) !== "visit" || taken[v.job_id]) return;
    if (v.scheduled_date < from || v.scheduled_date > to) return;
    var j = byId(jobs, v.job_id);
    if (!j || j.status !== "active") return;
    var b = best[v.job_id];
    if (!b || v.scheduled_date < b.scheduled_date) best[v.job_id] = v;
  });
  return Object.keys(best)
    .map(function (k) {
      return best[k];
    })
    .sort(function (a, b) {
      return a.scheduled_date < b.scheduled_date ? -1 : 1; // overdue first, then soonest
    })
    .slice(0, Math.max(0, room))
    .map(function (v) {
      var j = byId(jobs, v.job_id);
      return {
        name: cname(v.client_id),
        address: paddr(v.property_id),
        status: v.status,
        title: (j && j.title) || "",
        other: true,
        date: v.scheduled_date,
        ref: v
      };
    });
}

// what the last command did, shown under the bar after the screen redraws
var cmdFlash = "";
function takeCmdFlash() {
  var f = cmdFlash;
  cmdFlash = "";
  return f;
}
