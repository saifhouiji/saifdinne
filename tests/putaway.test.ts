import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyLine } from '../shared/documents.ts';
import { listProducts } from '../server/catalog.ts';
import { batches, shelfFinder } from '../web/src/putaway.ts';
import { world } from './helpers.ts';

test('free shelf suggestions respect site, reserved slots and the current paper', () => {
  const w = world();
  const id = w.product({ category: 'Visserie', defaultLocationId: 1 });
  const p = listProducts(w.admin).find(x => x.id === id)!;
  p.stock = [{ locationId: 4, qty: 1000, code: 'A4', siteId: 1 }];
  const locations = [1, 2, 3, 4, 5, 6].map(id => ({
    id, siteId: id === 6 ? 2 : 1, code: 'A' + id, rackId: id <= 2 ? 1 : 2, bay: 1, level: id,
  }));
  const find = shelfFinder({ sites: [], locations }, [p], [{ ...emptyLine(), locationId: 3 }]);
  assert.equal(find(p, 1)?.place.id, 5);
  assert.equal(find(p, 2)?.place.id, 6);
  assert.equal(find(p, 3), undefined);
  assert.equal(find({ ...p, category: 'Outils' }, 1)?.place.id, 2);
  w.db.raw.close();
});

test('labels keep packs distinct from pieces, skip unreceived lines and group by destination', () => {
  const item = { ...emptyLine(), productId: 2, locationId: 5, delivered: 1250 };
  const pack = { ...item, unitId: 10, countedFactor: 50000, delivered: 2000 };
  const rows = batches([item, pack, item, { ...pack, locationId: 4 }, { ...item, skip: true }, { ...pack, delivered: 0 }]);
  assert.deepEqual(rows.map(r => [r.unitId, r.locationId, r.qty]), [[null, 5, 2500], [10, 5, 2000], [10, 4, 2000]]);
});
