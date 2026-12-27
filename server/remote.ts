import { createServer, type IncomingMessage } from 'node:http';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from './db.ts';

/** The requests that came in by the entrance for administrators away from the shop. The door marks them, so nothing in a request can undo it. */
const outside = new WeakSet<IncomingMessage>();
export const isRemote = (req: FastifyRequest) => outside.has(req.raw);

/**
 * What can be read from outside. A route that is not here is refused, so a new one stays closed until someone adds it.
 * Left out on purpose: the backup (the whole database), the queue of the printers (reading takes the job)
 * and a customer's project (opening it fetches and saves it).
 */
const READABLE = new Set([
  '/me', '/products', '/products/changes', '/products/:id/history', '/showroom', '/showroom/articles/:id', '/showroom/photos/:hash', '/layout', '/stock/tasks',
  '/suppliers', '/suppliers/:id', '/orders', '/receipts/pending', '/documents', '/documents/:id', '/documents/photos/:file', '/replenishment',
  '/customers', '/customers/:id', '/sales', '/sales/:id', '/drafts', '/cash', '/spending', '/payments/pending', '/home', '/reports', '/admin', '/audit', '/export/products.csv',
].map(p => `/api${p}`));
const SESSION = new Set(['/api/login', '/api/logout']);

/** Closes everything but reading to the requests from outside. Runs before the route sees the request. */
export function guardRemote(app: FastifyInstance) {
  app.addHook('onRequest', async req => {
    if (!isRemote(req)) return;
    // Cloudflare Access adds this to what it lets through. Without it the entrance was opened to everyone by mistake.
    if (!req.headers['cf-access-jwt-assertion']) throw new AppError(403, 'no_access', "Cette adresse n'est pas protégée par Cloudflare Access. HouijiStore reste fermé tant que la protection n'est pas en place.");
    const route = req.routeOptions.url ?? '';
    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (reading ? !route.startsWith('/api/') || READABLE.has(route) : req.method === 'POST' && SESSION.has(route)) return;
    throw new AppError(403, 'read_only', "Hors du magasin, HouijiStore se consulte seulement. Rien n'a été modifié.");
  });
}

/** The door itself. Only this computer can reach it: the Cloudflare tunnel brings the requests from outside to it. */
export function openRemote(app: FastifyInstance, port: number) {
  const door = createServer((req, res) => { outside.add(req); app.routing(req, res); });
  return new Promise<typeof door>((done, failed) => { door.once('error', failed).listen(port, '127.0.0.1', () => done(door)); });
}
