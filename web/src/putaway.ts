import type { Product } from './api.ts';
import type { DocLine } from '../../shared/documents.ts';
import type { Place } from './pages/plan.tsx';

export type Layout = { locations: Place[]; sites: { id: number; name: string }[] };

/** Exclude occupied slots, other products' defaults and destinations already chosen on this paper.
 * A recommendation is informational. Only the operator can tell whether a bulky article fits. */
export function shelfFinder(plan: Layout | undefined, products: Product[], lines: DocLine[]) {
  const locations = plan?.locations ?? [];
  const places = new Map(locations.map(l => [l.id, l]));
  const taken = new Set<number>();
  const byCategory = new Map<string, Set<number>>();
  for (const p of products) {
    if (p.active && p.defaultLocationId) taken.add(p.defaultLocationId);
    for (const s of p.stock) {
      taken.add(s.locationId);
      const rack = places.get(s.locationId)?.rackId;
      if (p.active && p.category && rack && s.qty > 0) {
        const racks = byCategory.get(p.category) ?? new Set<number>();
        racks.add(rack);
        byCategory.set(p.category, racks);
      }
    }
  }
  for (const l of lines) if (!l.skip && l.locationId && l.delivered !== 0) taken.add(l.locationId);
  const empty = locations.filter(l => l.rackId && !taken.has(l.id));
  return (p: Product, site: number) => {
    const near = byCategory.get(p.category);
    const candidates = empty.filter(l => l.siteId === site);
    const similar = candidates.find(l => near?.has(l.rackId!));
    const place = similar ?? candidates[0];
    return place && { place, reason: similar ? 'Même catégorie' : 'Libre au catalogue' };
  };
}

export function batches(lines: DocLine[]) {
  const groups = new Map<string, { key: string; productId: number; unitId: number | null; factor: number; locationId: number; qty: number }>();
  for (const l of lines) {
    if (!l.productId || !l.locationId || l.skip || !l.delivered) continue;
    const factor = l.countedFactor ?? (l.unitId ? 0 : 1000);
    const key = [l.productId, l.unitId, factor, l.locationId].join('/');
    const group = groups.get(key);
    if (group) group.qty += l.delivered;
    else groups.set(key, { key, productId: l.productId, unitId: l.unitId, factor, locationId: l.locationId, qty: l.delivered });
  }
  return [...groups.values()];
}
