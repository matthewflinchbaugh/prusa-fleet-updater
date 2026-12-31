# Privacy policy: Fleet Updater for Prusa Connect

Last updated: 2026-12-30

This covers the Chrome extension and the web app that runs on your own computer. Neither one collects, sells or shares your data. There is no analytics, advertising or tracking, and nothing is sent to the developer.

**What it reads.** Your printers' names, models, versions, states and queues, from Prusa Connect, to show them to you and carry out the commands you confirm.

**Where requests go**
- `connect.prusa3d.com`, from your own signed-in tab. The extension never sees your password and does not read your cookies. From version 1.1.0 it uses the access token that Prusa's page keeps in that tab, inside that tab only, to make requests to Prusa Connect. It does not store the token or send it anywhere else.
- Your own self-hosted server, only if you add one in Settings and allow it in Chrome.
- `github.com`, `api.github.com` and `release-assets.githubusercontent.com`, only when a self-hosted server is set up, to find and download Prusa's firmware files.

**What it stores, only in your browser**
- The progress of your last update run, including printer names.
- If you set up a self-hosted server: its address and the API credential you entered.

Removing the extension deletes this stored data.

**The web app** makes the same requests, but from a separate Chrome or Edge profile on your computer instead of your own tab. You sign in to Prusa in that browser window, so the web app never sees your password. The sign-in stays in that profile. The Prusa page's own access token is used there to make requests and is not copied out of it. **Sign out** deletes the profile. While it runs, it keeps its private local address in a file only your user account can read, and the installed app also keeps a short log of starts, stops and errors. The run progress and self-hosted settings above are kept in the browser where you open the page, or in the Mac app's own window storage.

Questions: open an issue in this repository.
