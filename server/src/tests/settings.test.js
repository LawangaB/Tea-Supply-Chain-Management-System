// US-009 Manage security settings and technical configuration (ESPTSCMS-75), matrix M1-R5/R6.
import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../config/db.js';
import { DEMO_PASSWORD } from '../seed/seed.js';
import { app, request, useSeededDb, loginAs, EMAIL } from './helpers.js';
import { ROLE_CODES } from '../rules/permissions.js';
import { SETTINGS } from '../services/settings.service.js';

const ctx = useSeededDb();

const login = (email, password) => request(app).post('/api/v1/auth/login').send({ email, password });
const valuesOf = (body) => Object.fromEntries(body.items.map((s) => [s.key, s.value]));

let adm;
beforeAll(async () => {
  adm = await loginAs('ADM');
});

describe('US-009 view settings', () => {
  it('ADM sees every setting with its default, category and rule', async () => {
    const res = await adm.get('/api/v1/settings');
    expect(res.status).toBe(200);
    expect(res.body.items.map((s) => s.key)).toEqual(Object.keys(SETTINGS));
    expect(valuesOf(res.body)).toMatchObject({
      'security.password.minLength': 8, 'security.password.requireSymbol': false,
      'security.login.maxFailedAttempts': 5, 'security.login.lockMinutes': 15, 'security.session.timeoutMinutes': 480,
    });
    expect(res.body.items.find((s) => s.key === 'security.password.minLength')).toMatchObject({
      category: 'SECURITY', type: 'int', min: 8, max: 64, default: 8, updatedBy: null,
    });
    expect(new Set(res.body.items.map((s) => s.category))).toEqual(new Set(['SECURITY', 'TECHNICAL']));
  });

  it('every signed-in user can read the password policy (for the change-password form)', async () => {
    const res = await (await loginAs('FRM')).get('/api/v1/auth/password-policy');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      minLength: 8, requireUppercase: true, requireLowercase: true, requireNumber: true, requireSymbol: false,
      rules: ['at least 8 characters', 'a lowercase letter', 'an uppercase letter', 'a number'],
    });
    expect((await request(app).get('/api/v1/auth/password-policy')).status).toBe(401);
  });
});

describe('US-009 Scenario: Access denied for Manager', () => {
  it('MGT (and every other non-ADM role) is denied and no data is changed', async () => {
    for (const role of ROLE_CODES.filter((r) => r !== 'ADM')) {
      const agent = await loginAs(role);
      const put = await agent.put('/api/v1/settings').send({ values: { 'security.password.minLength': 20 } });
      expect(put.status, role).toBe(403);
      expect(put.body.error.code).toBe('FORBIDDEN');
      expect((await agent.get('/api/v1/settings')).status, role).toBe(403);
    }
    expect(await prisma.systemSetting.count()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'SETTING_UPDATED' } })).toBe(0);
  });
});

describe('US-009 validation', () => {
  it('values outside the allowed range are refused per field, nothing is saved', async () => {
    const res = await adm.put('/api/v1/settings').send({ values: {
      'security.password.minLength': 4,
      'security.login.lockMinutes': 2.5,
      'security.password.requireSymbol': 'yes',
      'security.session.timeoutMinutes': 60, // valid, but not saved because others fail
    } });
    expect(res.status).toBe(400);
    expect(res.body.error.fields).toEqual([
      { field: 'values.security.password.minLength', message: 'Minimum password length must be at least 8 characters' },
      { field: 'values.security.login.lockMinutes', message: 'Lock duration must be a whole number' },
      { field: 'values.security.password.requireSymbol', message: 'Require a symbol (e.g. ! # @) must be on or off' },
    ]);
    expect(await prisma.systemSetting.count()).toBe(0);
  });

  it('an empty change is refused', async () => {
    const res = await adm.put('/api/v1/settings').send({ values: {} });
    expect(res.status).toBe(400);
    expect(res.body.error.fields).toEqual([{ field: 'values', message: 'Nothing to update' }]);
  });
});

describe('US-009 Scenario: Technical config separate from business rules', () => {
  it('ADM can change technical settings, audited as TECHNICAL', async () => {
    const res = await adm.put('/api/v1/settings').send({ values: { 'technical.systemLog.retentionDays': 180 } });
    expect(res.status).toBe(200);
    const item = res.body.items.find((s) => s.key === 'technical.systemLog.retentionDays');
    expect(item).toMatchObject({ value: 180, category: 'TECHNICAL', updatedBy: { id: ctx.users.ADM.id } });
    const log = await prisma.auditLog.findFirst({ where: { action: 'SETTING_UPDATED', entityId: 'technical.systemLog.retentionDays' } });
    expect(log).toMatchObject({ category: 'TECHNICAL', userId: ctx.users.ADM.id, oldValue: { value: 365 }, newValue: { value: 180 } });
  });

  it('business rules and prices cannot be changed here (and unknown keys are refused)', async () => {
    await prisma.systemSetting.create({ data: { key: 'business.leafPrice.perKg', category: 'BUSINESS', value: 120 } });
    const res = await adm.put('/api/v1/settings').send({ values: {
      'business.leafPrice.perKg': 999, 'security.made.up': 1, 'technical.systemLog.retentionDays': 90,
    } });
    expect(res.status).toBe(400);
    expect(res.body.error.fields).toEqual([
      { field: 'values.business.leafPrice.perKg', message: expect.stringMatching(/Business rules and prices cannot be changed here/) },
      { field: 'values.security.made.up', message: 'Unknown setting "security.made.up"' },
    ]);
    expect((await prisma.systemSetting.findUnique({ where: { key: 'business.leafPrice.perKg' } })).value).toBe(120);
    expect(valuesOf((await adm.get('/api/v1/settings')).body)['technical.systemLog.retentionDays']).toBe(180);
  });
});

describe('US-009 Scenario: Change password policy', () => {
  it('ADM updates the minimum password rules: the change is audited and new passwords must follow them', async () => {
    const res = await adm.put('/api/v1/settings').send({
      values: { 'security.password.minLength': 12, 'security.password.requireSymbol': true, 'security.password.requireNumber': true },
      reason: 'ISO audit finding',
    });
    expect(res.status).toBe(200);
    expect(valuesOf(res.body)).toMatchObject({ 'security.password.minLength': 12, 'security.password.requireSymbol': true });

    // Only the changed keys are audited (requireNumber was already on), as SECURITY events.
    const logs = await prisma.auditLog.findMany({ where: { action: 'SETTING_UPDATED', category: 'SECURITY' }, orderBy: { entityId: 'asc' } });
    expect(logs.map((l) => [l.entityId, l.oldValue, l.newValue, l.reason])).toEqual([
      ['security.password.minLength', { value: 8 }, { value: 12 }, 'ISO audit finding'],
      ['security.password.requireSymbol', { value: false }, { value: true }, 'ISO audit finding'],
    ]);

    // Policy endpoint reflects it.
    expect((await adm.get('/api/v1/auth/password-policy')).body.rules)
      .toEqual(['at least 12 characters', 'a lowercase letter', 'an uppercase letter', 'a number', 'a symbol']);

    // New user: Demo@1234 no longer meets the policy.
    const weak = await adm.post('/api/v1/users').send({ fullName: 'New Clerk', email: 'clerk@smarttea.lk', password: 'Demo@1234', roles: ['WH'] });
    expect(weak.status).toBe(400);
    expect(weak.body.error.fields).toEqual([{ field: 'password', message: 'Password needs at least 12 characters' }]);
    const strong = await adm.post('/api/v1/users').send({ fullName: 'New Clerk', email: 'clerk@smarttea.lk', password: 'Longer#Pass12', roles: ['WH'] });
    expect(strong.status).toBe(201);

    // Changing my own password follows the new policy too.
    const wh = await loginAs('WH');
    const own = await wh.post('/api/v1/auth/password').send({ currentPassword: DEMO_PASSWORD, newPassword: 'Abcdefghij1' });
    expect(own.status).toBe(400);
    expect(own.body.error.fields).toEqual([{ field: 'newPassword', message: 'Password needs at least 12 characters and a symbol' }]);
    expect((await wh.post('/api/v1/auth/password').send({ currentPassword: DEMO_PASSWORD, newPassword: 'Abcdefghijk1!' })).status).toBe(204);

    // Existing passwords still sign in (the policy applies to new passwords).
    expect((await login(EMAIL.QO, DEMO_PASSWORD)).status).toBe(200);
  });
});

describe('US-009 sign-in lockout and session timeout come from settings', () => {
  it('locks after the configured number of failed attempts, for the configured minutes', async () => {
    expect((await adm.put('/api/v1/settings').send({ values: {
      'security.login.maxFailedAttempts': 3, 'security.login.lockMinutes': 30, 'security.session.timeoutMinutes': 60,
    } })).status).toBe(200);

    for (let i = 0; i < 3; i += 1) expect((await login(EMAIL.BUY, 'Wrong@1234')).status).toBe(401);
    expect((await login(EMAIL.BUY, DEMO_PASSWORD)).status).toBe(423);
    const user = await prisma.user.findUnique({ where: { email: EMAIL.BUY } });
    const minutes = (user.lockedUntil - Date.now()) / 60000;
    expect(minutes).toBeGreaterThan(29);
    expect(minutes).toBeLessThanOrEqual(30);
  });

  it('the session cookie lasts the configured timeout', async () => {
    const res = await login(EMAIL.FAC, DEMO_PASSWORD);
    expect(res.status).toBe(200);
    expect(res.headers['set-cookie'][0]).toMatch(/Max-Age=3600;/);
  });
});
