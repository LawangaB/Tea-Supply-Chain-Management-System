// Configure roles and permissions – US-002/008 (ESPTSCMS-74). ADM views the matrix and changes what each role
// may do. Changes apply at once (authorize() reads the effective matrix) and are audited as SECURITY events.
import { prisma } from '../config/db.js';
import { ApiError } from '../middleware/errors.js';
import { LOCKED_GRANTS, OWN_SCOPED, PERMISSIONS, ROLES, ROLE_CODES } from '../rules/permissions.js';
import { audit } from '../services/audit.js';
import { ensurePermissions, invalidatePermissions, toDbScope } from '../services/permissions.service.js';

const ACTIONS = Object.keys(PERMISSIONS);

const defaultsFor = (role) => Object.fromEntries(Object.entries(PERMISSIONS)
  .filter(([, rule]) => rule[role]).map(([code, rule]) => [code, toDbScope(rule[role])]));

function roleParam(req) {
  const role = String(req.params.role).toUpperCase();
  if (!ROLE_CODES.includes(role)) throw ApiError.notFound('Role not found');
  return role;
}

async function grantsFor(role, db = prisma) {
  const rows = await db.rolePermission.findMany({ where: { role, permissionCode: { in: ACTIONS } } });
  return Object.fromEntries(rows.map((r) => [r.permissionCode, r.scope]));
}

/** GET /roles – every role with its active-user count, every action with each role's grant and the default. */
export async function listRoles(req, res) {
  await ensurePermissions();
  const [perms, grants, users] = await Promise.all([
    prisma.permission.findMany({ where: { code: { in: ACTIONS } } }),
    prisma.rolePermission.findMany({
      where: { permissionCode: { in: ACTIONS } },
      include: { updatedBy: { select: { id: true, fullName: true } } },
    }),
    prisma.user.findMany({ where: { status: 'ACTIVE' }, select: { roles: true } }),
  ]);
  const byCode = Object.fromEntries(perms.map((p) => [p.code, p]));
  const activeUsers = Object.fromEntries(ROLE_CODES.map((r) => [r, users.filter((u) => u.roles.includes(r)).length]));

  res.json({
    roles: ROLE_CODES.map((code) => ({ code, name: ROLES[code], activeUsers: activeUsers[code] })),
    permissions: ACTIONS.map((code) => {
      const mine = grants.filter((g) => g.permissionCode === code);
      const last = mine.filter((g) => g.updatedBy).sort((a, b) => b.updatedAt - a.updatedAt)[0];
      return {
        code,
        module: byCode[code]?.module,
        description: byCode[code]?.description,
        isSensitive: !!byCode[code]?.isSensitive,
        scopes: OWN_SCOPED.includes(code) ? ['ALL', 'OWN'] : ['ALL'],
        grants: Object.fromEntries(mine.map((g) => [g.role, g.scope])),
        defaults: Object.fromEntries(Object.entries(PERMISSIONS[code]).map(([r, s]) => [r, toDbScope(s)])),
        lastChange: last ? { at: last.updatedAt, by: { _id: last.updatedBy.id, fullName: last.updatedBy.fullName } } : null,
      };
    }),
    locked: LOCKED_GRANTS,
  });
}

function validateGrants(role, grants) {
  const fields = [];
  for (const [code, scope] of Object.entries(grants)) {
    if (!PERMISSIONS[code]) fields.push({ field: `grants.${code}`, message: 'Unknown permission' });
    else if (scope === 'OWN' && !OWN_SCOPED.includes(code)) {
      fields.push({ field: `grants.${code}`, message: '"Own records only" is not available for this permission' });
    }
  }
  if (fields.length) throw ApiError.badRequest('Validation failed', fields);
  const missing = (LOCKED_GRANTS[role] ?? []).filter((c) => grants[c] !== 'ALL');
  if (missing.length) {
    throw ApiError.conflict(`${ROLES[role]} must keep ${missing.join(', ')} so the system can still be administered`,
      missing.map((c) => ({ field: `grants.${c}`, message: 'Required for administrators' })));
  }
}

/** Replaces one role's grants and writes the audit entry in the same transaction. Returns the changes. */
async function saveGrants(req, role, grants, { action, reason }) {
  const changes = await prisma.$transaction(async (tx) => {
    await ensurePermissions(tx);
    const before = await grantsFor(role, tx);
    const diff = ACTIONS
      .filter((code) => (before[code] ?? null) !== (grants[code] ?? null))
      .map((code) => ({ permission: code, from: before[code] ?? null, to: grants[code] ?? null }));
    if (!diff.length) return diff;

    await tx.rolePermission.deleteMany({ where: { role, permissionCode: { in: diff.map((c) => c.permission) } } });
    const granted = diff.filter((c) => c.to);
    if (granted.length) {
      await tx.rolePermission.createMany({
        data: granted.map((c) => ({ role, permissionCode: c.permission, scope: c.to, updatedById: req.user.id })),
      });
    }
    await audit({
      req, tx, action, category: 'SECURITY', entityType: 'Role', entityId: role,
      oldValue: { grants: before }, newValue: { grants, changes: diff }, reason,
    });
    return diff;
  });
  invalidatePermissions(); // takes effect on the next request
  return changes;
}

/** PUT /roles/:role/permissions { grants: { action: 'ALL' | 'OWN' }, reason? } */
export async function updateRolePermissions(req, res) {
  const role = roleParam(req);
  const { grants, reason } = req.body;
  validateGrants(role, grants);
  const changes = await saveGrants(req, role, grants, { action: 'ROLE_PERMISSIONS_CHANGED', reason });
  res.json({ role, name: ROLES[role], grants: await grantsFor(role), changes });
}

/** POST /roles/:role/reset { reason? } – back to the Matrix v2 defaults. */
export async function resetRolePermissions(req, res) {
  const role = roleParam(req);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) || undefined : undefined;
  const changes = await saveGrants(req, role, defaultsFor(role), { action: 'ROLE_PERMISSIONS_RESET', reason });
  res.json({ role, name: ROLES[role], grants: await grantsFor(role), changes });
}
