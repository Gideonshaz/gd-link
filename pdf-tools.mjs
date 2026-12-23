// Read, create and change PDF files. pdf-lib and unpdf are plain JavaScript, so this works on Android too.
import fs from "node:fs/promises";
import fss from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { blocks, inline, toHtml } from "./markdown.mjs";
import { replaceFile } from "./office.mjs";

const need = async (name) => { try { return await import(name); } catch (e) { throw new Error(`PDF support is not installed on this device (${name}). In the GD Link folder run: npm install`); } };

export function pageList(spec, total) {
  if (spec === undefined || spec === null || spec === "") return Array.from({ length: total }, (_, i) => i + 1);
  const out = [];
  for (const part of String(spec).split(",")) {
    const m = /^\s*(\d+)\s*(?:-\s*(\d+)?)?\s*$/.exec(part);
    if (!m) throw new Error('pages must look like "1-5" or "2,4"');
    const a = +m[1], z = part.includes("-") ? Math.min(+(m[2] || total), total) : a;
    if (a < 1 || a > total) throw new Error(`Page ${a} does not exist: the PDF has ${total} page(s).`);
    for (let i = a; i <= z; i++) out.push(i);
  }
  return out;
}
export async function readPdf(file, { pages } = {}) {
  const { getDocumentProxy, extractText } = await need("unpdf");
  const doc = await getDocumentProxy(new Uint8Array(await fs.readFile(file)), { verbosity: 0 });
  try {
    const { totalPages, text } = await extractText(doc, { mergePages: false });
    const list = pageList(pages, totalPages);
    const body = list.map((n) => `--- page ${n} ---\n${text[n - 1].trim() || "(no text on this page; it may be a scan)"}`).join("\n\n");
    return `[PDF, ${totalPages} page(s)]\n${body}`;
  } finally { await (doc.destroy?.() ?? doc.loadingTask?.destroy?.()); }
}
export async function pdfPages(file) {
  const { PDFDocument } = await need("pdf-lib");
  return (await PDFDocument.load(await fs.readFile(file), { ignoreEncryption: true, updateMetadata: false })).getPageCount();
}

function browser() {
  const env = process.env, tail = ["Microsoft\\Edge\\Application\\msedge.exe", "Google\\Chrome\\Application\\chrome.exe"];
  const list = process.env.GDLINK_PDF_BROWSER ? [process.env.GDLINK_PDF_BROWSER]
    : process.platform === "win32" ? [env["ProgramFiles(x86)"], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean).flatMap((d) => tail.map((t) => path.join(d, t)))
    : process.platform === "darwin" ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
    : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return list.find((f) => fss.existsSync(f));
}
async function viaBrowser(exe, md, base) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gdl-pdf-"));
  try {
    const src = path.join(dir, "in.html"), out = path.join(dir, "out.pdf");
    const html = /^\s*(<!doctype|<html)/i.test(md) ? md : toHtml(md);
    await fs.writeFile(src, html.replace(/(<meta charset[^>]*>|<head[^>]*>)/i, `$1<base href="${pathToFileURL(base + path.sep)}">`));
    let failed = null;
    await new Promise((resolve) => execFile(exe, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []), `--user-data-dir=${path.join(dir, "profile")}`, "--no-pdf-header-footer", `--print-to-pdf=${out}`, pathToFileURL(src).href],
      { windowsHide: true, timeout: 40000 }, (e) => { failed = e; resolve(); }));
    // On Windows the program returns at once and the file follows a moment later.
    for (let i = 0; i < (failed ? 1 : 150); i++) {
      const b = await fs.readFile(out).catch(() => null);
      if (b?.subarray(-32).includes("%%EOF")) return b;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw failed || new Error("no PDF made");
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {}); }
}

// Plain layout for devices without Edge or Chrome (such as the phone).
async function viaPdfLib(md) {
  const { PDFDocument, StandardFonts, rgb } = await need("pdf-lib");
  const doc = await PDFDocument.create();
  const F = {};
  for (const [k, n] of Object.entries({ r: "Helvetica", b: "HelveticaBold", i: "HelveticaOblique", bi: "HelveticaBoldOblique", c: "Courier" })) F[k] = await doc.embedFont(StandardFonts[n]);
  const chars = new Set(F.r.getCharacterSet());
  let lost = 0;
  const safe = (s) => [...s.replace(/\t/g, "    ")].map((c) => { if (chars.has(c.codePointAt(0))) return c; lost++; return "?"; }).join("");
  const W = 595.28, H = 841.89, M = 56;
  let page, y;
  const add = () => { page = doc.addPage([W, H]); y = H - M; };
  const room = (h) => { if (y - h < M) add(); };
  add();
  const wrap = (runs, size, width) => {
    const lines = [[]];
    let x = 0;
    for (const r of runs) {
      const f = r.code ? F.c : F[(r.b ? "b" : "") + (r.i ? "i" : "")] || F.r;
      for (let w of safe(r.text).match(/\s+|\S+/g) || []) {
        while (w) {
          let part = w, len = f.widthOfTextAtSize(part, size);
          if (x + len > width && x > 0) { if (/^\s/.test(w)) { w = ""; lines.push([]); x = 0; continue; } lines.push([]); x = 0; }
          if (len > width) { let n = part.length; while (n > 1 && f.widthOfTextAtSize(part.slice(0, n), size) > width) n--; part = part.slice(0, n); len = f.widthOfTextAtSize(part, size); }
          if (!(x === 0 && /^\s+$/.test(part) && lines.length > 1)) { lines.at(-1).push({ t: part, f, x }); x += len; }
          w = w.slice(part.length);
        }
      }
    }
    return lines;
  };
  const draw = (lines, x, size) => { for (const l of lines) { room(size * 1.4); y -= size * 1.4; for (const p of l) page.drawText(p.t, { x: x + p.x, y: y + size * 0.3, size, font: p.f }); } };
  for (const b of blocks(md)) {
    if (b.type === "break") { add(); continue; }
    if (b.type === "hr") { room(16); y -= 8; page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: rgb(0.7, 0.7, 0.7) }); y -= 8; continue; }
    if (b.type === "h") { const s = [20, 15, 12.5, 11.5, 11, 11][b.level - 1]; room(s * 3); if (y < H - M) y -= s * 0.6; draw(wrap(inline(b.text).map((r) => ({ ...r, b: true })), s, W - 2 * M), M, s); y -= 5; continue; }
    if (b.type === "li") { const x = M + 12 + b.depth * 16; room(15.4); const top = y; const l = wrap(inline(b.text), 11, W - M - x - 12); page.drawText(b.num ? b.num + "." : "•", { x: x - (b.num ? 6 : 0), y: top - 11 * 1.4 + 3.3, size: 11, font: F.r }); draw(l, x + 12, 11); y -= 3; continue; }
    if (b.type === "code") { for (const l of b.text.split("\n")) draw(wrap([{ text: l, code: true }], 9, W - 2 * M), M, 9); y -= 8; continue; }
    if (b.type === "table") {
      const n = Math.max(...b.rows.map((r) => r.length)), cw = (W - 2 * M) / n;
      b.rows.forEach((r, i) => {
        const cells = Array.from({ length: n }, (_, c) => wrap(inline(r[c] || "").map((x) => (i ? x : { ...x, b: true })), 10, cw - 10));
        const h = Math.max(...cells.map((c) => c.length)) * 14 + 6;
        room(Math.min(h, H - 2 * M));
        const top = y;
        cells.forEach((c, k) => { page.drawRectangle({ x: M + k * cw, y: top - h, width: cw, height: h, borderWidth: 0.6, borderColor: rgb(0.75, 0.75, 0.75), ...(i ? {} : { color: rgb(0.93, 0.93, 0.93) }) }); c.forEach((l, q) => l.forEach((p) => page.drawText(p.t, { x: M + k * cw + 5 + p.x, y: top - 14 * (q + 1), size: 10, font: p.f }))); });
        y = top - h;
      });
      y -= 10; continue;
    }
    draw(wrap(inline(b.type === "html" ? b.text.replace(/<[^>]+>/g, " ").trim() : b.text), 11, W - 2 * M), M, 11); y -= 8;
  }
  return { bytes: Buffer.from(await doc.save()), lost };
}
async function render(md, base) {
  if (typeof md !== "string" || !md.trim()) throw new Error("content must be Markdown text");
  const exe = browser();
  if (exe) { try { return { bytes: await viaBrowser(exe, md, base), lost: 0 }; } catch { /* fall back to the plain layout */ } }
  if (/^\s*(<!doctype|<html)/i.test(md)) throw new Error("A full HTML page needs Edge or Chrome on this device. Send Markdown instead.");
  return viaPdfLib(md);
}

export async function writePdf({ path: file, content, operations, output_path }) {
  if ((content === undefined) === (operations === undefined)) throw new Error("Give either content (to create a PDF) or operations (to change one)");
  const target = path.resolve(output_path || file), base = path.dirname(path.resolve(file));
  await fs.mkdir(path.dirname(target), { recursive: true });
  let lost = 0;
  if (content !== undefined) {
    const r = await render(content, base);
    await replaceFile(target, r.bytes);
    lost = r.lost;
  } else {
    if (!Array.isArray(operations) || !operations.length) throw new Error("operations must be a list");
    if (!output_path || target === path.resolve(file)) throw new Error("To change a PDF give output_path, a new file name. The original is kept.");
    const { PDFDocument } = await need("pdf-lib");
    const doc = await PDFDocument.load(await fs.readFile(file));
    for (const o of operations) {
      const total = doc.getPageCount();
      if (o.type === "delete") {
        if (!o.pages) throw new Error('delete needs pages, e.g. "2" or "3-4"');
        const list = [...new Set(pageList(o.pages, total))].sort((a, b) => b - a);
        if (list.length === total) throw new Error("That would delete every page.");
        for (const n of list) doc.removePage(n - 1);
      } else if (o.type === "insert") {
        const at = o.before_page === undefined ? total : Number(o.before_page) - 1;
        if (!Number.isInteger(at) || at < 0 || at > total) throw new Error(`before_page must be 1 to ${total + 1}`);
        let bytes;
        if (o.source_pdf) bytes = await fs.readFile(o.source_pdf);
        else { const r = await render(o.content, base); bytes = r.bytes; lost += r.lost; }
        const src = await PDFDocument.load(bytes);
        const pages = await doc.copyPages(src, pageList(o.source_pages, src.getPageCount()).map((n) => n - 1));
        pages.forEach((p, i) => doc.insertPage(at + i, p));
      } else throw new Error('operation type must be "delete" or "insert"');
    }
    await replaceFile(target, Buffer.from(await doc.save()));
  }
  return `Wrote ${target} (${await pdfPages(target)} page(s), ${(await fs.stat(target)).size} bytes)${lost ? `. ${lost} character(s) such as emoji or Chinese could not be shown and became "?", because Edge or Chrome was not available here.` : ""}`;
}
