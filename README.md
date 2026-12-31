# Fleet Updater for Prusa Connect

A Chrome extension that manages many Prusa printers from one page:

- **Update firmware** on every printer you pick, and see which are done, updating or waiting.
- **Set printers ready or not ready**, several at once.
- **See every queue on one page**, remove jobs across printers, or clear whole queues.
- **Start the next job** on several printers.

![Printers tab](docs/printers.png)
![Queues tab](docs/queues.png)

*The pictures show pretend printers.*

> **Unofficial.** This project is not made, endorsed or supported by Prusa Research. "Prusa" and "Prusa Connect" belong to their owner. It uses the same web requests as the Prusa Connect site, which are not a documented public API, so it can stop working if Prusa changes the site.

## Install
1. Download this repository (Code, then Download ZIP) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and pick the folder.
4. Sign in at https://connect.prusa3d.com, then click the extension's icon.

After changing or updating the files, press the reload arrow on the extension's card and open a new dashboard. Needs Chrome 116 or newer.

## Before you use it
These commands act on real machines.

- **Stay near the printers.** Firmware updates restart them, and some may stop at a question on their screen.
- **Every printer you pick starts at once.** Try one printer of each model before a large batch.
- **Setting a printer ready means its next queued job may start by itself.** Check that the sheet is in place, empty and clean.
- **Removed jobs cannot be restored** from this page.
- Keep the page open and the computer awake during updates.

## How it behaves
- It only offers stable releases, and never a downgrade.
- An update command is sent once and never retried by itself. A printer counts as updated only when it reports the new version.
- Printers that are printing wait until they finish and someone confirms the bed is clear.
- Removing jobs always sends the exact jobs you confirmed, so a job added in the meantime stays.
- "Start next" sets a printer ready and relies on Prusa Connect to start the first job. This part has been tested only against a simulated server.

## Self-hosted Prusa Connect
Optional, under **Settings**. Enter your server's address and an API credential you created there. Chrome asks before the extension may reach that address. The credential is kept only in this browser. Firmware updates through a self-hosted server have been tested only against a simulated server. The ready and queue controls are for the cloud service only.

## Privacy
Nothing is collected, and no data is sent to the developer. See [PRIVACY.md](PRIVACY.md).

## How it is built
Plain JavaScript with no dependencies or build step.

- `content.js` makes requests inside your signed-in Prusa Connect tab, so the extension never sees or stores your password. `src/relay-rules.js` lists the only requests it may make.
- `src/providers/` holds everything that depends on Prusa's cloud or a self-hosted server.
- `src/planner.js` and `src/runner.js` decide and run updates. `src/actions.js` handles ready states and queues.
- `src/lock.js` can limit commands to chosen printers.

`npm test` runs the tests against a simulated server. `npm run demo`, then http://localhost:4178/dashboard.html, shows the page with pretend printers.
