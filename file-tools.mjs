import fs from 'node:fs/promises';
import fss from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFile } from 'node:child_process';
import { settings } from './settings.mjs';
import { readXlsx, sheetsOf, makeXlsx, readDocx, makeDocx, editDocx, replaceFile } from './office.mjs';
import { readPdf, pdfPages, writePdf } from './pdf-tools.mjs';

const ext = (f) => path.extname(String(f)).toLowerCase();
const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const EXCEL = ['.xlsx', '.xlsm'];

// Bytes to text. Understands the UTF-16 files Windows PowerShell makes. null = not a text file.
export function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le', 2);
  if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2, buf.length - (buf.length % 2))).swap16().toString('utf16le');
  if (buf.subarray(0, 8000).includes(0)) return null;
  return buf.toString('utf8', buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? 3 : 0);
}

// ---------- reading ----------
export async function readFile({ path: f, offset = 1, limit, sheet, range, formulas, pages, max_width }) {
  if (typeof f !== 'string' || !f) throw new Error('path is required');
  if (/^https?:\/\//i.test(f)) return readUrl(f, offset, limit);
  const n = Math.max(Number(limit) || settings().readLines, 1), e = ext(f);
  if (IMAGES[e]) return readImage(f, IMAGES[e], max_width);
  if (EXCEL.includes(e)) return readXlsx(f, { sheet, range, offset, limit: n, formulas });
  if (e === '.docx') return page((await readDocx(f)).split('\n'), offset, n);
  if (e === '.pdf') return readPdf(f, { pages });
  const st = await fs.stat(f);
  if (st.isDirectory()) throw new Error(`${f} is a folder. Use list_directory.`);
  if (st.size > 20e6) return readBig(f, st.size, offset, n);
  const text = decode(await fs.readFile(f));
  if (text === null) throw new Error(`${f} is not a text file (${st.size} bytes).`);
  return page(text.split(/\r?\n/), offset, n);
}
// Returns whole lines and says where to continue, instead of cutting in the middle.
function page(lines, offset, limit, total = lines.length, base = 0) {
  const from = offset < 0 ? Math.max(lines.length + offset, 0) : Math.max(offset - 1, 0);
  const to = offset < 0 ? lines.length : Math.min(from + limit, lines.length);
  const max = settings().maxOutput - 200;
  let end = from, size = 0;
  while (end < to && (size += lines[end].length + 1) <= max) end++;
  if (end === from && from < to) return lines[from].slice(0, max) + `\n[line ${from + 1} is ${lines[from].length} characters long and was cut]`;
  const body = lines.slice(from, end).join('\n');
  return end < total - base && (offset > 0 || end < to) ? body + `\n[lines ${base + from + 1}-${base + end} of ${total}; continue with offset=${base + end + 1}]` : body;
}
async function readBig(f, size, offset, limit) {
  if (offset < 0) {
    const n = Math.min(size, 4e6), h = await fs.open(f), b = Buffer.alloc(n);
    try { await h.read(b, 0, n, size - n); } finally { await h.close(); }
    return page(b.toString('utf8').split(/\r?\n/).slice(1), offset, limit);
  }
  const out = [];
  let i = 0;
  const input = fss.createReadStream(f, 'utf8');
  for await (const l of readline.createInterface({ input, crlfDelay: Infinity })) { if (++i >= offset) out.push(l); if (out.length >= limit) break; }
  input.destroy();
  const body = page(out, 1, limit);
  return `[large file, ${(size / 1e6).toFixed(0)} MB, starting at line ${offset}]\n` + body;
}
async function readImage(f, mimeType, max_width) {
  let data = await fs.readFile(f);
  const limit = 700_000, width = Math.min(Math.max(Number(max_width) || 1600, 100), 4000);
  let note = `${path.basename(f)}, ${data.length} bytes`;
  if (data.length > limit || max_width) {
    const small = await shrink(path.resolve(f), width).catch(() => null);
    if (small) { note += `, shown at up to ${width}px wide`; data = small; mimeType = 'image/jpeg'; }
    else if (data.length > 3_500_000) throw new Error(`The image is ${(data.length / 1e6).toFixed(1)} MB, too big to send, and this device has no tool to shrink it (on Termux: pkg install imagemagick).`);
  }
  return { file: note, data: data.toString('base64'), mimeType };
}
const run = (cmd, args) => new Promise((ok, no) => execFile(cmd, args, { windowsHide: true, timeout: 30000 }, (e) => (e ? no(e) : ok())));
async function shrink(f, width) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gdl-img-')), out = path.join(dir, 'o.jpg');
  try {
    if (process.platform === 'win32') {
      const q = (s) => `'${s.replace(/'/g, "''")}'`;
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Add-Type -AssemblyName System.Drawing; $i=[Drawing.Image]::FromFile(${q(f)}); $r=[Math]::Min(1,${width}/[double]$i.Width); $b=New-Object Drawing.Bitmap([int][Math]::Max(1,$i.Width*$r)),([int][Math]::Max(1,$i.Height*$r)); $g=[Drawing.Graphics]::FromImage($b); $g.InterpolationMode='HighQualityBicubic'; $g.Clear([Drawing.Color]::White); $g.DrawImage($i,0,0,$b.Width,$b.Height); $c=[Drawing.Imaging.ImageCodecInfo]::GetImageEncoders()|?{$_.MimeType -eq 'image/jpeg'}; $p=New-Object Drawing.Imaging.EncoderParameters 1; $p.Param[0]=New-Object Drawing.Imaging.EncoderParameter ([Drawing.Imaging.Encoder]::Quality),([long]82); $b.Save(${q(out)},$c,$p); $i.Dispose()`]);
    } else {
      const tries = [['magick', [f + '[0]', '-auto-orient', '-resize', `${width}x>`, '-quality', '82', out]], ['convert', [f + '[0]', '-auto-orient', '-resize', `${width}x>`, '-quality', '82', out]], ['ffmpeg', ['-y', '-loglevel', 'error', '-i', f, '-vf', `scale='min(${width},iw)':-2`, '-frames:v', '1', out]]];
      for (const [c, a] of tries) { try { await run(c, a); break; } catch {} }
    }
    return await fs.readFile(out);
  } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}
async function readUrl(url, offset, limit) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; GD-Link)', accept: 'text/html,application/json,text/*;q=0.9,*/*;q=0.5' } }).catch((e) => { throw new Error(`Could not open ${url}: ${e.cause?.message || e.message}`); });
  const type = (r.headers.get('content-type') || '').split(';')[0].trim(), chunks = [];
  let size = 0;
  for await (const c of r.body || []) { size += c.length; if (size > 15e6) throw new Error('That page is over 15 MB. Download it with run_command instead.'); chunks.push(c); }
  const buf = Buffer.concat(chunks);
  if (!r.ok) throw new Error(`${url} answered ${r.status} ${r.statusText}`);
  if (/^image\/(png|jpeg|gif|webp)$/.test(type)) { if (buf.length > 3.5e6) throw new Error('That image is too big to send.'); return { file: url, data: buf.toString('base64'), mimeType: type }; }
  if (type === 'application/pdf') {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gdl-url-'));
    try { await fs.writeFile(path.join(dir, 'x.pdf'), buf); return await readPdf(path.join(dir, 'x.pdf')); } finally { await fs.rm(dir, { recursive: true, force: true }); }
  }
  let text = decode(buf);
  if (text === null) throw new Error(`${url} is not a text page (${type}, ${buf.length} bytes).`);
  if (/html/.test(type) || /^\s*<(!doctype html|html)/i.test(text)) text = htmlText(text);
  return `[${r.url}, ${type || 'unknown type'}]\n` + page(text.split(/\r?\n/), offset, Number(limit) || 2000);
}
export function htmlText(h) {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(h)?.[1]?.trim();
  const names = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', copy: '©', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', bull: '•' };
  const t = h.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1\s*>/gi, '').replace(/\s+/g, ' ')
    .replace(/<a\b[^>]*?href=["'](https?:[^"']+)["'][^>]*>(.*?)<\/a>/gi, (_, u, x) => { const s = x.replace(/<[^>]+>/g, '').trim(); return s ? `${s} (${u})` : ''; })
    .replace(/<h([1-6])\b[^>]*>/gi, (_, n) => '\n\n' + '#'.repeat(+n) + ' ').replace(/<li\b[^>]*>/gi, '\n- ').replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/tr|\/ul|\/ol|\/table|\/section|\/article|p|div|tr)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (m, x, d, n) => { try { return x ? String.fromCodePoint(parseInt(x, 16)) : d ? String.fromCodePoint(+d) : names[n.toLowerCase()] ?? m; } catch { return m; } })
    .split('\n').map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return (title ? `Title: ${title}\n\n` : '') + t;
}

export async function readMultipleFiles({paths, max_chars_per_file = 12000}) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 20) throw new Error('Provide 1-20 file paths');
  const max = Math.min(Math.max(Number(max_chars_per_file)||12000, 100), 50000);
  const result = [];
  for (const file of paths) {
    try {
      const e = ext(file);
      const s = e === '.docx' ? await readDocx(file) : e === '.pdf' ? await readPdf(file) : EXCEL.includes(e) ? await readXlsx(file, { limit: 1000 }) : decode(await fs.readFile(file));
      if (s === null || IMAGES[e]) throw new Error('Not a text file. Use read_file for pictures.');
      result.push({path:file, content:s.slice(0,max), truncated:s.length>max});
    } catch(err) { result.push({path:file, error:err.message}); }
  }
  return result;
}

// ---------- writing ----------
export async function writeFile({ path: f, content, mode = 'rewrite', encoding = 'utf8' }) {
  if (typeof f !== 'string' || !f) throw new Error('path is required');
  if (content === undefined || content === null) throw new Error('content is required');
  if (!['rewrite', 'append'].includes(mode)) throw new Error('mode must be rewrite or append');
  const e = ext(f), full = path.resolve(f);
  let data = content;
  if (encoding === 'base64') {
    if (typeof content !== 'string' || !/^[A-Za-z0-9+/\s]*={0,2}\s*$/.test(content)) throw new Error('content is not valid base64');
    data = Buffer.from(content, 'base64');
  } else if (encoding !== 'utf8') throw new Error('encoding must be utf8 or base64');
  else if ([...EXCEL, '.docx', '.pdf'].includes(e)) {
    if (mode === 'append') throw new Error(`Can't append to a ${e} file. Use ${e === '.docx' ? 'edit_block' : e === '.pdf' ? 'write_pdf' : 'edit_excel'}.`);
    if (e === '.xlsm') throw new Error('Write .xlsx instead; .xlsm needs macros.');
    if (e === '.pdf') return writePdf({ path: f, content });
    data = e === '.docx' ? makeDocx(String(content)) : makeXlsx(content);
  } else if (typeof content !== 'string') data = JSON.stringify(content, null, 2);
  await fs.mkdir(path.dirname(full), { recursive: true });
  if (mode === 'append') await fs.appendFile(full, data);
  else await fs.writeFile(full, data);
  return `Wrote ${Buffer.isBuffer(data) ? data.length : Buffer.byteLength(data)} bytes to ${full}`;
}

export async function editBlock({path: file, old_text, new_text, expected_replacements = 1}) {
  if (typeof old_text !== 'string' || !old_text.length || typeof new_text !== 'string') throw new Error('old_text must be nonempty and new_text must be a string');
  if (!Number.isInteger(expected_replacements) || expected_replacements < 1) throw new Error('expected_replacements must be a positive integer');
  if (ext(file) === '.docx') return editDocx(file, old_text, new_text, expected_replacements);
  if (EXCEL.includes(ext(file))) throw new Error('Use edit_excel for Excel files.');
  const raw = await fs.readFile(file);
  const before = raw.toString('utf8');
  if (!Buffer.from(before, 'utf8').equals(raw)) throw new Error('This file is not plain UTF-8 text, so editing it here could damage it; file unchanged');
  let count = before.split(old_text).length - 1;
  // Windows files use CRLF line ends while AI apps send LF: match those too, and keep the file's own style.
  if (!count && old_text.includes('\n') && before.includes('\r\n')) {
    const crlf = (s) => s.replace(/\r?\n/g, '\r\n');
    const n = before.split(crlf(old_text)).length - 1;
    if (n) { old_text = crlf(old_text); new_text = crlf(new_text); count = n; }
  }
  if (count !== expected_replacements) throw new Error(`Expected ${expected_replacements} match(es), found ${count}; file unchanged`);
  await replaceFile(file, before.split(old_text).join(new_text));
  return `Replaced ${count} occurrence(s) in ${file}`;
}

// ---------- folders, moving, details ----------
export async function createDirectory({ path: dir }) {
  const made = await fs.mkdir(dir, { recursive: true });
  return made ? `Created ${path.resolve(dir)}` : `${path.resolve(dir)} already exists`;
}

export async function moveFile({ source, destination, overwrite = false }) {
  if (!source || !destination) throw new Error('source and destination are required');
  const from = path.resolve(source), st = await fs.lstat(from);
  let to = path.resolve(destination);
  const there = await fs.stat(to).catch(() => null);
  const same = there && there.ino && there.ino === st.ino && there.dev === st.dev; // only the upper/lower case changes
  if (there?.isDirectory() && !same) to = path.join(to, path.basename(from));
  if (to === from) throw new Error('source and destination are the same');
  if (st.isDirectory() && to.startsWith(from + path.sep)) throw new Error("A folder can't be moved into itself");
  const old = same ? null : await fs.lstat(to).catch(() => null);
  if (old && !overwrite) throw new Error(`${to} already exists. Nothing was moved. Set overwrite to true to replace it.`);
  if (old?.isDirectory()) throw new Error(`${to} is an existing folder and is never replaced. Nothing was moved.`);
  await fs.mkdir(path.dirname(to), { recursive: true });
  try { await fs.rename(from, to); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e;
    // Another drive (or the phone's SD card): copy, check, and only then remove the original.
    await fs.cp(from, to, { recursive: true, preserveTimestamps: true, force: true });
    if (await weigh(from) !== await weigh(to)) throw new Error(`The copy at ${to} is not complete. The original is still at ${from}.`);
    await fs.rm(from, { recursive: true, force: true });
  }
  return `Moved ${from} to ${to}`;
}
async function weigh(p) {
  const st = await fs.lstat(p);
  if (!st.isDirectory()) return `1:${st.size}`;
  let n = 0, size = 0;
  for (const x of await fs.readdir(p)) { const [a, b] = (await weigh(path.join(p, x))).split(':').map(Number); n += a; size += b; }
  return `${n}:${size}`;
}

export async function getFileInfo({ path: f }) {
  const st = await fs.stat(f), link = await fs.lstat(f), e = ext(f), d = (t) => (t > 0 ? new Date(t).toISOString() : undefined);
  const info = { path: path.resolve(f), type: st.isDirectory() ? 'folder' : 'file', ...(link.isSymbolicLink() ? { link_to: await fs.realpath(f) } : {}), size: st.size,
    created: d(st.birthtimeMs), modified: d(st.mtimeMs), accessed: d(st.atimeMs), permissions: (st.mode & 0o777).toString(8) };
  if (st.isDirectory()) { const l = await fs.readdir(f, { withFileTypes: true }); info.folders = l.filter((x) => x.isDirectory()).length; info.files = l.length - info.folders; delete info.size; return info; }
  try {
    if (EXCEL.includes(e)) info.sheets = await sheetsOf(f);
    else if (e === '.pdf') info.pages = await pdfPages(f);
    else if (st.size <= 20e6) { const t = decode(await fs.readFile(f)); if (t === null) info.text = false; else info.lines = t === '' ? 0 : t.split('\n').length - (t.endsWith('\n') ? 1 : 0); }
  } catch (err) { info.note = err.message; }
  return info;
}

export async function listDirectory({ path: root, depth = 1 }) {
  const out = [];
  const walk = async (dir, d, pre) => {
    let items;
    try { items = await fs.readdir(dir, { withFileTypes: true }); } catch (e) { if (d === 1) throw e; out.push(pre + `[${e.code}] ${dir}`); return; }
    for (const it of items) {
      if (it.isDirectory()) {
        out.push(`${pre}d ${it.name}/`);
        if (d < Math.min(depth, 3)) await walk(path.join(dir, it.name), d + 1, pre + '  ');
      } else {
        let size = '';
        try { size = ' ' + (await fs.stat(path.join(dir, it.name))).size; } catch {}
        out.push(`${pre}${it.name}${size}`);
      }
    }
  };
  await walk(root, 1, '');
  return out.join('\n') || '(empty folder)';
}
