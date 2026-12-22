# GD Link

On-demand remote support agent. Requires Node.js 22 or newer.

Run from Command Prompt or PowerShell using `npx --yes --allow-git=all github:Gideonshaz/gd-link`. Requires Node.js 22+ and Git for Windows. On npm 12, `--allow-git=all` is required for GitHub-hosted npm packages; it applies to this command only. Review public repository source before execution.

Features: command/file access, screenshot, mouse/keyboard control, optional authorized Chrome bridge.

Pairing is one-time. Credentials are stored under the current user profile in `.gd-link/config.json` and are never included in this repository.

Stop the agent with Ctrl+C. Remote graphical controls require an active Windows desktop session.

Note: Avoid uploading any local pairing configurations, credentials or runtime logs.

## Platform support
The GD Link agent can start under Node.js on Android Termux for shell/file tools, but desktop screenshot, mouse, keyboard, and window operations are currently implemented for Windows only. They require an interactive Windows desktop session.

## Chrome extension pairing
Chrome browser control requires the separately installed, authorized GideonDev Commander Bridge extension. Set `GDLINK_BROWSER_TOKEN` or place a locally generated `browser-pair.json` containing a `token` in `~/.gd-link/`. Never commit real pairing tokens, device secrets, or credentials to this public repository. A previously embedded default browser token was removed; any installation using it should rotate its token.
