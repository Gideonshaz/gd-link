// Tests every command, file, process, search and history tool through local mode. Run: node test/tools-test.mjs
import { spawn } from "node:child_process";
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import readline from "node:readline"; import http from "node:http";
const WIN = process.platform === "win32", T = fs.mkdtempSync(path.join(os.tmpdir(), "gdl-test-")), HOME = path.join(T, "home"); fs.mkdirSync(HOME);
const entry = new URL("../gd-link.mjs", import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/, "");
const c = spawn(process.execPath, [entry, "--mcp"], { env: { ...process.env, HOME, USERPROFILE: HOME }, stdio: ["pipe", "pipe", "pipe"] });
let err = "", bad = 0, id = 0, fails = 0, n = 0; c.stderr.on("data", (d) => (err += d));
const wait = new Map(); readline.createInterface({ input: c.stdout }).on("line", (l) => { let m; try { m = JSON.parse(l); } catch { bad++; return; } wait.get(m.id)?.(m); });
const rpc = (method, params) => new Promise((r, j) => { const i = ++id; wait.set(i, r); c.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n"); setTimeout(() => j(Error("timeout " + params?.name)), 70000).unref(); });
const call = async (name, a = {}) => { const r = (await rpc("tools/call", { name, arguments: a })).result; return { err: !!r.isError, t: r.content[0].text, img: r.content.find((x) => x.type === "image") }; };
const P = (what, ok, x = "") => { n++; if (!ok) fails++; if (!ok || process.argv.includes("-v")) console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : " | " + String(x).slice(0, 700))); };
const f = (...x) => path.join(T, ...x), node = WIN ? `& '${process.execPath}'` : `'${process.execPath}'`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pidOf = (t) => +/pid (\d+)/.exec(t)[1], alive = (p) => { try { process.kill(p, 0); if (process.platform === "linux") return !/\) Z /.test(fs.readFileSync(`/proc/${p}/stat`, "utf8")); return true; } catch { return false; } };
let r;
try {
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
  const tools = (await rpc("tools/list")).result.tools; P("tool list", tools.length === (WIN ? 39 : 29) && new Set(tools.map((t) => t.name)).size === tools.length, tools.length);
  // commands
  r = await call("run_command", { command: "echo hello" }); P("run_command", r.t === "[exit 0]\nhello" + (WIN ? "\r\n" : "\n"), JSON.stringify(r.t));
  r = await call("run_command", { command: `${node} -e "for(let i=0;i<9000;i++)console.log('line',i)"` }); const cid = /call_id=(\S+)/.exec(r.t)?.[1]; P("long output is cut with a pointer", !!cid && r.t.length < 20300, r.t.slice(-200));
  r = await call("get_tool_result", { call_id: cid, offset: 20000, limit: 200000 }); const r2 = await call("get_tool_result", { call_id: cid, offset: 70000 }); P("the rest can be read", (r.t + r2.t).includes("line 8999"), r2.t.slice(-100));
  let t0 = Date.now(); r = await call("run_command", { command: WIN ? "Start-Sleep 30" : "sleep 30 & sleep 30", timeout: 1 }); P("timeout stops the command", r.t.includes("timed out") && Date.now() - t0 < 8000, r.t);
  // processes
  r = await call("start_process", { command: `${node} -i`, wait_for: "> " }); const pid = pidOf(r.t); P("start interactive program", r.t.includes("waiting for input"), r.t);
  r = await call("interact_with_process", { pid, input: "const a = 6*7; 'r='+a", wait_for: "r=42" }); P("type into it", r.t.includes("r=42"), r.t);
  r = await call("interact_with_process", { pid, input: "'again='+(a+1)" }); P("it remembers", r.t.includes("again=43") && !r.t.includes("r=42"), r.t);
  r = await call("read_process_output", { pid, timeout_ms: 200 }); P("nothing new", r.t.includes("(no new output)"), r.t);
  r = await call("read_process_output", { pid, offset: 1 }); P("page through all", r.t.includes("r=42") && r.t.includes("again=43"), r.t);
  r = await call("list_sessions"); P("list_sessions", r.t.includes(String(pid)), r.t);
  r = await call("force_terminate", { pid }); await sleep(200); P("force_terminate", !r.err && !alive(pid), r.t);
  r = await call("interact_with_process", { pid, input: "1" }); P("typing into a finished one is refused", r.err);
  fs.writeFileSync(f("tick.js"), "let i=0;const t=setInterval(()=>{process.stdout.write('tick'+(++i)+'\\n');if(i==6){clearInterval(t);process.exit(3)}},300)");
  t0 = Date.now(); r = await call("start_process", { command: `${node} "${f("tick.js")}"`, wait_for: "tick2" }); const p2 = pidOf(r.t); P("returns early on wait_for", r.t.includes("tick2") && !r.t.includes("tick6"), r.t);
  r = await call("read_process_output", { pid: p2, wait_for: "tick6" }); P("read later output", r.t.includes("tick6"), r.t); await sleep(600);
  r = await call("read_process_output", { pid: p2 }); P("exit code", r.t.includes(WIN ? "finished" : "exit code 3"), r.t);
  r = await call("start_process", { command: "no_such_program_xyz" }); P("bad command shows its error", /not found|not recognized/.test(r.t), r.t);
  r = await call("start_process", { command: "echo x", cwd: f("nope") }); P("bad folder is an error, agent survives", r.err, r.t);
  const kid = spawn(process.execPath, ["-e", "setInterval(()=>{},1e3)", "GDLKILLME"], { stdio: "ignore" });
  await sleep(300); r = await call("list_processes", { filter: "GDLKILLME" }); P("list_processes finds it", r.t.includes(String(kid.pid)), r.t);
  r = await call("kill_process", { pid: kid.pid }); P("kill_process", !r.err, r.t); r = await call("kill_process", { pid: c.pid }); P("won't kill itself", r.err && r.t.includes("GD Link itself"), r.t); P("kill bad pid", (await call("kill_process", { pid: 1 })).err);
  // text files
  await call("write_file", { path: f("a", "b.txt"), content: Array.from({ length: 1000 }, (_, i) => "row " + (i + 1)).join("\n") });
  r = await call("read_file", { path: f("a", "b.txt"), offset: 5, limit: 2 }); P("read part", r.t.startsWith("row 5\nrow 6\n[lines 5-6 of 1000"), r.t);
  r = await call("read_file", { path: f("a", "b.txt"), offset: -2 }); P("read end", r.t === "row 999\nrow 1000", r.t);
  fs.writeFileSync(f("u16.txt"), "\ufeffsalam ini", "utf16le"); r = await call("read_file", { path: f("u16.txt") }); P("UTF-16 file", r.t === "salam ini", r.t);
  fs.writeFileSync(f("crlf.txt"), "one\r\ntwo\r\nthree\r\n"); r = await call("edit_block", { path: f("crlf.txt"), old_text: "one\ntwo", new_text: "1\n2" }); P("edit keeps Windows line ends", fs.readFileSync(f("crlf.txt"), "utf8") === "1\r\n2\r\nthree\r\n", r.t);
  r = await call("edit_block", { path: f("crlf.txt"), old_text: "zzz", new_text: "1" }); P("edit mismatch refused", r.err && r.t.includes("unchanged"));
  await call("write_file", { path: f("bin.dat"), content: Buffer.from([0, 1, 2, 255]).toString("base64"), encoding: "base64" }); P("base64 write", fs.readFileSync(f("bin.dat")).equals(Buffer.from([0, 1, 2, 255]))); P("binary read refused", (await call("read_file", { path: f("bin.dat") })).err);
  // moving
  r = await call("create_directory", { path: f("x", "y") }); P("create_directory", fs.existsSync(f("x", "y")), r.t);
  r = await call("move_file", { source: f("bin.dat"), destination: f("x", "y") }); P("move into folder", fs.existsSync(f("x", "y", "bin.dat")) && !fs.existsSync(f("bin.dat")), r.t);
  fs.writeFileSync(f("one"), "1"); fs.writeFileSync(f("two"), "2"); r = await call("move_file", { source: f("one"), destination: f("two") }); P("no silent overwrite", r.err && fs.readFileSync(f("two"), "utf8") === "2", r.t);
  r = await call("move_file", { source: f("one"), destination: f("two"), overwrite: true }); P("overwrite when asked", !r.err && fs.readFileSync(f("two"), "utf8") === "1", r.t);
  P("folder into itself refused", (await call("move_file", { source: f("x"), destination: f("x", "y") })).err && fs.existsSync(f("x", "y")));
  r = await call("move_file", { source: f("x"), destination: f("renamed") }); P("rename folder", fs.existsSync(f("renamed", "y", "bin.dat")), r.t);
  r = await call("get_file_info", { path: f("a", "b.txt") }); P("get_file_info", JSON.parse(r.t).lines === 1000 && JSON.parse(r.t).type === "file", r.t);
  // excel
  r = await call("write_file", { path: f("s.xlsx"), content: JSON.stringify({ Sales: [["Name", "Qty", "Price", "Sum"], ["Dye & \"co\"", 2, 9.5, "=B2*C2"], ["Mask", 3, 4, "=B3*C3"]], Empty: [[]] }) }); P("write xlsx", !r.err, r.t);
  r = await call("read_file", { path: f("s.xlsx"), formulas: true }); P("read xlsx", r.t.includes('2: ["Dye & \\"co\\"",2,9.5,"=B2*C2"]'), r.t);
  r = await call("edit_excel", { path: f("s.xlsx"), start_cell: "B3", rows: [[7, null], ["new", true]] }); P("edit_excel", !r.err, r.t);
  r = await call("read_file", { path: f("s.xlsx"), range: "A3:D4", formulas: true }); P("edited cells", r.t.includes('3: ["Mask",7,"","=B3*C3"]') && r.t.includes('4: ["","new",true]'), r.t);
  r = await call("read_file", { path: f("s.xlsx"), range: "D2" }); P("uncalculated formula is shown as a formula", r.t.includes('2: ["=B2*C2"]'), r.t);
  r = await call("get_file_info", { path: f("s.xlsx") }); P("xlsx info", JSON.parse(r.t).sheets?.[0].rows === 4, r.t);
  r = await call("write_file", { path: f("s.xlsx"), content: "not json" }); P("bad xlsx content leaves file alone", r.err && !(await call("read_file", { path: f("s.xlsx") })).err);
  // word
  const md = "# Report\n\nHello **bold** and *it* & <done>.\n\n- one\n  - two\n1. first\n\n| A | B |\n|---|---|\n| 1 | x |\n\n```\ncode here\n```\n";
  r = await call("write_file", { path: f("d.docx"), content: md }); P("write docx", !r.err, r.t);
  r = await call("read_file", { path: f("d.docx") }); P("read docx", r.t.includes("# Report") && r.t.includes("Hello bold and it & <done>.") && r.t.includes("| 1 | x |") && r.t.includes("- one"), r.t);
  r = await call("edit_block", { path: f("d.docx"), old_text: "bold and it", new_text: "changed <text>" }); P("edit docx across formatting", !r.err, r.t);
  r = await call("read_file", { path: f("d.docx") }); P("docx edited", r.t.includes("Hello changed <text> & <done>."), r.t);
  // pdf
  r = await call("write_pdf", { path: f("p.pdf"), content: md + "\n<div style=\"page-break-before: always;\"></div>\n\n# Second page\n\nHabis." }); P("write_pdf", r.t.includes("2 page"), r.t);
  r = await call("read_file", { path: f("p.pdf") }); P("read pdf", /Report/.test(r.t) && /Second page/.test(r.t), r.t); r = await call("read_file", { path: f("p.pdf"), pages: "2" }); P("read one pdf page", !/Report/.test(r.t) && /Habis/.test(r.t), r.t);
  r = await call("write_pdf", { path: f("p.pdf"), output_path: f("q.pdf"), operations: [{ type: "delete", pages: "1" }, { type: "insert", before_page: 1, content: "# New first" }, { type: "insert", source_pdf: f("p.pdf"), source_pages: "1" }] }); P("change pdf", r.t.includes("3 page"), r.t);
  r = await call("read_file", { path: f("q.pdf") }); P("page order", r.t.indexOf("New first") < r.t.indexOf("Second page") && r.t.indexOf("Second page") < r.t.indexOf("Report"), r.t);
  P("changing a pdf needs a new name", (await call("write_pdf", { path: f("p.pdf"), operations: [{ type: "delete", pages: "1" }] })).err);
  if (WIN) { r = await call("write_pdf", { path: f("u.pdf"), content: "中文 😀" }); P("Edge or Chrome makes the PDF", !r.err && !r.t.includes("could not be shown"), r.t); }
  // pictures and web pages
  fs.writeFileSync(f("i.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")); r = await call("read_file", { path: f("i.png") }); P("read picture", r.img?.mimeType === "image/png", r.t);
  const web = http.createServer((q, s) => { if (q.url === "/no") { s.statusCode = 404; return s.end("x"); } s.setHeader("content-type", "text/html; charset=utf-8"); s.end("<html><head><title>T</title><script>bad()</script></head><body><h1>Hi</h1><p>A &amp; B</p><ul><li>one</li></ul></body></html>"); }).listen(0, "127.0.0.1"); await sleep(100);
  const u = `http://127.0.0.1:${web.address().port}/`; r = await call("read_file", { path: u }); P("read web page", r.t.includes("# Hi") && r.t.includes("A & B") && !r.t.includes("bad()"), r.t); P("web error", (await call("read_file", { path: u + "no" })).t.includes("404")); web.close();
  // search
  fs.mkdirSync(f("s", "node_modules"), { recursive: true }); for (let i = 0; i < 120; i++) fs.writeFileSync(f("s", `n${i}.js`), `a\nfoo(${i})\nb`); fs.writeFileSync(f("s", "node_modules", "z.js"), "foo(1)");
  r = await call("start_search", { path: f("s"), pattern: "*.js" }); const sid = /search (s\d+)/.exec(r.t)[1]; P("search names", r.t.includes("120 results"), r.t.slice(0, 200));
  r = await call("get_more_search_results", { id: sid, limit: 100 }); P("more results", r.t.trim().split("\n").length === 71, r.t.slice(0, 200));
  r = await call("start_search", { path: f("s"), pattern: "foo(7)", type: "content", literal: true, context_lines: 1 }); P("search inside with context", r.t.includes("1 results") && r.t.includes(">2: foo(7)") && r.t.includes(" 3: b"), r.t);
  P("bad pattern explained", (await call("start_search", { path: f("s"), pattern: "foo(", type: "content" })).t.includes("literal")); P("missing folder", (await call("start_search", { path: f("zz"), pattern: "x" })).err);
  r = await call("start_search", { path: WIN ? "C:\\" : "/", pattern: "nothing_has_this_name", timeout_ms: 0 }); const s2 = /search (s\d+)/.exec(r.t)[1]; r = await call("stop_search", { id: s2 }); P("stop_search", /stopped|finished/.test(r.t), r.t); P("list_searches", (await call("list_searches")).t.includes(s2));
  r = await call("search_files", { path: f("s"), contains: "foo(1)" }); P("old search still works", r.t.split("\n").length === 2, r.t);
  // history, settings
  r = await call("get_recent_tool_calls", { limit: 500 }); P("history", r.t.includes("write_pdf") && !r.t.includes("const a = 6*7") && !r.t.includes("Habis"), r.t.slice(-300)); P("filter history", (await call("get_recent_tool_calls", { tool: "move_file" })).t.split("\n").every((l) => l.includes("| move_file |")));
  P("usage", (await call("get_usage_stats")).t.includes("move_file |")); r = await call("device_info"); P("device_info", JSON.parse(r.t).gd_link === JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version, r.t);
  r = await call("set_config_value", { key: "blockedCommands", value: ["format"] }); P("add a block", !r.err, r.t); P("blocked", (await call("run_command", { command: "format c:" })).err && !(await call("run_command", { command: "echo Format-List informat" })).err);
  P("AI can't lift a block", (await call("set_config_value", { key: "blockedCommands", value: [] })).err); await call("set_config_value", { key: "allowedDirectories", value: [f("s")] });
  P("folder limit", (await call("read_file", { path: f("two") })).err && (await call("read_multiple_files", { paths: [f("two")] })).err && (await call("move_file", { source: f("s", "n1.js"), destination: f("out.js") })).err && !(await call("read_file", { path: f("s", "n1.js") })).err); P("AI can't lift the folder limit", (await call("set_config_value", { key: "allowedDirectories", value: [] })).err);
  if (!WIN) { fs.symlinkSync(T, f("s", "link")); P("no way out through a link", (await call("read_file", { path: f("s", "link", "two") })).err); }
  P("unknown setting", (await call("set_config_value", { key: "x", value: 1 })).err);
  r = await call("start_process", { command: `${node} -i`, wait_for: "> " }); const last = pidOf(r.t); c.stdin.end(); const code = await new Promise((q) => { c.on("exit", q); setTimeout(() => q("no exit"), 8000); }); await sleep(500); P("clean exit", code === 0, code); P("stops what it started", !alive(last)); P("clean output", bad === 0);
} catch (e) { P("run", false, e.stack); }
console.log(`${n - fails} of ${n} passed on ${process.platform}, Node ${process.version}`); if (fails) console.log("stderr:", err.slice(-1500));
c.kill(); fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); process.exit(fails ? 1 : 0);
