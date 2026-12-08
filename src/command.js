// Command bar: turns a typed or spoken command ("mark everything on Oak St done") into a short list of proposed
// actions on that day's stops. This file never changes the database: Foreman shows the list, the person taps
// Confirm, and the browser saves each change with the person's own login, exactly like tapping the buttons.
//
// Needs the secret ANTHROPIC_API_KEY in Cloudflare (Workers & Pages > lattacorp-website > Settings > Variables and Secrets).

export const COMMAND_MODEL = "claude-haiku-5-5";
export const MAX_TEXT = 400;
export const MAX_STOPS = 200;

// What each kind of login may ask for. Crews only check off their own route.
export const ROLE_ACTIONS = {
  crew: ["complete", "undo", "note"],
  office: ["complete", "undo", "note", "skip", "move", "todo"],
  owner: ["complete", "undo", "note", "skip", "move", "todo"],
};

const ACTION_HELP = {
  complete: "complete: mark stops done. date = the day the work was actually done (YYYY-MM-DD, today or earlier) when the command says one (\"yesterday\", \"Saturday\", \"on the 3rd\"); leave it empty if it doesn't. Optional text = a note for the client, only if the command clearly gives one for those stops",
  undo: "undo: put done stops back to not done",
  note: "note: add a note for the client to stops that are already done (text required). For a stop not done yet, use complete with text instead",
  skip: "skip: mark stops skipped (not serviced, will not be billed)",
  move: "move: move stops to another day (date required, YYYY-MM-DD)",
  todo: "todo: add a to-do / reminder for the office (text = what to do, date = due date if one was given; stops optional)",
};

const clip = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Stops come from the browser: [{ n, name, address, status, title }]. Only these short fields are sent to Claude.
export function cleanStops(stops) {
  if (!Array.isArray(stops)) return [];
  return stops.slice(0, MAX_STOPS).map((s, i) => ({
    n: i + 1,
    name: clip(s && s.name, 80),
    address: clip(s && s.address, 140),
    status: ["scheduled", "done", "skipped"].includes(s && s.status) ? s.status : "scheduled",
    title: clip(s && s.title, 80),
    other: Boolean(s && s.other),
    date: DATE_RE.test(String((s && s.date) || "")) ? String(s.date) : "",
  }));
}

export function buildRequest(text, stops, role, day, todayStr) {
  const allowed = ROLE_ACTIONS[role] || ROLE_ACTIONS.crew;
  const wd = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  const line = (s) => `${s.n}. ${[s.name, s.address, s.title].filter(Boolean).join(" | ")} [${s.other ? "next open visit, scheduled " + s.date : s.status}]`;
  const onDay = stops.filter((s) => !s.other), other = stops.filter((s) => s.other);
  const list =
    (onDay.length ? onDay.map(line).join("\n") : "(no stops this day)") +
    (other.length ? "\n\nOther open visits (one per client job, for work done on a different day than scheduled):\n" + other.map(line).join("\n") : "");
  const system =
    "You turn short commands from a landscaping company's staff into actions in their scheduling app, Foreman. " +
    "You only pick from the numbered stops listed and the allowed actions. Never invent stops. " +
    "Match streets loosely (\"Oak St\", \"Oak Street\", \"oak\" are the same; ignore case and abbreviations like St/Ave/Blvd/Dr/Ct). " +
    "\"All\" or \"everything\" means every matching stop. If the command excludes stops (\"except 114\"), leave them out. " +
    "Skip stops that are already in the state asked for (don't complete a done stop). " +
    "The schedule often doesn't match when lawns are really done, so when the command names clients, streets or communities that aren't among this day's stops, use the matching other open visits. Prefer this day's stops when both match. " +
    "Notes are shown to the client on their invoice, so keep them short and polite, and don't copy remarks about other stops into them. " +
    "If the command is unclear, matches nothing, or asks for something not allowed, return no actions and say why in reply. " +
    "Write reply as one short plain sentence in the same language as the command (English or Spanish). " +
    `Today is ${wd(todayStr)} ${todayStr}. The stops are for ${wd(day)} ${day}. Work out dates like \"Friday\" or \"tomorrow\" from today.\n` +
    `Allowed actions:\n${allowed.map((a) => "- " + ACTION_HELP[a]).join("\n")}`;
  return {
    model: COMMAND_MODEL,
    max_tokens: 700,
    system,
    tools: [
      {
        name: "plan",
        description: "The actions to propose. The person reviews them and taps Confirm before anything changes.",
        input_schema: {
          type: "object",
          properties: {
            actions: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  type: { type: "string", enum: allowed },
                  stops: { type: "array", items: { type: "integer" }, description: "Stop numbers from the list" },
                  date: { type: "string", description: "YYYY-MM-DD, for move and todo" },
                  text: { type: "string", description: "Note or to-do text" },
                },
                required: ["type"],
              },
            },
            reply: { type: "string", description: "One short sentence for the person" },
          },
          required: ["actions", "reply"],
        },
      },
    ],
    tool_choice: { type: "tool", name: "plan" },
    messages: [{ role: "user", content: `Stops:\n${list}\n\nCommand: ${text}` }],
  };
}

// Whatever comes back is checked again here: only allowed action types, only real stop numbers, sane dates and text.
export function cleanActions(input, role, nStops, todayStr) {
  const allowed = ROLE_ACTIONS[role] || ROLE_ACTIONS.crew;
  const out = [];
  const raw = input && Array.isArray(input.actions) ? input.actions.slice(0, 10) : [];
  for (const a of raw) {
    if (!a || !allowed.includes(a.type)) continue;
    const stops = [...new Set((Array.isArray(a.stops) ? a.stops : []).map(Number))].filter((n) => Number.isInteger(n) && n >= 1 && n <= nStops);
    const text = clip(a.text, 300);
    const date = DATE_RE.test(String(a.date || "")) ? String(a.date) : "";
    if (a.type === "todo") {
      if (!text) continue;
      out.push({ type: "todo", stops, text, date });
      continue;
    }
    if (!stops.length) continue;
    if (a.type === "move" && (!date || date < todayStr)) continue;
    if (a.type === "note" && !text) continue;
    if (a.type === "complete" && date > todayStr) continue;
    out.push({ type: a.type, stops, text: a.type === "complete" || a.type === "note" ? text : "", date: a.type === "move" || a.type === "complete" ? date : "" });
  }
  return { actions: out, reply: clip(input && input.reply, 300) };
}

export async function askClaude(env, body, fetchImpl = fetch) {
  const res = await fetchImpl("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = String(res.status);
    try { msg = (await res.json()).error?.message || msg; } catch {}
    return { error: msg, status: res.status };
  }
  const j = await res.json();
  const use = (j.content || []).find((c) => c.type === "tool_use" && c.name === "plan");
  return use ? { input: use.input } : { error: "no plan returned" };
}
