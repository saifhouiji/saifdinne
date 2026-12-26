/**
 * Puts a backup in place of the current database. Stop HouijiStore first.
 *   npm run restore                 lists the backups
 *   npm run restore -- <file>       restores one; the replaced database is kept beside it
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { paths, photosOf, snapshot } from './backup.ts';

const { file, dir } = paths();
const stop = (message: string): never => { console.error(message); process.exit(1); };

const choice = process.argv[2];
if (!choice) {
  console.log(`Sauvegardes dans ${dir} :`);
  for (const f of existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.db')).sort() : []) console.log(`  ${f}`);
  stop('Indiquez le fichier à restaurer.');
}
const source = [resolve(choice!), join(dir, choice!)].find(existsSync) ?? stop(`Fichier introuvable : ${choice}`);
if (existsSync(file) && inUse()) stop("HouijiStore utilise encore la base. Arrêtez-le avant de restaurer.");

mkdirSync(dirname(file), { recursive: true });
const incoming = `${file}.restauration`;
// Checked before anything is moved: a damaged backup never replaces the current data.
const pages = photosOf(file);
const from = [join(dirname(source), basename(pages)), join(dirname(source), 'rackwell-documents')];
if (process.argv[3]) from.unshift(resolve(process.argv[3]));
const missing = await snapshot(source, incoming, { from, to: pages, restore: true }).catch(e => { rmSync(incoming, { force: true }); return stop(`Cette sauvegarde ne peut pas être utilisée : ${e.message}`); });
const aside = `${file}.remplacee-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
for (const end of ['', '-wal', '-shm']) if (existsSync(file + end)) renameSync(file + end, aside + end);
renameSync(incoming, file);
console.log(`Base restaurée depuis ${source}.`);
if (existsSync(aside)) console.log(`L'ancienne base est gardée ici : ${aside}`);
if (missing.length) {
  console.log(`\nToutes les données sont là, mais ${missing.length} photo(s) de documents sont introuvables ou abîmées :`);
  for (const m of missing) console.log(`  ${m.at.slice(0, 10)}  ${m.number || `document ${m.id}`}${m.supplier ? `, ${m.supplier}` : ''}`);
  console.log(`Si vous retrouvez leur dossier (${basename(pages)}), copiez ses fichiers dans ${pages}`);
}

function inUse() {
  try {
    const db = new Database(file, { timeout: 500 });
    try { db.pragma('locking_mode = EXCLUSIVE'); db.exec('BEGIN EXCLUSIVE; ROLLBACK'); return false; } finally { db.close(); }
  } catch (e) { return ['SQLITE_BUSY', 'SQLITE_LOCKED'].includes((e as { code?: string }).code ?? ''); }
}
