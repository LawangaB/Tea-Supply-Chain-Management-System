import { describe, it, expect } from 'vitest';
import { prisma } from '../config/db.js';
import { PERMISSIONS, PERMISSION_INFO, ROLE_CODES } from '../rules/permissions.js';
import { useSeededDb, loginAs } from './helpers.js';

useSeededDb();

/** Current grants of a role from GET /roles, as { action: scope }. */
async function grantsOf(agent, role) {
  const { body } = await agent.get('/api/v1/roles');
  return Object.fromEntries(body.permissions.filter((p) => p.grants[role]).map((p) => [p.code, p.grants[role]]));
}

describe('US-002/008 configure roles and permissions (ESPTSCMS-74)', () => {
  it('the seed stores Matrix v2 as data (permission + role_permission)', async () => {
    expect(await prisma.permission.count()).toBe(Object.keys(PERMISSIONS).length);
    const expected = Object.values(PERMISSIONS).reduce((n, rule) => n + Object.keys(rule).length, 0);
    expect(await prisma.rolePermission.count()).toBe(expected);
    const frm = await prisma.rolePermission.findUnique({ where: { role_permissionCode: { role: 'FRM', permissionCode: 'producer:read' } } });
    expect(frm.scope).toBe('OWN');
  });

  it('ADM sees every role and the full matrix with defaults', async () => {
    const res = await (await loginAs('ADM')).get('/api/v1/roles');
    expect(res.status).toBe(200);
    expect(res.body.roles.map((r) => r.code)).toEqual(ROLE_CODES);
    expect(res.body.roles.find((r) => r.code === 'COL')).toMatchObject({ name: 'Leaf Collection Officer', activeUsers: 1 });
    const read = res.body.permissions.find((p) => p.code === 'producer:read');
    expect(read).toMatchObject({
      module: 'Producers', scopes: ['ALL', 'OWN'],
      grants: { MGT: 'ALL', COL: 'ALL', FRM: 'OWN' }, defaults: { MGT: 'ALL', COL: 'ALL', FRM: 'OWN' },
    });
    expect(res.body.permissions.find((p) => p.code === 'dashboard:read').scopes).toEqual(['ALL']);
    expect(res.body.locked.ADM).toContain('role:update');
  });

  it('granting a permission takes effect immediately, is audited, and can be revoked again', async () => {
    const adm = await loginAs('ADM');
    const qo = await loginAs('QO');
    expect((await qo.get('/api/v1/dashboard/today')).status).toBe(403);

    const grants = { ...(await grantsOf(adm, 'QO')), 'dashboard:read': 'ALL' };
    const res = await adm.put('/api/v1/roles/QO/permissions').send({ grants, reason: 'QO needs daily totals' });
    expect(res.status).toBe(200);
    expect(res.body.changes).toEqual([{ permission: 'dashboard:read', from: null, to: 'ALL' }]);
    expect(res.body.grants['dashboard:read']).toBe('ALL');

    // Same session, no re-login: the new grant applies at once, in the API and in the menu.
    expect((await qo.get('/api/v1/dashboard/today')).status).toBe(200);
    expect((await qo.get('/api/v1/auth/me')).body.permissions).toContain('dashboard:read');

    const log = await prisma.auditLog.findFirst({ where: { action: 'ROLE_PERMISSIONS_CHANGED', entityId: 'QO' }, orderBy: { createdAt: 'desc' } });
    expect(log).toMatchObject({ category: 'SECURITY', entityType: 'Role', reason: 'QO needs daily totals' });
    expect(log.newValue.changes).toEqual(res.body.changes);
    const row = await prisma.rolePermission.findUnique({ where: { role_permissionCode: { role: 'QO', permissionCode: 'dashboard:read' } } });
    expect(row.updatedById).toBeTruthy();

    delete grants['dashboard:read'];
    await adm.put('/api/v1/roles/QO/permissions').send({ grants });
    expect((await qo.get('/api/v1/dashboard/today')).status).toBe(403);
  });

  it('saving without changes writes no audit entry', async () => {
    const adm = await loginAs('ADM');
    const before = await prisma.auditLog.count({ where: { entityType: 'Role', entityId: 'BUY' } });
    const grants = await grantsOf(adm, 'BUY');
    const res = await adm.put('/api/v1/roles/BUY/permissions').send({ grants });
    expect(res.body.changes).toEqual([]);
    expect(await prisma.auditLog.count({ where: { entityType: 'Role', entityId: 'BUY' } })).toBe(before);
  });

  it('changing a scope to own records only narrows what the role sees', async () => {
    const adm = await loginAs('ADM');
    const col = await loginAs('COL');
    expect((await col.get('/api/v1/producers')).body.total).toBeGreaterThan(0);

    const original = await grantsOf(adm, 'COL');
    await adm.put('/api/v1/roles/COL/permissions').send({ grants: { ...original, 'producer:read': 'OWN' } });
    expect((await col.get('/api/v1/producers')).body.total).toBe(0); // no producer is linked to the COL user

    const reset = await adm.post('/api/v1/roles/COL/reset').send({ reason: 'back to standard' });
    expect(reset.status).toBe(200);
    expect(reset.body.changes).toEqual([{ permission: 'producer:read', from: 'OWN', to: 'ALL' }]);
    expect((await col.get('/api/v1/producers')).body.total).toBeGreaterThan(0);
    expect(await prisma.auditLog.findFirst({ where: { action: 'ROLE_PERMISSIONS_RESET', entityId: 'COL' } })).toBeTruthy();
  });

  it('validates the grants', async () => {
    const adm = await loginAs('ADM');
    const put = (role, body) => adm.put(`/api/v1/roles/${role}/permissions`).send(body);
    const before = await grantsOf(adm, 'QO');
    expect(before).toMatchObject({ 'collection:read': 'ALL', 'batch:read': 'ALL' });

    const unknown = await put('QO', { grants: { 'nope:read': 'ALL' } });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.fields).toEqual([{ field: 'grants.nope:read', message: 'Unknown permission' }]);

    const own = await put('QO', { grants: { 'dashboard:read': 'OWN' } });
    expect(own.status).toBe(400);
    expect(own.body.error.fields[0].field).toBe('grants.dashboard:read');

    const badScope = await put('QO', { grants: { 'batch:read': 'EVERYTHING' } });
    expect(badScope.status).toBe(400);
    expect((await put('QO', {})).status).toBe(400);
    expect((await put('XYZ', { grants: {} })).status).toBe(404);
    expect(await grantsOf(adm, 'QO')).toEqual(before); // invalid requests change nothing
  });

  it('administrators cannot lock themselves out', async () => {
    const adm = await loginAs('ADM');
    const grants = await grantsOf(adm, 'ADM');
    delete grants['role:update'];
    const res = await adm.put('/api/v1/roles/ADM/permissions').send({ grants });
    expect(res.status).toBe(409);
    expect(res.body.error.fields).toEqual([{ field: 'grants.role:update', message: 'Required for administrators' }]);
    expect((await adm.get('/api/v1/roles')).status).toBe(200);
  });

  it('only ADM can view or change roles', async () => {
    for (const role of ROLE_CODES.filter((r) => r !== 'ADM')) {
      const agent = await loginAs(role);
      expect((await agent.get('/api/v1/roles')).status).toBe(403);
      expect((await agent.put('/api/v1/roles/FRM/permissions').send({ grants: {} })).status).toBe(403);
    }
    const menu = (await (await loginAs('ADM')).get('/api/v1/auth/me')).body.menu.map((m) => m.key);
    expect(menu).toContain('roles');
  });

  it('every action has a module and description', () => {
    for (const code of Object.keys(PERMISSIONS)) expect(PERMISSION_INFO[code], code).toBeTruthy();
  });

  it('actions added in code later are created with their defaults, without touching configured ones', async () => {
    // Simulate a database seeded before an action existed.
    await prisma.permission.delete({ where: { code: 'batch:read' } }); // cascades its grants
    const { ensurePermissions } = await import('../services/permissions.service.js');
    expect(await ensurePermissions()).toEqual(['batch:read']);
    expect(await prisma.rolePermission.count({ where: { permissionCode: 'batch:read' } }))
      .toBe(Object.keys(PERMISSIONS['batch:read']).length);
  });
});
