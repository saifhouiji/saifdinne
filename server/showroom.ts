/**
 * The showroom site, where customers try the tiles. HouijiStore decides everything it shows and always makes the calls:
 * this PC cannot be reached from the internet, and the site keeps working while it is off.
 * The exchange is described in docs/rackwell.md of the tile-showroom repository.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { z } from 'zod';
import { countedIn, pricePerM2, projectCode, saleOf, type ShowroomArticle } from '../shared/showroom.ts';
import { formatMoney, lineTotal } from '../shared/units.ts';
import { AppError, audit, can, fail, need, now, settings, type Ctx, type Db, type Row } from './db.ts';
import { unitOf } from './purchases.ts';
import { checkSeen, saveDraft, type DraftLine, type Seen } from './sales.ts';

export interface ShowroomConf {
  open: boolean;
  /** How long a customer stays in after scanning a sign. */
  hours: number;
  showPrices: boolean; showStock: boolean;
  /** Customers can leave their choice with the shop, and sellers open it to make a quote. */
  projects: boolean;
  whatsapp: string;
  /** A small picture written as a data address. Empty means the logo of Société Houiji Frères, which both programs hold. */
  logo: string;
}
/** Prices, stock and projects stay off until the owner chooses them. */
const DEFAULT_CONF: ShowroomConf = { open: true, hours: 24, showPrices: false, showStock: false, projects: false, whatsapp: '', logo: '' };
/** This PC or the shop's own network. The whole host is matched: 10.exemple.com is on the internet. */
const LOCAL = /^(localhost|(127|10)(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|\[::1\])(?=[:/]|$)/;
const RESEND = 3600_000, RETRY = 60_000, TICK = 15_000;

/** The address of the site, without its page or #part. People paste it with or without https://. */
export function siteAddress(text: string) {
  const v = text.trim();
  if (!v) return '';
  const typed = /^https?:\/\//i.test(v) ? v : `${LOCAL.test(v) ? 'http' : 'https'}://${v}`;
  const url = typed.lastIndexOf('://') < 6 && URL.canParse(typed) ? new URL(typed) : null;
  if (!url || url.username || url.password) return fail("L'adresse du showroom n'est pas valide. Exemple : https://showroom.exemple.com");
  // The key travels with each call.
  if (url.protocol === 'http:' && !LOCAL.test(url.hostname)) fail('Sur internet, l\'adresse du showroom doit commencer par https://.');
  return `${url.origin}/`;
}

const text = z.string().max(300), article = z.string().regex(/^\d{1,12}$/).transform(Number);
/** Written by a stranger's phone, so nothing is taken on trust: it holds no price, and articles are looked up here. */
const Project = z.object({
  at: z.iso.datetime(),
  rooms: z.array(z.object({
    name: text, design: z.string().max(2000), fittings: z.array(text).max(10), picture: z.string().max(200_000).regex(/^(data:image\/jpeg;base64,[A-Za-z0-9+/]+=*)?$/),
    surfaces: z.array(z.object({ name: text, m2: z.number().min(0.01).max(10_000).nullable(), lines: z.array(z.object({ article, share: z.number().min(0).max(1), waste: z.number().min(0).max(0.5) })).min(1).max(10) })).max(10),
  })).min(1).max(12),
});
type Project = z.infer<typeof Project>;
/** What a quote depends on. The picture and the date change each time the customer shows the code again. */
/** What the seller did with the project before saving its quote. Kept beside the design, in the same column. Quotes made before version 0.2.2 do not have it. */
interface ByTheSeller { /** Thousandths of a m², by room and surface. */ areas: (number | null)[][]; /** What the seller agreed to leave out. */ left: string }
type Quoted = Project & { seller?: ByTheSeller };
const sameDesign = (a: Project, b: Project) => { const [x, y] = [a, b].map(p => JSON.stringify(p.rooms.map(r => [r.name, r.design, r.fittings, r.surfaces]))); return x === y; };

/* ---- The article's own page ---- */

export interface ShowroomInput extends ShowroomArticle { /** A new picture, straightened on the device. */ photo?: Buffer }

const view = (r: Row) => ({ shown: !!r.shown, width: r.width, height: r.height, use: r.use, finish: r.finish, motif: r.motif, parentId: r.parent_id, role: r.role, photo: r.photo } as ShowroomArticle & { photo: string | null });

export function articleOf(ctx: Ctx, productId: number) {
  const own = ctx.db.get('SELECT * FROM showroom_articles WHERE product_id = ?', productId);
  return {
    article: own ? view(own) : null,
    hasPieces: !!ctx.db.get('SELECT 1 FROM showroom_articles WHERE parent_id = ?', productId),
    models: ctx.db.all(`SELECT a.product_id AS id, p.name, p.sku, a.width, a.height FROM showroom_articles a JOIN products p ON p.id = a.product_id WHERE a.role IS NULL AND a.use <> 'sol' AND a.product_id <> ? ORDER BY p.name COLLATE NOCASE`, productId),
  };
}

/** Saved with the article, in the same transaction. */
export function saveArticle(ctx: Ctx, productId: number, input: ShowroomInput) {
  need(ctx, 'showroom.write');
  const { db } = ctx;
  db.tx(() => {
    const a = { ...input }, product = db.get('SELECT base_unit FROM products WHERE id = ?', productId)!;
    if (a.shown && !countedIn(product.base_unit)) fail(`Un carreau du showroom se compte en m² ou en pièce, pas en « ${product.base_unit} ». Changez l'unité de base, et mettez la boîte dans « Autres unités ».`);
    if (!a.parentId !== !a.role) fail('Choisissez le modèle et la pièce, ou aucun des deux.');
    if (a.parentId) {
      const parent = db.get('SELECT * FROM showroom_articles WHERE product_id = ? AND role IS NULL', a.parentId) ?? fail('Le modèle clair choisi n\'est pas dans le showroom.');
      if (a.parentId === productId || db.get('SELECT 1 FROM showroom_articles WHERE parent_id = ?', productId)) fail('Cet article a lui-même des pièces : il reste le clair de son modèle.');
      if (a.role !== 'l') { a.width = parent!.width; a.height = parent!.height; }
      else if (a.width < a.height) fail('Un listel se pose en longueur : sa largeur est plus grande que sa hauteur.');
      if (db.get('SELECT 1 FROM showroom_articles WHERE parent_id = ? AND role = ? AND product_id <> ?', a.parentId, a.role, productId)) fail('Ce modèle a déjà cette pièce.', 'duplicate', 409);
      a.use = 'mur';
    }
    if (a.motif === 'rosace' && a.width !== a.height) fail('Le dessin à 4 carreaux demande un carreau carré.');
    let photo = db.get('SELECT photo FROM showroom_articles WHERE product_id = ?', productId)?.photo as string | null ?? null;
    if (a.photo) {
      if (!(a.photo[0] === 0xff && a.photo[1] === 0xd8 && a.photo[2] === 0xff) || a.photo.length > 1_500_000) fail("La photo du carreau n'est pas valable.");
      photo = createHash('sha256').update(a.photo).digest('hex');
      db.run('INSERT OR IGNORE INTO showroom_photos VALUES (?,?)', photo, a.photo);
    }
    if (a.shown && !photo) fail('Prenez la photo du carreau avant de l\'afficher dans le showroom.');
    db.run(`INSERT INTO showroom_articles (product_id, shown, width, height, use, finish, motif, parent_id, role, photo) VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT (product_id) DO UPDATE SET shown=excluded.shown, width=excluded.width, height=excluded.height, use=excluded.use, finish=excluded.finish, motif=excluded.motif, parent_id=excluded.parent_id, role=excluded.role, photo=excluded.photo`,
      productId, a.shown ? 1 : 0, a.width, a.height, a.use, a.finish, a.motif, a.parentId, a.role, photo);
    // The foncé and the décor are always the size of their clair.
    db.run(`UPDATE showroom_articles SET width = ?, height = ? WHERE parent_id = ? AND role <> 'l'`, a.width, a.height, productId);
    db.run('DELETE FROM showroom_photos WHERE hash NOT IN (SELECT photo FROM showroom_articles WHERE photo IS NOT NULL)');
    audit(ctx, a.shown ? 'publish' : 'unpublish', 'showroom', productId);
  });
}

export function photoOf(ctx: Ctx, hash: string): Buffer {
  return (ctx.db.get('SELECT jpeg FROM showroom_photos WHERE hash = ?', hash) ?? fail('Photo introuvable.', 'not_found', 404))!.jpeg;
}

/* ---- The site ---- */

/** Created at the first look: the key is needed to set the site up. */
function site(db: Db) {
  const read = () => db.get<{ url: string; key: string; conf: string; sent: string; sent_at: string | null; refused: string }>('SELECT * FROM showroom');
  if (!read()) db.run('INSERT OR IGNORE INTO showroom (id, key, conf) VALUES (1, ?, ?)', randomBytes(32).toString('base64url'), JSON.stringify(DEFAULT_CONF));
  const r = read()!;
  return { ...r, conf: { ...DEFAULT_CONF, ...JSON.parse(r.conf) } as ShowroomConf };
}

/** Read at each start of the interface, so it does not create the site's key. */
export function takesProjects(db: Db) {
  const conf = db.get('SELECT conf FROM showroom')?.conf as string | undefined;
  return !!conf && !!(JSON.parse(conf) as Partial<ShowroomConf>).projects;
}
const needProjects = (db: Db) => { if (!takesProjects(db)) fail("Les projets des clients ne sont pas activés. L'administrateur peut le faire dans « Showroom ».", 'projects_off', 409); };

/** Everything customers may see, and nothing else: no cost, no quantity in stock, no supplier. */
export function catalogue(db: Db) {
  const { conf } = site(db), problems: { id: number; name: string; error: string }[] = [];
  const rows = db.all(`SELECT a.*, p.sku, p.name, p.price, p.base_unit, EXISTS (SELECT 1 FROM showroom_articles c WHERE c.product_id = a.parent_id AND c.shown = 1) AS with_parent,
    (SELECT COALESCE(SUM(qty), 0) FROM stock s WHERE s.product_id = p.id) AS qty FROM showroom_articles a JOIN products p ON p.id = a.product_id WHERE a.shown = 1 AND p.active = 1 ORDER BY p.name COLLATE NOCASE, p.id`);
  const tiles = rows.flatMap(r => {
    const counted = countedIn(r.base_unit);
    if (!counted) { problems.push({ id: r.product_id, name: r.name, error: `Unité de base « ${r.base_unit} » : un carreau se compte en m² ou en pièce.` }); return []; }
    // How the counter will sell it, so that the phone announces the same boxes and the same total.
    const units = db.all<{ id: number; name: string; factor: number; price: number | null }>('SELECT id, name, factor, price FROM product_units WHERE product_id = ? AND active = 1 ORDER BY factor', r.product_id);
    const { unitId, unit, perUnit } = saleOf(1, { width: r.width, height: r.height, baseUnit: r.base_unit, units })!, own = units.find(u => u.id === unitId)?.price;
    const each = unitOf({ db } as Ctx, r.product_id, unitId).price, perM2 = own != null && perUnit ? pricePerM2(own / perUnit, 'piece', r as ShowroomArticle) : pricePerM2(r.price, counted, r as ShowroomArticle);
    return [{
      id: String(r.product_id), ref: r.sku, name: r.name, w: r.width / 10, h: r.height / 10, use: r.use, finish: r.finish, motif: r.motif, image: r.photo as string,
      price: conf.showPrices && perM2 ? perM2 / 1000 : null, pack: { unit, pieces: perUnit ?? (counted === 'piece' ? 1 : null), price: conf.showPrices && each ? each / 1000 : null }, ...(conf.showStock ? { available: r.qty > 0 } : {}),
      ...(r.with_parent ? { of: String(r.parent_id), role: r.role } : {}),
    }];
  });
  const signs = db.all('SELECT code FROM showroom_signs WHERE active = 1 ORDER BY code').map(s => s.code as string);
  return { sent: { shop: { name: settings(db).shopName, whatsapp: conf.whatsapp, logo: conf.logo }, access: { open: conf.open, hours: conf.hours, signs, projects: conf.projects }, tiles }, problems };
}

export class Showroom {
  /** The last failure, shown to the owner. Empty when the site is up to date or not set up. */
  error = '';
  private db: Db;
  private running: Promise<void> | null = null;
  private again = false;
  private forced = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private failedAt = 0;

  constructor(db: Db) { this.db = db; }

  /** Looks for a difference every few seconds, so prices, names and stock follow without any screen having to say so. */
  start() { this.timer = setInterval(() => { if (Date.now() - this.failedAt > RETRY) void this.sync(); }, TICK); this.timer.unref(); void this.sync(); }
  stop() { clearInterval(this.timer); }

  /** Empty while the shop has no site. */
  get url() { return site(this.db).url; }
  get local() { return LOCAL.test(this.url.replace(/^https?:\/\//, '')); }

  /** Also used for the stock of the administrators (remote-stock.ts). */
  async call(path: string, method = 'GET', body?: object | Buffer, at = site(this.db)): Promise<Row> {
    if (!at.url) return fail("Le showroom n'est pas encore relié. L'administrateur peut le faire dans « Showroom ».", 'showroom_unset', 409);
    let r: Response;
    // A redirect would carry the key to another address.
    try { r = await fetch(`${at.url}api/rackwell/${path}`, { method, redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${at.key}` }, ...(body ? { body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body) } : {}) }); } catch {
      throw new AppError(502, 'showroom_away', 'Le showroom ne répond pas. Vérifiez la connexion internet du poste principal.');
    }
    const data = await r.json().catch(() => null) as Row | null;
    if (!data) throw new AppError(502, 'showroom_wrong', "Cette adresse n'est pas celle du showroom.");
    if (r.status === 401) throw new AppError(502, 'showroom_key', 'Le showroom refuse la clé. Copiez de nouveau la clé affichée ici dans RACKWELL_KEY, sur le showroom.');
    if (r.status === 404 && path.startsWith('projects/')) throw new AppError(404, 'not_found', "Projet introuvable. Demandez au client d'afficher de nouveau son code.");
    if (r.status === 404 && path.startsWith('stock')) throw new AppError(502, 'showroom_old', "Le showroom est d'une version plus ancienne. Mettez-le à jour, puis réessayez.");
    if (!r.ok) throw new AppError(502, 'showroom_refused', `Le showroom a répondu : ${String(data.error ?? r.status).slice(0, 300)}`);
    return data;
  }

  /** Sends the catalogue when it changed, and once an hour in any case, which repairs a site that lost its data. Never throws. */
  sync(force = false): Promise<void> {
    // Asked while a sending is under way: that one goes round again, and does not forget that it was asked to send in any case.
    if (force) this.forced = true;
    if (this.running) { this.again = true; return this.running; }
    return (this.running = (async () => {
      do { const all = this.forced; this.again = this.forced = false; await this.send(all); } while (this.again);
    })().finally(() => { this.running = null; }));
  }

  private async send(force: boolean) {
    try {
      const at = site(this.db);
      if (!at.url) { this.error = ''; return; }
      const { sent } = catalogue(this.db), digest = createHash('sha256').update(JSON.stringify(sent)).digest('hex');
      if (!force && at.sent === digest && Date.now() - Date.parse(at.sent_at ?? '') < RESEND) { this.error = ''; return; }
      // Pictures first, so that no tile disappears while its new picture travels.
      const { missing } = z.object({ missing: z.array(z.string()) }).parse(await this.call('images/missing', 'POST', { hashes: [...new Set(sent.tiles.map(t => t.image))] }, at));
      for (const hash of missing) {
        const p = this.db.get<{ jpeg: Buffer }>('SELECT jpeg FROM showroom_photos WHERE hash = ?', hash);
        if (p) await this.call(`images/${hash}`, 'PUT', p.jpeg, at);
      }
      const { refused } = z.object({ refused: z.array(z.object({ id: z.string(), error: z.string() })) }).parse(await this.call('catalogue', 'PUT', sent, at));
      this.db.run('UPDATE showroom SET sent = ?, sent_at = ?, refused = ? WHERE url = ?', digest, now(), JSON.stringify(refused), at.url);
      this.error = '';
      this.failedAt = 0;
    } catch (e) {
      this.failedAt = Date.now();
      this.error = e instanceof AppError ? e.message : "L'envoi vers le showroom a échoué.";
      if (!(e instanceof AppError)) console.error(now(), 'Showroom :', e);
    }
  }

  overview(ctx: Ctx) {
    const { db } = ctx, owner = can(ctx, 'showroom.write');
    if (!owner) need(ctx, 'sales.sell');
    const at = site(db);
    const projects = at.conf.projects && can(ctx, 'sales.sell') ? db.all<{ quoted: string | null; code: string; at: string; openedAt: string; project: string; user: string; quote: string | null; sale: string | null }>(`SELECT p.code, p.at, p.opened_at AS openedAt, p.project, q.project AS quoted, u.name AS user, d.number AS quote, s.number AS sale FROM showroom_projects p JOIN users u ON u.id = p.user_id
      LEFT JOIN drafts d ON d.id = p.draft_id LEFT JOIN showroom_quotes q ON q.draft_id = d.id LEFT JOIN sales s ON s.id = d.sale_id ORDER BY p.opened_at DESC LIMIT 50`).map(({ project, quoted, ...p }) => { const now = JSON.parse(project) as Project; return { ...p, rooms: now.rooms.map(r => r.name), /** The last quote was made before the customer changed the project. */ changed: !!quoted && !sameDesign(now, JSON.parse(quoted)) }; }) : [];
    if (!owner) return { url: at.url, projects };
    const { sent, problems } = catalogue(db), names = new Map(sent.tiles.map(t => [t.id, t.name]));
    return {
      url: at.url, projects,
      manage: {
        key: at.key, conf: at.conf, error: this.error, sentAt: at.sent_at, local: LOCAL.test(at.url.replace(/^https?:\/\//, '')),
        upToDate: at.sent === createHash('sha256').update(JSON.stringify(sent)).digest('hex'),
        problems: [...problems, ...(JSON.parse(at.refused) as { id: string; error: string }[]).filter(r => names.has(r.id)).map(r => ({ id: Number(r.id), name: names.get(r.id)!, error: r.error }))],
        signs: db.all('SELECT code, name, active, created_at AS at FROM showroom_signs ORDER BY created_at, code').map(s => ({ ...s, active: !!s.active }) as { code: string; name: string; active: boolean; at: string }),
        tiles: db.all(`SELECT a.product_id AS id, p.name, p.sku, a.shown, p.active, a.width, a.height, a.photo, a.role FROM showroom_articles a JOIN products p ON p.id = a.product_id ORDER BY p.name COLLATE NOCASE`)
          .map(t => ({ id: t.id as number, name: t.name as string, sku: t.sku as string, shown: !!t.shown && !!t.active, width: t.width as number, height: t.height as number, photo: t.photo as string | null, role: t.role as ShowroomArticle['role'] })),
      },
    };
  }

  async saveSite(ctx: Ctx, input: ShowroomConf & { url: string }) {
    need(ctx, 'showroom.write');
    const { url: typed, ...conf } = input, url = siteAddress(typed), old = site(ctx.db);
    // Another address is tried before it is kept, so a wrong one is noticed here and not by a customer.
    if (url && url !== old.url && z.object({ showroom: z.literal(1) }).safeParse(await this.call('state', 'GET', undefined, { ...old, url })).error) fail("Cette adresse n'est pas celle du showroom.", 'showroom_wrong', 502);
    // The phones belong to an address, and the old one must not keep a copy of the stock.
    const moved = url !== old.url && !!ctx.db.get('SELECT 1 FROM stock_phones WHERE removed_at IS NULL');
    if (moved && old.url) await this.call('stock/phones', 'PUT', { phones: [] }, old).catch(() => {});
    ctx.db.tx(() => {
      if (moved) ctx.db.run('UPDATE stock_phones SET removed_at = ? WHERE removed_at IS NULL', now());
      ctx.db.run('UPDATE showroom SET url = ?, conf = ? WHERE id = 1', url, JSON.stringify(conf));
      if (url !== old.url) ctx.db.run(`UPDATE showroom SET sent = '', sent_at = NULL, refused = '[]'`);
      audit(ctx, 'update', 'showroom', null, { url, ...conf, logo: !!conf.logo });
    });
    void this.sync();
    return { ok: true };
  }

  /** Makes another key when the old one may be known. The site refuses HouijiStore until it gets the new one; customers notice nothing. */
  newKey(ctx: Ctx) {
    need(ctx, 'showroom.write');
    site(ctx.db);
    ctx.db.run('UPDATE showroom SET key = ? WHERE id = 1', randomBytes(32).toString('base64url'));
    audit(ctx, 'update', 'showroom', null, { key: true });
    void this.sync(true);
    return { ok: true };
  }

  saveSign(ctx: Ctx, input: { code?: string; name: string; active: boolean }) {
    need(ctx, 'showroom.write');
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', code = input.code ?? Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
    if (!input.code) ctx.db.run('INSERT INTO showroom_signs (code, name, active, created_at) VALUES (?,?,?,?)', code, input.name, input.active ? 1 : 0, now());
    else if (!ctx.db.run('UPDATE showroom_signs SET name = ?, active = ? WHERE code = ?', input.name, input.active ? 1 : 0, code).changes) fail('Affiche introuvable.', 'not_found', 404);
    audit(ctx, input.code ? 'update' : 'create', 'showroom_sign', code, { name: input.name, active: input.active });
    void this.sync();
    return { code };
  }

  /** Sends now, and says whether it worked. */
  async sendNow(ctx: Ctx) {
    need(ctx, 'showroom.write');
    await this.sync(true);
    if (this.error) fail(this.error, 'showroom_away', 502);
    return { ok: true };
  }

  /** The customer's project. Fetched again at each opening, because the customer may have changed it; without internet, the last copy is used. With the number of a quote, the project as it was quoted. */
  async openProject(ctx: Ctx, typed: string, quote = '') {
    need(ctx, 'sales.sell');
    needProjects(ctx.db);
    const code = projectCode(typed) ?? fail("Ce n'est pas un code de projet. Il commence par PRJ.");
    if (quote) return this.project(ctx, code!, '', quote);
    let away = '';
    try {
      const read = Project.safeParse(await this.call(`projects/${code}`));
      if (!read.success) fail("Ce projet n'est pas lisible.", 'showroom_wrong', 502);
      const project = read.data!;
      ctx.db.run(`INSERT INTO showroom_projects (code, at, opened_at, user_id, project) VALUES (?,?,?,?,?)
        ON CONFLICT (code) DO UPDATE SET at = excluded.at, opened_at = excluded.opened_at, user_id = excluded.user_id, project = excluded.project`, code, project.at, now(), ctx.user.id, JSON.stringify(project));
    } catch (e) {
      if (!ctx.db.get('SELECT 1 FROM showroom_projects WHERE code = ?', code)) throw e;
      away = (e as Error).message;
    }
    return this.project(ctx, code!, away);
  }

  /** The quotes made from a project, the latest first, each with the design it was made for. */
  private quotes(db: Db, code: string) {
    return db.all(`SELECT d.id, d.number, d.at, d.total, d.closed, d.cart, c.name AS customer, s.number AS sale, q.project FROM showroom_quotes q JOIN drafts d ON d.id = q.draft_id LEFT JOIN sales s ON s.id = d.sale_id LEFT JOIN customers c ON c.id = d.customer_id WHERE q.code = ? ORDER BY d.id DESC`, code)
      .map(q => ({ id: q.id as number, number: q.number as string, at: q.at as string, total: q.total as number, open: !q.closed, sale: q.sale as string | null, customer: q.customer as string | null, cart: JSON.parse(q.cart) as DraftLine[], project: JSON.parse(q.project) as Quoted }));
  }

  private project(ctx: Ctx, code: string, away: string, number = '') {
    const { db } = ctx, row = db.get('SELECT at, project FROM showroom_projects WHERE code = ?', code) ?? fail('Projet introuvable.', 'not_found', 404), quotes = this.quotes(db, code);
    const version = number ? quotes.find(q => q.number === number) ?? fail('Devis introuvable.', 'not_found', 404) : null;
    const shown = version?.project ?? JSON.parse(row!.project) as Project, { rooms } = shown, { url } = site(db);
    const own = version ?? quotes.find(q => sameDesign(q.project, shown));
    const entry = db.get('SELECT code FROM showroom_signs WHERE active = 1 ORDER BY created_at')?.code as string | undefined;
    const ids = [...new Set(rooms.flatMap(r => r.surfaces.flatMap(s => s.lines.map(l => l.article))))];
    const articles = ids.flatMap(id => {
      // Only tiles of the showroom: a made-up project cannot be used to look at other articles.
      const p = db.get(`SELECT p.id, p.name, p.sku, p.base_unit AS baseUnit, p.active, a.width, a.height, a.photo, (SELECT COALESCE(SUM(qty), 0) FROM stock s WHERE s.product_id = p.id) AS qty
        FROM showroom_articles a JOIN products p ON p.id = a.product_id WHERE p.id = ?`, id);
      if (!p || !p.active) return [];
      const units = db.all<{ id: number; name: string; factor: number }>('SELECT id, name, factor FROM product_units WHERE product_id = ? AND active = 1 ORDER BY factor', id);
      const unit = saleOf(1, { ...p, units } as never)?.unitId ?? null, { price, proPrice } = unitOf(ctx, id, unit);
      return [{ id, name: p.name as string, sku: p.sku as string, baseUnit: p.baseUnit as string, width: p.width as number, height: p.height as number, photo: p.photo as string | null, stock: p.qty as number, units, price, proPrice }];
    });
    return { code, at: shown.at, away, /** The quote whose design is on the screen, asked for by its number. */ version: version?.number ?? null,
      /** What was agreed then. It never follows the prices of today. */ saved: version && { at: version.at, customer: version.customer, areas: version.project.seller?.areas ?? null, left: version.project.seller?.left ?? '',
        lines: version.cart.map(l => ({ label: l.label ?? '', qty: l.qty ?? 0, unit: l.was?.unit ?? '', price: l.was?.price ?? null })) },
      /** The quote of exactly this design. */ quote: own?.number ?? null, quoteTotal: own?.total ?? 0, quoteOpen: !!own?.open, sale: own?.sale ?? null,
      /** Quotes of the same code for another design. */ others: quotes.filter(q => q !== own && (q.open || q.sale)).map(q => ({ number: q.number, total: q.total, open: q.open, sale: q.sale, rooms: q.project.rooms.map(r => r.name) })),
      link: url && entry ? `${url}#q=${entry}&` : '',
      rooms, articles, missing: ids.filter(id => !articles.some(a => a.id === id)).length };
  }

  /** An ordinary quote, at the prices the seller had on the screen, refused when they are no longer those of today. Stock and accounts change only if it is sold later, at the counter. */
  quote(ctx: Ctx, code: string, input: { id: string; /** The date of the project on the seller's screen. */ at: string; customerId: number | null; lines: { productId: number; unitId: number | null; qty: number; /** The price and the box on the seller's screen. */ was: Seen }[] } & ByTheSeller) {
    need(ctx, 'sales.sell');
    const { db } = ctx;
    needProjects(db);
    return db.tx(() => {
      const row = db.get('SELECT project FROM showroom_projects WHERE code = ?', code) ?? fail('Projet introuvable.', 'not_found', 404), project = JSON.parse(row!.project) as Project;
      const customer = input.customerId ? db.get('SELECT kind FROM customers WHERE id = ? AND active = 1', input.customerId) ?? fail('Client introuvable.', 'not_found', 404) : null;
      // A second click must find the first quote, not replace it.
      const again = db.get(`SELECT 1 FROM operations WHERE id = ? AND kind = 'draft'`, input.id);
      // A quote belongs to the design the seller had on the screen, and replaces only a quote of that same design.
      if (!again && project.at !== input.at) fail('Le client a changé son projet depuis. Rouvrez-le avant de faire le devis.', 'project_changed', 409);
      const lines = input.lines.map((l, i) => {
        const u = again ? unitOf(ctx, l.productId, l.unitId) : checkSeen(ctx, customer?.kind === 'pro', l), { price } = l.was;
        if (!price) fail(`« ${u.product.name} » n'a pas encore de prix de vente.`, 'no_price');
        return { cart: { key: `${code}-${i}`, productId: l.productId, unitId: l.unitId, label: u.product.name as string, qty: l.qty, price: null, was: { price, unit: u.name, factor: u.factor } }, total: lineTotal(l.qty, price),
          paper: { label: u.product.name as string, sku: u.product.sku as string, unit_name: u.name, qty: l.qty, unit_price: price, vat_rate: u.product.vat_rate as number, total: lineTotal(l.qty, price) } };
      });
      const total = lines.reduce((a, l) => a + l.total, 0);
      const replaces = again ? null : this.quotes(db, code).find(q => q.open && sameDesign(q.project, project))?.id ?? null;
      const { id, number } = saveDraft(ctx, { id: input.id, kind: 'quote', customerId: input.customerId, total, cart: lines.map(l => l.cart), replaces });
      if (!again) {
        db.run('UPDATE showroom_projects SET draft_id = ? WHERE code = ?', id, code);
        db.run('INSERT INTO showroom_quotes VALUES (?,?,?)', id, code, JSON.stringify({ ...project, seller: { areas: input.areas, left: input.left } } satisfies Quoted));
        audit(ctx, 'quote', 'showroom_project', code, { number, total: formatMoney(total) });
      }
      return { number, total, lines: lines.map(l => l.paper) };
    });
  }
}
export type OpenedProject = Awaited<ReturnType<Showroom['openProject']>>;
export type ShowroomOverview = ReturnType<Showroom['overview']>;
