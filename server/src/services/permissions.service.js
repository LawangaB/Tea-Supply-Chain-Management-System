// Effective Role & Permission Matrix – US-002/008 (ESPTSCMS-74).
// rules/permissions.js lists the actions and their default grants; the `permission` / `role_permission` tables hold
// what the administrator has configured. authorize() and GET /auth/me read the effective matrix from here.
import { prisma } from '../config/db.js';
import { PERMISSIONS, PERMISSION_INFO } from '../rules/permissions.js';

/** DB scope <-> code scope. ASSIGNED is not used by any controller yet, so it is treated as the narrower 'own'. */
export const toCodeScope = (s) => (s === 'ALL' ? 'all' : 'own');
export const toDbScope = (s) => (s === 'all' ? 'ALL' : 'OWN');

const CACHE_MS = 30_000; // other server instances pick up a change within this time; this one at once
let cache = null; // { at, matrix }

export function invalidatePermissions() {
  cache = null;
}

const permissionRow = (code) => ({
  code,
  module: PERMISSION_INFO[code]?.module ?? code.split(':')[0],
  description: PERMISSION_INFO[code]?.description ?? null,
  isSensitive: !!PERMISSION_INFO[code]?.sensitive,
});

const defaultGrants = (code) => Object.entries(PERMISSIONS[code])
  .map(([role, scope]) => ({ role, permissionCode: code, scope: toDbScope(scope) }));

/**
 * Adds actions that exist in code but not yet in the database, with their default grants.
 * Actions already in the database are left alone, so an administrator's changes are never overwritten.
 */
export async function ensurePermissions(db = prisma) {
  const existing = new Set((await db.permission.findMany({ select: { code: true } })).map((p) => p.code));
  const missing = Object.keys(PERMISSIONS).filter((c) => !existing.has(c));
  if (!missing.length) return missing;
  await db.permission.createMany({ data: missing.map(permissionRow), skipDuplicates: true });
  await db.rolePermission.createMany({ data: missing.flatMap(defaultGrants), skipDuplicates: true });
  invalidatePermissions();
  return missing;
}

/** { action: { ROLE: 'all' | 'own' } } for every action known to the code. */
export async function getMatrix() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.matrix;
  await ensurePermissions();
  const rows = await prisma.rolePermission.findMany();
  const matrix = Object.fromEntries(Object.keys(PERMISSIONS).map((a) => [a, {}]));
  for (const r of rows) {
    if (matrix[r.permissionCode]) matrix[r.permissionCode][r.role] = toCodeScope(r.scope);
  }
  cache = { at: Date.now(), matrix };
  return matrix;
}
