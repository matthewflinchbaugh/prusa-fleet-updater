// Makes Fleet Updater an application on this computer: npm run install-app, npm run uninstall-app.
// It is built here rather than downloaded, so it needs no signing certificate.
import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { HOME, findRunning } from './running.js';

const ID = 'io.github.matthewflinchbaugh.fleet-updater', NAME = 'Fleet Updater';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PARTS = ['package.json', 'LICENSE', 'dashboard.html', 'dashboard.css', 'dashboard.js', 'queues.js', 'src', 'icons', 'webapp'];
class Problem extends Error {}

/** Writes new files instead of cloning them, so the result is this computer's own build. */
export async function copyParts(from, to, parts = PARTS) {
  for (const p of parts) {
    if ((await lstat(join(from, p))).isDirectory()) {
      const inside = (await readdir(join(from, p))).filter((f) => !f.startsWith('.'));
      await mkdir(join(to, p), { recursive: true }); await copyParts(join(from, p), join(to, p), inside);
    } else { await mkdir(to, { recursive: true }); await writeFile(join(to, p), await readFile(join(from, p))); }
  }
}

/** The node command as the person's terminal finds it, because its full path changes with each version. */
export function nodePath(env = process.env, exe = process.platform === 'win32' ? 'node.exe' : 'node') {
  const real = realpathSync(process.execPath);
  for (const d of (env.PATH ?? '').split(delimiter)) { const p = join(d, exe); try { if (d && realpathSync(p) === real) return p; } catch { /* not here */ } }
  return process.execPath;
}

const plist = (app, key) => { try { return execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', join(app, 'Contents/Info.plist')], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return null; } };
export const madeByUs = (app) => plist(app, 'CFBundleIdentifier') === ID;
const exists = (p) => lstat(p).then(() => true, () => false);

export async function installMac({ apps = join(homedir(), 'Applications'), desktop = join(homedir(), 'Desktop'), node = nodePath() } = {}) {
  const app = join(apps, `${NAME}.app`), link = join(desktop, NAME);
  if (await exists(app) && !madeByUs(app)) throw new Problem(`${app} already exists and is a different app. Nothing was changed.`);
  await mkdir(apps, { recursive: true });
  const work = await mkdtemp(join(apps, '.fleet-updater-'));
  try {
    const made = join(work, `${NAME}.app`), res = join(made, 'Contents/Resources'), info = join(made, 'Contents/Info.plist');
    execFileSync('/usr/bin/osacompile', ['-s', '-o', made, join(ROOT, 'webapp/mac-app.applescript')]);
    await copyParts(ROOT, join(res, 'app'));
    await writeFile(join(res, 'start.sh'), await readFile(join(ROOT, 'webapp/mac-start.sh'))); await chmod(join(res, 'start.sh'), 0o755);
    await writeFile(join(res, 'node-path'), node);
    await writeFile(join(res, 'applet.icns'), await readFile(join(ROOT, 'webapp/app.icns'))); await rm(join(res, 'Assets.car'), { force: true });
    const { version } = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
    try { execFileSync('/usr/bin/plutil', ['-remove', 'CFBundleIconName', info], { stdio: 'ignore' }); } catch { /* older macOS does not set it */ }
    for (const [k, v] of [['CFBundleIdentifier', ID], ['CFBundleName', NAME], ['CFBundleDisplayName', NAME], ['CFBundleShortVersionString', version], ['CFBundleVersion', version]]) execFileSync('/usr/bin/plutil', ['-replace', k, '-string', v, info]);
    // Lets the app's window open the page from this computer, and nothing else without encryption.
    execFileSync('/usr/bin/plutil', ['-replace', 'NSAppTransportSecurity', '-json', '{"NSAllowsLocalNetworking":true}', info]);
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', made], { stdio: 'ignore' });
    const old = join(work, 'old.app');
    if (await exists(app)) await rename(app, old);
    try { await rename(made, app); } catch (e) { if (await exists(old)) await rename(old, app); throw e; }
  } finally { await rm(work, { recursive: true, force: true }); }
  let icon = null;
  try { if (!(await exists(link))) { await symlink(app, link); icon = link; } else if (await readlink(link).catch(() => null) === app) icon = link; } catch { /* the desktop may be off limits */ }
  return { app, icon };
}
export async function uninstallMac({ apps = join(homedir(), 'Applications'), desktop = join(homedir(), 'Desktop') } = {}) {
  const app = join(apps, `${NAME}.app`), link = join(desktop, NAME);
  if (await exists(app) && !madeByUs(app)) throw new Problem(`${app} is a different app. Nothing was changed.`);
  if (await readlink(link).catch(() => null) === app) await rm(link);
  await rm(app, { recursive: true, force: true });
}

const winFolder = () => join(HOME, 'app');
const powershell = (script, env) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] }).toString();
const EACH_LINK = "foreach ($d in 'Desktop','Programs') { $f = Join-Path ([Environment]::GetFolderPath($d)) 'Fleet Updater.lnk'; ";
async function installWindows() {
  const to = winFolder(); await rm(to, { recursive: true, force: true });
  await copyParts(ROOT, to); await writeFile(join(to, 'webapp/node-path'), nodePath());
  powershell(`$ErrorActionPreference = 'Stop'; $s = New-Object -ComObject WScript.Shell; ${EACH_LINK}$l = $s.CreateShortcut($f); $l.TargetPath = Join-Path $env:SystemRoot 'System32\\wscript.exe'; $l.Arguments = '"' + $env:FLEET_VBS + '"'; $l.IconLocation = $env:FLEET_ICO; $l.Save() }`, { FLEET_VBS: join(to, 'webapp', 'windows-start.vbs'), FLEET_ICO: join(to, 'webapp', 'app.ico') });
}
async function uninstallWindows() {
  powershell(`$s = New-Object -ComObject WScript.Shell; ${EACH_LINK}if ((Test-Path $f) -and $s.CreateShortcut($f).Arguments.Contains($env:FLEET_APPDIR)) { Remove-Item $f } }`, { FLEET_APPDIR: winFolder() });
  await rm(winFolder(), { recursive: true, force: true });
}

async function main(what) {
  const mac = process.platform === 'darwin';
  if (!mac && process.platform !== 'win32') throw new Problem('There is no installer for this system yet. Use npm start.');
  if (await findRunning()) throw new Problem('Fleet Updater is running. Quit it first, then run this again.');
  if (what === 'uninstall') {
    await (mac ? uninstallMac() : uninstallWindows());
    for (const f of ['running.json', 'error.txt', 'log.txt']) await rm(join(HOME, f), { force: true });
    console.log('Fleet Updater was removed.');
    if (!existsSync(join(HOME, 'browser'))) return;
    let forget = false;
    if (process.stdin.isTTY) { const q = createInterface({ input: process.stdin, output: process.stdout }); forget = /^y(es)?$/i.test((await q.question('Also delete the Prusa sign-in it keeps on this computer? (y/N) ')).trim()); q.close(); }
    if (forget) { await rm(join(HOME, 'browser'), { recursive: true, force: true }); console.log('The saved sign-in was deleted.'); } else console.log(`The saved sign-in was kept in ${join(HOME, 'browser')}.`);
    return;
  }
  if (what !== 'install') throw new Problem('Use npm run install-app or npm run uninstall-app.');
  if (mac) { const { app, icon } = await installMac(); console.log(`Installed ${app}\n${icon ? 'There is an icon on your desktop too.' : 'A desktop icon could not be added. Open it from Applications.'}`); }
  else { await installWindows(); console.log('Installed. Open Fleet Updater from the desktop or the Start menu.'); }
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv[2]).catch((e) => { console.error(e instanceof Problem ? e.message : e); process.exitCode = 1; });
