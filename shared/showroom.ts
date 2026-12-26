/** Tiles in the showroom: their sizes, and how the surface a customer wants becomes a quantity to sell. */
import { normalize } from './units.ts';

export const USES = { mur: 'Mur (faïence)', sol: 'Sol (parterre)', partout: 'Les deux' } as const;
export const FINISHES = { brillant: 'Brillant', satine: 'Satiné', mat: 'Mat' } as const;
export const MOTIFS = { identique: 'Tous pareils', rosace: 'Dessin à 4 carreaux', varie: 'Marbre, bois, uni' } as const;
export const ROLES = { f: 'Foncé', d: 'Décor', l: 'Listel' } as const;
export type Use = keyof typeof USES;
export type Finish = keyof typeof FINISHES;
export type Motif = keyof typeof MOTIFS;
export type Role = keyof typeof ROLES;
export const keys = <T extends object>(o: T) => Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];

/** What the showroom needs beside the article itself. Sizes are whole millimetres. */
export interface ShowroomArticle {
  shown: boolean; width: number; height: number; use: Use; finish: Finish; motif: Motif;
  /** A piece of a model sold in several: the clair article, and what this one is. */
  parentId: number | null; role: Role | null;
}

/** The code on the customer's screen. */
export const PROJECT_CODE = /^PRJ[A-HJ-NP-Z2-9]{8}$/;
export const projectCode = (text: string) => { const code = text.trim().toUpperCase(); return PROJECT_CODE.test(code) ? code : null; };

/** A tile is counted by area or one by one. Any other base unit says nothing about its surface. */
export function countedIn(baseUnit: string): 'm2' | 'piece' | null {
  const unit = normalize(baseUnit).replace('²', '2');
  return unit === 'm2' ? 'm2' : ['piece', 'pieces', 'carreau', 'carreaux', 'unite'].includes(unit) ? 'piece' : null;
}

type Size = Pick<ShowroomArticle, 'width' | 'height'>;
/** Tiles to order for a share of a surface, with the allowance for cuts. The showroom counts in the same way. */
export const piecesFor = (m2: number, share: number, waste: number, { width, height }: Size) => Math.ceil((m2 * share * (1 + waste)) / ((width * height) / 1e6) - 1e-9);

/** Tiles in one sale unit, for example a box. A box marked 1,5 m² holds a whole number of tiles, whatever was rounded on it. */
export function piecesIn(factor: number, counted: 'm2' | 'piece', { width, height }: Size) {
  const exact = counted === 'piece' ? factor / 1000 : (factor * 1000) / (width * height);
  const whole = Math.round(exact);
  return whole >= 1 && Math.abs(exact - whole) <= whole * 0.02 ? whole : Math.floor(exact);
}

/** How to sell a number of tiles: whole boxes when the article has a box, the smallest one that holds several tiles. */
export function saleOf(pieces: number, article: Size & { baseUnit: string; units: { id: number; name: string; factor: number }[] }): { unitId: number | null; unit: string; /** Thousandths. */ qty: number; perUnit: number | null } | null {
  const counted = countedIn(article.baseUnit);
  if (!counted) return null;
  const box = article.units.map(u => ({ ...u, n: piecesIn(u.factor, counted, article) })).filter(u => u.n > 1).sort((a, b) => a.n - b.n)[0];
  if (box) return { unitId: box.id, unit: box.name, qty: Math.ceil(pieces / box.n) * 1000, perUnit: box.n };
  return { unitId: null, unit: article.baseUnit, qty: counted === 'piece' ? pieces * 1000 : Math.ceil((pieces * article.width * article.height) / 1000), perUnit: null };
}

/** Millimes for one m², the way tiles are compared. */
export const pricePerM2 = (price: number, counted: 'm2' | 'piece', { width, height }: Size) => (counted === 'm2' ? price : Math.round((price * 1e6) / (width * height)));
