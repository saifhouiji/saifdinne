import { X509Certificate } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { generate } from 'selfsigned';

/** The addresses other devices of the network can use to reach this PC. */
export function addresses() {
  // A restricted OS can deny interface enumeration. Local access and settings still work.
  try {
    return Object.values(networkInterfaces()).flatMap(list => list ?? []).filter(n => n.family === 'IPv4' && !n.internal).map(n => n.address);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).syscall !== 'uv_interface_addresses') throw e;
    return [];
  }
}

/**
 * Phone browsers only allow the camera on https. This certificate is made on this PC and kept beside
 * the data: phones show a warning because no authority signed it, then remember the choice.
 * It is not made again when the address of the PC changes, because that would bring the warning back for nothing.
 */
export async function certificate(file: string) {
  if (existsSync(file)) {
    const pem = readFileSync(file, 'utf8');
    try { if (Date.parse(new X509Certificate(pem).validTo) > Date.now() + 30 * 864e5) return pem; } catch { /* Damaged: make a new one. */ }
  }
  const { private: key, cert } = await generate([{ name: 'commonName', value: 'HouijiStore' }], {
    keyType: 'ec', algorithm: 'sha256',
    // Apple refuses certificates valid for more than 825 days.
    notBeforeDate: new Date(Date.now() - 864e5), notAfterDate: new Date(Date.now() + 800 * 864e5),
    extensions: [
      { name: 'basicConstraints', cA: false, critical: true },
      { name: 'keyUsage', digitalSignature: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, { type: 2, value: hostname() }, ...['127.0.0.1', ...addresses()].map(ip => ({ type: 7 as const, ip }))] },
    ],
  });
  const pem = `${key.trim()}\n${cert.trim()}\n`;
  writeFileSync(`${file}.partiel`, pem, { mode: 0o600 });
  renameSync(`${file}.partiel`, file);
  return pem;
}
