import { existsSync, mkdirSync, readdirSync, rmSync, statfsSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { now, today } from './db.ts';

const KEEP = 30;
const DAILY = /^rackwell-\d{4}-\d\d-\d\d\.db$/;

/** Where the data and its copies live. */
export const paths = () => {
  const file = resolve(process.env.RACKWELL_DB || 'data/rackwell.db');
  return { file, dir: resolve(process.env.RACKWELL_BACKUPS || join(file, '..', 'backups')), second: process.env.RACKWELL_BACKUP_COPY ? resolve(process.env.RACKWELL_BACKUP_COPY) : null };
};

/** Photos of documents, in a folder of their own for each database, so that the demo never mixes with the shop. */
export const photosOf = (file: string) => join(dirname(file), `${basename(file, '.db')}-documents`);

/** Writes a checked copy of a database. The target only appears once it is complete. */
export interface PageCopy { from: string[]; to: string; restore?: boolean }

export const snapshot = (source: string, target: string, photos?: PageCopy) => new Promise<void>((done, failed) => {
  new Worker(new URL('./backup-worker.ts', import.meta.url), { workerData: { source, target, photos } })
    .on('error', failed).on('exit', code => (code ? failed(new Error(`Copie interrompue (${code})`)) : done()));
});

export interface BackupStatus { at: string | null; problems: string[]; second: boolean }

export class Backups {
  status: BackupStatus;
  private file: string;
  private dir: string;
  private second: string | null;
  private running: Promise<string> | null = null;

  constructor({ file, dir, second }: { file: string; dir: string; second: string | null }) {
    this.file = file;
    this.dir = dir;
    this.second = second;
    this.status = { at: null, problems: [], second: !!second };
  }

  /** One file per day, refreshed at each call. Calls made together share one copy. */
  run(): Promise<string> {
    return (this.running ??= this.copy().finally(() => { this.running = null; }));
  }

  private async copy() {
    const problems: string[] = [];
    try {
      mkdirSync(this.dir, { recursive: true });
      const target = join(this.dir, `rackwell-${today()}.db`);
      const pages = join(this.dir, basename(photosOf(this.file)));
      await snapshot(this.file, target, { from: [photosOf(this.file)], to: pages });
      prune(this.dir);
      this.status.at = now();
      const disk = statfsSync(this.dir);
      if (disk.bavail * disk.bsize < Math.max(1e9, 3 * statSync(target).size)) problems.push('Le disque du poste principal est presque plein.');
      if (this.second) try {
        // Not created when missing: an unplugged USB disk must be noticed, not replaced by a folder on this disk.
        if (!existsSync(this.second)) throw new Error(`Dossier introuvable : ${this.second}`);
        const copy = join(this.second, basename(target));
        await snapshot(target, copy, { from: [pages], to: join(this.second, basename(pages)) });
        prune(this.second);
      } catch (e) {
        console.error(now(), 'La deuxième copie a échoué :', e);
        problems.push("La copie de secours sur l'autre disque a échoué. Vérifiez que la clé ou le disque est branché.");
      }
      return target;
    } catch (e) {
      console.error(now(), 'La sauvegarde a échoué :', e);
      problems.push('La dernière sauvegarde a échoué. Téléchargez une copie et prévenez la personne qui gère le poste principal.');
      throw e;
    } finally { this.status.problems = problems; }
  }
}

function prune(dir: string) {
  for (const old of readdirSync(dir).filter(f => DAILY.test(f)).sort().slice(0, -KEEP)) rmSync(join(dir, old));
}
