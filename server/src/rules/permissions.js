/**
 * Role & Permission Matrix v2 (client approved) — Sprint 1 slice.
 * SINGLE SOURCE OF TRUTH for which actions exist and their DEFAULT grants. It seeds the `permission` /
 * `role_permission` tables; an administrator can then change grants per role (US-002/008, ESPTSCMS-74) and
 * authorize() / GET /auth/me use that effective matrix (services/permissions.service.js).
 *
 * Each action maps role -> scope:
 *   'all' = any record, 'own' = only records linked to the user's own producer profile (FRM).
 * A user with several roles gets the union; 'all' beats 'own'.
 */
export const ROLES = {
  ADM: 'System Administrator',
  MGT: 'Management',
  FRM: 'Farmer / Estate Officer',
  COL: 'Leaf Collection Officer',
  FAC: 'Factory Officer',
  QO: 'Quality Officer',
  WH: 'Warehouse Manager',
  BUY: 'Buyer / Distributor',
  TRN: 'Transporter',
};
export const ROLE_CODES = Object.keys(ROLES);

/** Every role, own scope: actions a user performs on their own account only. */
const EVERY_ROLE_OWN = Object.fromEntries(ROLE_CODES.map((r) => [r, 'own']));

export const PERMISSIONS = {
  // US-006 (ESPTSCMS-72): manage my own profile and password. Always the signed-in user (no :id).
  'profile:update': EVERY_ROLE_OWN,

  // Create/deactivate users, assign roles (ADM CRUD)
  'user:read': { ADM: 'all' },
  'user:create': { ADM: 'all' },
  'user:update': { ADM: 'all' },

  // Configure roles and permissions – US-002/008 (ESPTSCMS-74), ADM only
  'role:read': { ADM: 'all' },
  'role:update': { ADM: 'all' },

  // Security settings & technical configuration – US-009 (ESPTSCMS-75), M1-R5/R6, ADM only
  'setting:read': { ADM: 'all' },
  'setting:update': { ADM: 'all' },

  // Register producers (MGT CRU, FRM R(own), COL CR)
  'producer:read': { MGT: 'all', COL: 'all', FRM: 'own' },
  'producer:create': { MGT: 'all', COL: 'all' },
  'producer:update': { MGT: 'all' },
  // Fields – US-016 (ESPTSCMS-18), matrix M2-R3: FRM CRU(own), MGT CRU, COL CR (registers fields with a
  // producer and views them for collection, but cannot edit them afterwards).
  'field:read': { MGT: 'all', COL: 'all', FRM: 'own' },
  'field:create': { MGT: 'all', COL: 'all', FRM: 'own' },
  'field:update': { MGT: 'all', FRM: 'own' },

  // Record harvest – US-017 (ESPTSCMS-81), matrix M2-R4: FRM CR(own fields), COL CR (on a farmer's behalf), MGT R.
  'harvest:read': { MGT: 'all', COL: 'all', FRM: 'own' },
  'harvest:create': { COL: 'all', FRM: 'own' },

  // Verify / approve a producer (MGT A)
  'producer:verify': { MGT: 'all' },

  // Record weighing (ADM R, MGT R, FRM R(own), COL CRU, FAC R, QO R)
  'collection:read': { ADM: 'all', MGT: 'all', FRM: 'own', COL: 'all', FAC: 'all', QO: 'all' },
  'collection:create': { COL: 'all' },

  // Request and schedule a green-leaf collection – US-019 (ESPTSCMS-19). FRM requests for their own producer,
  // COL requests on a farmer's behalf and schedules; TRN sees only the jobs assigned to them; MGT views.
  // 'own' = FRM: requests of their producer; TRN: requests whose transport job is assigned to their transporter.
  'collectionrequest:read': { MGT: 'all', COL: 'all', FRM: 'own', TRN: 'own' },
  'collectionrequest:create': { FRM: 'own', COL: 'all' },
  'collectionrequest:schedule': { COL: 'all' },

  // US-023 (ESPTSCMS-21): confirm factory receipt of a leaf batch. FAC views and confirms; MGT views and
  // resolves flagged receipts; ADM views (same as batch:read). WH and everyone else: no access.
  'factoryreceipt:read': { ADM: 'all', MGT: 'all', FAC: 'all' },
  'factoryreceipt:confirm': { FAC: 'all' },
  'factoryreceipt:review': { MGT: 'all' },

  // Issue / view collection receipt (MGT R, FRM R(own), COL CR)
  'receipt:read': { MGT: 'all', FRM: 'own', COL: 'all' },

  // View Green-Leaf Batch IDs
  'batch:read': { ADM: 'all', MGT: 'all', COL: 'all', FAC: 'all', QO: 'all' },

  // Incoming leaf quality – US-024/025 (ESPTSCMS-85): QO inspects and decides; MGT, FAC, COL view
  'leafquality:read': { MGT: 'all', QO: 'all', FAC: 'all', COL: 'all' },
  'leafquality:decide': { QO: 'all' },
  // US-027 (ESPTSCMS-87, matrix M4-R4): QO proposes / edits draft grading rules; MGT approves or rejects them
  'leafquality:configure': { QO: 'all' },
  'leafquality:approve': { MGT: 'all' },

  // Management dashboard (totals)
  'dashboard:read': { MGT: 'all' },

  // Master data with draft -> approval: grades, inspection parameters (grading rules), tolerances, units.
  // US-007 (ESPTSCMS-73), US-027 (ESPTSCMS-87). FAC / WH view only; QO proposes; MGT proposes and approves.
  'masterdata:read': { ADM: 'all', MGT: 'all', QO: 'all', FAC: 'all', WH: 'all' },
  'masterdata:propose': { QO: 'all', MGT: 'all' },
  'masterdata:approve': { MGT: 'all' },
};

/** Module, description and sensitivity of each action (stored in the `permission` table). */
export const PERMISSION_INFO = {
  'profile:update': { module: 'My account', description: 'Edit own name and phone, change own password' },
  // US-007 (ESPTSCMS-73)
  'masterdata:read': { module: 'Master data', description: 'View grades, finished-tea parameters, tolerances and units' },
  'masterdata:propose': { module: 'Master data', description: 'Propose and edit draft master data' },
  'masterdata:approve': { module: 'Master data', description: 'Approve or reject master data; add units', sensitive: true },
  'user:read': { module: 'Users & roles', description: 'View user accounts', sensitive: true },
  'user:create': { module: 'Users & roles', description: 'Create user accounts', sensitive: true },
  'user:update': { module: 'Users & roles', description: 'Edit users, assign roles, deactivate', sensitive: true },
  'role:read': { module: 'Users & roles', description: 'View roles and permissions', sensitive: true },
  'role:update': { module: 'Users & roles', description: 'Change role permissions', sensitive: true },
  'setting:read': { module: 'Settings', description: 'View security settings and technical configuration', sensitive: true },
  'setting:update': { module: 'Settings', description: 'Change password policy, sign-in lockout, session timeout and technical settings', sensitive: true },
  'producer:read': { module: 'Producers', description: 'View producers and their fields' },
  'producer:create': { module: 'Producers', description: 'Register producers' },
  'producer:update': { module: 'Producers', description: 'Edit producer details' },
  'field:read': { module: 'Producers', description: 'View and search fields' },
  'field:create': { module: 'Producers', description: 'Add fields to a producer' },
  'field:update': { module: 'Producers', description: 'Edit or deactivate fields' },
  'harvest:read': { module: 'Producers', description: 'View recorded harvests' },
  'harvest:create': { module: 'Producers', description: 'Record harvests' },
  'producer:verify': { module: 'Producers', description: 'Verify or reject producers', sensitive: true },
  'collection:read': { module: 'Collections', description: 'View green-leaf collections' },
  'collection:create': { module: 'Collections', description: 'Record collections (weighing)' },
  'collectionrequest:read': { module: 'Collections', description: 'View collection requests and assigned collection jobs' },
  'collectionrequest:create': { module: 'Collections', description: 'Request a green-leaf collection or cancel a request' },
  'collectionrequest:schedule': { module: 'Collections', description: 'Schedule collections: date, route, officer and transporter' },
  // US-023 (ESPTSCMS-21)
  'factoryreceipt:read': { module: 'Factory receiving', description: 'View leaf batches arriving at the factory and their receipts' },
  'factoryreceipt:confirm': { module: 'Factory receiving', description: 'Confirm factory receipt of a leaf batch (received weight)' },
  'factoryreceipt:review': { module: 'Factory receiving', description: 'Resolve flagged factory receipts (weight outside tolerance)', sensitive: true },
  'receipt:read': { module: 'Collections', description: 'View / print collection receipts' },
  'batch:read': { module: 'Collections', description: 'View green-leaf batch IDs' },
  'leafquality:read': { module: 'Leaf quality', description: 'View incoming leaf inspections and grading rules' },
  'leafquality:decide': { module: 'Leaf quality', description: 'Inspect and accept, adjust or reject leaf batches', sensitive: true },
  'leafquality:configure': { module: 'Leaf quality', description: 'Propose and edit draft grading rules' },
  'leafquality:approve': { module: 'Leaf quality', description: 'Approve or reject grading rules', sensitive: true },
  'dashboard:read': { module: 'Dashboard', description: 'Management dashboard totals' },
};

/** Actions whose controllers apply record ownership, so an 'own' grant is meaningful. */
export const OWN_SCOPED = Object.keys(PERMISSIONS).filter((a) => Object.values(PERMISSIONS[a]).includes('own'));

/**
 * Administrator safety net: these grants can never be removed from ADM, otherwise nobody could manage users
 * or put the permissions back.
 */
export const LOCKED_GRANTS = { ADM: ['user:read', 'user:update', 'role:read', 'role:update'] };

/** Returns 'all' | 'own' | null for a set of roles. `matrix` = effective grants (defaults to the code matrix). */
export function scopeFor(roles = [], action, matrix = PERMISSIONS) {
  const rule = matrix[action];
  if (!rule) throw new Error(`Unknown permission action: ${action}`);
  let scope = null;
  for (const r of roles) {
    if (rule[r] === 'all') return 'all';
    if (rule[r] === 'own') scope = 'own';
  }
  return scope;
}

export const can = (roles, action, matrix = PERMISSIONS) => scopeFor(roles, action, matrix) !== null;

export function allowedActions(roles = [], matrix = PERMISSIONS) {
  return Object.keys(PERMISSIONS).filter((a) => can(roles, a, matrix));
}

/**
 * Sidebar menu. Live items are shown when the user holds `permission`.
 * Placeholder items (later sprints) are shown to the roles that will use them.
 */
export const MENU = [
  { key: 'dashboard', label: 'Dashboard', path: '/', always: true },
  { key: 'producers', label: 'Producers', path: '/producers', permission: 'producer:read' },
  { key: 'collections', label: 'Collections', path: '/collections', permission: 'collection:read' },
  { key: 'collection-requests', label: 'Collection Requests', path: '/collection-requests', permission: 'collectionrequest:read' },
  // US-023 (ESPTSCMS-21)
  { key: 'factory-receiving', label: 'Factory Receiving', path: '/factory-receiving', permission: 'factoryreceipt:read' },
  { key: 'leaf-quality', label: 'Leaf Quality', path: '/leaf-quality', permission: 'leafquality:read' },
  { key: 'leaf-quality-rules', label: 'Leaf Quality Rules', path: '/leaf-quality/rules', permission: 'leafquality:read' },
  { key: 'processing', label: 'Processing', path: '/processing', sprint: 3, roles: ['MGT', 'FAC'] },
  { key: 'finished-quality', label: 'Finished Quality', path: '/finished-quality', sprint: 3, roles: ['MGT', 'QO'] },
  { key: 'traceability', label: 'Traceability', path: '/traceability', sprint: 4, roles: ['ADM', 'MGT', 'FAC', 'QO', 'WH', 'BUY'] },
  { key: 'inventory', label: 'Inventory', path: '/inventory', sprint: 4, roles: ['MGT', 'WH'] },
  { key: 'orders', label: 'Orders', path: '/orders', sprint: 5, roles: ['MGT', 'WH', 'BUY'] },
  { key: 'buyers', label: 'Buyers', path: '/buyers', sprint: 5, roles: ['MGT', 'WH'] },
  { key: 'pricing', label: 'Pricing', path: '/pricing', sprint: 2, roles: ['ADM', 'MGT'] },
  { key: 'payments', label: 'Payments', path: '/payments', sprint: 5, roles: ['MGT', 'FRM'] },
  { key: 'transport', label: 'Transport', path: '/transport', sprint: 5, roles: ['MGT', 'WH', 'TRN', 'BUY'] },
  { key: 'reports', label: 'Reports', path: '/reports', sprint: 6, roles: ['ADM', 'MGT'] },
  { key: 'master-data', label: 'Master Data', path: '/master-data', permission: 'masterdata:read' },
  { key: 'users', label: 'Users', path: '/users', permission: 'user:read' },
  { key: 'roles', label: 'Roles & Permissions', path: '/roles', permission: 'role:read' },
  { key: 'settings', label: 'Settings', path: '/settings', permission: 'setting:read' },
];

export function menuFor(roles = [], matrix = PERMISSIONS) {
  return MENU.filter((m) => m.always
    || (m.permission && can(roles, m.permission, matrix))
    || (m.roles && m.roles.some((r) => roles.includes(r))))
    .map(({ key, label, path, sprint }) => ({ key, label, path, ...(sprint ? { comingInSprint: sprint } : {}) }));
}
