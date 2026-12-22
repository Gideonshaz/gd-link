# GD Link

On-demand remote support agent. Requires Node.js 22 or newer.

Run from Command Prompt or PowerShell using `npx --yes --allow-git=all github:Gideonshaz/gd-link`. Requires Node.js 22+ and Git for Windows. On npm 12, `--allow-git=all` is required for GitHub-hosted npm packages; it applies to this command only. Review public repository source before execution.

Features: command/file access, screenshot, mouse/keyboard control, optional authorized Chrome bridge.

Pairing is one-time. Credentials are stored under the current user profile in `.gd-link/config.json` and are never included in this repository.

Stop the agent with Ctrl+C. Remote graphical controls require an active Windows desktop session.

Note: Avoid uploading any local pairing configurations, credentials or runtime logs.