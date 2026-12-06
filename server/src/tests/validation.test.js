// US-004 (ESPTSCMS-70 / ESPTSCMS-162): validate input and return consistent error messages.
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { prisma } from '../config/db.js';
import { mapDatabaseError } from '../middleware/errors.js';
import { fieldLabel } from '../validation/messages.js';
import '../validation/schemas.js';
import { useSeededDb, loginAs, app, request } from './helpers.js';

const ctx = useSeededDb();

/** Technical zod wording that must never reach a user. */
const TECHNICAL = /Invalid input|expected (string|number|object|array|one of)|received|Too (small|big)|Invalid option|>=|<=/;

/** Asserts the agreed error format and returns the fields as { field: message }. */
function expectError(res, status, code) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(Object.keys(res.body)).toEqual(['error']);
  expect(res.body.error).toEqual({ code, message: expect.any(String), fields: expect.any(Array) });
  for (const f of res.body.error.fields) {
    expect(f).toEqual({ field: expect.any(String), message: expect.any(String) });
    expect(f.message, `${f.field}: ${f.message}`).not.toMatch(TECHNICAL);
  }
  const byField = Object.fromEntries(res.body.error.fields.map((f) => [f.field, f.message]));
  expect(Object.keys(byField)).toHaveLength(res.body.error.fields.length); // one entry per field
  return byField;
}

describe('plain-language messages (zod global error map)', () => {
  it('derives a readable label from the field name', () => {
    expect(fieldLabel(['fullName'])).toBe('Full name');
    expect(fieldLabel(['producerId'])).toBe('Producer');
    expect(fieldLabel(['estimatedKg'])).toBe('Estimated (kg)');
    expect(fieldLabel(['deductionPct'])).toBe('Deduction (%)');
    expect(fieldLabel(['gps', 'lat'])).toBe('Lat');
    expect(fieldLabel(['roles', 0])).toBe('Roles');
    expect(fieldLabel([])).toBe('Value');
  });

  it('replaces zod defaults; a schema message still wins', () => {
    const s = z.object({
      fullName: z.string().min(2), count: z.number().int().max(5), status: z.enum(['ACTIVE', 'DEACTIVATED']),
      email: z.email(), roles: z.array(z.string()).min(1), when: z.coerce.date(), custom: z.string({ message: 'Custom text' }),
    }).strict();
    const r = s.safeParse({ fullName: 'A', count: 9, status: 'X', email: 'x', roles: [], when: 'nope', custom: 1, extra: true });
    const m = Object.fromEntries(r.error.issues.map((i) => [i.path.join('.') || '_', i.message]));
    expect(m).toEqual({
      fullName: 'Full name must be at least 2 characters',
      count: 'Count must be at most 5',
      status: 'Status must be one of: Active, Deactivated',
      email: 'Email must be a valid email address',
      roles: 'Roles must have at least one item',
      when: 'When must be a valid date',
      custom: 'Custom text',
      _: 'Unknown field: extra',
    });
    expect(s.safeParse({ fullName: 5 }).error.issues[0].message).toBe('Full name must be text');
    expect(s.safeParse({}).error.issues[0].message).toBe('Full name is required');
    expect(s.safeParse([]).error.issues[0].message).toBe('The request body must be a JSON object');
  });
});

describe('Scenario: server-side validation – field-level errors in the agreed format', () => {
  it('every create/update endpoint rejects an empty body with field errors', async () => {
    const batch = await prisma.greenLeafBatch.findFirst({ where: { status: 'IN_TRANSIT' } });
    const producer = ctx.producers['PRD-00417'];
    const field = ctx.fields['PRD-00417'][0];
    const user = ctx.users.COL;
    const anyId = '01234567-89ab-4cde-8f01-23456789abcd';
    const cases = [
      ['ADM', 'post', '/api/v1/users'],
      ['ADM', 'patch', `/api/v1/users/${user.id}`],
      ['ADM', 'put', '/api/v1/roles/MGT/permissions'],
      ['MGT', 'post', '/api/v1/producers'],
      ['MGT', 'post', `/api/v1/producers/${producer.id}/reject`],
      ['MGT', 'post', `/api/v1/producers/${producer.id}/fields`],
      ['MGT', 'patch', `/api/v1/fields/${field.id}`],
      ['COL', 'post', '/api/v1/harvests'],
      ['COL', 'post', '/api/v1/collections'],
      ['COL', 'post', '/api/v1/collection-requests'],
      ['COL', 'post', `/api/v1/collection-requests/${anyId}/schedule`],
      ['COL', 'post', `/api/v1/collection-requests/${anyId}/cancel`],
      ['FAC', 'post', `/api/v1/factory-receipts/incoming/${batch.id}`],
      ['MGT', 'post', `/api/v1/factory-receipts/${anyId}/resolve`],
      ['QO', 'post', '/api/v1/leaf-quality/assess'],
      ['QO', 'post', `/api/v1/leaf-quality/batches/${batch.id}/decision`],
      ['QO', 'post', '/api/v1/leaf-quality/parameters'],
      ['MGT', 'post', `/api/v1/leaf-quality/parameters/${anyId}/reject`],
    ];
    const agents = {};
    for (const [role, method, url] of cases) {
      agents[role] ??= await loginAs(role);
      const res = await agents[role][method](url).send({});
      const fields = expectError(res, 400, 'VALIDATION_ERROR');
      expect(Object.keys(fields).length, `${method} ${url}`).toBeGreaterThan(0);
    }
    const login = await request(app).post('/api/v1/auth/login').send({});
    expect(expectError(login, 400, 'VALIDATION_ERROR')).toEqual({ email: 'Email is required', password: 'Password is required' });
  });

  it('wrong types name the field and say what is expected', async () => {
    const adm = await loginAs('ADM');
    const res = await adm.post('/api/v1/users').send({ fullName: 5, email: 'nope', password: 1, roles: 'ADM' });
    expect(expectError(res, 400, 'VALIDATION_ERROR')).toEqual({
      fullName: 'Full name must be text',
      email: 'Enter a valid email address',
      password: 'Password must be text',
      roles: 'Roles must be a list',
    });
    const patch = await adm.patch(`/api/v1/users/${ctx.users.COL.id}`).send({ fullName: 'A', status: 'MAYBE' });
    expect(expectError(patch, 400, 'VALIDATION_ERROR')).toMatchObject({
      fullName: 'Full name must be at least 2 characters',
      status: expect.stringMatching(/Status must be one of: Active, Deactivated/),
    });
  });

  it('reports one message per field', async () => {
    const res = await (await loginAs('COL')).post('/api/v1/collection-requests').send({ preferredDate: 'soon', estimatedKg: 'lots' });
    const fields = expectError(res, 400, 'VALIDATION_ERROR');
    expect(fields.preferredDate).toBe('Preferred date must be a date (YYYY-MM-DD)');
  });

  it('a body that is not an object, or not JSON, is a 400 in the same format', async () => {
    const col = await loginAs('COL');
    const arr = await col.post('/api/v1/collection-requests').send([]);
    expect(expectError(arr, 400, 'VALIDATION_ERROR')._).toBe('The request body must be a JSON object');
    const bad = await col.post('/api/v1/collections').set('Content-Type', 'application/json').send('{"grossKg": ');
    expectError(bad, 400, 'VALIDATION_ERROR');
    expect(bad.body.error.message).toBe('The request body is not valid JSON');
  });

  it('a body over the size limit is 413, not a server error', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'a'.repeat(200_000), password: 'x' });
    expectError(res, 413, 'PAYLOAD_TOO_LARGE');
  });

  it('invalid paging and date filters are field errors instead of being ignored', async () => {
    const col = await loginAs('COL');
    expect(expectError(await col.get('/api/v1/collections?page=abc&limit=0'), 400, 'VALIDATION_ERROR')).toEqual({
      page: 'Page must be a whole number of at least 1', limit: 'Limit must be a whole number from 1 to 100',
    });
    expect(expectError(await col.get('/api/v1/collections?limit=101'), 400, 'VALIDATION_ERROR')).toHaveProperty('limit');
    expect(expectError(await col.get('/api/v1/collections?from=notadate'), 400, 'VALIDATION_ERROR'))
      .toEqual({ from: 'From date must be a valid date' });
    expect(expectError(await (await loginAs('MGT')).get('/api/v1/producers?page=0'), 400, 'VALIDATION_ERROR')).toHaveProperty('page');
    expect(expectError(await (await loginAs('QO')).get('/api/v1/leaf-quality/batches?limit=x'), 400, 'VALIDATION_ERROR')).toHaveProperty('limit');
    // valid values still work
    const ok = await col.get('/api/v1/collections?page=1&limit=100&from=2020-01-01');
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ page: 1, limit: 100 });
  });

  it('database rule violations come back as field errors (CHECK, unique, foreign key)', () => {
    const pgError = (code, constraint, table) => Object.assign(new Error(`violates constraint "${constraint}"`), {
      meta: { driverAdapterError: { cause: { originalCode: code, constraint: { name: constraint }, table } } },
    });
    const check = mapDatabaseError(pgError('23514', 'collection_request_estimated_kg_check'));
    expect(check).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(check.fields).toEqual([{ field: 'estimatedKg', message: 'Estimated quantity must be greater than 0 and at most 100000 kg' }]);
    expect(mapDatabaseError(pgError('23514', 'factory_receipt_received_kg_check')).fields[0].field).toBe('receivedKg');
    expect(mapDatabaseError(pgError('23514', 'inspection_parameter_standard_check')).fields[0])
      .toEqual({ field: 'standard', message: 'Standard range must lie inside the allowed range' });
    expect(mapDatabaseError(pgError('23505', 'app_user_email_key'))).toMatchObject({ status: 409, fields: [{ field: 'email' }] });
    expect(mapDatabaseError(pgError('23503', 'harvest_field_id_fkey'))).toMatchObject({ status: 400, fields: [{ field: 'fieldId' }] });
  });
});

describe('the same format for auth, permission and not-found errors', () => {
  it('401 without a session, 403 for a role without the permission, 404 for an unknown route', async () => {
    expectError(await request(app).get('/api/v1/collections'), 401, 'UNAUTHENTICATED');
    expectError(await (await loginAs('BUY')).get('/api/v1/collections'), 403, 'FORBIDDEN');
    expectError(await (await loginAs('COL')).post('/api/v1/users').send({}), 403, 'FORBIDDEN');
    expectError(await (await loginAs('COL')).get('/api/v1/no-such-route'), 404, 'NOT_FOUND');
  });
});
