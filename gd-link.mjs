#!/usr/bin/env node
import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import {editBlock, readMultipleFiles} from "./file-tools.mjs";
import {captureScreen, screenInfo, listWindows, focusWindow, mouseMove, mouseClick, mouseDrag, mouseScroll, typeText, pressKey} from "./screen-tools.mjs";
import net from "node:net";
import {bridge, browserHandlers} from "./browser-bridge.mjs";
import {runLocalMcp} from "./local-mcp.mjs";

const DEFAULT_HUB = "https://gd-link.gideon-shaz.workers.dev";
const DIR = path.join(os.homedir(), ".gd-link");
const CFG = path.join(DIR, "config.json");
const CAP = 20000;
const WIN = process.platform === "win32";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cap = (s) => (s.length > CAP ? s.slice(0, CAP) + `\n...[truncated ${s.length - CAP} chars]` : s);

// ---------- tools the hub can call ----------
const handlers = {
  ...browserHandlers,
  edit_block: editBlock,
  read_multiple_files: readMultipleFiles,
  get_screenshot: captureScreen,
  screen_info: screenInfo,
  list_windows: listWindows,
  focus_window: focusWindow,
  mouse_move: mouseMove,
  mouse_click: mouseClick,
  mouse_drag: mouseDrag,
  mouse_scroll: mouseScroll,
  type_text: typeText,
  press_key: pressKey,
  run_command: ({ command, cwd, timeout = 60 }) =>
    new Promise((resolve) => {
      const p = spawn(
        WIN ? "powershell.exe" : "bash",
        WIN ? ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " + command] : ["-c", command],
        { cwd: cwd || undefined, windowsHide: true }
      );
      let out = "";
      const add = (d) => { if (out.length < CAP * 2) out += d; };
      p.stdout.on("data", add);
      p.stderr.on("data", add);
      const t = setTimeout(() => {
        out += `\n[timed out after ${timeout}s]`;
        if (WIN) spawn("taskkill", ["/pid", String(p.pid), "/T", "/F"], { windowsHide: true });
        else p.kill("SIGKILL");
      }, timeout * 1000);
      p.on("close", (code) => { clearTimeout(t); resolve(cap(`[exit ${code}]\n` + out)); });
      p.on("error", (e) => { clearTimeout(t); resolve("spawn error: " + e.message); });
    }),

  async read_file({ path: f, offset = 1, limit = 300 }) {
    const lines = (await fs.readFile(f, "utf8")).split(/\r?\n/);
    const part = offset < 0 ? lines.slice(offset) : lines.slice(Math.max(offset - 1, 0), Math.max(offset - 1, 0) + limit);
    return cap(part.join("\n"));
  },

  async write_file({ path: f, content, mode = "rewrite" }) {
    await fs.mkdir(path.dirname(path.resolve(f)), { recursive: true });
    await (mode === "append" ? fs.appendFile : fs.writeFile)(f, content, "utf8");
    return `Wrote ${Buffer.byteLength(content)} bytes to ${path.resolve(f)}`;
  },

  async list_directory({ path: root, depth = 1 }) {
    const out = [];
    const walk = async (dir, d, pre) => {
      let items;
      try { items = await fs.readdir(dir, { withFileTypes: true }); } catch (e) { out.push(pre + `[${e.code}] ${dir}`); return; }
      for (const it of items) {
        if (it.isDirectory()) {
          out.push(`${pre}d ${it.name}/`);
          if (d < Math.min(depth, 3)) await walk(path.join(dir, it.name), d + 1, pre + "  ");
        } else {
          let size = "";
          try { size = " " + (await fs.stat(path.join(dir, it.name))).size; } catch {}
          out.push(`${pre}${it.name}${size}`);
        }
      }
    };
    await walk(root, 1, "");
    return cap(out.join("\n"));
  },

  async search_files({ path: root, name_glob = "*", contains, max_results = 50 }) {
    const re = new RegExp("^" + name_glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i");
    const needle = contains ? contains.toLowerCase() : null;
    const hits = [];
    const walk = async (dir) => {
      if (hits.length >= max_results) return;
      let items;
      try { items = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const it of items) {
        if (hits.length >= max_results) return;
        const full = path.join(dir, it.name);
        if (it.isDirectory()) { await walk(full); continue; }
        if (!re.test(it.name)) continue;
        if (needle) {
          try {
            if ((await fs.stat(full)).size > 2e6) continue;
            if (!(await fs.readFile(full, "utf8")).toLowerCase().includes(needle)) continue;
          } catch { continue; }
        }
        hits.push(full);
      }
    };
    await walk(root);
    return hits.length ? hits.join("\n") : "No matches.";
  },
};

// ---------- pairing ----------
async function loadCfg() {
  try { return JSON.parse(await fs.readFile(CFG, "utf8")); } catch { return null; }
}
async function pair(hub) {
  const r = await (await fetch(hub + "/api/device/start", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: process.env.GDLINK_NAME || os.hostname() }),
  })).json();
  console.log("\nGD Link - open this link, log in, and approve this PC:\n\n  " + r.link + "\n\nWaiting for approval...");
  for (let i = 0; i < 450; i++) {
    await sleep(2000);
    const p = await (await fetch(`${hub}/api/device/poll?code=${r.code}`)).json();
    if (p.status === "approved") {
      const cfg = { hub, deviceId: p.deviceId, secret: p.secret, name: p.name };
      await fs.mkdir(DIR, { recursive: true });
      await fs.writeFile(CFG, JSON.stringify(cfg, null, 2));
      console.log("Approved. This PC is now linked as: " + p.name);
      return cfg;
    }
    if (p.status === "expired") break;
  }
  throw new Error("Link expired. Run the command again.");
}

// ---------- connection ----------
let backoff = 1000;
let stopping = false;
let activeWs = null;
let retryTimer = null;
const statusFile = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/, "")), "connection-status.json");
function publishStatus(state) {
  fs.writeFile(statusFile, JSON.stringify({ state, updatedAt: Date.now(), pid: process.pid })).catch(() => {});
}
function stop() {
  if (stopping) return;
  stopping = true;
  clearTimeout(retryTimer);
  console.log("\nGD Link: disconnecting...");
  publishStatus("stopped");
  if (activeWs?.readyState === WebSocket.OPEN) {
    activeWs.close(1000, "Stopped by user");
    setTimeout(() => process.exit(0), 1000);
  } else {
    process.exit(0);
  }
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
function connect(cfg) {
  if (stopping) return;
  publishStatus("connecting");
  const ws = new WebSocket(`${cfg.hub.replace(/^http/, "ws")}/api/device/ws?id=${cfg.deviceId}&secret=${cfg.secret}&platform=${process.platform}`);
  activeWs = ws;
  let timer;
  ws.onopen = () => {
    if (stopping) { ws.close(1000, "Stopped by user"); return; }
    console.log(new Date().toLocaleTimeString() + " connected as " + cfg.name);
    backoff = 1000;
    publishStatus("connected");
    timer = setInterval(() => { try { ws.send("ping"); } catch {} }, 30000);
  };
  ws.onmessage = async (ev) => {
    if (stopping || ev.data === "pong") return;
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m.id === undefined) return;
    try {
      if (!handlers[m.op]) throw new Error("Unknown op " + m.op);
      ws.send(JSON.stringify({ id: m.id, ok: true, result: await handlers[m.op](m.args || {}) }));
    } catch (e) {
      ws.send(JSON.stringify({ id: m.id, ok: false, error: String(e.message || e) }));
    }
  };
  ws.onclose = (e) => {
    console.log(new Date().toLocaleTimeString() + " disconnected (" + e.code + " " + (e.reason || "no reason") + ")");
    clearInterval(timer);
    if (activeWs === ws) activeWs = null;
    if (stopping) return;
    publishStatus("disconnected");
    if (e.reason === "replaced") {
      // Another copy signed in as this PC. Don't fight it at 1s intervals.
      backoff = 30000;
      console.log("Another GD Link is running as " + cfg.name + " - close the extra one. Retrying in 30s.");
    }
    retryTimer = setTimeout(() => connect(cfg), backoff);
    backoff = Math.min(backoff * 2, 30000);
  };
  ws.onerror = () => {};
}

// ---------- one agent per PC ----------
// The OS drops the pipe/socket when the owner dies, so there is no stale lock on Windows.
async function acquireLock(cfg) {
  const id = String(cfg.deviceId).replace(/[^\w-]/g, "");
  const addr = WIN ? `\\\\.\\pipe\\gd-link-${id}` : path.join(DIR, `agent-${id}.sock`);
  const listen = () => new Promise((resolve) => {
    const s = net.createServer((c) => c.destroy());
    s.on("error", (e) => resolve(e.code || "ERR"));
    s.listen(addr, () => { s.unref(); resolve(null); });
  });
  let err = await listen();
  if (!WIN && err === "EADDRINUSE") {
    const alive = await new Promise((resolve) => {
      const c = net.connect(addr, () => { c.destroy(); resolve(true); });
      c.on("error", () => resolve(false));
    });
    if (!alive) { await fs.rm(addr, { force: true }); err = await listen(); }
  }
  return !(err === "EADDRINUSE" || (WIN && err === "EACCES"));
}

if (process.argv.includes("--mcp")) {
  // Local mode: an AI app on this PC started us. Never touches the hub, the pairing or the lock.
  const { version } = JSON.parse((await fs.readFile(new URL("./package.json", import.meta.url), "utf8")).replace(/^\uFEFF/, ""));
  runLocalMcp(handlers, version);
} else {
  const hub = (process.env.GDLINK_HUB || DEFAULT_HUB).replace(/\/$/, "");
  let cfg = await loadCfg();
  if (cfg && process.env.GDLINK_HUB && cfg.hub !== hub) cfg = null;
  if (!cfg) cfg = await pair(hub);
  if (!(await acquireLock(cfg))) {
    console.log("GD Link is already running on this PC as " + cfg.name + " - nothing to do.");
    process.exit(0);
  }
  bridge.start();
  connect(cfg);
}
