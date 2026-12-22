import fs from 'node:fs/promises';
import path from 'node:path';

export async function editBlock({path: file, old_text, new_text, expected_replacements = 1}) {
  if (typeof old_text !== 'string' || !old_text.length || typeof new_text !== 'string') throw new Error('old_text must be nonempty and new_text must be a string');
  if (!Number.isInteger(expected_replacements) || expected_replacements < 1) throw new Error('expected_replacements must be a positive integer');
  const before = await fs.readFile(file, 'utf8');
  const occurrences = before.split(old_text).length - 1;
  if (occurrences !== expected_replacements) throw new Error(`Expected ${expected_replacements} match(es), found ${occurrences}; file unchanged`);
  const after = before.split(old_text).join(new_text);
  const stat = await fs.stat(file);
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    await fs.writeFile(temp, after, {encoding:'utf8', mode:stat.mode});
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, {force:true}).catch(()=>{}); }
  return `Replaced ${occurrences} occurrence(s) in ${file}`;
}

export async function readMultipleFiles({paths, max_chars_per_file = 12000}) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 20) throw new Error('Provide 1-20 file paths');
  const max = Math.min(Math.max(Number(max_chars_per_file)||12000, 100), 50000);
  const result = [];
  for (const file of paths) {
    try {
      const s = await fs.readFile(file, 'utf8');
      result.push({path:file, content:s.slice(0,max), truncated:s.length>max});
    } catch(e) { result.push({path:file, error:e.message}); }
  }
  return result;
}