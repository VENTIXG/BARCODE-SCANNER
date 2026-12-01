export const ROLES = ['SUPER_ADMIN', 'ADMIN', 'WAREHOUSE_MANAGER', 'PRODUCT_MANAGER', 'ORDER_MANAGER', 'SUPPORT', 'READ_ONLY'] as const;
export type Role = (typeof ROLES)[number];

/**
 * Role -> permissions, enforced on the server for every admin request. Purchase prices,
 * stock value, the integration and users are limited to the roles that need them.
 */
const P = {
  'dashboard.view': ['SUPER_ADMIN', 'ADMIN', 'WAREHOUSE_MANAGER', 'PRODUCT_MANAGER', 'ORDER_MANAGER', 'SUPPORT', 'READ_ONLY'],
  'products.view': ['SUPER_ADMIN', 'ADMIN', 'WAREHOUSE_MANAGER', 'PRODUCT_MANAGER', 'ORDER_MANAGER', 'SUPPORT', 'READ_ONLY'],
  'products.edit': ['SUPER_ADMIN', 'ADMIN', 'PRODUCT_MANAGER'],
  'products.publish': ['SUPER_ADMIN', 'ADMIN', 'PRODUCT_MANAGER'],
  'catalog.manage': ['SUPER_ADMIN', 'ADMIN', 'PRODUCT_MANAGER'],
  'prices.purchase.view': ['SUPER_ADMIN', 'ADMIN', 'WAREHOUSE_MANAGER'],
  'inventory.view': ['SUPER_ADMIN', 'ADMIN', 'WAREHOUSE_MANAGER', 'PRODUCT_MANAGER', 'ORDER_MANAGER'],
  'integration.view': ['SUPER_ADMIN', 'ADMIN', 'WAREHOUSE_MANAGER'],
  'integration.manage': ['SUPER_ADMIN', 'ADMIN'],
  'settings.manage': ['SUPER_ADMIN', 'ADMIN'],
  'users.manage': ['SUPER_ADMIN', 'ADMIN'],
  'audit.view': ['SUPER_ADMIN', 'ADMIN'],
  'orders.view': ['SUPER_ADMIN', 'ADMIN', 'ORDER_MANAGER', 'SUPPORT', 'WAREHOUSE_MANAGER', 'READ_ONLY'],
  'orders.manage': ['SUPER_ADMIN', 'ADMIN', 'ORDER_MANAGER'],
  'refunds.manage': ['SUPER_ADMIN', 'ADMIN'],
  'customers.view': ['SUPER_ADMIN', 'ADMIN', 'ORDER_MANAGER', 'SUPPORT'],
  /** Deleting a customer's account (GDPR erasure), on the customer's request. */
  'customers.manage': ['SUPER_ADMIN', 'ADMIN'],
  'commerce.manage': ['SUPER_ADMIN', 'ADMIN'],
  'reports.financial': ['SUPER_ADMIN', 'ADMIN'],
  'import.run': ['SUPER_ADMIN', 'ADMIN', 'PRODUCT_MANAGER'],
  'feeds.manage': ['SUPER_ADMIN', 'ADMIN', 'PRODUCT_MANAGER'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof P;
export const can = (role: Role, p: Permission) => (P[p] as readonly Role[]).includes(role);
export const permissionsOf = (role: Role) => (Object.keys(P) as Permission[]).filter((p) => can(role, p));
