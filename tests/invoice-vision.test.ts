import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseSuggestion, suggestInvoice, visionModel } from '../server/invoice-vision.ts';
import { folder } from './server.ts';

const sample = { number: 'F10', date: '2026-03-15', ttc: false,
  totals: { ht: '10.000', vat: '1,900', ttc: '11.900', stamp: null },
  lines: [{ ref: 'R01', label: 'برغي', qty: null, price: '1,000', amount: '10.000', vat: 19 }] };

test('vision proposals preserve uncertainty, Arabic descriptions and millimes', () => {
  const r = parseSuggestion(JSON.stringify(sample));
  assert.equal(r.totals.ttc, 11900);
  assert.equal(r.lines[0]!.label, 'برغي');
  assert.equal(r.lines[0]!.qty, null);
  assert.throws(() => parseSuggestion(JSON.stringify({ ...sample, lines: [{ ...sample.lines[0], delivered: 10 }] })));
  assert.throws(() => parseSuggestion(JSON.stringify({ ...sample, totals: { ...sample.totals, ht: '1,000.500' } })));
});

test('local vision requires opt-in and handles incomplete responses without accepting them', async t => {
  const old = process.env.RACKWELL_INVOICE_MODEL;
  t.after(() => { if (old == null) delete process.env.RACKWELL_INVOICE_MODEL; else process.env.RACKWELL_INVOICE_MODEL = old; });
  delete process.env.RACKWELL_INVOICE_MODEL;
  const path = join(folder(t), 'sample.jpg');
  writeFileSync(path, 'test');
  await assert.rejects(suggestInvoice(path), /désactivée/);
  process.env.RACKWELL_INVOICE_MODEL = 'something:cloud';
  assert.equal(visionModel(), '');
  process.env.RACKWELL_INVOICE_MODEL = 'local-test';
  const s = await suggestInvoice(path, async (url, opts) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat');
    assert.equal(opts?.redirect, 'error');
    return Response.json({ message: { content: JSON.stringify(sample) } });
  });
  assert.equal(s.totals.vat, 1900);
  await assert.rejects(suggestInvoice(path, async () => Response.json({ done_reason: 'length' })), /incomplète/);
});

test('local AI accepts Arabic-Indic decimal digits and receives only the selected strip', async t => {
  const old = process.env.RACKWELL_INVOICE_MODEL;
  t.after(() => { if (old == null) delete process.env.RACKWELL_INVOICE_MODEL; else process.env.RACKWELL_INVOICE_MODEL = old; });
  process.env.RACKWELL_INVOICE_MODEL = 'local-test';
  const crop = Buffer.from('strip');
  const result = await suggestInvoice(crop, async (_url, opts) => {
    const body = JSON.parse(String(opts!.body));
    assert.deepEqual(body.messages[0].images, [crop.toString('base64')]);
    assert.match(body.messages[0].content, /seule ligne/);
    const content = JSON.stringify({ ...sample, lines: [{ ...sample.lines[0], price: '١٢٫٥٠٠', qty: '۲' }] });
    return Response.json({ message: { content } });
  });
  assert.equal(result.lines[0]!.qty, 2000);
  assert.equal(result.lines[0]!.price, 12500);
});
