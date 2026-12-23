// Per-device settings in ~/.gd-link/settings.json. No secrets here (those stay in config.json).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DIR = path.join(os.homedir(), ".gd-link");
export const FILE = path.join(DIR, "settings.json");
const DEFAULTS = { shell: null, maxOutput: 20000, readLines: 300, history: true, blockedCommands: [], allowedDirectories: [] };
let cache = null, stamp = -1;

const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : []);
export function settings() {
  let m = 0;
  try { m = fs.statSync(FILE).mtimeMs; } catch {}
  if (cache && m === stamp) return cache;
  let raw = {};
  if (m) {
    // A broken file must not silently switch the limits off.
    try { raw = JSON.parse(fs.readFileSync(FILE, "utf8").replace(/^\uFEFF/, "")); }
    catch { throw new Error(`GD Link settings file is not valid JSON: ${FILE}`); }
  }
  const s = { ...DEFAULTS, ...raw };
  s.blockedCommands = strings(s.blockedCommands);
  s.allowedDirectories = strings(s.allowedDirectories);
  s.maxOutput = Math.min(Math.max(Number(s.maxOutput) || 20000, 1000), 200000);
  s.readLines = Math.min(Math.max(Number(s.readLines) || 300, 10), 10000);
  stamp = m;
  return (cache = s);
}

export async function getConfig() { return { file: FILE, ...settings() }; }

export async function setConfigValue({ key, value }) {
  if (!(key in DEFAULTS)) throw new Error("Unknown setting. Use: " + Object.keys(DEFAULTS).join(", "));
  const cur = settings();
  if (typeof value === "string" && key !== "shell") { try { value = JSON.parse(value); } catch {} }
  if (key === "shell" && value !== null && typeof value !== "string") throw new Error("shell must be a program name, or null for the default");
  if (key === "maxOutput" || key === "readLines") { value = Number(value); if (!Number.isInteger(value)) throw new Error(key + " must be a whole number"); }
  if (key === "history" && typeof value !== "boolean") throw new Error("history must be true or false");
  if (key === "blockedCommands" || key === "allowedDirectories") {
    if (typeof value === "string") value = [value];
    if (!Array.isArray(value) || value.some((x) => typeof x !== "string" || !x.trim())) throw new Error(key + " must be a list of text values");
    // An AI may add a limit but never lift one: the owner does that by editing the file.
    const old = cur[key];
    const looser = key === "blockedCommands" ? old.some((x) => !value.includes(x))
      : old.length > 0 && (!value.length || value.some((x) => !old.some((o) => inside(path.resolve(x), path.resolve(o)))));
    if (looser) throw new Error(`Loosening ${key} has to be done by the owner, by editing ${FILE} on the device.`);
  }
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(FILE, "utf8").replace(/^\uFEFF/, "")); } catch {}
  raw[key] = value;
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(raw, null, 2));
  cache = null;
  return { saved: key, ...(await getConfig()) };
}

export function inside(p, root) {
  const r = path.relative(root, p);
  return r === "" || (!r.startsWith(".." + path.sep) && r !== ".." && !path.isAbsolute(r));
}
const real = (p) => {
  // Follow links on the part that exists, so a link can't lead outside an allowed folder.
  let cur = path.resolve(p), rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest); }
    catch { const up = path.dirname(cur); if (up === cur) return path.resolve(p); rest.unshift(path.basename(cur)); cur = up; }
  }
};
export function checkPaths(args) {
  const roots = settings().allowedDirectories;
  if (!roots.length) return;
  const list = [args.path, args.source, args.destination, args.output_path, args.save_to, ...(Array.isArray(args.paths) ? args.paths : []),
    ...(Array.isArray(args.operations) ? args.operations.map((o) => o?.source_pdf) : [])].filter((x) => typeof x === "string" && !/^https?:\/\//i.test(x));
  for (const p of list) {
    if (!roots.some((r) => inside(real(p), real(r)))) throw new Error(`${p} is outside the folders allowed in this device's GD Link settings.`);
  }
}
