# GD Link

On-demand remote support agent. Requires Node.js 22 or newer.

Run from Command Prompt or PowerShell using `npx --yes --allow-git=all github:Gideonshaz/gd-link`. Requires Node.js 22+ and Git for Windows. On npm 12, `--allow-git=all` is required for GitHub-hosted npm packages; it applies to this command only. Review public repository source before execution.

Features: commands, long-running processes, process control, files (text, pictures, Word, Excel, PDF), background search, web pages, call history, screenshot, mouse/keyboard control, optional authorized Chrome bridge.

Pairing is one-time. Credentials are stored under the current user profile in `.gd-link/config.json` and are never included in this repository.

Stop the agent with Ctrl+C. Remote graphical controls require an active Windows desktop session.

Note: Avoid uploading any local pairing configurations, credentials or runtime logs.

## Platform support
Under Node.js on Android Termux all command, process, file, Office, PDF, search and history tools work. PDFs made there use a plain layout without emoji or Chinese; on Windows they are made with Edge or Chrome. Big pictures need `pkg install imagemagick` on Termux. However, desktop screenshot, mouse, keyboard, and window operations are currently implemented for Windows only. They require an interactive Windows desktop session.

## Chrome extension pairing
Chrome browser control requires the separately installed, authorized GideonDev Commander Bridge extension. Set `GDLINK_BROWSER_TOKEN` or place a locally generated `browser-pair.json` containing a `token` in `~/.gd-link/`. Never commit real pairing tokens, device secrets, or credentials to this public repository. A previously embedded default browser token was removed; any installation using it should rotate its token.

## Local mode (for an AI app on the same PC)
`gd-link --mcp` lets an MCP client such as Goose use GD Link's file, command, screen, mouse and keyboard tools directly over stdio. It needs no login, does not contact the hub and only controls the PC it runs on. It can run next to the normal agent. Chrome bridge tools are not included.

In Goose, add a command-line extension with the command `npx --yes --allow-git=all github:Gideonshaz/gd-link --mcp` and a timeout of 300. The AI gets the same access as the signed-in user, so keep tool approval on. Screen tools need a model that can read images.

## Device settings
Optional, in `~/.gd-link/settings.json` on each device: `shell`, `maxOutput`, `readLines`, `history`, `blockedCommands`, `allowedDirectories`. An AI can tighten the last two but not loosen them; edit the file yourself for that.

These two are guards against mistakes, not a security wall: `allowedDirectories` limits the file tools, but a command can still reach other folders.

A history of tool calls is kept only on the device, in `~/.gd-link/history.jsonl`. Commands are recorded as given, typed text and file contents are not. Set `history` to `false` to stop it.

## Tests
`npm install` then `node test/tools-test.mjs`.
