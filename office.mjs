// Word and Excel files without any extra packages: a small zip reader/writer plus the XML inside.
import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { blocks, inline } from "./markdown.mjs";

// ---------- zip ----------
export function unzip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("This is not a valid .xlsx/.docx file (it may be an old .xls/.doc, or password-protected).");
  const files = new Map();
  let p = buf.readUInt32LE(e + 16);
  for (let i = buf.readUInt16LE(e + 10); i > 0; i--) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Damaged file.");
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), full = buf.readUInt32LE(p + 24);
    const n = buf.readUInt16LE(p + 28), x = buf.readUInt16LE(p + 30), c = buf.readUInt16LE(p + 32), at = buf.readUInt32LE(p + 42);
    if (full > 300e6) throw new Error("This file is too large to open.");
    const name = buf.toString("utf8", p + 46, p + 46 + n);
    const from = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const raw = buf.subarray(from, from + size);
    if (!name.endsWith("/")) files.set(name, method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: 300e6 }) : raw);
    p += 46 + n + x + c;
  }
  return files;
}
export function zip(files) {
  const parts = [], dir = [];
  let at = 0;
  for (const [name, data] of files) {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8"), z = zlib.deflateRawSync(raw), nm = Buffer.from(name, "utf8");
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(33, 12);
    h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(z.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nm.length, 26);
    const d = Buffer.alloc(46);
    d.writeUInt32LE(0x02014b50, 0); d.writeUInt16LE(20, 4); h.copy(d, 6, 4, 30); d.writeUInt32LE(at, 42);
    parts.push(h, nm, z); dir.push(d, nm);
    at += 30 + nm.length + z.length;
  }
  const cd = Buffer.concat(dir), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.size, 8); e.writeUInt16LE(files.size, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, cd, e]);
}
const TABLE = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

// ---------- xml ----------
const esc = (s) => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const un = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, h, d, n) => h ? String.fromCodePoint(parseInt(h, 16)) : d ? String.fromCodePoint(+d) : { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[n]);
const attr = (tag, n) => { const m = new RegExp(`(?:^|\\s)${n}="([^"]*)"`).exec(tag); return m ? un(m[1]) : undefined; };
const texts = (x) => [...x.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => un(m[1])).join("");
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// ---------- excel ----------
export const colName = (n) => { let s = ""; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const colNum = (s) => [...s.toUpperCase()].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0);
const cellRef = (r) => { const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(String(r).trim()); if (!m || +m[2] < 1 || +m[2] > 1048576 || colNum(m[1]) > 16384) throw new Error(`"${r}" is not a cell like B2`); return { c: colNum(m[1]), r: +m[2] }; };

function book(files) {
  const wb = files.get("xl/workbook.xml")?.toString("utf8");
  if (!wb) throw new Error("This is not an Excel .xlsx file.");
  const rels = new Map([...(files.get("xl/_rels/workbook.xml.rels")?.toString("utf8") || "").matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], "Id"), attr(m[0], "Target")]));
  const sheets = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => { const t = rels.get(attr(m[0], "r:id")) || ""; return { name: attr(m[0], "name"), file: t.startsWith("/") ? t.slice(1) : path.posix.join("xl", t) }; }).filter((s) => files.has(s.file) && /worksheets\//.test(s.file));
  return { wb, sheets, d1904: /date1904="(1|true)"/.test(wb) };
}
const pick = (sheets, want) => {
  if (want === undefined || want === "") return sheets[0];
  const s = sheets.find((x) => x.name === String(want)) || sheets.find((x) => x.name.toLowerCase() === String(want).toLowerCase()) || (/^\d+$/.test(want) ? sheets[want - 1] : undefined);
  if (!s) throw new Error(`No sheet "${want}". Sheets: ${sheets.map((x) => x.name).join(", ")}`);
  return s;
};
function parseSheet(xml) {
  const m = /<sheetData\s*\/>|<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml);
  const rows = new Map();
  let r = 0;
  for (const x of (m?.[1] || "").matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    r = Number(attr(x[1], "r")) || r + 1;
    const cells = new Map();
    let c = 0;
    for (const y of (x[2] || "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(y[1], "r");
      c = ref ? colNum(ref.replace(/\d+/g, "")) : c + 1;
      cells.set(c, { xml: y[0], a: y[1], body: y[2] || "" });
    }
    rows.set(r, { a: x[1], cells });
  }
  return { rows, found: m };
}
function dateStyles(files) {
  const x = files.get("xl/styles.xml")?.toString("utf8") || "";
  const fmt = new Map([...x.matchAll(/<numFmt\b[^>]*>/g)].map((m) => [attr(m[0], "numFmtId"), attr(m[0], "formatCode") || ""]));
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(x)?.[1] || "";
  return [...xfs.matchAll(/<xf\b[^>]*>/g)].map((m) => {
    const id = attr(m[0], "numFmtId") || "0", n = +id;
    if (fmt.has(id)) return /[ymdhs]/i.test(fmt.get(id).replace(/"[^"]*"|\\.|\[(?!h|m|s)[^\]]*\]|general/gi, ""));
    return (n >= 14 && n <= 22) || (n >= 45 && n <= 47);
  });
}
const asDate = (v, d1904) => {
  if (v >= 0 && v < 1) { const s = Math.round(v * 86400); return [s / 3600, (s / 60) % 60, s % 60].map((x) => String(Math.floor(x)).padStart(2, "0")).join(":"); }
  const iso = new Date(Math.round((v + (d1904 ? 1462 : 0) - 25569) * 86400) * 1000).toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
};

export async function sheetsOf(file) {
  const files = unzip(await fs.readFile(file));
  return book(files).sheets.map((s) => { const { rows } = parseSheet(files.get(s.file).toString("utf8")); return { name: s.name, rows: Math.max(0, ...rows.keys()), columns: Math.max(0, ...[...rows.values()].map((r) => Math.max(0, ...r.cells.keys()))) }; });
}

export async function readXlsx(file, { sheet, range, offset = 1, limit = 300, formulas = false }) {
  const files = unzip(await fs.readFile(file));
  const b = book(files), s = pick(b.sheets, sheet);
  const shared = [...(files.get("xl/sharedStrings.xml")?.toString("utf8") || "").matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) => texts(m[1] || ""));
  const dates = dateStyles(files);
  const { rows } = parseSheet(files.get(s.file).toString("utf8"));
  const lastRow = Math.max(0, ...rows.keys());
  let r1, r2, c1 = 1, c2 = Math.max(1, ...[...rows.values()].map((r) => Math.max(0, ...r.cells.keys())));
  if (range) {
    const [a, z = a] = String(range).split(":").map(cellRef);
    [r1, r2, c1, c2] = [Math.min(a.r, z.r), Math.min(Math.max(a.r, z.r), Math.max(lastRow, a.r)), Math.min(a.c, z.c), Math.max(a.c, z.c)];
  } else { r1 = offset < 0 ? Math.max(lastRow + offset + 1, 1) : Math.max(offset, 1); r2 = Math.min(offset < 0 ? lastRow : r1 + limit - 1, lastRow); }
  const value = (c) => {
    if (!c) return "";
    const f = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(c.body);
    if (formulas && f) return "=" + un(f[1]);
    const t = attr(c.a, "t"), v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(c.body)?.[1];
    if (t === "inlineStr") return texts(c.body);
    if (f && !v) return "=" + un(f[1]); // not calculated yet
    if (v === undefined || v === "") return "";
    if (t === "s") return shared[+v] ?? "";
    if (t === "b") return v === "1";
    if (t === "str" || t === "e" || t === "d") return un(v);
    const n = Number(v);
    return dates[+(attr(c.a, "s") || 0)] && Number.isFinite(n) && n < 2958466 ? asDate(n, b.d1904) : n;
  };
  const out = [];
  for (let r = r1; r <= r2; r++) {
    const row = [];
    for (let c = c1; c <= c2; c++) row.push(value(rows.get(r)?.cells.get(c)));
    while (row.length && row.at(-1) === "") row.pop();
    out.push(`${r}: ${JSON.stringify(row)}`);
  }
  return `[sheet "${s.name}" of ${b.sheets.map((x) => x.name).join(", ")}; rows ${r1}-${r2} of ${lastRow}, columns ${colName(c1)}-${colName(c2)}]\n${out.join("\n")}`;
}

function cellXml(ref, v, style) {
  const s = style ? ` s="${style}"` : "";
  if (v === null || v === undefined || v === "") return style ? `<c r="${ref}"${s}/>` : "";
  if (typeof v === "number" && Number.isFinite(v)) return `<c r="${ref}"${s}><v>${v}</v></c>`;
  if (typeof v === "boolean") return `<c r="${ref}"${s} t="b"><v>${v ? 1 : 0}</v></c>`;
  const t = typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^=./.test(t)) return `<c r="${ref}"${s}><f>${esc(t.slice(1))}</f></c>`;
  if (t.length > 32767) throw new Error(`${ref} has more text than an Excel cell can hold (32,767).`);
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(t)}</t></is></c>`;
}
const grid = (rows, what = "rows") => {
  if (typeof rows === "string") { try { rows = JSON.parse(rows); } catch { throw new Error(`${what} must be JSON: a list of rows, e.g. [["Name","Price"],["A",10]]`); } }
  if (!Array.isArray(rows) || rows.some((r) => !Array.isArray(r))) throw new Error(`${what} must be a list of rows, e.g. [["Name","Price"],["A",10]]`);
  return rows;
};

export function makeXlsx(content) {
  let data = content;
  if (typeof data === "string") { try { data = JSON.parse(data); } catch { throw new Error('To write .xlsx, content must be JSON: [["Name","Price"],["A",10]] or {"Sheet name": [[...]]}. File unchanged.'); } }
  const sheets = Array.isArray(data) ? [["Sheet1", grid(data)]] : Object.entries(data || {}).map(([n, r]) => [n, grid(r, `Sheet "${n}"`)]);
  if (!sheets.length) throw new Error("Give at least one sheet.");
  const names = new Set();
  for (const [n] of sheets) { if (!n || n.length > 31 || /[[\]:*?/\\]/.test(n) || names.has(n.toLowerCase())) throw new Error(`"${n}" can't be used as a sheet name.`); names.add(n.toLowerCase()); }
  const f = new Map();
  const types = sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("");
  f.set("[Content_Types].xml", `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${types}</Types>`);
  f.set("_rels/.rels", `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  f.set("xl/workbook.xml", `${HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map(([n], i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><calcPr calcId="0" fullCalcOnLoad="1"/></workbook>`);
  f.set("xl/_rels/workbook.xml.rels", `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  f.set("xl/styles.xml", `${HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  sheets.forEach(([, rows], i) => {
    const header = rows.length > 1 && rows[0].length && rows[0].every((v) => typeof v === "string" && !v.startsWith("="));
    const w = [];
    for (const r of rows.slice(0, 500)) r.forEach((v, c) => { w[c] = Math.min(Math.max(w[c] || 8, String(v ?? "").length + 2), 60); });
    const cols = w.length ? `<cols>${Array.from(w, (x, c) => `<col min="${c + 1}" max="${c + 1}" width="${x || 9}" customWidth="1"/>`).join("")}</cols>` : "";
    const view = header ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : "";
    f.set(`xl/worksheets/sheet${i + 1}.xml`, `${HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${view}${cols}<sheetData>${rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => cellXml(colName(x + 1) + (y + 1), v, header && !y ? "1" : "")).join("")}</row>`).join("")}</sheetData></worksheet>`);
  });
  if (sheets.some(([, r]) => r.length > 1)) f.set("xl/workbook.xml", f.get("xl/workbook.xml").replace("<sheets>", '<bookViews><workbookView/></bookViews><sheets>'));
  return zip(f);
}

export async function editExcel({ path: file, sheet, start_cell = "A1", rows }) {
  const data = grid(rows), at = cellRef(start_cell);
  const files = unzip(await fs.readFile(file));
  const b = book(files), s = pick(b.sheets, sheet);
  let xml = files.get(s.file).toString("utf8");
  const { rows: R, found } = parseSheet(xml);
  if (!found) throw new Error("This sheet has an unusual layout that GD Link can't edit safely. File unchanged.");
  let n = 0, hadFormula = false;
  data.forEach((line, y) => line.forEach((v, x) => {
    const r = at.r + y, c = at.c + x;
    if (!R.has(r)) R.set(r, { a: ` r="${r}"`, cells: new Map() });
    const row = R.get(r), old = row.cells.get(c);
    if (old && /<f\b[^>]*\bref="/.test(old.body)) throw new Error(`${colName(c)}${r} holds a formula shared with other cells. Changing it could break them, so the file is unchanged.`);
    if (old && /<f\b/.test(old.body)) hadFormula = true;
    const x2 = cellXml(colName(c) + r, v, old && attr(old.a, "s"));
    x2 ? row.cells.set(c, { xml: x2 }) : row.cells.delete(c);
    row.a = row.a.replace(/\sspans="[^"]*"/, "");
    n++;
  }));
  const body = [...R].sort((p, q) => p[0] - q[0]).map(([r, row]) => `<row${/\br="/.test(row.a) ? "" : ` r="${r}"`}${row.a.replace(/\s*$/, "")}>${[...row.cells].sort((p, q) => p[0] - q[0]).map(([, c]) => c.xml).join("")}</row>`).join("");
  xml = xml.slice(0, found.index) + `<sheetData>${body}</sheetData>` + xml.slice(found.index + found[0].length);
  files.set(s.file, xml.replace(/<dimension\b[^>]*\/>/, ""));
  // Old results would now be wrong, so remove them everywhere.
  for (const x of b.sheets) files.set(x.file, files.get(x.file).toString("utf8").replace(/(<f\b[^>]*?(?:\/>|>[\s\S]*?<\/f>))\s*<v\b[^>]*>[\s\S]*?<\/v>/g, "$1"));
  // Let Excel recalculate everything when it next opens the file.
  let wb = b.wb;
  if (/<calcPr\b[^>]*>/.test(wb)) wb = wb.replace(/<calcPr\b([^>]*?)(\/?)>/, (_, a, z) => `<calcPr${a.replace(/\sfullCalcOnLoad="[^"]*"/, "")} fullCalcOnLoad="1"${z}>`);
  else wb = wb.replace(/(<\/definedNames>|<\/sheets>(?![\s\S]*<\/definedNames>))/, '$1<calcPr calcId="0" fullCalcOnLoad="1"/>');
  files.set("xl/workbook.xml", wb);
  if (hadFormula && files.delete("xl/calcChain.xml")) {
    files.set("[Content_Types].xml", files.get("[Content_Types].xml").toString("utf8").replace(/<Override\b[^>]*calcChain[^>]*\/>/, ""));
    files.set("xl/_rels/workbook.xml.rels", files.get("xl/_rels/workbook.xml.rels").toString("utf8").replace(/<Relationship\b[^>]*calcChain[^>]*\/>/, ""));
  }
  await replaceFile(file, zip(files));
  return `Updated ${n} cell(s) in "${s.name}" of ${file}. Formulas recalculate when Excel opens it.`;
}

export async function replaceFile(file, data) {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    const st = await fs.stat(file).catch(() => null);
    await fs.writeFile(temp, data, st ? { mode: st.mode } : undefined);
    await fs.rename(temp, file);
  } catch (e) {
    throw e.code === "EPERM" || e.code === "EBUSY" ? new Error(`${file} is open in another program. Close it and try again.`) : e;
  } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
}

// ---------- word ----------
const docPart = (files) => {
  const x = files.get("word/document.xml")?.toString("utf8");
  if (!x) throw new Error("This is not a Word .docx file.");
  return x;
};
const wText = (x) => [...x.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:(?:br|cr)\b[^>]*\/>/g)].map((m) => (m[1] !== undefined ? un(m[1]) : m[0].startsWith("<w:tab") ? "\t" : "\n")).join("");
export async function readDocx(file) {
  const xml = docPart(unzip(await fs.readFile(file))).replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, "");
  const out = [];
  const tables = [];
  for (const m of xml.matchAll(/<w:tbl>|<\/w:tbl>|<w:tr\b[^>]*>|<\/w:tr>|<w:tc>|<\/w:tc>|<w:p(?:\s[^>]*)?\/>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)) {
    const t = tables.at(-1), x = m[0];
    if (x === "<w:tbl>") tables.push({ row: null, cell: null });
    else if (x === "</w:tbl>") tables.pop();
    else if (x.startsWith("<w:tr") ) { if (t) t.row = []; }
    else if (x === "</w:tr>") { if (t) { const line = "| " + t.row.join(" | ") + " |"; const up = tables.at(-2); up?.cell ? up.cell.push(line) : out.push(line); } }
    else if (x === "<w:tc>") { if (t) t.cell = []; }
    else if (x === "</w:tc>") { if (t) { t.row.push(t.cell.join(" / ")); t.cell = null; } }
    else {
      const text = wText(x);
      if (t?.cell) { if (text) t.cell.push(text); continue; }
      const st = /<w:pStyle\s+w:val="([^"]+)"/.exec(x)?.[1] || "", h = /^(?:heading|title)\s?(\d)?$/i.exec(st);
      if (text || out.at(-1) !== "") out.push(!text ? "" : h ? "#".repeat(+(h[1] || 1)) + " " + text : /<w:numPr>/.test(x) ? "- " + text : text);
    }
  }
  return out.join("\n").trim();
}
export async function editDocx(file, oldText, newText, expected) {
  const files = unzip(await fs.readFile(file));
  let xml = docPart(files), found = 0;
  const next = xml.replace(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g, (p) => {
    const re = /(<w:t(?:\s[^>]*)?>)([\s\S]*?)(<\/w:t>)/g;
    const bits = [...p.matchAll(re)].map((m) => un(m[2]));
    const all = bits.join("");
    let from = 0, i;
    const hits = [];
    while ((i = all.indexOf(oldText, from)) >= 0) { hits.push(i); from = i + oldText.length; }
    if (!hits.length) return p;
    found += hits.length;
    // Put the new text where the old one started, so it keeps that formatting.
    for (const h of hits.reverse()) {
      let pos = 0, put = false;
      const lens = bits.map((b) => b.length);
      for (let k = 0; k < bits.length; k++) {
        const a = Math.max(h - pos, 0), z = Math.min(h + oldText.length - pos, lens[k]);
        if (z > a) { bits[k] = bits[k].slice(0, a) + (put ? "" : newText) + bits[k].slice(z); put = true; }
        pos += lens[k];
      }
    }
    let k = 0;
    return p.replace(re, () => `<w:t xml:space="preserve">${esc(bits[k++])}</w:t>`);
  });
  if (found !== expected) throw new Error(`Expected ${expected} match(es), found ${found}; file unchanged. In Word files old_text must sit inside one paragraph.`);
  files.set("word/document.xml", next);
  await replaceFile(file, zip(files));
  return `Replaced ${found} occurrence(s) in ${file}`;
}

export function makeDocx(md) {
  const run = (x) => inline(x).map((r) => `<w:r>${r.b || r.i || r.code ? `<w:rPr>${r.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : ""}${r.b ? "<w:b/>" : ""}${r.i ? "<w:i/>" : ""}</w:rPr>` : ""}<w:t xml:space="preserve">${esc(r.text)}</w:t></w:r>`).join("");
  const p = (ppr, body) => `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ""}${body}</w:p>`;
  const body = blocks(md).map((b) => {
    if (b.type === "h") return p(`<w:pStyle w:val="Heading${b.level}"/>`, run(b.text));
    if (b.type === "li") { const left = 360 * (b.depth + 1); return p(`${b.num ? "" : `<w:numPr><w:ilvl w:val="${Math.min(b.depth, 2)}"/><w:numId w:val="1"/></w:numPr>`}<w:spacing w:after="60"/><w:ind w:left="${left + (b.num ? 60 : 0)}" w:hanging="${b.num ? 420 : 360}"/>`, (b.num ? `<w:r><w:t>${b.num}.</w:t></w:r><w:r><w:tab/></w:r>` : "") + run(b.text)); }
    if (b.type === "code") return b.text.split("\n").map((l) => p('<w:spacing w:after="0"/>', `<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="19"/></w:rPr><w:t xml:space="preserve">${esc(l)}</w:t></w:r>`)).join("") + p("", "");
    if (b.type === "table") {
      const w = Math.max(...b.rows.map((r) => r.length)), cw = Math.floor(9026 / w);
      return `<w:tbl><w:tblPr><w:tblW w:w="${cw * w}" w:type="dxa"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`).join("")}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${cw}"/>`.repeat(w)}</w:tblGrid>${b.rows.map((r, i) => `<w:tr>${Array.from({ length: w }, (_, c) => `<w:tc><w:tcPr><w:tcW w:w="${cw}" w:type="dxa"/>${i ? "" : '<w:shd w:val="clear" w:color="auto" w:fill="EDEDED"/>'}</w:tcPr>${p('<w:spacing w:before="40" w:after="40"/>', run(i ? r[c] || "" : r[c] ? `**${r[c].replace(/\*\*/g, "")}**` : ""))}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>${p("", "")}`;
    }
    if (b.type === "hr") return p('<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>', "");
    if (b.type === "break") return p("", '<w:r><w:br w:type="page"/></w:r>');
    return p("", run(b.type === "html" ? b.text.replace(/<[^>]+>/g, " ").trim() : b.text));
  }).join("");
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const f = new Map();
  f.set("[Content_Types].xml", `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`);
  f.set("_rels/.rels", `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  f.set("word/_rels/document.xml.rels", `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>`);
  f.set("word/styles.xml", `${HEAD}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${[36, 28, 25, 23, 22, 22].map((sz, i) => `<w:style w:type="paragraph" w:styleId="Heading${i + 1}"><w:name w:val="heading ${i + 1}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${i ? 240 : 120}" w:after="100"/><w:outlineLvl w:val="${i}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${sz}"/></w:rPr></w:style>`).join("")}</w:styles>`);
  f.set("word/numbering.xml", `${HEAD}<w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${["•", "◦", "–"].map((c, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${c}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${360 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join("")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`);
  f.set("word/document.xml", `${HEAD}<w:document ${W}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return zip(f);
}
