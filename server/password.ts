/**
 * For an administrator who forgot the password. Run on the main PC, where the data is; HouijiStore can stay open.
 *   npm run password                    lists the administrators
 *   npm run password -- <identifiant>   prints a new password and signs the account out everywhere
 */
import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import { hashPassword } from './auth.ts';
import { paths } from './backup.ts';
import { now } from './db.ts';

const stop = (message: string): never => { console.error(message); process.exit(1); };
const { file } = paths();
if (!existsSync(file)) stop(`Base introuvable : ${file}`);
// Opened without `Db`, which would update the format of the database.
const db = new Database(file, { fileMustExist: true, timeout: 5000 });
const admins = db.prepare('SELECT u.id, u.name, u.username FROM users u JOIN roles r ON r.id = u.role_id WHERE r.locked = 1 ORDER BY u.username').all() as { id: number; name: string; username: string }[];
const user = admins.find(u => u.username.toLowerCase() === process.argv[2]?.toLowerCase());
if (!user) stop(['Administrateurs :', ...admins.map(u => `  ${u.username}  (${u.name})`), process.argv[2] ? "Cet identifiant n'est pas celui d'un administrateur. Un administrateur change le mot de passe des autres dans Réglages." : "Indiquez l'identifiant."].join('\n'));

// No letter or figure that looks like another one.
const password = Array.from({ length: 12 }, (_, i) => (i && i % 4 === 0 ? '-' : '') + 'abcdefghjkmnpqrstuvwxyz23456789'[randomInt(31)]).join('');
db.transaction(() => {
  db.prepare('UPDATE users SET password_hash = ?, active = 1 WHERE id = ?').run(hashPassword(password), user!.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user!.id);
  // Shown on the home page too, so a change that the administrator did not ask for is seen.
  db.prepare(`INSERT INTO audit_log (at, user_id, action, entity, entity_id, detail, review) VALUES (?, NULL, 'update', 'user', ?, ?, 1)`)
    .run(now(), String(user!.id), JSON.stringify({ name: user!.name, flags: ['Nouveau mot de passe créé sur le poste principal.'] }));
}).immediate();
db.close();
console.log(`Identifiant : ${user!.username}\nNouveau mot de passe : ${password}\nConnectez-vous, puis changez-le dans Réglages, Équipe et rôles. Après plusieurs essais ratés, attendez d'abord 5 minutes.`);
