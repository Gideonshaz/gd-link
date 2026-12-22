# GD Link

On-demand remote support agent. Requires Node.js 22 or newer.

Run using `npx --yes github:Gideonshaz/gd-link` after the GitHub repository is published.

Features: command/file access, screenshot, mouse/keyboard control, optional authorized Chrome bridge.

Pairing is one-time. Credentials are stored under the current user profile in `.gd-link/config.json` and are never included in this repository.

Stop the agent with Ctrl+C. Remote graphical controls require an active Windows desktop session.

Note: Avoid uploading any local pairing configurations, credentials or runtime logs.