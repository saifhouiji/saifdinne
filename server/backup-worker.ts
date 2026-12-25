/** Copies one database to a new file and checks the copy, away from the thread that serves the till. */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { MissingPhoto, PageCopy } from './backup.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync, closeSync, fsyncSync, openSync, renameSync, rmSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';

const { source, target, photos } = workerData as { source: string; target: string; photos?: PageCopy };

const valid = (path: string, file: string) => { try { return createHash('sha256').update(readFileSync(path)).digest('hex') + '.jpg' === file; } catch { return false; } };

/**
 * Copies the photos the database refers to, and says which ones could not be found intact. A lost photo is reported and
 * never costs the sales and the stock. File names are SHA-256 digests, so a restore never overwrites unrelated images.
 */
function copyPages(db: Database.Database, plan: PageCopy): MissingPhoto[] {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='document_pages'").get()) return [];
  const missing: MissingPhoto[] = [];
  const pages = db.prepare(`SELECT p.file, d.id, d.at, d.number, s.name AS supplier FROM document_pages p JOIN documents d ON d.id=p.document_id LEFT JOIN suppliers s ON s.id=d.supplier_id WHERE d.status <> 'dismissed' GROUP BY p.file ORDER BY d.id, p.id`);
  for (const { file, ...paper } of pages.iterate() as Iterable<MissingPhoto & { file: string }>) {
    const dest = join(plan.to, file), named = /^[0-9a-f]{64}\.jpg$/.test(file);
    if (named && existsSync(dest) && (!plan.restore || valid(dest, file))) continue;
    const path = named && plan.from.map(dir => join(dir, file)).find(p => valid(p, file));
    if (!path) { missing.push(paper); continue; }
    mkdirSync(plan.to, { recursive: true });
    const temp = dest + '.partiel';
    try {
      writeFileSync(temp, readFileSync(path), { flush: true });
      renameSync(temp, dest);
    } finally { rmSync(temp, { force: true }); }
  }
  return missing;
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
    if (!copy.prepare(`SELECT 1 FROM sqlite_schema WHERE name = 'stock_movements'`).get()) throw new Error("Ce fichier n'est pas une base HouijiStore.");
  } finally { copy.close(); }
  const fd = openSync(partial, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
  // The previous copy stays in place until this one is complete and checked.
  renameSync(partial, target);
  if (photos) {
    const done = new Database(target, { readonly: true });
    try { parentPort!.postMessage(copyPages(done, photos)); } finally { done.close(); }
  }
} finally { rmSync(partial, { force: true }); }
