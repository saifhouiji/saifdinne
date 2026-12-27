/**
 * Starts HouijiStore on a throwaway database filled with invented examples.
 * The real data in data/rackwell.db is never touched.
 */
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { hashPassword } from './auth.ts';
import { photosOf } from './backup.ts';
import { saveProduct } from './catalog.ts';
import { ALL_PERMISSIONS, EMPLOYEE_PERMISSIONS } from '../shared/permissions.ts';
import { clock, Db, type Ctx } from './db.ts';
import * as money from './money.ts';
import * as purchases from './purchases.ts';
import { createSale, missedSale, saveDraft } from './sales.ts';
import { demo } from './specimen.ts';
import * as stock from './stock.ts';

const file = resolve('data/demo.db');
for (const end of ['', '-wal', '-shm']) rmSync(file + end, { force: true });
rmSync(photosOf(file), { recursive: true, force: true });
const db = new Db(file);
const DAY = 864e5, real = Date.now();
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const pick = <T>(list: T[]) => list[int(0, list.length - 1)]!;
let op = 0;
const uid = () => `demo-operation-${++op}`;
clock.now = () => real - 45 * DAY;

const user = (name: string, username: string, role: number, permissions: string[]): Ctx => ({ db, user: { id: db.insert('INSERT INTO users (name, username, password_hash, role_id, created_at) VALUES (?,?,?,?,?)', name, username, hashPassword('demo1234'), role, new Date(clock.now()).toISOString()), name, permissions: new Set(permissions) } });
const admin = user('Patron (exemple)', 'patron', 1, ALL_PERMISSIONS);
const clerk = user('Vendeur (exemple)', 'vendeur', 2, EMPLOYEE_PERMISSIONS);
for (const [k, v] of Object.entries({ shopName: 'Quincaillerie Exemple', address: 'Adresse exemple, Tunis', maxDiscount: 5 })) db.run('INSERT INTO settings VALUES (?,?)', k, JSON.stringify(v));

const rack = (siteId: number, code: string, name: string, x: number, y: number, width: number, bays: number, levels: number, rotation = 0) => stock.saveRack(admin, { siteId, code, name, x, y, width, depth: siteId === 1 ? 50 : 90, height: siteId === 1 ? 210 : 320, rotation, bays, levels });
rack(1, 'A01', 'Visserie', 100, 20, 400, 5, 5); rack(1, 'A02', 'Outillage', 560, 20, 400, 5, 4); rack(1, 'B01', 'Électricité', 200, 250, 500, 6, 4); rack(1, 'B02', 'Plomberie', 200, 310, 500, 6, 4); rack(1, 'C01', 'Peinture', 1130, 150, 450, 5, 4, 90);
for (let i = 0; i < 4; i++) rack(2, `D0${i + 1}`, 'Réserve', 200, 100 + i * 270, 1500, 8, 4);
const place = (code: string) => db.get<{ id: number }>('SELECT id FROM locations WHERE code = ?', code)!.id;

const suppliers = ['Fournisseur Exemple Nord', 'Fournisseur Exemple Sahel', 'Grossiste Exemple'].map((name, i) => purchases.saveSupplier(admin, { name, phone: '', address: '', taxId: '', note: '', active: true, opening: i ? 0 : 850_000 }).id);

/* name, category, base unit, price TTC, cost HT, synonyms, [other unit, size, price], rack */
type P = [string, string, string, number, number, string, [string, number, number | null] | null, string];
const list: P[] = [
  ['Vis à bois 4x40 zinguée', 'Visserie', 'pièce', 60, 28, 'vis bois, بُرغي', ['boîte de 200', 200, 10_000], 'A01'], ['Vis à bois 5x60 zinguée', 'Visserie', 'pièce', 95, 45, 'vis bois', ['boîte de 100', 100, 8_500], 'A01'], ['Vis placo 3,5x25', 'Visserie', 'pièce', 40, 17, 'vis plâtre', ['boîte de 500', 500, 17_000], 'A01'],
  ['Cheville nylon 8 mm', 'Visserie', 'pièce', 80, 35, 'tampon', ['sachet de 50', 50, 3_500], 'A01'], ['Écrou M8 zingué', 'Visserie', 'pièce', 120, 55, 'ecrou, صامولة', null, 'A01'], ['Boulon M8x50', 'Visserie', 'pièce', 380, 190, '', null, 'A01'], ['Clous acier 70 mm', 'Visserie', 'kg', 6_500, 3_700, 'mesmar, مسمار, pointes', null, 'A01'], ['Rondelle plate M8', 'Visserie', 'pièce', 50, 20, '', null, 'A01'],
  ['Marteau 500 g manche bois', 'Outillage', 'pièce', 18_500, 10_200, 'matraka, مطرقة', null, 'A02'], ['Tournevis cruciforme PH2', 'Outillage', 'pièce', 7_800, 4_100, 'tournevis étoile', null, 'A02'], ['Mètre ruban 5 m', 'Outillage', 'pièce', 9_500, 5_000, 'mitra', null, 'A02'], ['Pince universelle 180 mm', 'Outillage', 'pièce', 16_900, 9_400, 'كماشة', null, 'A02'], ['Disque à tronçonner 125 mm', 'Outillage', 'pièce', 2_800, 1_300, 'disque meuleuse', ['carton de 25', 25, 60_000], 'A02'], ['Foret béton 8 mm', 'Outillage', 'pièce', 4_200, 2_000, 'mèche', null, 'A02'], ['Niveau à bulle 60 cm', 'Outillage', 'pièce', 22_000, 12_500, 'mizen', null, 'A02'],
  ['Câble électrique 3x2,5 mm²', 'Électricité', 'm', 4_900, 3_050, 'fil, سلك', ['rouleau de 100 m', 100, 440_000], 'B01'], ['Câble électrique 3x1,5 mm²', 'Électricité', 'm', 3_200, 1_950, 'fil', ['rouleau de 100 m', 100, 290_000], 'B01'], ['Prise murale 16 A', 'Électricité', 'pièce', 6_200, 3_300, 'briz', null, 'B01'], ['Interrupteur simple', 'Électricité', 'pièce', 5_400, 2_900, '', null, 'B01'], ['Disjoncteur 16 A', 'Électricité', 'pièce', 14_500, 8_300, '', null, 'B01'], ['Ampoule LED 12 W E27', 'Électricité', 'pièce', 4_500, 2_200, 'lampe, ampoula', null, 'B01'], ['Gaine ICTA 20 mm', 'Électricité', 'm', 750, 380, 'tube orange', null, 'B01'],
  ['Tube PVC 40 mm', 'Plomberie', 'm', 3_600, 2_000, 'tuyau', null, 'B02'], ['Coude PVC 40 mm 90°', 'Plomberie', 'pièce', 1_100, 480, '', null, 'B02'], ['Robinet lavabo chromé', 'Plomberie', 'pièce', 48_000, 29_000, 'sabbala, حنفية', null, 'B02'], ['Flexible inox 50 cm', 'Plomberie', 'pièce', 7_900, 4_000, '', null, 'B02'], ['Téflon rouleau', 'Plomberie', 'pièce', 900, 350, 'ruban ptfe', null, 'B02'], ['Colle PVC 250 ml', 'Plomberie', 'pièce', 9_800, 5_600, '', null, 'B02'],
  ['Peinture blanche mate 10 L', 'Peinture', 'pièce', 98_000, 64_000, 'dhen, دهن', null, 'C01'], ['Rouleau peinture 25 cm', 'Peinture', 'pièce', 11_500, 6_100, '', null, 'C01'], ['Pinceau plat 50 mm', 'Peinture', 'pièce', 4_800, 2_300, 'chita', null, 'C01'], ['Enduit de lissage 5 kg', 'Peinture', 'sac', 15_500, 9_300, 'ma3joun', null, 'C01'], ['Diluant 1 L', 'Peinture', 'pièce', 7_200, 4_100, 'white spirit', null, 'C01'], ['Ciment 50 kg', 'Gros œuvre', 'sac', 13_500, 11_000, 'siman, إسمنت', null, 'D01'],
];
const items = list.map(([name, category, baseUnit, price, cost, synonyms, unit, r], i) => {
  const small = price < 1000;
  const stocked = small ? int(12, 40) * 100 : price > 20_000 ? int(18, 45) : int(60, 180);
  const min = small ? 600 : price > 20_000 ? 10 : 35;
  const level = 1 + (i % 4), bay = 1 + (i % 5);
  const home = place(`${r}-${String(bay).padStart(2, '0')}-N${level}`);
  const { id } = saveProduct(admin, { name, category, brand: '', specs: '', synonyms, baseUnit, price, proPrice: price > 1000 ? Math.round(price * 0.93 / 10) * 10 : null, vatRate: 19, minStock: min * 1000, maxStock: min * 4000, defaultLocationId: home, active: true,
    units: unit ? [{ name: unit[0], factor: unit[1] * 1000, price: unit[2], proPrice: null }] : [], barcodes: i % 3 ? [{ code: `20000000${String(i).padStart(4, '0')}` }] : [] });
  const reserve = place(`D0${1 + (i % 4)}-${String(1 + (i % 8)).padStart(2, '0')}-N${1 + (i % 3)}`);
  const lines = [{ productId: id, unitId: null, qty: stocked * 1000, unitCost: cost, locationId: home }];
  if (i % 2 === 0) lines.push({ ...lines[0]!, qty: Math.round(stocked * 1.5) * 1000, locationId: reserve });
  purchases.receive(admin, { id: uid(), supplierId: suppliers[i % 3]!, orderId: null, docNumber: `EX-${100 + i}`, extraCost: 0, lines });
  return { id, price, small, unit: baseUnit };
});

const customer = (name: string, kind: string, limit: number) => money.saveCustomer(admin, { name, phone: '', address: '', taxId: '', kind, creditLimit: limit, note: '', active: true }).id;
const pros = [customer('Entreprise Exemple Bâtiment', 'pro', 3_000_000), customer('Électricien Exemple', 'pro', 1_200_000), customer('Plombier Exemple', 'pro', 800_000)];
customer('Client Exemple', 'individual', 0);

for (let d = 30; d >= 0; d--) {
  const morning = Math.floor((real - d * DAY) / DAY) * DAY + 7 * 3600_000;
  if (new Date(morning).getUTCDay() === 0) continue;
  if (d === 0 && morning > real - 3600_000) break;
  clock.now = () => morning;
  money.openCash(clerk, 100_000);
  const n = int(9, 19), end = d === 0 ? Math.min(real, morning + 9 * 3600_000) : morning + 9 * 3600_000;
  for (let s = 0; s < n; s++) {
    clock.now = () => Math.round(morning + ((end - morning) * (s + 1)) / (n + 1));
    const pro = rnd() < 0.2 ? pick(pros) : null;
    const chosen = [...new Set(Array.from({ length: int(1, pro ? 6 : 3) }, () => pick(items)))];
    const lines = chosen.map(p => ({ productId: p.id, unitId: null, qty: (p.small ? int(5, 60) : p.price > 20_000 ? 1 : int(1, pro ? 12 : 3)) * 1000, unitPrice: pro && p.price > 1000 ? Math.round(p.price * 0.93 / 10) * 10 : p.price }));
    const total = lines.reduce((a, l) => a + Math.round((l.qty * l.unitPrice) / 1000), 0);
    const credit = pro && rnd() < 0.7;
    createSale(credit ? admin : clerk, { id: uid(), docType: pro ? 'invoice' : 'ticket', customerId: pro, project: pro && rnd() < 0.5 ? pick(['Villa exemple', 'Immeuble exemple']) : '', offline: false, lines, payments: credit ? [] : [{ method: rnd() < 0.85 ? 'cash' : 'card', amount: total, reference: '', dueDate: null }] });
  }
  if (d % 6 === 0) for (const c of pros) { const owed = money.customerBalance(admin, c); if (owed > 100_000) money.customerPayment(clerk, { id: uid(), customerId: c, method: rnd() < 0.5 ? 'cheque' : 'transfer', amount: Math.round(owed * 0.6), reference: String(int(1000, 9999)), dueDate: null }); }
  if (d > 0) {
    const s = money.openSessionOf(clerk)!;
    const sum = db.get<{ v: number }>('SELECT COALESCE(SUM(amount),0) AS v FROM cash_movements WHERE session_id = ?', s.id)!.v;
    clock.now = () => end;
    money.closeCash(clerk, 100_000 + sum - (d === 9 ? 5_000 : 0), '');
  }
}
clock.now = () => Date.now();
if (!money.openSessionOf(clerk)) money.openCash(clerk, 100_000);
money.addExpense(admin, { id: uid(), category: 'Électricité et eau', amount: 145_000, note: 'Exemple', fromTill: false });
for (const label of ['Robinet mitigeur cuisine', 'Robinet mitigeur cuisine', 'Scie cloche 68 mm']) missedSale(clerk, { label, productId: null, qty: null });
stock.adjust(clerk, { id: uid(), productId: items[28]!.id, locationId: place('C01-04-N1'), qty: -1000, reason: 'damaged', note: 'Pot percé' });
purchases.saveOrder(clerk, { id: uid(), supplierId: suppliers[1]!, note: '', lines: [{ productId: items[8]!.id, unitId: null, qty: 20_000, unitCost: 10_200 }, { productId: items[15]!.id, unitId: db.get<{ id: number }>('SELECT id FROM product_units WHERE product_id = ?', items[15]!.id)!.id, qty: 3_000, unitCost: 300_000 }] });
saveDraft(clerk, { id: uid(), kind: 'quote', customerId: pros[0]!, total: 456_000, cart: [{ key: 'q1', productId: items[15]!.id, unitId: null, label: list[15]![0], qty: 100_000, price: null, was: { price: 4_560, unit: 'm', factor: 1000 } }] });
db.raw.close();

console.log('Démonstration avec des données inventées. Comptes : patron ou vendeur, mot de passe demo1234');
process.env.RACKWELL_DB = file;
demo.file = file; // opens the month of test invoices, for this database only
process.env.RACKWELL_BACKUPS = resolve('data/demo-backups');
// The demo password is public, so the demo only answers on this computer unless asked otherwise.
process.env.HOST ??= process.argv.includes('--phones') ? '0.0.0.0' : '127.0.0.1';
await import('./index.ts');
