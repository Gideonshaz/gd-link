// GD Link - local mode (gd-link --mcp).
// An AI app on this PC (Goose, etc.) starts this process and talks MCP over
// stdin/stdout. No hub, no login, no network port: it can only reach this PC.
import readline from "node:readline";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const S = (description) => ({ type: "string", ...(description && { description }) });
const I = (description) => ({ type: "integer", ...(description && { description }) });
const tool = (name, description, properties = {}, required = []) =>
  ({ name, description, inputSchema: { type: "object", properties, required } });

const BASE = [
  tool("run_command", "Run a shell command on this PC (PowerShell on Windows, bash elsewhere).",
    { command: S(), cwd: S("Folder to run in"), timeout: I("Seconds, default 60") }, ["command"]),
  tool("read_file", "Read a text file. offset is a 1-based line (negative = last N lines).",
    { path: S(), offset: I(), limit: I("Default 300 lines") }, ["path"]),
  tool("write_file", "Write a text file (creates folders). mode: rewrite or append.",
    { path: S(), content: S(), mode: { type: "string", enum: ["rewrite", "append"] } }, ["path", "content"]),
  tool("edit_block", "Replace an exact text block in a file. Fails without changing the file if the match count differs.",
    { path: S(), old_text: S(), new_text: S(), expected_replacements: I("Default 1") }, ["path", "old_text", "new_text"]),
  tool("read_multiple_files", "Read up to 20 text files in one call.",
    { paths: { type: "array", items: { type: "string" } }, max_chars_per_file: I() }, ["paths"]),
  tool("list_directory", "Compact folder listing. depth 1-3.", { path: S(), depth: I() }, ["path"]),
  tool("search_files", "Search files by name pattern and/or text content.",
    { path: S(), name_glob: S("e.g. *.txt"), contains: S(), max_results: I() }, ["path"]),
];

const WT = S("Optional unique part of a window title: the returned screenshot shows only that window");
const X = I("x in pixels on the LAST screenshot"), Y = I("y in pixels on the LAST screenshot");
const BTN = { type: "string", enum: ["left", "right", "middle"] };
const SCREEN = [
  tool("screen_info", "Size of the whole desktop."),
  tool("list_windows", "List visible window titles and positions."),
  tool("get_screenshot", "See the desktop, or one window. Call this before using the mouse.",
    { width: I("Max image width 320-1920, default 1024"), window_title: S("Optional unique part of a window title") }),
  tool("focus_window", "Bring a window to the front. Returns a new screenshot.", { window_title: S() }, ["window_title"]),
  tool("mouse_move", "Move the mouse. Returns a new screenshot.", { x: X, y: Y, window_title: WT }, ["x", "y"]),
  tool("mouse_click", "Click. count 2 double-clicks. Returns a new screenshot.",
    { x: X, y: Y, button: BTN, count: I("1 or 2"), window_title: WT }, ["x", "y"]),
  tool("mouse_drag", "Drag from x,y to end_x,end_y. Returns a new screenshot.",
    { x: X, y: Y, end_x: X, end_y: Y, button: BTN, steps: I("2-80"), window_title: WT }, ["x", "y", "end_x", "end_y"]),
  tool("mouse_scroll", "Scroll at the mouse position (positive up, negative down; 120 = one notch). Returns a new screenshot.",
    { delta: I(), window_title: WT }, ["delta"]),
  tool("type_text", "Type text into the focused field. Check the focus first. Returns a new screenshot.",
    { text: S(), window_title: WT }, ["text"]),
  tool("press_key", "Press a key or combination such as Enter, F5, Ctrl+A. Returns a new screenshot.",
    { key: S(), window_title: WT }, ["key"]),
];

export function runLocalMcp(handlers, version) {
  // stdout carries protocol messages only.
  console.log = console.error;
  const tools = process.platform === "win32" ? [...BASE, ...SCREEN] : BASE;
  const names = new Set(tools.map((t) => t.name));
  const screenNames = new Set(SCREEN.map((t) => t.name));
  const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
  let shot = null;                    // last screenshot: image size + real screen area
  let screenQueue = Promise.resolve(); // one screen action at a time

  // Screenshots are scaled down; turn screenshot pixels into real screen pixels.
  const toScreen = (a) => {
    if (a.x === undefined) return a;
    if (!shot) throw new Error("Take a screenshot with get_screenshot first, then use x,y from that image.");
    const { width, height, screen } = shot;
    const out = { ...a };
    for (const [k, size, from, span] of [["x", width, screen.x, screen.width], ["y", height, screen.y, screen.height],
      ["end_x", width, screen.x, screen.width], ["end_y", height, screen.y, screen.height]]) {
      if (a[k] === undefined) continue;
      const v = Number(a[k]);
      if (!Number.isFinite(v) || v < 0 || v >= size) throw new Error(`${k}=${a[k]} is outside the last screenshot (${width}x${height}).`);
      out[k] = Math.min(from + span - 1, from + Math.floor(((v + 0.5) * span) / size));
    }
    return out;
  };

  const exec = async (name, args) => {
    const r = await handlers[name](screenNames.has(name) ? toScreen(args) : args);
    const s = r?.screenshot?.data ? r.screenshot : r?.data && r?.mimeType ? r : null;
    if (!s) return [{ type: "text", text: typeof r === "string" ? r : JSON.stringify(r) }];
    shot = { width: s.width, height: s.height, screen: s.screen };
    return [
      { type: "text", text: `${r.result ? r.result + ". " : ""}Screenshot is ${s.width}x${s.height}. Use its pixels for x,y.` },
      { type: "image", mimeType: s.mimeType, data: s.data },
    ];
  };

  const call = async ({ name, arguments: args } = {}) => {
    try {
      if (!names.has(name)) throw new Error(`Unknown tool ${name}`);
      const a = Object.fromEntries(Object.entries(args || {}).filter(([, v]) => v !== null));
      const need = tools.find((t) => t.name === name).inputSchema.required.filter((k) => a[k] === undefined);
      if (need.length) throw new Error(`Missing: ${need.join(", ")}`);
      if (!screenNames.has(name)) return { content: await exec(name, a) };
      const job = screenQueue.then(() => exec(name, a));
      screenQueue = job.catch(() => {});
      return { content: await job };
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: String(e?.message || e) }] };
    }
  };

  const handle = async (m) => {
    if (!m || typeof m !== "object" || m.id === undefined || !m.method) return;
    const ok = (result) => send({ jsonrpc: "2.0", id: m.id, result });
    if (m.method === "initialize") {
      const want = m.params?.protocolVersion;
      return ok({
        protocolVersion: VERSIONS.includes(want) ? want : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "gd-link-local", version },
      });
    }
    if (m.method === "ping") return ok({});
    if (m.method === "tools/list") return ok({ tools });
    if (m.method === "tools/call") return ok(await call(m.params));
    send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } });
  };

  const active = new Set();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let m;
    try { m = JSON.parse(line); } catch { return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
    const p = handle(m).finally(() => active.delete(p));
    active.add(p);
  });
  // The app closed: finish what is running, then exit.
  rl.on("close", async () => { await Promise.allSettled(active); process.stdout.write("", () => process.exit(0)); });
  process.stdout.on("error", () => process.exit(0));
  console.error(`GD Link ${version} local mode: ${tools.length} tools, this PC only.`);
}
