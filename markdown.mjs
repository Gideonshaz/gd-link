// A small Markdown reader shared by the Word and PDF writers.
export function blocks(md) {
  const lines = String(md).replace(/\r\n?/g, "\n").split("\n"), out = [];
  const cells = (l) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
  const special = (l) => /^\s*(#{1,6}\s|```|~~~|[-*+]\s|\d+[.)]\s|<|(?:[-*_]\s*){3,}$)/.test(l);
  for (let i = 0; i < lines.length; ) {
    const l = lines[i];
    let m;
    if (!l.trim()) { i++; continue; }
    if ((m = /^\s*(```|~~~)/.exec(l))) {
      const body = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(m[1]); i++) body.push(lines[i]);
      i++; out.push({ type: "code", text: body.join("\n") }); continue;
    }
    if (/page-break|^\s*\\pagebreak\s*$/.test(l)) { out.push({ type: "break" }); i++; continue; }
    if ((m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/.exec(l))) { out.push({ type: "h", level: m[1].length, text: m[2] }); i++; continue; }
    if (/^\s*(?:[-*_]\s*){3,}$/.test(l)) { out.push({ type: "hr" }); i++; continue; }
    if (l.includes("|") && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] || "") && lines[i + 1].includes("-")) {
      const rows = [cells(l)];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(cells(lines[i]));
      out.push({ type: "table", rows }); continue;
    }
    if ((m = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/.exec(l))) {
      const b = { type: "li", depth: Math.min(Math.floor(m[1].replace(/\t/g, "  ").length / 2), 4), num: m[2], text: m[3] };
      for (i++; i < lines.length && /^\s{2,}\S/.test(lines[i]) && !special(lines[i]); i++) b.text += " " + lines[i].trim();
      out.push(b); continue;
    }
    if (/^\s*<[a-z!/]/i.test(l)) { const body = [l]; for (i++; i < lines.length && lines[i].trim(); i++) body.push(lines[i]); out.push({ type: "html", text: body.join("\n") }); continue; }
    const body = [l.replace(/^\s*>\s?/, "")];
    for (i++; i < lines.length && lines[i].trim() && !special(lines[i]) && !/^\s*(\|?\s*:?-{2,})/.test(lines[i + 1] || ""); i++) body.push(lines[i].replace(/^\s*>\s?/, ""));
    out.push({ type: "p", text: body.join(" ").trim(), quote: /^\s*>/.test(l) });
  }
  return out;
}
export function inline(s) {
  const out = [];
  const re = /`([^`]+)`|\*\*\*([^*]+)\*\*\*|\*\*([\s\S]+?)\*\*|__([^_]+)__|\*([^*\s][^*]*?)\*|(?<![\w])_([^_\s][^_]*?)_(?!\w)|!?\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g;
  let at = 0;
  const add = (text, x = {}) => text && out.push({ text: text.replace(/\\([\\`*_{}[\]()#+\-.!|])/g, "$1"), ...x });
  for (const m of s.matchAll(re)) {
    add(s.slice(at, m.index));
    if (m[1] !== undefined) out.push({ text: m[1], code: true });
    else if (m[2]) add(m[2], { b: true, i: true });
    else if (m[3] ?? m[4]) for (const r of inline(m[3] ?? m[4])) out.push({ ...r, b: true });
    else if (m[5] ?? m[6]) add(m[5] ?? m[6], { i: true });
    else add(m[7], { link: m[8], img: m[0][0] === "!" });
    at = m.index + m[0].length;
  }
  add(s.slice(at));
  return out;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export function toHtml(md) {
  const run = (s) => inline(s).map((r) => {
    if (r.img) return `<img src="${esc(r.link)}" alt="${esc(r.text)}">`;
    let t = r.code ? `<code>${esc(r.text)}</code>` : esc(r.text).replace(/&lt;br\s*\/?&gt;/gi, "<br>");
    if (r.i) t = `<em>${t}</em>`;
    if (r.b) t = `<strong>${t}</strong>`;
    return r.link ? `<a href="${esc(r.link)}">${t}</a>` : t;
  }).join("");
  const body = blocks(md).map((b) => ({
    h: () => `<h${b.level}>${run(b.text)}</h${b.level}>`,
    li: () => `<div class="li" style="margin-left:${b.depth * 1.4}em"><span>${b.num ? b.num + "." : "•"}</span><div>${run(b.text)}</div></div>`,
    code: () => `<pre>${esc(b.text)}</pre>`,
    hr: () => "<hr>",
    break: () => '<div style="page-break-after:always"></div>',
    table: () => `<table>${b.rows.map((r, i) => `<tr>${r.map((c) => (i ? `<td>${run(c)}</td>` : `<th>${run(c)}</th>`)).join("")}</tr>`).join("")}</table>`,
    html: () => b.text,
    p: () => (b.quote ? `<blockquote>${run(b.text)}</blockquote>` : `<p>${run(b.text)}</p>`),
  })[b.type]()).join("\n");
  return `<!doctype html><meta charset="utf-8"><style>@page{size:A4;margin:20mm}body{font:11pt/1.5 "Segoe UI",Roboto,Arial,"Microsoft YaHei",sans-serif;color:#1a1a1a;margin:0}h1{font-size:21pt;margin:0 0 .5em}h2{font-size:15pt;margin:1.2em 0 .4em}h3{font-size:12.5pt;margin:1.1em 0 .3em}h1,h2,h3{line-height:1.25;break-after:avoid}p{margin:0 0 .8em}.li{display:flex;gap:.6em;margin:0 0 .35em}.li+:not(.li){margin-top:.8em}table{border-collapse:collapse;width:99.7%;margin:.4em 0 1.1em}th,td{border:1px solid #c8c8c8;padding:5px 8px;text-align:left;vertical-align:top}th{background:#eee}tr{break-inside:avoid}pre{background:#f4f4f4;padding:10px;white-space:pre-wrap;font:9.5pt Consolas,monospace}code{font-family:Consolas,monospace;background:#f4f4f4;padding:0 3px}img{max-width:100%}blockquote{margin:0 0 .8em;padding-left:1em;border-left:3px solid #ccc;color:#444}hr{border:0;border-top:1px solid #ccc;margin:1.2em 0}</style><body>${body}</body>`;
}
