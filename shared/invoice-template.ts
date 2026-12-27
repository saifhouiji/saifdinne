/**
 * What the shop may change on its invoices and quotes. What the tax law asks for has no setting here on purpose:
 * number, date, seller, customer, VAT, stamp duty and total are always printed.
 */
export interface InvoiceTemplate {
  logo: 'left' | 'center' | 'none';
  color: string;
  /** Under the address of the shop: trade register, bank account, e-mail. */
  details: string;
  /** Prices of the lines, with or without VAT. */
  prices: 'ttc' | 'ht';
  /** The reference of each article, after its name. */
  sku: boolean;
  invoiceNote: string;
  quoteNote: string;
}
export const DEFAULT_TEMPLATE: InvoiceTemplate = { logo: 'left', color: '#000000', details: '', prices: 'ttc', sku: true, invoiceNote: '', quoteNote: '' };

export const isDefault = (t: InvoiceTemplate) => (Object.keys(DEFAULT_TEMPLATE) as (keyof InvoiceTemplate)[]).every(k => t[k] === DEFAULT_TEMPLATE[k]);

/** Test invoices of the demonstration are not invoices of the shop, so they never take its template. */
export const templateFor = (number: unknown, template: InvoiceTemplate | undefined) => (String(number).startsWith('SPECIMEN-') ? DEFAULT_TEMPLATE : template ?? DEFAULT_TEMPLATE);

/** A pale colour disappears on paper. 4.5 is the contrast that WCAG asks for text. */
export function readable(color: string) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 4.5;
}
