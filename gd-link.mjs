#!/usr/bin/env node
import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import {bridge, browserHandlers} from "./browser-bridge.mjs";
import {runLocalMcp} from "./local-mcp.mjs";
import {makeHandlers, stopAllSessions, VERSION} from "./handlers.mjs";
import {runTool} from "./history.mjs";

const DEFAULT_HUB = "https://gd-link.gideon-shaz.workers.dev";
const DIR = path.join(os.homedir(), ".gd-link");
const CFG = path.join(DIR, "config.json");
const WIN = process.platform === "win32";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- tools the hub can call ----------
const handlers = { ...browserHandlers, ...makeHandlers({ stop: () => stop() }) };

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
  stopAllSessions();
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
  const ws = new WebSocket(`${cfg.hub.replace(/^http/, "ws")}/api/device/ws?id=${cfg.deviceId}&secret=${cfg.secret}&platform=${process.platform}&version=${VERSION}`);
  activeWs = ws;
  let timer;
  ws.onopen = () => {
    if (stopping) { ws.close(1000, "Stopped by user"); return; }
    console.log(new Date().toLocaleTimeString() + " connected as " + cfg.name + " (GD Link " + VERSION + ")");
    backoff = 1000;
    publishStatus("connected");
    timer = setInterval(() => { try { ws.send("ping"); } catch {} }, 30000);
  };
  ws.onmessage = async (ev) => {
    if (stopping || ev.data === "pong") return;
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m.id === undefined) return;
    // Answer on the newest connection: a slow tool may finish after a reconnect.
    const reply = (o) => { const w = ws.readyState === WebSocket.OPEN ? ws : activeWs; try { w?.send(JSON.stringify({ id: m.id, ...o })); } catch {} };
    try { reply({ ok: true, result: await runTool(handlers, m.op, m.args || {}) }); }
    catch (e) { reply({ ok: false, error: String(e?.message || e) }); }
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
  runLocalMcp(makeHandlers({ stop: () => process.exit(0) }), VERSION);
  process.once("exit", stopAllSessions);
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
