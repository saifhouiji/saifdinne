export const PERMISSIONS = {
  'products.write': 'Créer et modifier les articles',
  'prices.write': 'Modifier les prix de vente',
  'costs.view': "Voir les prix d'achat et les marges",
  'purchases.write': 'Préparer les commandes fournisseurs',
  'purchases.approve': 'Approuver les commandes fournisseurs',
  'suppliers.write': 'Gérer les fournisseurs et leurs paiements',
  'stock.receive': 'Réceptionner la marchandise',
  'stock.move': 'Déplacer la marchandise et signaler les écarts',
  'stock.count': 'Faire les inventaires',
  'stock.approve': 'Approuver les écarts de stock',
  'layout.write': 'Modifier le plan des rayons',
  'sales.sell': 'Vendre et faire des devis',
  'sales.discount': 'Accorder des remises au-delà du plafond',
  'sales.return': 'Faire des retours clients',
  'credit.override': 'Dépasser le plafond de crédit',
  'customers.write': 'Gérer les clients',
  'customers.credit': 'Fixer les plafonds de crédit',
  'cash.use': 'Tenir une caisse',
  'cash.expense': 'Payer une dépense depuis sa caisse',
  'cash.withdraw': "Retirer de l'argent pour le propriétaire, sans limite de montant",
  'finance.view': 'Voir les rapports et les finances',
  'showroom.write': 'Gérer le showroom : carreaux publiés, affiches et accès des clients',
  'admin': 'Utilisateurs, réglages, sauvegardes et journal',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const EMPLOYEE_PERMISSIONS: Permission[] = [
  'products.write', 'purchases.write', 'stock.receive', 'stock.move', 'stock.count',
  'sales.sell', 'sales.return', 'customers.write', 'cash.use', 'cash.expense',
];
