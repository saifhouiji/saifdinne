import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

/** Programs still using a folder. Windows refuses to delete an open database, so they stop first. */
const running = new Map<string, (() => Promise<void>)[]>();

export function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'rackwell-test-'));
  t.after(async () => {
    for (const kill of running.get(dir) ?? []) await kill();
    running.delete(dir);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return dir;
}
export async function freePort() {
  const s = createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address() as AddressInfo;
  s.close();
  await once(s, 'close');
  return port;
}
/** The real program, in its own process, so it can be killed. */
export async function start(t: TestContext, dir: string, port: number, securePort = 0, remotePort = 0) {
  const child = spawn(process.execPath, ['server/index.ts'], { env: { ...process.env, PORT: String(port), PORT_HTTPS: String(securePort), PORT_REMOTE: String(remotePort), HOST: '127.0.0.1', RACKWELL_DB: join(dir, 'rackwell.db'), RACKWELL_BACKUPS: '', RACKWELL_BACKUP_COPY: '' }, stdio: 'pipe' });
  const kill = async () => { child.kill('SIGKILL'); if (child.exitCode === null && child.signalCode === null) await once(child, 'exit'); };
  running.set(dir, [...(running.get(dir) ?? []), kill]);
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  for (let i = 0; !out.includes('HouijiStore est prêt'); i++) {
    if (i > 200 || child.exitCode !== null) throw new Error(`Not started: ${out}`);
    await new Promise(r => setTimeout(r, 50));
  }
  let cookie = '';
  const post = async (path: string, body: object) => {
    const r = await fetch(`http://127.0.0.1:${port}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    if (!r.ok) throw new Error(await r.text());
    return r.json();
  };
  const get = async (path: string) => { const r = await fetch(`http://127.0.0.1:${port}/api${path}`, { headers: { cookie } }); if (!r.ok) throw new Error(await r.text()); return r.json(); };
  return { get, post, kill };
}
