// GD Link - Chrome bridge.
// Hosts the exact same localhost socket the "GideonDev Commander Bridge" Chrome
// extension already speaks, so the extension connects unchanged:
//
//   Friday/Monday -> hub -> GD Link agent -> 127.0.0.1:8766 -> Chrome extension -> real Chrome
//
// Security: listens on 127.0.0.1 only, Host must be localhost, Origin must be
// chrome-extension://, and the extension must present the pairing token.
import net from "node:net";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC11B65";
const MAX_MSG = 64 * 1024 * 1024;
const PORT = Number(process.env.GDLINK_BROWSER_PORT || 8766);
// Must match chrome-extension/pair.json that the installed extension was loaded with.
const TOKEN_FILE = path.join(os.homedir(), ".gd-link", "browser-pair.json");
let TOKEN = process.env.GDLINK_BROWSER_TOKEN || "";
try {
  const j = JSON.parse(await fs.readFile(TOKEN_FILE, "utf8"));
  if (j.token) TOKEN = j.token;
} catch {}

const eq = (a, b) => {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
};
const log = (m) => console.log(new Date().toLocaleTimeString() + " browser bridge: " + m);

// ---------- WebSocket transport ----------
class WsConn {
  constructor(sock) {
    this.sock = sock; this.version = "?"; this.alive = true;
    this.buf = Buffer.alloc(0); this.parts = []; this.onJson = null;
  }
  frame(data, op) {
    const n = data.length;
    let hdr;
    if (n < 126) hdr = Buffer.from([0x80 | op, n]);
    else if (n < 65536) { hdr = Buffer.alloc(4); hdr[0] = 0x80 | op; hdr[1] = 126; hdr.writeUInt16BE(n, 2); }
    else { hdr = Buffer.alloc(10); hdr[0] = 0x80 | op; hdr[1] = 127; hdr.writeBigUInt64BE(BigInt(n), 2); }
    try { this.sock.write(Buffer.concat([hdr, data])); } catch {}
  }
  send(obj) { this.frame(Buffer.from(JSON.stringify(obj), "utf8"), 1); }
  feed(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = b[0] & 0x80, op = b[0] & 0x0f, masked = b[1] & 0x80;
      let ln = b[1] & 0x7f, off = 2;
      if (ln === 126) { if (b.length < 4) return; ln = b.readUInt16BE(2); off = 4; }
      else if (ln === 127) { if (b.length < 10) return; ln = Number(b.readBigUInt64BE(2)); off = 10; }
      if (ln > MAX_MSG) return this.close();
      const need = off + (masked ? 4 : 0) + ln;
      if (b.length < need) return;
      let mask = null;
      if (masked) { mask = b.subarray(off, off + 4); off += 4; }
      const data = Buffer.from(b.subarray(off, off + ln));
      this.buf = b.subarray(need);
      if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      if (op === 8) return this.close();
      if (op === 9) { this.frame(data, 10); continue; }
      if (op === 10) continue;
      this.parts.push(data);
      if (fin) {
        const msg = Buffer.concat(this.parts).toString("utf8");
        this.parts = [];
        let m; try { m = JSON.parse(msg); } catch { continue; }
        this.onJson?.(m);
      }
    }
  }
  close() { this.alive = false; try { this.sock.destroy(); } catch {} }
}

// ---------- HTTP long-poll transport (used when antivirus breaks WebSockets) ----------
class PollConn {
  constructor(version) {
    this.sid = crypto.randomBytes(9).toString("base64url");
    this.version = version; this.q = []; this.waiter = null;
    this.last = Date.now(); this.closed = false;
  }
  get alive() { return !this.closed && Date.now() - this.last < 60000; }
  send(obj) {
    if (this.waiter) { const w = this.waiter; this.waiter = null; w(obj); }
    else this.q.push(obj);
  }
  take(ms) {
    if (this.q.length) return Promise.resolve(this.q.shift());
    return new Promise((resolve) => {
      const t = setTimeout(() => { if (this.waiter === fn) this.waiter = null; resolve({ type: "idle" }); }, ms);
      const fn = (m) => { clearTimeout(t); resolve(m); };
      this.waiter = fn;
    });
  }
  close() { this.closed = true; }
}

// ---------- the bridge ----------
class Bridge {
  constructor() { this.conn = null; this.pending = new Map(); this.ids = 0; this.error = ""; }

  notConnected() {
    return "Chrome extension is not connected" + (this.error ? ` (${this.error})` : "") +
      ". On that PC: make sure Chrome is running and the GideonDev Commander Bridge extension switch is ON " +
      "(chrome://extensions -> Developer mode -> Load unpacked, if it is missing).";
  }

  setConn(c, mode) {
    const old = this.conn; this.conn = c;
    if (old && old !== c) old.close();
    log(`Chrome extension v${c.version} connected (${mode})`);
  }

  resolve(m) {
    const p = this.pending.get(m.id);
    if (p) { this.pending.delete(m.id); p(m); }
  }

  failPending(why) {
    for (const [id, p] of this.pending) { this.pending.delete(id); p({ ok: false, error: why }); }
  }

  call(cmd, args = {}, timeout = 45) {
    const c = this.conn;
    if (!c || !c.alive) return Promise.reject(new Error(this.notConnected()));
    const id = ++this.ids;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Chrome extension didn't answer '${cmd}' within ${timeout}s`));
      }, timeout * 1000);
      this.pending.set(id, (m) => {
        clearTimeout(t);
        if (m.ok) resolve(m.data);
        else reject(new Error(m.error || `browser ${cmd} failed`));
      });
      try { c.send({ type: "cmd", id, cmd, args }); }
      catch (e) { clearTimeout(t); this.pending.delete(id); reject(e); }
    });
  }

  start() {
    const srv = net.createServer({ allowHalfOpen: false }, (s) => this.client(s));
    srv.on("error", (e) => {
      this.error = `port ${PORT} unavailable: ${e.code || e.message}` +
        (e.code === "EADDRINUSE" ? " (another program is using it)" : "");
      log(this.error + " - retrying in 10s");
      setTimeout(() => { try { srv.close(); } catch {} ; srv.listen(PORT, "127.0.0.1"); }, 10000).unref?.();
    });
    srv.on("listening", () => { this.error = ""; log(`listening on 127.0.0.1:${PORT} for the Chrome extension`); });
    srv.listen(PORT, "127.0.0.1");
    this.srv = srv;
  }

  httpReply(s, code, obj) {
    const body = Buffer.from(JSON.stringify(obj), "utf8");
    const reason = { 200: "OK", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found" }[code] || "OK";
    try {
      s.write(`HTTP/1.1 ${code} ${reason}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n` +
        `Content-Length: ${body.length}\r\nConnection: close\r\n\r\n`);
      s.end(body);
    } catch {}
  }

  client(s) {
    s.setTimeout(30000, () => s.destroy());
    let raw = Buffer.alloc(0);
    const onHead = (chunk) => {
      raw = Buffer.concat([raw, chunk]);
      const cut = raw.indexOf("\r\n\r\n");
      if (cut < 0) { if (raw.length > 16384) s.destroy(); return; }
      s.off("data", onHead);
      const head = raw.subarray(0, cut).toString("latin1").split("\r\n");
      const rest = raw.subarray(cut + 4);
      const h = {};
      for (const line of head.slice(1)) {
        const i = line.indexOf(":");
        if (i > 0) h[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
      }
      const host = (h.host || "").split(":")[0];
      const origin = h.origin || "";
      if (!["127.0.0.1", "localhost"].includes(host) || (origin && !origin.startsWith("chrome-extension://"))) {
        log("turned away a non-extension request");
        return this.httpReply(s, 403, { error: "forbidden" });
      }
      if ((h.upgrade || "").toLowerCase() !== "websocket") return this.poll(s, head[0], h, rest);
      if (!origin || !h["sec-websocket-key"]) return this.httpReply(s, 403, { error: "forbidden" });

      const accept = crypto.createHash("sha1").update(h["sec-websocket-key"] + GUID).digest("base64");
      s.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
      s.setTimeout(90000, () => s.destroy());   // the extension pings every 20s

      const conn = new WsConn(s);
      let greeted = false;
      conn.onJson = (m) => {
        if (!greeted) {
          if (m.type !== "hello" || !eq(m.token, TOKEN)) {
            conn.send({ type: "error", error: "Bad pairing token - reload the extension from the Commander folder." });
            log("rejected an extension (bad pairing token)");
            return conn.close();
          }
          greeted = true;
          conn.version = String(m.version ?? "?");
          this.setConn(conn, "WebSocket");
          return conn.send({ type: "welcome" });
        }
        if (m.type === "result") this.resolve(m);
        else if (m.type === "ping") conn.send({ type: "pong" });
      };
      s.on("data", (c) => conn.feed(c));
      const bye = () => {
        conn.alive = false;
        if (this.conn === conn) {
          this.conn = null;
          log("Chrome extension disconnected");
          this.failPending("Chrome extension disconnected mid-command");
        }
      };
      s.on("close", bye);
      s.on("error", bye);
      if (rest.length) conn.feed(rest);
    };
    s.on("data", onHead);
    s.on("error", () => {});
  }

  async poll(s, req, h, rest) {
    const [method, target = ""] = req.split(" ");
    const p = target.split("?")[0];
    if (!eq(h["x-gdc-token"], TOKEN))
      return this.httpReply(s, 401, { type: "error", error: "Bad pairing token - reload the extension." });

    const n = Number(h["content-length"] || 0);
    if (n > MAX_MSG) return s.destroy();
    let body = rest;
    if (body.length < n) {
      body = await new Promise((resolve) => {
        const chunks = [body];
        let have = body.length;
        const on = (c) => { chunks.push(c); have += c.length; if (have >= n) { s.off("data", on); resolve(Buffer.concat(chunks)); } };
        s.on("data", on);
        setTimeout(() => { s.off("data", on); resolve(Buffer.concat(chunks)); }, 20000);
      });
    }
    const parse = () => { try { return JSON.parse(body.toString("utf8") || "{}"); } catch { return {}; } };

    if (method === "POST" && p === "/hello") {
      const c = new PollConn(String(parse().version ?? "?"));
      this.setConn(c, "HTTP mode");
      return this.httpReply(s, 200, { type: "welcome", session: c.sid });
    }
    const c = this.conn;
    if (!(c instanceof PollConn) || c.closed || !eq(h["x-gdc-session"], c.sid))
      return this.httpReply(s, 200, { type: "rehello" });
    c.last = Date.now();

    if (method === "GET" && p === "/poll") {
      const m = await c.take(25000);
      c.last = Date.now();
      if (s.destroyed) { if (m.type === "cmd") c.q.push(m); return; }   // keep the command if Chrome went away
      return this.httpReply(s, 200, m);
    }
    if (method === "POST" && p === "/result") {
      this.resolve(parse());
      return this.httpReply(s, 200, { ok: true });
    }
    return this.httpReply(s, 404, { error: "not found" });
  }
}

export const bridge = new Bridge();
// started by gd-link.mjs once it owns the single-instance lock

// ---------- tools the hub can call ----------
// name -> [extension command, timeout seconds]
const CMDS = {
  browser_status: ["status", 10],
  browser_tabs: ["tabs", 10],
  browser_open: ["open", 45],
  browser_navigate: ["navigate", 45],
  browser_inspect: ["inspect", 45],
  browser_read_text: ["read_text", 30],
  browser_click: ["click", 45],
  browser_type: ["type", 45],
  browser_key: ["key", 45],
  browser_select: ["select", 45],
  browser_scroll: ["scroll", 30],
  browser_screenshot: ["screenshot", 30],
  browser_wait: ["wait", 40],
  browser_eval: ["eval", 45],
  browser_batch: ["batch", 120],
};

// The extension answers either a plain value, or {text, image} where image is base64 JPEG.
// Shape it the way the hub already unwraps screenshots: {screenshot:{data,mimeType}, result:text}.
export const browserHandlers = Object.fromEntries(
  Object.entries(CMDS).map(([name, [command, timeout]]) => [
    name,
    async (args = {}) => {
      if (name === "browser_status") {
        return bridge.conn?.alive
          ? { connected: true, mode: bridge.conn.constructor.name, version: bridge.conn.version }
          : { connected: false, message: bridge.notConnected() };
      }
      const result = await bridge.call(command, args, timeout);
      if (name === "browser_screenshot" || name === "browser_inspect" || name === "browser_open" ||
          name === "browser_navigate" || name === "browser_click" || name === "browser_type" ||
          name === "browser_key" || name === "browser_select" || name === "browser_scroll" ||
          name === "browser_batch") {
        if (result && typeof result === "object" && typeof result.image === "string") {
          return {
            result: result.text ?? "",
            screenshot: { data: result.image, mimeType: "image/jpeg" }
          };
        }
      }
      return result;
    }
  ])
);
