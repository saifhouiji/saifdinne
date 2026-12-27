import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { AppError, audit, fail, need, now, type Ctx, type Db } from './db.ts';

const SESSION_HOURS = 14;
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 32).toString('hex')}`;
}
function checkPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(scryptSync(password, Buffer.from(salt!, 'hex'), 32), Buffer.from(hash!, 'hex'));
}
const DUMMY = hashPassword(randomBytes(8).toString('hex'));

const failures = new Map<string, { count: number; until: number }>();

/** From outside only administrators come in, and the wrong attempts count apart: they never lock someone out at the shop. */
export function login(db: Db, username: string, password: string, remote = false) {
  const key = remote ? ' outside' : username.toLowerCase();
  const f = failures.get(key);
  if (f && f.count >= 5 && f.until > Date.now()) throw new AppError(429, 'locked', 'Trop de tentatives. Réessayez dans quelques minutes.');
  const user = db.get('SELECT id, password_hash, active FROM users WHERE username = ?', username);
  const ok = checkPassword(password, user?.password_hash ?? DUMMY);
  if (!user || !ok || !user.active || (remote && !isAdmin(db, user.id))) {
    if (failures.size > 1000) failures.clear();
    failures.set(key, { count: f && f.until > Date.now() ? f.count + 1 : 1, until: Date.now() + 5 * 60_000 });
    throw new AppError(401, 'bad_login', 'Identifiant ou mot de passe incorrect.');
  }
  failures.delete(key);
  if (remote) audit({ db, user: { id: user.id, name: '', permissions: new Set() } }, 'login', 'remote', null);
  return openSession(db, user.id);
}
const isAdmin = (db: Db, userId: number) => !!db.get(`SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id, json_each(r.permissions) p WHERE u.id = ? AND p.value = 'admin'`, userId);

export function openSession(db: Db, userId: number) {
  const token = randomBytes(32).toString('base64url');
  db.run('DELETE FROM sessions WHERE expires_at < ?', now());
  db.run('INSERT INTO sessions VALUES (?,?,?)', hashToken(token), userId, new Date(Date.now() + SESSION_HOURS * 3600_000).toISOString());
  return token;
}
export const closeSession = (db: Db, token: string) => db.run('DELETE FROM sessions WHERE token_hash = ?', hashToken(token));

export function userFromToken(db: Db, token: string | undefined): Ctx['user'] | null {
  if (!token) return null;
  const u = db.get(`SELECT u.id, u.name, r.permissions FROM sessions s JOIN users u ON u.id = s.user_id JOIN roles r ON r.id = u.role_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`, hashToken(token), now());
  return u ? { id: u.id, name: u.name, permissions: new Set(JSON.parse(u.permissions)) } : null;
}

export const needsSetup = (db: Db) => !db.get('SELECT 1 FROM users');

export function setup(db: Db, input: { name: string; username: string; password: string; shopName: string }) {
  return db.tx(() => {
    if (!needsSetup(db)) fail('La configuration est déjà faite.', 'done', 409);
    const id = db.insert('INSERT INTO users (name, username, password_hash, role_id, created_at) VALUES (?,?,?,1,?)',
      input.name, input.username, hashPassword(input.password), now());
    db.run('INSERT OR REPLACE INTO settings VALUES (?,?)', 'shopName', JSON.stringify(input.shopName));
    return openSession(db, id);
  });
}

export interface UserInput { id?: number; name: string; username: string; password?: string; roleId: number; active: boolean }
export function saveUser(ctx: Ctx, input: UserInput) {
  need(ctx, 'admin');
  const { db } = ctx;
  return db.tx(() => {
    if (db.get('SELECT 1 FROM users WHERE username = ? AND id <> ?', input.username, input.id ?? 0)) fail('Cet identifiant est déjà pris.', 'duplicate', 409);
    let id = input.id;
    if (id) {
      db.run('UPDATE users SET name=?, username=?, role_id=?, active=? WHERE id=?', input.name, input.username, input.roleId, input.active ? 1 : 0, id);
      if (input.password) db.run('UPDATE users SET password_hash=? WHERE id=?', hashPassword(input.password), id);
      if (input.password || !input.active) db.run('DELETE FROM sessions WHERE user_id=?', id);
    } else {
      if (!input.password) fail('Choisissez un mot de passe.');
      id = db.insert('INSERT INTO users (name, username, password_hash, role_id, active, created_at) VALUES (?,?,?,?,?,?)',
        input.name, input.username, hashPassword(input.password!), input.roleId, input.active ? 1 : 0, now());
    }
    keepOneAdmin(db);
    audit(ctx, 'save', 'user', id, { name: input.name, roleId: input.roleId, active: input.active, passwordChanged: !!input.password });
    return { id };
  });
}
export function saveRole(ctx: Ctx, input: { id?: number; name: string; permissions: string[] }) {
  need(ctx, 'admin');
  const { db } = ctx;
  return db.tx(() => {
    const perms = JSON.stringify(input.permissions);
    let id = input.id;
    if (id) {
      if (db.get('SELECT locked FROM roles WHERE id=?', id)?.locked) fail('Le rôle Administrateur ne se modifie pas.');
      db.run('UPDATE roles SET name=?, permissions=? WHERE id=?', input.name, perms, id);
    } else id = db.insert('INSERT INTO roles (name, permissions) VALUES (?,?)', input.name, perms);
    keepOneAdmin(db);
    audit(ctx, 'save', 'role', id, input);
    return { id };
  });
}
function keepOneAdmin(db: Db) {
  if (!db.get(`SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE u.active = 1 AND r.locked = 1`)) fail('Il doit rester au moins un administrateur actif.');
}
