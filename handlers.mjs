// Every tool this device can run.
import fs from "node:fs/promises";
import os from "node:os";
import { editBlock, readMultipleFiles, readFile, writeFile, listDirectory, createDirectory, moveFile, getFileInfo } from "./file-tools.mjs";
import { editExcel } from "./office.mjs";
import { writePdf } from "./pdf-tools.mjs";
import { runCommand, startProcess, readProcessOutput, interactWithProcess, forceTerminate, listSessions, listProcesses, killProcess, runningSessions, stopAllSessions } from "./process-tools.mjs";
import { searchFiles, startSearch, moreResults, stopSearch, listSearches } from "./search-tools.mjs";
import { recentCalls, toolResult, usageStats } from "./history.mjs";
import { getConfig, setConfigValue, settings, DIR } from "./settings.mjs";
import { captureScreen, screenInfo, listWindows, focusWindow, mouseMove, mouseClick, mouseDrag, mouseScroll, typeText, pressKey } from "./screen-tools.mjs";

export const VERSION = JSON.parse((await fs.readFile(new URL("./package.json", import.meta.url), "utf8")).replace(/^\uFEFF/, "")).version;
export { stopAllSessions };

async function deviceInfo() {
  const disks = {};
  const places = process.platform === "win32" ? ["C:\\", "D:\\", "E:\\"] : [os.homedir(), "/storage/emulated/0"];
  for (const p of places) { try { const s = await fs.statfs(p); if (s.blocks) disks[p] = `${(s.bavail * s.bsize / 1e9).toFixed(1)} GB free of ${(s.blocks * s.bsize / 1e9).toFixed(1)} GB`; } catch {} }
  const gb = (n) => (n / 1e9).toFixed(1) + " GB";
  return { gd_link: VERSION, node: process.version, platform: process.platform, system: `${os.type()} ${os.release()} ${os.arch()}`, computer: os.hostname(), user: os.userInfo().username,
    home: os.homedir(), gd_link_folder: DIR, started_in: process.cwd(), shell: settings().shell || (process.platform === "win32" ? "powershell" : "bash"), processors: os.cpus().length,
    memory: `${gb(os.freemem())} free of ${gb(os.totalmem())}`, disks, gd_link_running: Math.round(process.uptime() / 60) + " min", processes_started_here: runningSessions() };
}

export const makeHandlers = ({ stop }) => ({
  run_command: runCommand, read_file: readFile, write_file: writeFile, edit_block: editBlock, read_multiple_files: readMultipleFiles,
  list_directory: listDirectory, search_files: searchFiles,
  start_process: startProcess, read_process_output: readProcessOutput, interact_with_process: interactWithProcess, force_terminate: forceTerminate, list_sessions: listSessions,
  list_processes: listProcesses, kill_process: killProcess,
  create_directory: createDirectory, move_file: moveFile, get_file_info: getFileInfo, edit_excel: editExcel, write_pdf: writePdf,
  start_search: startSearch, get_more_search_results: moreResults, stop_search: stopSearch, list_searches: listSearches,
  get_recent_tool_calls: recentCalls, get_tool_result: toolResult, get_usage_stats: usageStats,
  device_info: deviceInfo, get_config: getConfig, set_config_value: setConfigValue,
  shutdown: async ({ confirm }) => { if (confirm !== true) throw new Error("Set confirm to true to stop GD Link on this device."); setTimeout(stop, 500); return "GD Link is stopping on this device."; },
  get_screenshot: captureScreen, screen_info: screenInfo, list_windows: listWindows, focus_window: focusWindow, mouse_move: mouseMove, mouse_click: mouseClick,
  mouse_drag: mouseDrag, mouse_scroll: mouseScroll, type_text: typeText, press_key: pressKey,
});
