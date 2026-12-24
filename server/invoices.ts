import { codeKey } from '../shared/codes.ts';
import { normalize } from '../shared/units.ts';
import type { DocLine, Draft } from '../shared/documents.ts';
import { fail, now, type Db } from './db.ts';

export const keysOf = (l: DocLine) => [l.ref && `ref:${codeKey(l.ref)}`, l.label && `nom:${normalize(l.label)}`].filter(Boolean) as string[];

export function learnReceipt(db: Db, d: Draft, userId: number) {
  if (!d.supplierId) return;
  for (const l of d.lines) if (l.productId && !l.skip && l.delivered) for (const key of keysOf(l))
    db.run('INSERT OR REPLACE INTO supplier_codes VALUES (?,?,?,?,?,?)', d.supplierId, key, l.productId, l.unitId, now(), userId);
}

/** Called within the receipt/attachment transaction. An invoice can already
 * belong to a differently numbered delivery note. Ignore refused proposals. */
export function checkNumber(db: Db, supplier: number, number: string, pending = 0, attachingTo = 0) {
  const key = number.replace(/ /g, '').toUpperCase();
  if (!key) return;
  const seen = db.get(`SELECT id FROM receipts WHERE supplier_id=? AND upper(replace(doc_number,' ',''))=? AND id<>?
    UNION ALL SELECT id FROM pending_receipts WHERE supplier_id=? AND upper(replace(doc_number,' ',''))=? AND status='pending' AND id<>?
    UNION ALL SELECT id FROM documents WHERE supplier_id=? AND upper(replace(number,' ',''))=? AND status='done'
      AND result ->> '$.action' = 'attach' LIMIT 1`, supplier, key, attachingTo, supplier, key, pending, supplier, key);
  if (seen) fail(`Le document ${number} de ce fournisseur est déjà enregistré. Ouvrez la réception existante.`, 'duplicate', 409);
}
