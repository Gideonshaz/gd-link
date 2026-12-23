// Background file search: start it, read results while it runs, stop it.
import fs from "node:fs/promises";
import path from "node:path";
import { decode } from "./file-tools.mjs";

const searches = new Map();
const SKIP = new Set(["node_modules", ".git", "$Recycle.Bin", "System Volume Information"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let seq = 0;

export const globRe = (g, i = true) => new RegExp("^(?:" + String(g).split("|").map((x) => x.trim().replace(/[.+^${}()[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")).join("|") + ")$", i ? "i" : "");
const looksGlob = (p) => /[*?]/.test(p) && !/[\\^$()[\]{}+]|\.\*/.test(p);

function begin({ root, nameRe, textRe, context = 0, max, everything, firstOnly }) {
  const s = { id: "s" + ++seq, root, start: Date.now(), done: 0, stop: false, results: [], files: 0, matched: 0, unreadable: 0, large: 0, skipped: 0 };
  searches.set(s.id, s);
  for (const x of searches.values()) if (searches.size > 20 && x.done) searches.delete(x.id);
  const full = () => s.stop || (s.full = s.results.length >= max);
  const inFile = async (file) => {
    const st = await fs.stat(file);
    if (st.size > 20e6) { s.large++; return; }
    const text = decode(await fs.readFile(file));
    if (text === null) return;
    if (firstOnly) { if (textRe.test(text)) s.results.push(file); return; }
    if (!textRe.test(text)) return;
    const lines = text.split(/\r?\n/);
    s.matched++;
    for (let i = 0; i < lines.length && !full(); i++) {
      if (!textRe.test(lines[i])) continue;
      const c = [];
      for (let k = Math.max(i - context, 0); k <= Math.min(i + context, lines.length - 1); k++) c.push(`${k === i ? ">" : " "}${k + 1}: ${lines[k].slice(0, 300)}`);
      s.results.push(context ? `${file}\n${c.join("\n")}` : `${file}:${i + 1}: ${lines[i].trim().slice(0, 300)}`);
    }
  };
  const walk = async (dir, top) => {
    let d;
    try { d = await fs.opendir(dir); } catch (e) { if (top) throw e; s.unreadable++; return; }
    const dirs = [];
    try {
      for await (const it of d) {
        if (full()) return;
        const p = path.join(dir, it.name);
        if (it.isDirectory()) {
          if (!textRe && nameRe && s.wantDirs && nameRe.test(it.name)) s.results.push(p + path.sep);
          if (!everything && SKIP.has(it.name)) { s.skipped++; continue; }
          dirs.push(p);
          continue;
        }
        s.files++;
        if (nameRe && !nameRe.test(it.name)) continue;
        if (!textRe) { s.results.push(p); continue; }
        try { await inFile(p); } catch { s.unreadable++; }
      }
    } catch { s.unreadable++; }
    for (const p of dirs) { if (full()) return; await walk(p); }
  };
  s.wantDirs = !firstOnly;
  s.run = (async () => {
    try {
      const st = await fs.stat(root);
      if (st.isFile()) { if (textRe) await inFile(root); else s.results.push(root); } else await walk(root, true);
    } catch (e) { s.error = e.message; } finally { s.done = Date.now(); }
  })();
  return s;
}

const status = (s) => {
  const extra = [s.skipped && `${s.skipped} node_modules/.git folders skipped`, s.unreadable && `${s.unreadable} could not be read`, s.large && `${s.large} files over 20 MB skipped`].filter(Boolean).join(", ");
  return `[search ${s.id}: ${s.error ? "failed: " + s.error : !s.done ? "still running" : s.stop ? "stopped" : s.full ? "reached the result limit" : "finished"}, ${s.results.length} results, ${s.files} files checked, ${((s.done || Date.now()) - s.start) / 1000}s${extra ? ", " + extra : ""}]`;
};
const get = (id) => { const s = searches.get(id); if (!s) throw new Error(`No search ${id}. Use list_searches.`); return s; };
const finish = async (s, ms) => { const until = Date.now() + ms; while (!s.done && Date.now() < until) await sleep(40); };

export async function startSearch({ path: root, pattern, type = "files", literal = false, file_glob, ignore_case = true, context_lines = 0, max_results = 1000, include_everything = false, timeout_ms = 3000 }) {
  if (!["files", "content"].includes(type)) throw new Error('type must be "files" or "content"');
  if (typeof pattern !== "string" || !pattern) throw new Error("pattern is required");
  const flags = ignore_case ? "i" : "";
  let re;
  try { re = literal ? new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags) : type === "files" && looksGlob(pattern) ? globRe(pattern, ignore_case) : new RegExp(pattern, flags); }
  catch (e) { throw new Error("The pattern is not a valid regular expression. Set literal to true to search for the exact text. " + e.message); }
  const s = begin({
    root, nameRe: type === "files" ? re : file_glob ? globRe(file_glob) : null, textRe: type === "content" ? re : null,
    context: Math.min(Math.max(Number(context_lines) || 0, 0), 10), max: Math.min(Math.max(Number(max_results) || 1000, 1), 20000), everything: include_everything,
  });
  await finish(s, Math.min(Math.max(Number(timeout_ms) || 0, 0), 50000));
  if (s.error) throw new Error(s.error);
  const first = s.results.slice(0, 50);
  s.read = first.length;
  return `${status(s)}\n${first.join("\n") || "No matches" + (s.done ? "." : " yet.")}${s.results.length > first.length || !s.done ? `\n[more with get_more_search_results id=${s.id} offset=${first.length}]` : ""}`;
}

export async function moreResults({ id, offset, limit = 100, timeout_ms = 2000 }) {
  const s = get(id);
  const from = offset === undefined ? s.read || 0 : Number(offset);
  if (from >= s.results.length) { const until = Date.now() + Math.min(Number(timeout_ms) || 0, 50000); while (!s.done && s.results.length <= from && Date.now() < until) await sleep(40); }
  const n = Math.min(Math.max(Number(limit) || 100, 1), 1000);
  const part = from < 0 ? s.results.slice(from) : s.results.slice(from, from + n);
  const start = from < 0 ? Math.max(s.results.length + from, 0) : from;
  s.read = start + part.length;
  return `${status(s)}\n${part.join("\n") || "No more results" + (s.done ? "." : " yet.")}${s.read < s.results.length ? `\n[next: offset=${s.read}]` : ""}`;
}
export async function stopSearch({ id }) { const s = get(id); s.stop = !s.done; await finish(s, 3000); return status(s); }
export async function listSearches() { return searches.size ? [...searches.values()].map((s) => `${status(s)} ${s.root}`).join("\n") : "No searches."; }

// The original simple search. Slow ones now carry on in the background instead of timing out.
export async function searchFiles({ path: root, name_glob = "*", contains, max_results = 50 }) {
  const s = begin({ root, nameRe: globRe(name_glob), textRe: contains ? new RegExp(String(contains).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null, max: max_results, everything: true, firstOnly: true });
  await finish(s, 40000);
  if (s.error) throw new Error(s.error);
  s.read = s.results.length;
  const list = s.results.slice(0, max_results).join("\n") || (s.done ? "No matches." : "No matches yet.");
  return s.done ? list : `${list}\n[still searching: get_more_search_results id=${s.id} offset=${s.read}]`;
}
