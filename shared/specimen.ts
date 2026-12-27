/** The number alone tells a test invoice from a real one, so the mark follows it on every screen, paper and copy of the database. */
export const SPECIMEN = 'SPECIMEN-';
export const isSpecimen = (number: unknown) => String(number).startsWith(SPECIMEN);
export const SPECIMEN_MARK = 'SPÉCIMEN, sans valeur';
/** Invented. The name of the shop is never read from the settings for a test invoice. */
export const SPECIMEN_SHOP = { shopName: 'Quincaillerie Exemple', address: 'Adresse exemple, Tunis', phone: '', taxId: '', receiptFooter: SPECIMEN_MARK };
