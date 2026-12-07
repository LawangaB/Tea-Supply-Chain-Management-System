// US-006 Manage my own profile and password (ESPTSCMS-72).
import { describe, it, expect } from 'vitest';
import { prisma } from '../config/db.js';
import { DEMO_PASSWORD } from '../seed/seed.js';
import { app, request, useSeededDb, loginAs, EMAIL } from './helpers.js';
import { ROLE_CODES } from '../rules/permissions.js';

const ctx = useSeededDb();

const login = (email, password) => request(app).post('/api/v1/auth/login').send({ email, password });

describe('US-006 update my own profile', () => {
  it('Scenario: update own name and contact details - saved and returned as the new session', async () => {
    const wh = await loginAs('WH');
    const res = await wh.patch('/api/v1/auth/me').send({ fullName: '  Asanka G. Gunawardena ', phone: '0711112222' });
    expect(res.status).toBe(200);
    // Same shape as GET /auth/me so the client can refresh its session.
    expect(Object.keys(res.body).sort()).toEqual(['menu', 'permissions', 'producer', 'user']);
    expect(res.body.user).toMatchObject({ fullName: 'Asanka G. Gunawardena', phone: '0711112222', email: EMAIL.WH, roles: ['WH'] });
    const me = await wh.get('/api/v1/auth/me');
    expect(me.body.user).toMatchObject({ fullName: 'Asanka G. Gunawardena', phone: '0711112222' });

    const log = await prisma.auditLog.findFirst({ where: { action: 'PROFILE_UPDATED', entityId: ctx.users.WH.id } });
    expect(log).toMatchObject({ userId: ctx.users.WH.id, category: 'BUSINESS' });
    expect(log.oldValue).toEqual({ fullName: 'Asanka Gunawardena', phone: '0770000000' });
    expect(log.newValue).toEqual({ fullName: 'Asanka G. Gunawardena', phone: '0711112222' });

    // An empty phone clears it.
    const cleared = await wh.patch('/api/v1/auth/me').send({ phone: '' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.user.phone).toBeNull();
  });

  it('every role can edit its own profile', async () => {
    for (const role of ROLE_CODES) {
      const res = await (await loginAs(role)).patch('/api/v1/auth/me').send({ phone: '0779998888' });
      expect(res.status, role).toBe(200);
    }
  });

  it('validates the fields and refuses email / role changes', async () => {
    const col = await loginAs('COL');
    const bad = await col.patch('/api/v1/auth/me').send({ fullName: 'X', phone: 'abc' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.fields.map((f) => f.field).sort()).toEqual(['fullName', 'phone']);

    const before = await prisma.user.findUnique({ where: { id: ctx.users.COL.id } });
    const escalate = await col.patch('/api/v1/auth/me').send({ fullName: 'Pradeep', email: 'evil@x.lk', roles: ['ADM'] });
    expect(escalate.status).toBe(400);
    expect(escalate.body.error.fields[0].message).toMatch(/Only your name and phone/);
    const after = await prisma.user.findUnique({ where: { id: ctx.users.COL.id } });
    expect(after).toEqual(before);

    expect((await col.patch('/api/v1/auth/me').send({})).status).toBe(400);
  });

  it('needs a session', async () => {
    expect((await request(app).patch('/api/v1/auth/me').send({ fullName: 'Nobody' })).status).toBe(401);
    expect((await request(app).post('/api/v1/auth/password').send({})).status).toBe(401);
  });

  it('Scenario: a user cannot edit another user\'s profile', async () => {
    const profile = { fullName: true, phone: true, email: true, roles: true, status: true };
    const before = await prisma.user.findUnique({ where: { id: ctx.users.QO.id }, select: profile });
    for (const role of ROLE_CODES.filter((r) => r !== 'ADM')) {
      const res = await (await loginAs(role)).patch(`/api/v1/users/${ctx.users.QO.id}`).send({ fullName: 'Hacked', phone: '0710000000' });
      expect(res.status, role).toBe(403);
    }
    expect(await prisma.user.findUnique({ where: { id: ctx.users.QO.id }, select: profile })).toEqual(before);
  });
});

describe('US-006 change my password', () => {
  it('Scenario: change password with the current password and a strong new one', async () => {
    await prisma.user.update({ where: { id: ctx.users.FAC.id }, data: { mustChangePassword: true } });
    const fac = await loginAs('FAC');
    const res = await fac.post('/api/v1/auth/password').send({ currentPassword: DEMO_PASSWORD, newPassword: 'NewStrong9' });
    expect(res.status).toBe(204);

    const user = await prisma.user.findUnique({ where: { id: ctx.users.FAC.id } });
    expect(user.mustChangePassword).toBe(false);
    expect(Date.now() - user.passwordChangedAt.getTime()).toBeLessThan(60000);
    expect((await login(EMAIL.FAC, DEMO_PASSWORD)).status).toBe(401);
    expect((await login(EMAIL.FAC, 'NewStrong9')).status).toBe(200);

    const log = await prisma.auditLog.findFirst({ where: { action: 'PASSWORD_CHANGED', entityId: ctx.users.FAC.id } });
    expect(log).toMatchObject({ category: 'SECURITY', userId: ctx.users.FAC.id, oldValue: null, newValue: null });
    expect(JSON.stringify(log)).not.toMatch(/NewStrong9|Demo@1234/);

    // Put it back for the other tests in this file.
    await fac.post('/api/v1/auth/password').send({ currentPassword: 'NewStrong9', newPassword: DEMO_PASSWORD });
  });

  it('Scenario: weak password rejected with the policy rules shown', async () => {
    const qo = await loginAs('QO');
    const res = await qo.post('/api/v1/auth/password').send({ currentPassword: DEMO_PASSWORD, newPassword: 'abc' });
    expect(res.status).toBe(400);
    // One message per field (US-004) that names every rule the password breaks.
    expect(res.body.error.fields).toEqual([
      { field: 'newPassword', message: 'Password needs at least 8 characters, an uppercase letter and a number' },
    ]);
    const lower = await qo.post('/api/v1/auth/password').send({ currentPassword: DEMO_PASSWORD, newPassword: 'longenough1' });
    expect(lower.body.error.fields).toEqual([{ field: 'newPassword', message: 'Password needs an uppercase letter' }]);
    expect((await login(EMAIL.QO, DEMO_PASSWORD)).status).toBe(200); // unchanged
  });

  it('wrong current password -> 400 on currentPassword, nothing changes, SECURITY audit', async () => {
    const before = await prisma.user.findUnique({ where: { id: ctx.users.BUY.id }, omit: { passwordHash: false } });
    const buy = await loginAs('BUY');
    const res = await buy.post('/api/v1/auth/password').send({ currentPassword: 'Wrong@1234', newPassword: 'Another9X' });
    expect(res.status).toBe(400);
    expect(res.body.error.fields).toEqual([{ field: 'currentPassword', message: 'Current password is incorrect' }]);
    const after = await prisma.user.findUnique({ where: { id: ctx.users.BUY.id }, omit: { passwordHash: false } });
    expect(after.passwordHash).toBe(before.passwordHash);
    const log = await prisma.auditLog.findFirst({ where: { action: 'PASSWORD_CHANGE_FAILED', entityId: ctx.users.BUY.id } });
    expect(log.category).toBe('SECURITY');
  });

  it('new password equal to the current one -> 400 on newPassword', async () => {
    const res = await (await loginAs('TRN')).post('/api/v1/auth/password').send({ currentPassword: DEMO_PASSWORD, newPassword: DEMO_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body.error.fields).toEqual([{ field: 'newPassword', message: 'New password must be different from the current password' }]);
  });

  it('missing fields are reported per field', async () => {
    const res = await (await loginAs('COL')).post('/api/v1/auth/password').send({});
    expect(res.status).toBe(400);
    expect(res.body.error.fields.map((f) => f.field).sort()).toEqual(['currentPassword', 'newPassword']);
  });
});
