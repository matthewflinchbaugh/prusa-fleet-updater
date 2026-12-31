# Fleet Updater for Prusa Connect

Manage many Prusa printers from one page. Use it as a **Chrome extension** or as a **web app that runs on your own computer**, which can also be [installed as an application](#install-it-as-an-application) with its own icon:

- **Update firmware** on every printer you pick, and see which are done, updating or waiting.
- **Set printers ready or not ready**, several at once.
- **See every queue on one page**, remove jobs across printers, or clear whole queues.
- **Start the next job** on several printers.

![Printers tab](docs/printers.png)
![Queues tab](docs/queues.png)

*The pictures show pretend printers.*

> **Unofficial.** This project is not made, endorsed or supported by Prusa Research. "Prusa" and "Prusa Connect" belong to their owner. It uses the same web requests as the Prusa Connect site, which are not a documented public API, so it can stop working if Prusa changes the site.

## Which one?
| | Chrome extension | Web app on your computer |
|---|---|---|
| **Needs** | Chrome | Node.js 22 or newer, and Chrome or Edge |
| **Sign-in** | Uses your open Prusa Connect tab | You sign in once in a separate window |
| **Open the page in** | Chrome | Any browser on the same computer |

Both show the same page. Use only one of them at a time, because they do not know about each other's runs.

## Install the extension

**You need**
- Google Chrome 116 or newer on a computer.
- A Prusa account with your printers already added to [Prusa Connect](https://connect.prusa3d.com).
- For firmware updates, a USB stick in each printer. The firmware file is stored on it.

**Steps**
1. On this page, click the green **Code** button, then **Download ZIP**.
2. Unzip it and move the folder somewhere permanent, such as Documents. Chrome runs the extension from that folder, so it stops working if you delete or move it.
3. In Chrome, open `chrome://extensions`.
4. Turn on **Developer mode** (top right).
5. Click **Load unpacked** and choose the unzipped folder, the one that contains `manifest.json`.
6. Optional: click the puzzle-piece icon in Chrome's toolbar and pin **Fleet Updater for Prusa Connect**.

## Set up the extension
1. Open https://connect.prusa3d.com in the same Chrome profile and sign in.
2. Click the extension's icon. The dashboard opens and lists your printers within a few seconds.
3. Check that the printers and versions match what Prusa Connect shows.

The dashboard uses your signed-in Prusa Connect tab. If none is open, it opens a pinned one by itself. There is nothing else to configure for the cloud service.

## Install it as an application
This puts **Fleet Updater** on your computer with its own icon and no terminal window. It is the web app below, made easier to open.

1. Install [Node.js](https://nodejs.org) 22 or newer, and Google Chrome or Microsoft Edge if you have neither.
2. Click the green **Code** button on this page, then **Download ZIP**, and unzip it.
3. Open the `webapp` folder and double-click the installer:
   - **Mac:** `Install Fleet Updater.command`. If macOS blocks it, open a terminal in the unzipped folder and run `npm run install-app`.
   - **Windows:** `Install Fleet Updater.bat`. This one has not been tried on a real Windows computer yet.
4. Open **Fleet Updater** from the desktop, or from your own Applications folder (Mac) or the Start menu (Windows). Sign in as described in step 4 of the next section.

- **Bring the window back:** click its icon in the Dock (Mac), or open Fleet Updater again. Closing the window does not stop the program.
- **Stop it:** press **Quit** on the page. On a Mac you can also quit from the Dock, but that does not warn you about running updates.
- **Update it:** quit, download the new version, and run the installer again. macOS may show an App Management notice, because the installer replaces the old app.
- **Remove it:** quit, then run `npm run uninstall-app` in the unzipped folder (download it again if you deleted it). It asks whether to delete the saved Prusa sign-in too.

The app keeps its own copy of the files, so you can delete the download afterwards.

## Run it as a web app
1. Install [Node.js](https://nodejs.org) 22 or newer, and Google Chrome or Microsoft Edge if you have neither.
2. Click the green **Code** button on this page, then **Download ZIP**, and unzip it.
3. Start it:
   - **Mac:** open the `webapp` folder and double-click `Start Fleet Updater.command`. If macOS blocks it, use the command below instead.
   - **Windows:** open the `webapp` folder and double-click `Start Fleet Updater.bat`.
   - **Any system:** open a terminal in the unzipped folder and run `npm start`.
4. The page opens in your browser. Press **Sign in to Prusa** and sign in, in the window that opens. When you see your printers there, go back to the page and press **I have signed in**.

You stay signed in for next time. Keep the terminal window open while you use the page. To stop, press Ctrl+C there.

- **If the page says it is not connected,** open it again with the private address shown in the terminal. The address changes at every start. Do not share it.
- **To update,** stop it, replace the files with a new download, and start it again.
- **To remove it,** press **Sign out** first, which deletes the sign-in it keeps, then delete the folder.
- **Tested on a Mac with Chrome.** Windows, Linux and Edge have not been tried yet. If your browser is not found, set `FLEET_BROWSER` to its full path.

## First use
Start small, with one printer you can see.

1. **Set ready:** tick an idle printer with an empty queue, press **Set ready**, confirm the sheet, and wait for its row to say "Set ready". Then use **Set not ready** to undo it.
2. **Update firmware:** open the **Needs update** filter, tick one printer, press **Update selected**, and confirm. Its row goes through Sending file, Installing and Restarting to Updated.
3. **Manage queues:** open the **Queues** tab, tick the jobs you no longer need, and press **Remove selected**. **Clear queue** removes every waiting job on one printer.

## Update the extension
1. Download the ZIP again and replace the files in the same folder.
2. In `chrome://extensions`, press the reload arrow on the extension's card.
3. Close the old dashboard and click the icon to open a new one.

## If something does not work
| What you see | What to do |
|---|---|
| No printers, or "Sign in again" | Sign in at https://connect.prusa3d.com in the same Chrome profile, then press **Refresh** |
| "The extension is out of date in Chrome" | Press **Restart extension**, then open the dashboard again |
| The confirm button is grey | Tick every box in the list. The line above the button says how many are left |
| A printer cannot be ticked | It is offline, or already busy with an update or command |
| **Set ready** leaves out a printer | It has a job waiting. Use **Start next** instead, or remove the job first |
| "Needs attention" or "Not confirmed" | Look at the printer's own screen before trying again. Do not switch it off during an installation |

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
Optional.

1. On your server, open **Settings**, then **API credentials**, and create one with the administer scope.
2. In the dashboard, press **Settings** and tick **Include a self-hosted Prusa Connect server**.
3. Enter the server's address, such as `http://192.168.1.50:8080`, paste the credential, and press **Save**.
4. In the extension, Chrome asks for access to that address and to GitHub, where the firmware files come from. Allow it.

The credential is kept only in this browser. Firmware updates through a self-hosted server have been tested only against a simulated server. The ready and queue controls are for the cloud service only.

## Privacy
Nothing is collected, and no data is sent to the developer. See [PRIVACY.md](PRIVACY.md).

## How it is built
Plain JavaScript with no dependencies or build step.

- `content.js` makes requests inside your signed-in Prusa Connect tab, so the extension never sees or stores your password. `src/relay-rules.js` lists the only requests it may make.
- `webapp/server.js` serves the page to this computer only. It refuses requests without the key made at each start, and applies the same list of allowed requests. `webapp/browser.js` runs a separate Chrome with its own profile, which holds your Prusa sign-in and makes the requests.
- `src/providers/` holds everything that depends on Prusa's cloud or a self-hosted server.
- `src/planner.js` and `src/runner.js` decide and run updates. `src/actions.js` handles ready states and queues.
- `src/lock.js` can limit commands to chosen printers.

`npm test` runs the tests against a simulated server. `npm run demo`, then http://localhost:4178/dashboard.html, shows the page with pretend printers.

## Licence
Copyright (C) 2026 matthewflinchbaugh

Licensed under the GNU Affero General Public License, version 3, the same licence PrusaSlicer uses. See [LICENSE](LICENSE). It comes with no warranty.
