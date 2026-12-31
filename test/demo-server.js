// The dashboard with pretend printers: npm run demo, then http://localhost:4178/dashboard.html
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeConnect } from './fake-connect.js';

const root = join(fileURLToPath(import.meta.url), '../..');
const fake = new FakeConnect({ sendMs: 3000, restartMs: 8000 });
for (let i = 1; i <= 5; i++) fake.add(`Demo-C1-${i}`);
fake.add('Demo-C1L-1', { type: '8.1.0', model: 'Prusa CORE One L', has: true });
fake.add('Demo-C1L-2', { type: '8.1.0', model: 'Prusa CORE One L', state: 'PRINTING' });
fake.add('Demo-MK4S-1', { type: '1.4.0', model: 'Original Prusa MK4S', mode: 'refuse' });
fake.add('Demo-MK4S-2', { type: '1.4.0', model: 'Original Prusa MK4S', state: 'FINISHED' });
fake.add('Demo-friend', { type: '8.1.0', model: 'Prusa CORE One L', owner: 2, team: 'Someone else' });
fake.add('Demo-done', { firmware: '9.2.0+17496' });
fake.add('Demo-alpha', { firmware: '9.2.1-ALPHA+17502' });
fake.add('Demo-SL1S', { update: false, model: 'Original Prusa SL1S SPEED', firmware: '1.8.0', state: 'OFFLINE' });
const job = (id, name, over = {}) => ({ id, name: `${name}_0.4n_0.2mm_PETG_1h12m.bgcode`, ...over });
fake.add('Demo-Q-1', { firmware: '9.2.0+17496', state: 'FINISHED', jobs: [job(1, 'bracket-left'), job(2, 'bracket-right'), job(3, 'spacer', { copies: 4 })] });
fake.add('Demo-Q-2', { firmware: '9.2.0+17496', state: 'PRINTING', current: { name: 'long-housing.bgcode' }, jobs: [job(4, 'housing-lid', { inHours: 60 }), job(5, 'clip')] });
fake.add('Demo-Q-3', { firmware: '9.2.0+17496', jobs: [job(6, 'red-label', { material: 'PLA' })] });
fake.add('Demo-Q-4', { firmware: '9.2.0+17496', jobs: [job(7, 'not-copied-yet', { noFile: true })] });
fake.add('Demo-Q-5', { firmware: '9.2.0+17496', state: 'READY' });
fake.add('Demo-Q-6', { firmware: '9.2.0+17496', mode: 'refuse' });
fake.add('Demo-Q-7', { firmware: '9.2.0+17496', state: 'OFFLINE', jobs: [job(8, 'old-job')] });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
createServer(async (req, res) => {
  if (req.url.startsWith('/app/')) {
    let text = ''; for await (const c of req) text += c;
    const r = fake.handle({ method: req.method, path: req.url, body: text ? JSON.parse(text) : undefined });
    res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify(r.body)); return;
  }
  const file = normalize(join(root, new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(root) || !TYPES[extname(file)]) return void res.writeHead(404).end();
  try { res.writeHead(200, { 'content-type': TYPES[extname(file)] }).end(await readFile(file)); } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
}).listen(4178, '127.0.0.1');
