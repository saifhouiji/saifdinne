import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { ALL_PERMISSIONS, EMPLOYEE_PERMISSIONS } from '../shared/permissions.ts';
import { migrations } from './schema.ts';
import { DEFAULT_TEMPLATE } from '../shared/invoice-template.ts';

export type Row = Record<string, any>;

export class Db {
  raw: Database.Database;
  private cache = new Map<string, Database.Statement>();

  constructor(file: string, beforeUpdate?: (raw: Database.Database, version: number) => void) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.raw = new Database(file);
    this.raw.pragma('journal_mode = WAL');
    this.raw.pragma('synchronous = FULL'); // a finished sale must survive a power cut
    this.raw.pragma('foreign_keys = ON');
    this.raw.pragma('busy_timeout = 5000');
    this.migrate(beforeUpdate);
  }

  private migrate(beforeUpdate?: (raw: Database.Database, version: number) => void) {
    const done = this.raw.pragma('user_version', { simple: true }) as number;
    if (done > migrations.length) throw new Error('Cette base vient d\'une version plus récente de HouijiStore.');
    if (done > 0 && done < migrations.length) beforeUpdate?.(this.raw, done);
    migrations.slice(done).forEach((sql, i) => {
      this.raw.transaction(() => {
        this.raw.exec(sql);
        this.raw.pragma(`user_version = ${done + i + 1}`);
      })();
    });
    if (!this.get('SELECT 1 FROM roles')) {
      this.run('INSERT INTO roles (name, permissions, locked) VALUES (?, ?, 1)', 'Administrateur', JSON.stringify(ALL_PERMISSIONS));
      this.run('INSERT INTO roles (name, permissions) VALUES (?, ?)', 'Employé', JSON.stringify(EMPLOYEE_PERMISSIONS));
    }
    // A permission added by an update belongs to the administrator from the start.
    this.run('UPDATE roles SET permissions = ? WHERE locked = 1', JSON.stringify(ALL_PERMISSIONS));
    // Tells this shop from another one (or the demo) opened at the same address, so a waiting sale never lands in the wrong database.
    this.run(`INSERT OR IGNORE INTO settings VALUES ('shopId', ?)`, JSON.stringify(randomUUID()));
  }

  private stmt(sql: string) {
    let s = this.cache.get(sql);
    if (!s) this.cache.set(sql, (s = this.raw.prepare(sql)));
    return s;
  }
  /** Reads only: the database itself refuses any change made inside. */
  reading<T>(fn: () => T): T {
    this.raw.pragma('query_only = ON');
    try { return fn(); } finally { this.raw.pragma('query_only = OFF'); }
  }
  get<T = Row>(sql: string, ...args: unknown[]) { return this.stmt(sql).get(...args) as T | undefined; }
  all<T = Row>(sql: string, ...args: unknown[]) { return this.stmt(sql).all(...args) as T[]; }
  run(sql: string, ...args: unknown[]) { return this.stmt(sql).run(...args); }
  insert(sql: string, ...args: unknown[]) { return Number(this.run(sql, ...args).lastInsertRowid); }
  /** Runs everything or nothing. The write lock is taken first, so checks inside cannot go stale. */
  tx<T>(fn: () => T): T { return this.raw.transaction(fn).immediate(); }
}

export class AppError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const fail = (message: string, code = 'invalid', status = 400): never => { throw new AppError(status, code, message); };

/** Replaced only by the demo, to spread example sales over past weeks. */
export const clock = { now: () => Date.now() };
export const now = () => new Date(clock.now()).toISOString();
/** Tunisia is UTC+1 all year. Use this to group timestamps by local day. */
export const LOCAL_DAY = (col: string) => `date(${col}, '+1 hour')`;
/** The instant a local day starts. Comparing `at` with it, instead of LOCAL_DAY(at), lets SQLite use the index. */
export const dayStart = (day: string, plusDays = 0) => new Date(Date.parse(day) - 3600_000 + plusDays * 864e5).toISOString();
export const today = () => new Date(clock.now() + 3600_000).toISOString().slice(0, 10);

/** `at` is set for something that happened earlier, such as a sale made while the server was off. */
export interface Ctx { db: Db; at?: string; user: { id: number; name: string; permissions: Set<string> } }

export const when = (ctx: Ctx) => ctx.at ?? now();
export const can = (ctx: Ctx, permission: string) => ctx.user.permissions.has(permission);
export const need = (ctx: Ctx, permission: string) => {
  if (!can(ctx, permission)) fail("Vous n'avez pas l'autorisation pour cette action.", 'forbidden', 403);
};

export function audit(ctx: Ctx, action: string, entity: string, id: unknown, detail?: unknown, review = false) {
  ctx.db.run('INSERT INTO audit_log (at, user_id, action, entity, entity_id, detail, review) VALUES (?,?,?,?,?,?,?)',
    now(), ctx.user.id, action, entity, id == null ? null : String(id), detail === undefined ? null : JSON.stringify(detail), review ? 1 : 0);
}

export function nextNumber(db: Db, prefix: string) {
  const key = `${prefix}-${today().slice(0, 4)}`;
  const { value } = db.get<{ value: number }>('INSERT INTO counters VALUES (?, 1) ON CONFLICT (key) DO UPDATE SET value = value + 1 RETURNING value', key)!;
  return `${key}-${String(value).padStart(5, '0')}`;
}

/**
 * Runs an operation once per client-generated id. A repeated request (double
 * click, retry after a lost connection) returns the first result. With a
 * `digest`, the same id with another content is refused instead of ignored.
 */
export function once<T>(ctx: Ctx, id: string, kind: string, fn: () => T, digest: string | null = null): T {
  return ctx.db.tx(() => {
    const seen = ctx.db.get('SELECT kind, result, digest FROM operations WHERE id = ?', id);
    if (seen) {
      if (seen.kind !== kind) fail('Identifiant déjà utilisé.', 'duplicate', 409);
      const result = JSON.parse(seen.result);
      if (digest && seen.digest && digest !== seen.digest) fail(`Déjà enregistré sous le numéro ${result.number}, avec un autre contenu. Vérifiez dans « Ventes » avant de recommencer.`, 'changed', 409);
      return result as T;
    }
    const result = fn();
    ctx.db.run('INSERT INTO operations (id, kind, result, at, digest) VALUES (?,?,?,?,?)', id, kind, JSON.stringify(result ?? null), now(), digest);
    return result;
  });
}

export const DEFAULT_SETTINGS = {
  shopId: '',
  shopName: 'Ma quincaillerie', address: '', phone: '', taxId: '', receiptFooter: 'Merci de votre visite',
  stampDuty: 0, maxDiscount: 0, adjustmentLimit: 0, vatRate: 19,
  /** Largest cash refund or expense without 'cash.withdraw'. */
  maxCashOut: 100_000,
  /** Percentage by which a delivered price may differ from the order without approval. */
  costTolerance: 5,
  /** Where returned goods go. Null: back to the shelves they were sold from. */
  returnLocationId: null as number | null,
  invoiceTemplate: DEFAULT_TEMPLATE,
};
export type Settings = typeof DEFAULT_SETTINGS;
export function settings(db: Db): Settings {
  const stored = Object.fromEntries(db.all('SELECT key, value FROM settings').map(r => [r.key, JSON.parse(r.value)]));
  return { ...DEFAULT_SETTINGS, ...stored, invoiceTemplate: { ...DEFAULT_TEMPLATE, ...stored.invoiceTemplate } };
}
