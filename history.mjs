// Runs a tool, applies the device's limits, and remembers what happened.
// History stays on this device. Typed text is never written to it.
import fs from "node:fs/promises";
import path from "node:path";
import { DIR, settings, checkPaths } from "./settings.mjs";

const LOG = path.join(DIR, "history.jsonl");
const calls = [];                       // newest last; full results kept in memory only
const PRIVATE = new Set(["type_text", "browser_type", "browser_batch", "interact_with_process", "browser_eval"]);
const QUIET = new Set(["get_recent_tool_calls", "get_tool_result", "get_usage_stats"]);
let seq = 0, writes = Promise.resolve();

const brief = (op, args) => Object.fromEntries(Object.entries(args || {}).map(([k, v]) => {
  if (PRIVATE.has(op) && ["text", "commands", "input", "code"].includes(k)) return [k, `(${String(v).length} characters, not logged)`];
  if (["content", "old_text", "new_text"].includes(k)) return [k, `(${(typeof v === "string" ? v : JSON.stringify(v) ?? "").length} characters)`];
  const s = typeof v === "string" ? v : JSON.stringify(v) ?? "";
  return [k, s.length > 300 ? s.slice(0, 300) + "..." : v];
}));

function save(c) {
  writes = writes.then(async () => {
    await fs.mkdir(DIR, { recursive: true });
    await fs.appendFile(LOG, JSON.stringify({ id: c.id, t: c.t, tool: c.tool, args: c.args, ms: c.ms, ok: c.ok, size: c.size, ...(c.ok ? {} : { error: c.error }) }) + "\n", { mode: 0o600 });
    if ((await fs.stat(LOG)).size > 2e6) {
      const lines = (await fs.readFile(LOG, "utf8")).trim().split("\n").slice(-1500);
      await fs.writeFile(LOG, lines.join("\n") + "\n", { mode: 0o600 });
    }
  }).catch(() => {});
}

export async function runTool(handlers, op, args = {}) {
  if (!Object.hasOwn(handlers, op)) throw new Error("Unknown op " + op);
  const c = { id: `${Date.now().toString(36)}-${++seq}`, t: new Date().toISOString(), tool: op, args: brief(op, args), start: Date.now(), running: true };
  if (!QUIET.has(op)) { calls.push(c); trim(); }
  try {
    checkPaths(args);
    let r = await handlers[op](args);
    c.ok = true;
    if (typeof r === "string") {
      c.text = r; c.size = r.length;
      const max = op === "get_tool_result" ? Infinity : settings().maxOutput;
      if (r.length > max) r = r.slice(0, max) + `\n...[cut: ${r.length - max} more characters. Read on with get_tool_result call_id=${c.id} offset=${max}]`;
    } else {
      const text = JSON.stringify(r) ?? "";
      c.size = text.length;
      if (!(r?.data || r?.screenshot)) c.text = text; else c.text = "(picture, not kept)";
    }
    return r;
  } catch (e) { c.ok = false; c.error = c.text = String(e?.message || e).slice(0, 2000); throw e; } finally {
    c.running = false; c.ms = Date.now() - c.start;
    try { if (!QUIET.has(op) && settings().history) save(c); } catch {}
  }
}
function trim() {
  while (calls.length > 500) calls.shift();
  let kept = 0, chars = 0;
  for (let i = calls.length - 1; i >= 0; i--) if (calls[i].text) { chars += calls[i].text.length; if (++kept > 60 || (chars > 20e6 && kept > 1)) calls[i].text = undefined; }
}

const fromDisk = async () => {
  await writes;
  try { return (await fs.readFile(LOG, "utf8")).trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
};

export async function recentCalls({ limit = 30, tool, since } = {}) {
  const seen = new Map((await fromDisk()).map((c) => [c.id, c]));
  for (const c of calls) seen.set(c.id, c);
  let list = [...seen.values()].sort((a, b) => a.t.localeCompare(b.t));
  if (tool) list = list.filter((c) => c.tool === tool);
  if (since) { const t = Date.parse(since); if (Number.isNaN(t)) throw new Error("since must be a date and time, e.g. 2026-12-23T08:00:00Z"); list = list.filter((c) => Date.parse(c.t) >= t); }
  list = list.slice(-Math.min(Math.max(Number(limit) || 30, 1), 500));
  return list.map((c) => `${c.t} | ${c.id} | ${c.tool} | ${c.running ? "still running" : c.ok ? `ok ${c.ms}ms ${c.size ?? 0} chars` : "FAILED " + c.error} | ${JSON.stringify(c.args)}`).join("\n") || "No calls recorded.";
}

export async function toolResult({ call_id, offset = 0, limit = 20000 }) {
  const c = calls.find((x) => x.id === call_id);
  if (!c) throw new Error("No such call since GD Link started. Find ids with get_recent_tool_calls.");
  if (c.running) return `[${c.tool} is still running, ${Math.round((Date.now() - c.start) / 1000)}s so far]`;
  if (c.text === undefined) throw new Error("That result is no longer kept (only the last 60 are).");
  const from = Math.max(Number(offset) || 0, 0), n = Math.min(Math.max(Number(limit) || 20000, 1), 50000);
  const part = c.text.slice(from, from + n);
  return `[${c.tool} ${c.ok ? "ok" : "FAILED"}, characters ${from}-${from + part.length} of ${c.text.length}${from + part.length < c.text.length ? `, next offset=${from + part.length}` : ""}]\n${part}`;
}

export async function usageStats() {
  const by = {};
  const list = await fromDisk();
  for (const c of list) { const s = (by[c.tool] ||= { calls: 0, failed: 0, ms: 0 }); s.calls++; s.ms += c.ms || 0; if (!c.ok) s.failed++; }
  if (!list.length) return "No calls recorded.";
  const rows = Object.entries(by).sort((a, b) => b[1].calls - a[1].calls).map(([k, s]) => `${k} | ${s.calls} | ${s.failed} | ${Math.round(s.ms / s.calls)}ms`);
  return `${list.length} calls since ${list[0].t}\ntool | calls | failed | average time\n${rows.join("\n")}`;
}
