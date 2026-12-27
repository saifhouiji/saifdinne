/** The month of test invoices, in the real demonstration: run `npm run build` first. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, rmSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { freePort } from '../server.ts';

test('an administrator generates a month in the demonstration, every paper is marked, and one click erases it', async t => {
  assert.ok(existsSync('dist/index.html'), 'Run npm run build first.');
  // The demonstration writes in the folder it starts from.
  const dir = await mkdtemp(join(tmpdir(), 'rackwell-demo-')), port = await freePort();
  const child = spawn(process.execPath, [resolve('server/demo.ts')], { cwd: dir, env: { ...process.env, PORT: String(port), PORT_HTTPS: '0', PORT_REMOTE: '0', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); child.kill('SIGKILL'); if (child.exitCode === null && child.signalCode === null) await once(child, 'exit'); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  let out = '';
  await new Promise<void>((ready, failed) => { child.stdout.on('data', d => { if ((out += d).includes('HouijiStore est prêt')) ready(); }); child.once('exit', () => failed(new Error(`Not started: ${out}`))); });
  const page = await (await browser.newContext({ locale: 'fr-FR', viewport: { width: 1280, height: 900 } })).newPage();
  page.setDefaultTimeout(15_000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  // Printing is only recorded here, so that the paper stays on the page to be read.
  await page.addInitScript(() => { window.print = () => {}; });
  await page.goto(`http://localhost:${port}/`);
  await page.getByLabel('Identifiant').fill('patron');
  await page.getByLabel('Mot de passe').fill('demo1234');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.getByRole('heading', { name: /Bonjour/ }).waitFor();
  const read = (path: string) => page.evaluate(p => fetch(`/api${p}`).then(r => r.json()), path);
  const month = new Date(Date.now() - 32 * 864e5).toISOString().slice(0, 7), days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const state = async () => JSON.stringify([await read(`/reports?from=${month}-01&to=${month}-${days}`), (await read('/products')).map((p: { id: number; qty: number }) => [p.id, p.qty])]);
  const before = await state();
  // Even a demonstration that was given the name of a real shop prints the invented one.
  await page.evaluate(() => fetch('/api/me').then(r => r.json()).then(me => fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...me.settings, shopName: 'Vrai magasin', taxId: '1234567/A' }) })));

  await page.goto(`http://localhost:${port}/reglages?onglet=essai`);
  await page.getByLabel('Mois', { exact: false }).first().fill(month);
  await page.getByLabel('Total du mois, TTC').fill('12000');
  await page.getByRole('radio', { name: /Seulement ceux/ }).check();
  await page.getByRole('checkbox', { name: 'Visserie' }).check();
  await page.getByRole('checkbox', { name: 'Outillage' }).check();
  await page.getByRole('button', { name: 'Générer les factures' }).click();
  await page.getByText(`${days} factures`, { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Voir' }).click();
  await page.getByRole('link', { name: `SPECIMEN-${month}-01` }).click();
  await page.getByRole('img', { name: 'SPÉCIMEN, sans valeur' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Faire un retour' }).count(), 0);
  for (const name of ['Ticket', 'Imprimer la facture']) {
    await page.getByRole('button', { name }).click();
    const paper = page.locator('.paper');
    await paper.locator('.specimen').waitFor({ state: 'attached' });
    await page.emulateMedia({ media: 'print' });
    assert.ok(await paper.locator('.specimen span').first().isVisible(), name);
    const text = await paper.innerText();
    assert.match(text, /Quincaillerie Exemple/);
    assert.doesNotMatch(text, /Vrai magasin|1234567/);
    assert.equal(await paper.locator('.logo').count(), 0, name);
    await page.emulateMedia({ media: null });
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await paper.waitFor({ state: 'detached' });
  }
  await page.goto(`http://localhost:${port}/reglages?onglet=essai`);
  page.once('dialog', d => d.accept());
  await page.getByRole('button', { name: 'Supprimer le mois' }).click();
  await page.getByText("Aucune facture d'essai").waitFor();
  assert.equal(await state(), before);
  assert.deepEqual(errors, []);
});
