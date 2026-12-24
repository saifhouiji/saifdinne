/** Copies one database to a new file and checks the copy, away from the thread that serves the till. */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { PageCopy } from './backup.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync, closeSync, fsyncSync, openSync, renameSync, rmSync } from 'node:fs';
import { workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';

const { source, target, photos } = workerData as { source: string; target: string; photos?: PageCopy };

/** A snapshot only becomes visible once its referenced files are available.
 * File names are SHA-256 digests, so a restore never overwrites unrelated images. */
function copyPages(db: Database.Database, plan: PageCopy) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='document_pages'").get()) return;
  const pages = db.prepare(`SELECT DISTINCT file FROM document_pages p JOIN documents d ON d.id=p.document_id WHERE d.status <> 'dismissed'`);
  for (const { file } of pages.iterate() as Iterable<{ file: string }>) {
    if (!/^[0-9a-f]{64}\.jpg$/.test(file)) throw new Error('Nom de photo incorrect.');
    const dest = join(plan.to, file);
    if (!plan.restore && existsSync(dest)) continue;
    const valid = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex') + '.jpg' === file;
    if (existsSync(dest) && valid(readFileSync(dest))) continue;
    const path = plan.from.map(dir => join(dir, file)).find(existsSync);
    const bytes = path && readFileSync(path);
    if (!bytes || !valid(bytes)) throw new Error(`Photo de facture absente ou endommagée (${file}). Récupérez le dossier des documents.`);
    mkdirSync(plan.to, { recursive: true });
    const temp = dest + '.partiel';
    try {
      writeFileSync(temp, bytes, { flush: true });
      renameSync(temp, dest);
    } finally { rmSync(temp, { force: true }); }
  }
}
const partial = `${target}.partiel`;
rmSync(partial, { force: true });
try {
  const from = new Database(source, { readonly: true, fileMustExist: true });
  // A consistent picture of the database, even while sales are being written.
  try { from.prepare('VACUUM INTO ?').run(partial); } finally { from.close(); }
  const copy = new Database(partial, { readonly: true });
  try {
    if (copy.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('La copie est illisible.');
    if (!copy.prepare(`SELECT 1 FROM sqlite_schema WHERE name = 'stock_movements'`).get()) throw new Error("Ce fichier n'est pas une base Rackwell.");
    if (photos) copyPages(copy, photos);
  } finally { copy.close(); }
  const fd = openSync(partial, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
  // The previous copy stays in place until this one is complete and checked.
  renameSync(partial, target);
} finally { rmSync(partial, { force: true }); }
