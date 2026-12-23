// Long-running processes (start, read later, type into, stop) and the system process list.
import { spawn, spawnSync, execFile } from "node:child_process";
import { settings } from "./settings.mjs";

const WIN = process.platform === "win32";
const KEEP = 2_000_000;      // characters of output kept per process
const MAX_WAIT = 50_000;     // stay under the hub's own time limit
const MAX_DONE = 30;         // finished sessions kept for reading
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const int = (v, def, min, max) => { const n = Number(v ?? def); return Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), min), max) : def; };

// ---------- shells ----------
export function shellSpec(command, shell) {
  const sh = String(shell || settings().shell || (WIN ? "powershell" : "bash"));
  const base = sh.split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, "");
  if (base === "powershell" || base === "pwsh") {
    return [WIN ? (sh.includes(".") ? sh : sh + ".exe") : sh,
      ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " + command], {}];
  }
  if (base === "cmd") return ["cmd.exe", ["/d", "/s", "/c", `"${command}"`], { windowsVerbatimArguments: true }];
  return [sh, ["-c", command], {}];
}

export function checkCommand(text) {
  const t = String(text ?? "");
  for (const b of settings().blockedCommands) {
    const re = new RegExp("(^|[^\\w.-])" + b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(\\.exe)?(?![\\w-])", "i");
    if (re.test(t)) throw new Error(`"${b}" is blocked in this device's GD Link settings.`);
  }
}

export function killTree(pid, signal = "SIGKILL") {
  if (WIN) return void spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }).on("error", () => {});
  try { process.kill(-pid, signal); } catch { try { process.kill(pid, signal); } catch {} }
}

function launch(command, { cwd, shell } = {}) {
  checkCommand(command);
  const [file, args, extra] = shellSpec(command, shell);
  // Its own process group on Linux/Android, so stopping it also stops its children.
  const p = spawn(file, args, { cwd: cwd || undefined, windowsHide: true, detached: !WIN, ...extra });
  p.stdout.setEncoding("utf8");
  p.stderr.setEncoding("utf8");
  p.stdin.on("error", () => {});
  return p;
}

// ---------- one-shot command ----------
export function runCommand({ command, cwd, timeout = 60, shell }) {
  return new Promise((resolve) => {
    if (typeof command !== "string" || !command.trim()) throw new Error("command is required");
    const p = launch(command, { cwd, shell });
    let out = "", lost = 0, done = false;
    const add = (d) => { const room = KEEP - out.length; if (d.length > room) lost += d.length - room; out += d.slice(0, Math.max(room, 0)); };
    p.stdout.on("data", add);
    p.stderr.on("data", add);
    p.stdin.end();
    const finish = (head) => {
      if (done) return;
      done = true; clearTimeout(t); clearTimeout(t2);
      resolve(head + out + (lost ? `\n[${lost} more characters were not kept]` : ""));
    };
    let t2;
    const t = setTimeout(() => {
      out += `\n[timed out after ${timeout}s and was stopped. For long jobs use start_process.]`;
      killTree(p.pid);
      t2 = setTimeout(() => finish("[exit null]\n"), 3000);
    }, timeout * 1000);
    p.on("close", (code) => finish(`[exit ${code}]\n`));
    p.on("error", (e) => { out = ""; finish("spawn error: " + e.message); });
  });
}

// ---------- sessions ----------
const sessions = new Map(); // pid -> session
const PROMPT = /(^|\n)(>>> |\.\.\. |> |In \[\d+\]: |(PS )?[A-Za-z]:\\[^\n]*>|PS [^\n]*> ?|[^\n]{0,120}[$#%] |[^\n]{0,60}(password|passphrase|username|login|\[y\/n\]|\(y\/n\)|\(yes\/no\)|continue)[^\n]{0,20}[:?>] ?)$/i;

// Drop colour codes; for progress bars keep only the last version of each line.
export function clean(s) {
  return s.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\x1b[@-_]/g, "")
    .replace(/\r+\n/g, "\n").split("\n").map((l) => (l.includes("\r") ? l.split("\r").filter(Boolean).pop() ?? "" : l)).join("\n");
}

const age = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${s % 60}s` : `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`; };
const end = (s) => s.dropped + s.buf.length;
const waiting = (s) => !s.exited && PROMPT.test(clean(s.buf.slice(-300)));
const state = (s) => s.exited ? `finished, ${s.error ? "error: " + s.error : s.signal ? "stopped by " + s.signal : "exit code " + s.code}` : waiting(s) ? "running, waiting for input" : "running";
const get = (pid) => {
  const s = sessions.get(Number(pid));
  if (!s) throw new Error(`No process ${pid} was started with start_process here (use list_sessions). GD Link forgets sessions when it restarts.`);
  return s;
};

// Wait for text, a prompt, the exit, or output that has gone quiet.
async function settle(s, from, { timeout_ms, wait_for, quiet = 600 }) {
  const until = Date.now() + int(timeout_ms, 8000, 0, MAX_WAIT);
  while (Date.now() < until && !s.exited) {
    const fresh = s.buf.slice(Math.max(from - s.dropped, 0));
    if (wait_for) { if (clean(fresh).includes(wait_for)) return "found"; }
    else if (fresh.length && (waiting(s) || Date.now() - s.last > quiet)) return "quiet";
    await sleep(60);
  }
  if (s.exited) await sleep(30);
  return wait_for && clean(s.buf.slice(Math.max(from - s.dropped, 0))).includes(wait_for) ? "found" : s.exited ? "exited" : "timeout";
}

function report(s, from, why, wait_for) {
  const missed = Math.max(s.dropped - from, 0);
  let text = s.buf.slice(Math.max(from - s.dropped, 0));
  s.read = end(s);
  text = clean(text);
  const max = settings().maxOutput;
  let note = missed ? `[${missed} older characters are no longer kept]\n` : "";
  if (text.length > max) { note += `[showing the last ${max} of ${text.length} new characters; use offset/limit to page through all lines]\n`; text = text.slice(-max); }
  const miss = wait_for && why !== "found" ? ` "${wait_for}" has not appeared.` : "";
  return `[pid ${s.pid}: ${state(s)}, ${age((s.exited || Date.now()) - s.start)}]${miss}\n${note}${text || "(no new output)"}`;
}

export async function startProcess({ command, cwd, shell, timeout_ms, wait_for }) {
  if (typeof command !== "string" || !command.trim()) throw new Error("command is required");
  const p = launch(command, { cwd, shell });
  const s = { p, pid: p.pid, command, cwd: cwd || process.cwd(), start: Date.now(), last: Date.now(), buf: "", dropped: 0, read: 0, exited: 0, code: null };
  const add = (d) => {
    s.last = Date.now();
    s.buf += d;
    if (s.buf.length > KEEP * 1.1) { const cut = s.buf.length - KEEP; s.buf = s.buf.slice(cut); s.dropped += cut; }
  };
  p.stdout.on("data", add);
  p.stderr.on("data", add);
  p.on("exit", (code, signal) => { s.code = code; s.signal = signal; });
  p.on("close", (code, signal) => { s.exited = Date.now(); s.code = code; s.signal = signal; });
  await new Promise((resolve, reject) => { p.once("spawn", resolve); p.once("error", (e) => reject(new Error("Could not start: " + e.message))); });
  p.on("error", (e) => { s.error = e.message; });
  sessions.set(s.pid, s);
  const old = [...sessions.values()].filter((x) => x.exited).sort((a, b) => a.exited - b.exited);
  while (old.length > MAX_DONE) sessions.delete(old.shift().pid);
  const why = await settle(s, 0, { timeout_ms, wait_for });
  return report(s, 0, why, wait_for);
}

export async function readProcessOutput({ pid, offset, limit, timeout_ms, wait_for }) {
  const s = get(pid);
  if (offset !== undefined) {
    const lines = clean(s.buf).split("\n");
    const n = int(limit, 200, 1, 5000);
    const from = offset < 0 ? Math.max(lines.length + Number(offset), 0) : Math.max(int(offset, 1, 1, 1e9) - 1, 0);
    const part = offset < 0 ? lines.slice(from) : lines.slice(from, from + n);
    return `[pid ${s.pid}: ${state(s)}, lines ${part.length ? from + 1 : 0}-${from + part.length} of ${lines.length}${s.dropped ? ", oldest output dropped" : ""}]\n${part.join("\n")}`;
  }
  const from = s.read;
  const why = await settle(s, from, { timeout_ms: timeout_ms ?? 5000, wait_for });
  return report(s, from, why, wait_for);
}

export async function interactWithProcess({ pid, input = "", enter = true, end_input = false, interrupt = false, timeout_ms, wait_for }) {
  const s = get(pid);
  if (s.exited) throw new Error(`Process ${pid} has already finished (${state(s)}).`);
  const from = end(s);
  if (interrupt) {
    if (WIN) throw new Error("Ctrl+C can't be sent to a background process on Windows. Use force_terminate.");
    try { process.kill(-s.pid, "SIGINT"); } catch { s.p.kill("SIGINT"); }
  } else {
    checkCommand(input);
    if (s.p.stdin.destroyed || s.p.stdin.writableEnded) throw new Error("This process no longer accepts input.");
    if (input || (enter && !end_input)) s.p.stdin.write(input + (enter ? "\n" : ""));
    if (end_input) s.p.stdin.end();
  }
  const why = await settle(s, from, { timeout_ms, wait_for });
  return report(s, from, why, wait_for);
}

export async function forceTerminate({ pid }) {
  const s = get(pid);
  if (s.exited) return `Process ${pid} had already finished (${state(s)}).`;
  killTree(s.pid);
  for (let i = 0; i < 50 && !s.exited; i++) await sleep(100);
  return s.exited ? `Stopped process ${pid} and its children.` : `Asked process ${pid} to stop, but it is still closing.`;
}

export async function listSessions() {
  if (!sessions.size) return "No processes were started with start_process.";
  return [...sessions.values()].map((s) => `${s.pid} | ${state(s)} | ${age((s.exited || Date.now()) - s.start)} | ${s.command.replace(/\s+/g, " ").slice(0, 160)}`).join("\n");
}

export const runningSessions = () => [...sessions.values()].filter((s) => !s.exited).length;
export function stopAllSessions() {
  for (const s of sessions.values()) {
    if (s.exited) continue;
    if (WIN) spawnSync("taskkill", ["/pid", String(s.pid), "/T", "/F"], { windowsHide: true, timeout: 3000 });
    else killTree(s.pid);
  }
}

// ---------- every process on the device ----------
const exec = (file, args) => new Promise((resolve, reject) =>
  execFile(file, args, { windowsHide: true, timeout: 30000, maxBuffer: 32 * 1024 * 1024 }, (e, out, err) => (e && !out ? reject(new Error((err || e.message).trim().slice(0, 500))) : resolve(out))));

async function allProcesses() {
  if (WIN) {
    const ps = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{p=$_.ProcessId;q=$_.ParentProcessId;n=$_.Name;m=$_.WorkingSetSize;t=($_.KernelModeTime+$_.UserModeTime)/1e7;c=$_.CommandLine} } | ConvertTo-Json -Compress";
    const list = JSON.parse(await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps]));
    return (Array.isArray(list) ? list : [list]).map((x) => ({ pid: x.p, ppid: x.q, name: x.n || "", mem: Number(x.m) || 0, cpu: Number(x.t) || 0, cmd: x.c || "" }));
  }
  const parse = (out) => out.split("\n").map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => {
    const t = m[4].split(/[-:]/).map(Number).reverse();
    return { pid: +m[1], ppid: +m[2], mem: +m[3] * 1024, cpu: (t[0] || 0) + (t[1] || 0) * 60 + (t[2] || 0) * 3600 + (t[3] || 0) * 86400, cmd: m[5], name: m[5].split(" ")[0].split("/").pop() };
  });
  let list = [];
  for (const cols of ["pid,ppid,rss,time,args", "PID,PPID,RSS,TIME,ARGS"]) {
    try { list = parse(await exec("ps", ["-A", "-o", cols])); } catch {}
    if (list.length) return list;
  }
  throw new Error("Could not read the process list on this device.");
}

export async function listProcesses({ filter, sort = "memory", limit } = {}) {
  let list = await allProcesses();
  const total = list.length;
  if (filter) { const q = String(filter).toLowerCase(); list = list.filter((x) => (x.name + " " + x.cmd).toLowerCase().includes(q) || String(x.pid) === q); }
  const key = { memory: (a, b) => b.mem - a.mem, cpu: (a, b) => b.cpu - a.cpu, name: (a, b) => a.name.localeCompare(b.name), pid: (a, b) => a.pid - b.pid }[sort];
  if (!key) throw new Error("sort must be memory, cpu, name or pid");
  list.sort(key);
  const n = int(limit, 40, 1, 500);
  const rows = list.slice(0, n).map((x) => `${x.pid} | ${x.ppid} | ${x.name} | ${(x.mem / 1048576).toFixed(1)} MB | ${x.cpu.toFixed(1)}s | ${x.cmd.replace(/\s+/g, " ").slice(0, 180)}`);
  return `${list.length} of ${total} processes${list.length > n ? `, showing ${n}` : ""}\npid | parent | name | memory | cpu time | command\n${rows.join("\n")}`;
}

export async function killProcess({ pid, tree = false }) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 1) throw new Error("pid must be a process number from list_processes");
  if (n === process.pid || n === process.ppid) throw new Error("That is GD Link itself. Use shutdown if you want to stop it.");
  const alive = () => { try { process.kill(n, 0); return true; } catch (e) { return e.code === "EPERM"; } };
  if (!alive()) throw new Error(`There is no process ${n}.`);
  if (WIN) {
    await exec("taskkill", ["/pid", String(n), ...(tree ? ["/T"] : []), "/F"]);
  } else {
    if (tree) for (const c of descendants(await allProcesses(), n)) { try { process.kill(c, "SIGKILL"); } catch {} }
    process.kill(n, "SIGTERM");
    for (let i = 0; i < 15 && alive(); i++) await sleep(100);
    if (alive()) process.kill(n, "SIGKILL");
  }
  for (let i = 0; i < 30 && alive(); i++) await sleep(100);
  if (alive()) throw new Error(`Process ${n} is still running. It may need administrator rights.`);
  return `Killed process ${n}${tree ? " and its children" : ""}.`;
}
function descendants(list, pid) {
  const kids = list.filter((x) => x.ppid === pid && x.pid !== pid && x.pid !== process.pid).map((x) => x.pid);
  return kids.flatMap((k) => [...descendants(list, k), k]);
}
