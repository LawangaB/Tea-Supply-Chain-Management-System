import { describe, it, expect, beforeAll } from 'vitest';
import { app, request, useSeededDb, loginAs } from './helpers.js';
import { ROLE_CODES, can } from '../rules/permissions.js';

useSeededDb();

// A valid UUID that does not exist: allowed roles get 404/400, denied roles get 403.
const MISSING = '01234567-89ab-4cde-8f01-23456789abcd';

/** Every protected route and the matrix action that guards it (optional 4th item: a body that gives 400). */
const ROUTES = [
  ['patch', '/api/v1/auth/me', 'profile:update', { fullName: '' }],
  ['post', '/api/v1/auth/password', 'profile:update'],
  ['get', '/api/v1/users', 'user:read'],
  ['post', '/api/v1/users', 'user:create'],
  ['patch', `/api/v1/users/${MISSING}`, 'user:update'],
  ['get', '/api/v1/roles', 'role:read'],
  ['put', '/api/v1/roles/QO/permissions', 'role:update'],
  ['get', '/api/v1/producers', 'producer:read'],
  ['post', '/api/v1/producers', 'producer:create'],
  ['get', `/api/v1/producers/${MISSING}`, 'producer:read'],
  ['post', `/api/v1/producers/${MISSING}/verify`, 'producer:verify'],
  ['post', `/api/v1/producers/${MISSING}/reject`, 'producer:verify'],
  ['get', `/api/v1/producers/${MISSING}/fields`, 'producer:read'],
  ['post', `/api/v1/producers/${MISSING}/fields`, 'field:create'],
  ['get', '/api/v1/fields', 'field:read'],
  ['get', `/api/v1/fields/${MISSING}`, 'field:read'],
  ['patch', `/api/v1/fields/${MISSING}`, 'field:update'],
  ['get', '/api/v1/harvests', 'harvest:read'],
  ['post', '/api/v1/harvests', 'harvest:create'],
  ['get', '/api/v1/collections', 'collection:read'],
  ['post', '/api/v1/collections', 'collection:create'],
  ['get', `/api/v1/collections/${MISSING}/receipt`, 'receipt:read'],
  ['get', '/api/v1/collection-requests', 'collectionrequest:read'],
  ['get', '/api/v1/collection-requests/options', 'collectionrequest:schedule'],
  ['get', `/api/v1/collection-requests/${MISSING}`, 'collectionrequest:read'],
  ['post', '/api/v1/collection-requests', 'collectionrequest:create'],
  ['post', `/api/v1/collection-requests/${MISSING}/schedule`, 'collectionrequest:schedule'],
  ['post', `/api/v1/collection-requests/${MISSING}/cancel`, 'collectionrequest:create'],
  ['get', '/api/v1/leaf-quality/parameters', 'leafquality:read'],
  ['get', '/api/v1/leaf-quality/batches', 'leafquality:read'],
  ['get', `/api/v1/leaf-quality/batches/${MISSING}`, 'leafquality:read'],
  ['post', '/api/v1/leaf-quality/assess', 'leafquality:decide'],
  ['post', `/api/v1/leaf-quality/batches/${MISSING}/decision`, 'leafquality:decide'],
  ['get', '/api/v1/dashboard/today', 'dashboard:read'],
  // US-023 (ESPTSCMS-21)
  ['get', '/api/v1/factory-receipts/incoming', 'factoryreceipt:read'],
  ['get', '/api/v1/factory-receipts/options', 'factoryreceipt:read'],
  ['post', `/api/v1/factory-receipts/incoming/${MISSING}`, 'factoryreceipt:confirm'],
  ['get', '/api/v1/factory-receipts', 'factoryreceipt:read'],
  ['post', `/api/v1/factory-receipts/${MISSING}/resolve`, 'factoryreceipt:review'],
  ['get', '/api/v1/master-data/grades', 'masterdata:read'],
  ['get', `/api/v1/master-data/tea-parameters/${MISSING}`, 'masterdata:read'],
  ['post', '/api/v1/master-data/grades', 'masterdata:propose'],
  ['patch', `/api/v1/master-data/tolerances/${MISSING}`, 'masterdata:propose', { value: -1 }],
  ['post', `/api/v1/master-data/tea-parameters/${MISSING}/approve`, 'masterdata:approve'],
  ['post', `/api/v1/master-data/grades/${MISSING}/reject`, 'masterdata:approve'],
  // US-009 (ESPTSCMS-75)
  ['get', '/api/v1/settings', 'setting:read'],
  ['put', '/api/v1/settings', 'setting:update', { values: {} }],
];

describe('every protected route requires a session (401)', () => {
  it.each(ROUTES)('%s %s', async (method, url) => {
    const res = await request(app)[method](url).send({});
    expect(res.status).toBe(401);
  });
});

describe('every protected route enforces the permission matrix (allow + deny)', () => {
  const agents = {};
  beforeAll(async () => {
    for (const role of ROLE_CODES) agents[role] = await loginAs(role);
  });

  for (const [method, url, action, testBody] of ROUTES) {
    for (const role of ROLE_CODES) {
      const allowed = can([role], action);
      it(`${role} ${allowed ? 'is allowed' : 'is denied'}: ${method.toUpperCase()} ${url}`, async () => {
        // Bodies are sent with valid-but-harmless content so allowed roles never mutate data.
        const body = testBody ?? (method === 'patch' ? { fullName: 'Nobody' } : {});
        const res = await agents[role][method](url).send(body);
        if (allowed) {
          expect(res.status, JSON.stringify(res.body)).not.toBe(403);
          expect(res.status).not.toBe(401);
          expect([200, 400, 404]).toContain(res.status);
        } else {
          expect(res.status).toBe(403);
          expect(res.body.error.code).toBe('FORBIDDEN');
        }
      });
    }
  }
});

describe('error format', () => {
  it('unknown routes use the standard error shape', async () => {
    const res = await request(app).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: expect.any(String), fields: [] } });
  });

  it('health check stays public', async () => {
    expect((await request(app).get('/api/health')).body).toEqual({ status: 'ok' });
  });
});
