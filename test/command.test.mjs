// node test/command.test.mjs — checks the command bar's server side without calling the real AI.
import assert from "assert";
import { buildRequest, cleanActions, cleanStops, askClaude, ROLE_ACTIONS } from "../src/command.js";

const stops = cleanStops([
  { name: "Smith", address: "112 Oak St", status: "scheduled", title: "Weekly mowing" },
  { name: "Jones", address: "118 Oak Street", status: "done" },
  { name: "Lee", address: "5 Pine Ave", status: "weird", junk: "x" },
]);
assert.equal(stops.length, 3);
assert.equal(stops[2].status, "scheduled");
assert.equal(stops[2].junk, undefined);
assert.deepEqual(cleanStops("nope"), []);

const req = buildRequest("mark oak st done", stops, "crew", "2026-12-08", "2026-12-08");
assert.equal(req.tool_choice.name, "plan");
assert.deepEqual(req.tools[0].input_schema.properties.actions.items.properties.type.enum, ROLE_ACTIONS.crew);
assert.ok(req.messages[0].content.includes("1. Smith | 112 Oak St | Weekly mowing [scheduled]"));
assert.ok(req.system.includes("Tuesday 2026-12-08"));
assert.ok(!req.system.includes("move:"), "crews are not offered move");

// crews can't move or skip; bad stop numbers and duplicates are dropped
let c = cleanActions(
  { actions: [{ type: "complete", stops: [1, 1, 2, 9, 0, "x"], text: "gate locked" }, { type: "move", stops: [1], date: "2026-12-10" }, { type: "skip", stops: [1] }], reply: "Done." },
  "crew", 3, "2026-12-08"
);
assert.deepEqual(c.actions, [{ type: "complete", stops: [1, 2], text: "gate locked", date: "" }]);

assert.equal(c.reply, "Done.");
// other open visits are listed separately; a done-on date in the future is refused
const more = cleanStops([{ name: "A", address: "1 Putter Ct", status: "scheduled" }, { name: "B", address: "3 Putter Ct", other: true, date: "2026-12-01" }]);
assert.ok(buildRequest("x", more, "owner", "2026-12-08", "2026-12-08").messages[0].content.includes("Other open visits"));
assert.ok(buildRequest("x", more, "owner", "2026-12-08", "2026-12-08").messages[0].content.includes("2. B | 3 Putter Ct [next open visit, scheduled 2026-12-01]"));
c = cleanActions({ actions: [{ type: "complete", stops: [2], date: "2026-12-05" }, { type: "complete", stops: [1], date: "2026-12-20" }] }, "owner", 2, "2026-12-08");
assert.deepEqual(c.actions, [{ type: "complete", stops: [2], text: "", date: "2026-12-05" }]);


// office: move needs a real future-or-today date; to-do needs text; note needs text
c = cleanActions(
  { actions: [
    { type: "move", stops: [1], date: "2026-12-11" },
    { type: "move", stops: [2], date: "2026-12-01" },
    { type: "move", stops: [3], date: "Friday" },
    { type: "todo", text: "Call Zach about irrigation", date: "2026-12-09" },
    { type: "todo", text: "" },
    { type: "note", stops: [1] },
    { type: "delete_everything", stops: [1] },
  ], reply: "" },
  "office", 3, "2026-12-08"
);
assert.deepEqual(c.actions, [
  { type: "move", stops: [1], text: "", date: "2026-12-11" },
  { type: "todo", stops: [], text: "Call Zach about irrigation", date: "2026-12-09" },
]);
assert.deepEqual(cleanActions(null, "owner", 3, "2026-12-08"), { actions: [], reply: "" });

// the API call sends the key in the header and reads the tool answer
let sent;
const fake = async (url, init) => {
  sent = { url, init };
  return { ok: true, json: async () => ({ content: [{ type: "text", text: "hi" }, { type: "tool_use", name: "plan", input: { actions: [], reply: "Nothing matched." } }] }) };
};
const r = await askClaude({ ANTHROPIC_API_KEY: "test-key" }, req, fake);
assert.equal(sent.url, "https://api.anthropic.com/v1/messages");
assert.equal(sent.init.headers["x-api-key"], "test-key");
assert.deepEqual(r.input, { actions: [], reply: "Nothing matched." });
const bad = await askClaude({ ANTHROPIC_API_KEY: "k" }, req, async () => ({ ok: false, status: 400, json: async () => ({ error: { message: "credit balance is too low" } }) }));
assert.equal(bad.status, 400);
assert.ok(/credit/.test(bad.error));

console.log("command tests passed");
