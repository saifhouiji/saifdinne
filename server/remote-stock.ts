/**
 * The stock on the phones of the administrators, away from the shop. A copy goes to the showroom site, on a page of its own that can
 * only be read, so it still opens while this PC is off. Nothing is sent before an administrator joins a phone, and removing the last
 * one erases the copy. No password goes online: this PC makes a link that works once, and the site keeps only its hash.
 */
import { createHash, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { z } from 'zod';
import { AppError, audit, fail, need, now, settings, type Ctx, type Db } from './db.ts';
import type { Showroom } from './showroom.ts';

const pack = promisify(gzip);
const INVITE = 15, TICK = 15_000, RETRY = 60_000;
/** Changes go together, at most once a minute. Without any change the site still hears from the shop, so the page can tell that the PC is off. */
const EVERY = 60_000, HEARTBEAT = 10 * 60_000;

interface Phone { id: string; user: string; invite: string; until: string; joinedAt: string | null; seenAt: string | null }
/** A person who is deactivated, or no longer an administrator, loses their phones without anybody having to think of it. */
const phones = (db: Db) => db.all<Phone>(`SELECT p.id, u.name AS user, p.invite, p.until, p.joined_at AS joinedAt, p.seen_at AS seenAt FROM stock_phones p JOIN users u ON u.id = p.user_id JOIN roles r ON r.id = u.role_id
  WHERE p.removed_at IS NULL AND u.active = 1 AND EXISTS (SELECT 1 FROM json_each(r.permissions) WHERE value = 'admin') ORDER BY p.created_at`);

/** Names and quantities, and nothing else: no price, no cost, no supplier, no customer. */
export function stockCopy(db: Db) {
  const places = db.all<{ id: number; name: string }>('SELECT id, name FROM sites ORDER BY id'), at = new Map<number, number[]>();
  for (const s of db.all('SELECT s.product_id, l.site_id, SUM(s.qty) AS qty FROM stock s JOIN locations l ON l.id = s.location_id WHERE s.qty <> 0 GROUP BY s.product_id, l.site_id')) {
    const row = at.get(s.product_id) ?? places.map(() => 0);
    row[places.findIndex(p => p.id === s.site_id)] = s.qty;
    at.set(s.product_id, row);
  }
  return {
    shop: settings(db).shopName, places: places.map(p => p.name),
    items: db.all('SELECT p.id, p.sku, p.name, p.search, p.base_unit, p.min_stock, c.name AS category FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.active = 1 ORDER BY p.name COLLATE NOCASE, p.id').map(p => {
      const each = at.get(p.id) ?? places.map(() => 0);
      return { ref: p.sku as string, name: p.name as string, search: p.search as string, category: (p.category ?? '') as string, unit: p.base_unit as string, qty: each.reduce((a, q) => a + q, 0), min: p.min_stock as number, at: each };
    }),
  };
}

const Answer = z.object({ phones: z.array(z.object({ id: z.string(), joined: z.number().nullable(), seen: z.number().nullable(), /** The link may still be used. The site says so, because its clock is right. */ open: z.boolean() })) });

export class RemoteStock {
  /** The last failure, shown to the administrators. */
  error = '';
  private db: Db;
  private site: Showroom;
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private failedAt = 0;
  /** What the site has, as far as this run of the program knows. After a restart everything is sent once more. */
  private list = '';
  private listAt = 0;
  private rev = '';
  private stockAt = 0;

  constructor(db: Db, site: Showroom) { this.db = db; this.site = site; }

  start() { this.timer = setInterval(() => { if (Date.now() - this.failedAt > RETRY) void this.sync(); }, TICK); this.timer.unref(); void this.sync(); }
  stop() { clearInterval(this.timer); }

  /** Never throws. With `ask`, the list goes in any case, which brings back who has joined and who has looked. */
  sync(ask = false): Promise<void> {
    if (ask) this.listAt = 0;
    if (this.running) { this.again = true; return this.running; }
    return (this.running = (async () => { do { this.again = false; await this.send(); } while (this.again); })().finally(() => { this.running = null; }));
  }

  private async send() {
    const { db } = this;
    try {
      if (!this.site.url || !db.get('SELECT 1 FROM stock_phones')) { this.error = ''; return; }
      const wanted = phones(db), list = JSON.stringify(wanted.map(p => ({ id: p.id, invite: p.invite, minutes: INVITE })));
      if (list !== this.list || (wanted.length && Date.now() - this.listAt > HEARTBEAT)) {
        const { phones: known } = Answer.parse(await this.site.call('stock/phones', 'PUT', { phones: JSON.parse(list) }));
        const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : null);
        db.tx(() => {
          for (const p of known) {
            db.run('UPDATE stock_phones SET joined_at = COALESCE(?, joined_at), seen_at = COALESCE(?, seen_at) WHERE id = ?', iso(p.joined), iso(p.seen), p.id);
            // Dropped only on the word of the site: the phone may have joined while this PC was off.
            if (!p.joined && !p.open) db.run('UPDATE stock_phones SET removed_at = ? WHERE id = ? AND removed_at IS NULL', now(), p.id);
          }
        });
        this.list = list;
        this.listAt = Date.now();
        if (!wanted.length) this.rev = '';
      }
      if (wanted.length) {
        // The number of the last change of an article or of its stock says whether there is anything new, without reading them all.
        const rev = JSON.stringify([db.get('SELECT MAX(rev) AS v FROM product_changes')!.v, settings(db).shopName, db.all('SELECT name FROM sites ORDER BY id')]), age = Date.now() - this.stockAt;
        if (!this.rev || age > HEARTBEAT || (rev !== this.rev && age > EVERY)) {
          await this.site.call('stock', 'PUT', await pack(JSON.stringify(stockCopy(db))));
          this.rev = rev;
          this.stockAt = Date.now();
        }
      }
      this.error = '';
      this.failedAt = 0;
    } catch (e) {
      this.failedAt = Date.now();
      this.error = e instanceof AppError ? e.message : "L'envoi du stock a échoué.";
      if (!(e instanceof AppError)) console.error(now(), 'Stock en ligne :', e);
    }
  }

  async overview(ctx: Ctx) {
    need(ctx, 'admin');
    await this.sync(true);
    return {
      url: this.site.url && `${this.site.url}stock/`, local: this.site.local, error: this.error, sentAt: this.stockAt ? new Date(this.stockAt).toISOString() : null,
      phones: phones(this.db).map(({ id, user, until, joinedAt, seenAt }) => ({ id, user, until, joinedAt, seenAt })),
      admins: ctx.db.all<{ id: number; name: string }>(`SELECT u.id, u.name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.active = 1 AND EXISTS (SELECT 1 FROM json_each(r.permissions) WHERE value = 'admin') ORDER BY u.name`),
    };
  }

  /** The link for one phone. It is shown once and not kept here. */
  async invite(ctx: Ctx, userId: number) {
    need(ctx, 'admin');
    if (!this.site.url) fail("Reliez d'abord le showroom : le stock passe par le même site.", 'showroom_unset', 409);
    const id = randomBytes(9).toString('base64url'), secret = randomBytes(32).toString('base64url');
    ctx.db.run('INSERT INTO stock_phones (id, user_id, invite, until, created_at) VALUES (?,?,?,?,?)', id, userId, createHash('sha256').update(secret).digest('hex'), new Date(Date.now() + INVITE * 60_000).toISOString(), now());
    if (!phones(ctx.db).some(p => p.id === id)) { ctx.db.run('DELETE FROM stock_phones WHERE id = ?', id); fail('Choisissez un administrateur actif.'); }
    await this.sync();
    if (this.error) { const why = this.error; ctx.db.run('DELETE FROM stock_phones WHERE id = ?', id); fail(why, 'showroom_away', 502); }
    audit(ctx, 'create', 'stock_phone', id, { userId });
    return { id, link: `${this.site.url}stock/#lien=${id}.${secret}` };
  }

  /** The phone is shut out as soon as the site hears of it. */
  async remove(ctx: Ctx, id: string) {
    need(ctx, 'admin');
    if (!ctx.db.run('UPDATE stock_phones SET removed_at = ? WHERE id = ? AND removed_at IS NULL', now(), id).changes) fail('Téléphone introuvable.', 'not_found', 404);
    audit(ctx, 'close', 'stock_phone', id);
    await this.sync();
    return { done: !this.error };
  }
}
export type RemoteStockOverview = Awaited<ReturnType<RemoteStock['overview']>>;
