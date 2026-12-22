import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'screen-tools.ps1');
const asInt = (value, name, min, max) => {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return String(value);
};
const screenCoord = (value, name) => asInt(value, name, -32768, 32767);
const title = (value) => {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > 100) throw new Error('window_title must be at most 100 characters');
  return value;
};

function native(action, args = {}) {
  const params = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', action];
  for (const [key, value] of Object.entries(args)) params.push(`-${key}`, String(value));
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', params, { windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || stdout || err.message).trim().slice(0, 1200)));
      else resolve(stdout.trim());
    });
  });
}

export async function listWindows() {
  return JSON.parse(await native('list_windows'));
}
export async function captureScreen({ width = 1024, window_title } = {}) {
  return JSON.parse(await native('screenshot', { Width: asInt(width, 'width', 320, 1920), WindowTitle: title(window_title) }));
}
export async function screenInfo() { return JSON.parse(await native('screen_info')); }
const settledCapture = async (window_title) => {
  await new Promise((resolve) => setTimeout(resolve, 250));
  return captureScreen({ window_title });
};
const requireVisibleDesktop = async (window_title) => { await captureScreen({ width: 320, window_title }); };
export async function focusWindow({ window_title } = {}) {
  const name = title(window_title);
  if (!name) throw new Error('window_title is required');
  await requireVisibleDesktop();
  const result = await native('focus_window', { WindowTitle: name });
  return { result, screenshot: await settledCapture(name) };
}

export async function mouseMove({ x, y, window_title } = {}) {
  await requireVisibleDesktop(window_title);
  const result = await native('mouse_move', { X: screenCoord(x, 'x'), Y: screenCoord(y, 'y') });
  return { result, screenshot: await settledCapture(window_title) };
}
export async function mouseClick({ x, y, button = 'left', count = 1, window_title } = {}) {
  await requireVisibleDesktop(window_title);
  if (!['left', 'right', 'middle'].includes(button)) throw new Error('button must be left, right or middle');
  const result = await native('mouse_click', { X: screenCoord(x, 'x'), Y: screenCoord(y, 'y'), Button: button, Count: asInt(count, 'count', 1, 2) });
  return { result, screenshot: await settledCapture(window_title) };
}
export async function mouseDrag({ x, y, end_x, end_y, button = 'left', steps = 20, window_title } = {}) {
  await requireVisibleDesktop(window_title);
  if (!['left', 'right', 'middle'].includes(button)) throw new Error('button must be left, right or middle');
  const result = await native('mouse_drag', { X: screenCoord(x, 'x'), Y: screenCoord(y, 'y'), EndX: screenCoord(end_x, 'end_x'), EndY: screenCoord(end_y, 'end_y'), Button: button, Steps: asInt(steps, 'steps', 2, 80) });
  return { result, screenshot: await settledCapture(window_title) };
}
export async function mouseScroll({ delta, window_title } = {}) {
  await requireVisibleDesktop(window_title);
  const result = await native('mouse_scroll', { Delta: asInt(delta, 'delta', -2400, 2400) });
  return { result, screenshot: await settledCapture(window_title) };
}
export async function typeText({ text, window_title } = {}) {
  await requireVisibleDesktop(window_title);
  if (typeof text !== 'string' || text.length > 2000) throw new Error('text must be at most 2000 characters');
  const result = await native('type_text', { TextBase64: Buffer.from(text, 'utf8').toString('base64'), WindowTitle: title(window_title) });
  return { result, screenshot: await settledCapture(window_title) };
}
export async function pressKey({ key, window_title } = {}) {
  await requireVisibleDesktop(window_title);
  if (typeof key !== 'string' || !/^[A-Za-z0-9+]{1,50}$/.test(key)) throw new Error('Invalid key combination');
  const result = await native('press_key', { Key: key, WindowTitle: title(window_title) });
  return { result, screenshot: await settledCapture(window_title) };
}