// Tool descriptions shared by the hub (hub/src/tool-defs.mjs is a copy of this file) and local mode.
const S = (description) => ({ type: "string", ...(description && { description }) });
const I = (description) => ({ type: "integer", ...(description && { description }) });
const B = (description) => ({ type: "boolean", description });
const READ = { readOnlyHint: true }, WRITE = { readOnlyHint: false, destructiveHint: false }, RISKY = { readOnlyHint: false, destructiveHint: true };
const tool = (name, description, properties = {}, required = [], annotations) =>
  ({ name, description, inputSchema: { type: "object", properties, required }, ...(annotations && { annotations }) });
const PID = I("Process number from start_process");
const WAIT = I("How long to wait for output, in milliseconds. Default 8000, max 50000");
const FOR = S("Return as soon as this text appears in the output");
const SHELL = S("Optional: powershell, pwsh, cmd, bash, sh. Default is the device's own");

export const FILE_TOOLS = [
  tool("run_command", "Run a shell command and wait for it to finish (PowerShell on Windows, bash elsewhere). For servers, builds, installs or anything interactive use start_process.",
    { command: S(), cwd: S("Folder to run in"), timeout: I("Seconds, default 60"), shell: SHELL }, ["command"]),
  tool("read_file", "Read a file or web page. Text: offset is a 1-based line (negative = last N lines). Also opens pictures (png, jpg, gif, webp), Excel .xlsx, Word .docx and PDF, and http(s) addresses as text.",
    { path: S("File path, or an http(s) address"), offset: I("First line or Excel row; negative = last N"), limit: I("Lines or rows, default 300"), sheet: S("Excel: sheet name or number"), range: S("Excel: e.g. A1:D20"), formulas: B("Excel: show formulas instead of values"), pages: S('PDF: e.g. "1-5" or "2,4"'), max_width: I("Pictures: shrink to this width") }, ["path"]),
  tool("write_file", 'Write a file (creates folders). mode: rewrite or append. .docx and .pdf take Markdown. .xlsx takes JSON: [["Name","Price"],["A",10]] or {"Sheet": [[...]]}; text starting with = is a formula.',
    { path: S(), content: S(), mode: { type: "string", enum: ["rewrite", "append"] }, encoding: { type: "string", enum: ["utf8", "base64"], description: "base64 writes any kind of file" } }, ["path", "content"]),
  tool("edit_block", "Replace an exact text block in a text or Word .docx file. Fails without changing the file if the match count differs.",
    { path: S(), old_text: S(), new_text: S(), expected_replacements: I("Default 1") }, ["path", "old_text", "new_text"]),
  tool("read_multiple_files", "Read up to 20 text, Word, Excel or PDF files in one call.",
    { paths: { type: "array", items: { type: "string" } }, max_chars_per_file: I() }, ["paths"]),
  tool("list_directory", "Compact folder listing. depth 1-3.", { path: S(), depth: I() }, ["path"]),
  tool("search_files", "Quick search by file name pattern and/or text inside. For big folders, patterns or line numbers use start_search.",
    { path: S(), name_glob: S("e.g. *.txt"), contains: S(), max_results: I("Default 50") }, ["path"]),
];

export const NEW_TOOLS = [
  // Long-running processes
  tool("start_process", "Start a program that keeps running: a server, build, download, or an interactive program such as python -i or node -i. Returns its pid and first output. Continue with read_process_output and interact_with_process.",
    { command: S(), cwd: S("Folder to run in"), shell: SHELL, timeout_ms: WAIT, wait_for: FOR }, ["command"], RISKY),
  tool("read_process_output", "Read new output from a process since the last read, waiting for it if needed. Or page through all of it with offset (1-based line, negative = last N lines) and limit.",
    { pid: PID, offset: I(), limit: I("Lines, default 200"), timeout_ms: I("Default 5000, max 50000"), wait_for: FOR }, ["pid"], READ),
  tool("interact_with_process", "Type into a running process and return what it answers.",
    { pid: PID, input: S("Text to type"), enter: B("Press Enter after it (default true)"), end_input: B("Close the input afterwards"), interrupt: B("Send Ctrl+C instead (not on Windows)"), timeout_ms: WAIT, wait_for: FOR }, ["pid"], RISKY),
  tool("force_terminate", "Stop a process started with start_process, and its children.", { pid: PID }, ["pid"], RISKY),
  tool("list_sessions", "List processes started with start_process: running, waiting for input, or finished.", {}, [], READ),
  // The device's own processes
  tool("list_processes", "List every process on the device with memory and processor time.",
    { filter: S("Only names or command lines containing this, or a pid"), sort: { type: "string", enum: ["memory", "cpu", "name", "pid"] }, limit: I("Default 40") }, [], READ),
  tool("kill_process", "Force-stop any process by its number. Unsaved work in it is lost.",
    { pid: I("Process number from list_processes"), tree: B("Also stop the processes it started") }, ["pid"], RISKY),
  // Files and folders
  tool("create_directory", "Create a folder, with any missing parent folders.", { path: S() }, ["path"], WRITE),
  tool("move_file", "Move or rename a file or folder, also between drives. Never replaces an existing file unless overwrite is true.",
    { source: S(), destination: S("New path, or an existing folder to move into"), overwrite: B("Replace an existing file") }, ["source", "destination"], RISKY),
  tool("get_file_info", "Size, dates, permissions and type of a file or folder, plus line count, Excel sheets or PDF pages.", { path: S() }, ["path"], READ),
  tool("edit_excel", "Change cells in an existing Excel .xlsx file, keeping its formatting. Use null to clear a cell; text starting with = is a formula.",
    { path: S(), sheet: S("Sheet name or number, default the first"), start_cell: S("Top-left cell, e.g. B2. Default A1"), rows: { type: "array", items: { type: "array", items: {} }, description: 'Rows of values, e.g. [["Total", 120], ["Paid", true]]' } }, ["path", "rows"], RISKY),
  tool("write_pdf", "Create a PDF from Markdown (HTML inside is fine), or change one: delete pages, insert new pages or pages from another PDF. Changes go to output_path; the original is kept.",
    { path: S("The new PDF, or the PDF to change"), content: S("Markdown, to create a PDF"), output_path: S("Where to save a changed PDF"),
      operations: { type: "array", description: "Changes, done in order", items: { type: "object", properties: { type: { type: "string", enum: ["delete", "insert"] }, pages: S('delete: e.g. "2" or "3-4"'), before_page: I("insert: default is the end"), content: S("insert: Markdown for the new pages"), source_pdf: S("insert: take pages from this PDF"), source_pages: S('e.g. "1-2"; default all') }, required: ["type"] } } }, ["path"], RISKY),
  // Background search
  tool("start_search", "Search a folder in the background by file name or by text inside files, with line numbers. Returns the first results and a search id.",
    { path: S(), pattern: S("Regular expression; for file names also *.txt style"), type: { type: "string", enum: ["files", "content"], description: "files = names (default), content = text inside" }, literal: B("Treat pattern as exact text"), file_glob: S('content: only these files, e.g. "*.js|*.ts"'), ignore_case: B("Default true"), context_lines: I("content: lines shown around a match, 0-10"), max_results: I("Default 1000"), include_everything: B("Also look inside node_modules and .git"), timeout_ms: I("How long to wait for first results, default 3000") }, ["path", "pattern"], READ),
  tool("get_more_search_results", "Read more results of a search, also while it is still running.", { id: S("Search id, e.g. s3"), offset: I("Default: where you left off; negative = last N"), limit: I("Default 100") }, ["id"], READ),
  tool("stop_search", "Stop a search. What it found can still be read.", { id: S() }, ["id"], WRITE),
  tool("list_searches", "List recent searches.", {}, [], READ),
  // About GD Link itself
  tool("get_recent_tool_calls", "What was done on this device through GD Link: time, tool, inputs, success or error. Good for picking up earlier work.",
    { limit: I("Default 30"), tool: S("Only this tool"), since: S("Date and time, e.g. 2026-12-23T08:00:00Z") }, [], READ),
  tool("get_tool_result", "Read the full result of an earlier call: the rest of a cut result, or one that finished after the connection gave up.",
    { call_id: S("From a cut result or get_recent_tool_calls"), offset: I("Start character"), limit: I("Characters, default 20000") }, ["call_id"], READ),
  tool("get_usage_stats", "How often each tool was used on this device, failures and average time.", {}, [], READ),
  tool("device_info", "About the device: system, GD Link version, user, folders, memory, disk space, running time.", {}, [], READ),
  tool("get_config", "GD Link settings of this device.", {}, [], READ),
  tool("set_config_value", "Change a GD Link setting: shell, maxOutput, readLines, history, blockedCommands, allowedDirectories. The last two can be tightened here; only the owner can loosen them, on the device.",
    { key: S(), value: { description: "New value: text, number, true/false, list, or null" } }, ["key", "value"], RISKY),
  tool("shutdown", "Stop GD Link on this device, and every process started with start_process. It can't be reached again until someone starts it there.", { confirm: B("Must be true") }, ["confirm"], RISKY),
];

// Longest time in seconds the hub should wait for a tool.
export function toolSeconds(name, a = {}) {
  if (name === "run_command") return (a.timeout || 60) + 15;
  if (["start_process", "read_process_output", "interact_with_process", "start_search", "get_more_search_results"].includes(name)) return Math.min((a.timeout_ms || 8000) / 1000, 50) + 20;
  if (["write_pdf", "write_file", "move_file", "read_file"].includes(name)) return 100;
  return undefined;
}
