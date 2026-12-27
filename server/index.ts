import { mkdirSync } from 'node:fs';
import { createServer } from 'node:https';
import { dirname, join } from 'node:path';
import { buildApp } from './app.ts';
import { Backups, paths, photosOf } from './backup.ts';
import { Db, now } from './db.ts';
import { addresses, certificate } from './https.ts';
import { openRemote } from './remote.ts';

const where = paths();
const port = Number(process.env.PORT ?? 3000);
// Behind an https proxy the phones already have a secure address. PORT_HTTPS=0 turns this one off.
const securePort = process.env.HTTPS === '1' ? 0 : Number(process.env.PORT_HTTPS ?? port + 443);
// The read-only entrance for administrators away from the shop, for a Cloudflare tunnel on this computer. PORT_REMOTE=0 closes it.
const remotePort = Number(process.env.PORT_REMOTE ?? port + 444);
const host = process.env.HOST ?? '0.0.0.0';

// An update can change the database. Keep the state from before it, so the update can be undone.
const db = new Db(where.file, (raw, version) => {
  mkdirSync(where.dir, { recursive: true });
  raw.prepare('VACUUM INTO ?').run(join(where.dir, `avant-mise-a-jour-v${version}-${now().replace(/\D/g, '').slice(0, 14)}.db`));
});
const backups = new Backups(where);
const opts: Parameters<typeof buildApp>[1] = { backups, photos: photosOf(where.file), publish: true };
const app = buildApp(db, opts);

let closing = false;
async function close(code: number) {
  if (closing) return;
  closing = true;
  setTimeout(() => process.exit(code), 5000).unref();
  await app.close();
  db.raw.close();
  process.exit(code);
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => close(0));

try { await app.listen({ port, host }); } catch (e) {
  if ((e as { code?: string }).code === 'EADDRINUSE') console.error(`Le port ${port} est déjà utilisé. HouijiStore est peut-être déjà ouvert sur ce poste.`);
  else console.error(now(), e);
  process.exit(1);
}
// The same application on https, for the camera of the phones. The shop still opens if this fails.
if (securePort) try {
  const pem = await certificate(join(dirname(where.file), 'https.pem'));
  const secure = createServer({ key: pem, cert: pem }, app.routing);
  await new Promise<void>((done, failed) => { secure.once('error', failed).listen(securePort, host, done); });
  opts.securePort = securePort;
} catch (e) { console.error(now(), "L'adresse https n'est pas disponible : les téléphones ne pourront pas scanner.", e); }

if (remotePort) await openRemote(app, remotePort).catch(e => console.error(now(), "L'entrée de consultation à distance n'est pas disponible.", e));

console.log(`HouijiStore est prêt : http://localhost:${port}`);
if (host === '0.0.0.0') for (const address of addresses())
  console.log(`  depuis un autre appareil du réseau : ${opts.securePort ? `https://${address}:${opts.securePort}` : `http://${address}:${port}`}`);

// Failures are logged and shown to the administrator by Backups itself.
const backup = () => backups.run().catch(() => {});
await backup();
setInterval(backup, 3600_000).unref();
