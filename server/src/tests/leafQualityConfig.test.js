// US-027 (ESPTSCMS-87, ESPTSCMS-180): green-leaf inspection parameters / grading rules with an approval step.
import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../config/db.js';
import { activeLeafParameters } from '../controllers/leafQuality.controller.js';
import { ROLE_CODES, can } from '../rules/permissions.js';
import { DEMO_PASSWORD } from '../seed/seed.js';
import { app, request, useSeededDb, loginAs } from './helpers.js';

const ctx = useSeededDb();
const API = '/api/v1/leaf-quality';
const agents = {};
beforeAll(async () => {
  for (const role of ROLE_CODES) agents[role] = await loginAs(role);
});

const DAY = 24 * 60 * 60 * 1000;
const v1 = (code) => ctx.leafParameters[code];
/** A full parameter body (as the form sends it) for a code, starting from the seeded v1 values. */
const body = (code, over = {}) => {
  const p = v1(code);
  const n = (v) => (v === null ? null : Number(v));
  return {
    code, name: p.name, unitCode: p.unitCode, isRequired: p.isRequired,
    allowedMin: n(p.allowedMin), allowedMax: n(p.allowedMax), standardMin: n(p.standardMin), standardMax: n(p.standardMax),
    adjustmentMin: n(p.adjustmentMin), adjustmentMax: n(p.adjustmentMax), deductionPct: n(p.deductionPct), ...over,
  };
};
const fieldsOf = (res) => Object.fromEntries(res.body.error.fields.map((f) => [f.field, f.message]));
const activeIds = async () => (await activeLeafParameters()).map((p) => p.id).sort();
const snapshot = async () => ({
  params: await prisma.inspectionParameter.findMany({ orderBy: { id: 'asc' } }),
  audits: await prisma.auditLog.count({ where: { action: { startsWith: 'LEAF_PARAMETER_' } } }),
});

describe('US-027 permissions (allow + deny, matrix M4-R4)', () => {
  it('the new actions are granted to QO (configure) and MGT (approve) only', () => {
    for (const role of ROLE_CODES) {
      expect(can([role], 'leafquality:configure')).toBe(role === 'QO');
      expect(can([role], 'leafquality:approve')).toBe(role === 'MGT');
    }
  });

  it('every role that can read leaf quality sees all versions; others get 403', async () => {
    for (const role of ROLE_CODES) {
      const res = await agents[role].get(`${API}/parameters/versions`);
      if (can([role], 'leafquality:read')) {
        expect(res.status, role).toBe(200);
        expect(res.body.items.length).toBeGreaterThanOrEqual(3);
      } else {
        expect(res.status, role).toBe(403);
      }
    }
  });

  it('Scenario: COL (and FAC, FRM, BUY) trying to edit grading rules -> 403 and no data is changed', async () => {
    const draft = await agents.QO.post(`${API}/parameters`).send(body('DAMAGED', { standardMax: 9 }));
    expect(draft.status).toBe(201);
    const before = await snapshot();
    for (const role of ['COL', 'FAC', 'FRM', 'BUY']) {
      const a = agents[role];
      const calls = [
        a.post(`${API}/parameters`).send(body('FINE_LEAF', { standardMin: 60 })),
        a.patch(`${API}/parameters/${draft.body._id}`).send({ standardMax: 50 }),
        a.post(`${API}/parameters/${draft.body._id}/approve`).send({}),
        a.post(`${API}/parameters/${draft.body._id}/reject`).send({ reason: 'Not agreed' }),
      ];
      for (const res of await Promise.all(calls)) {
        expect(res.status, role).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      }
    }
    expect(await snapshot()).toEqual(before);
    // Tidy up: leave no open draft for later tests.
    expect((await agents.MGT.post(`${API}/parameters/${draft.body._id}/reject`).send({ reason: 'Test draft' })).status).toBe(200);
  });

  it('MGT cannot create or edit drafts and QO cannot approve or reject', async () => {
    const draft = await agents.QO.post(`${API}/parameters`).send(body('DAMAGED', { standardMax: 8 }));
    expect((await agents.MGT.post(`${API}/parameters`).send(body('MOISTURE'))).status).toBe(403);
    expect((await agents.MGT.patch(`${API}/parameters/${draft.body._id}`).send({ standardMax: 7 })).status).toBe(403);
    expect((await agents.QO.post(`${API}/parameters/${draft.body._id}/approve`).send({})).status).toBe(403);
    expect((await agents.QO.post(`${API}/parameters/${draft.body._id}/reject`).send({ reason: 'Mine' })).status).toBe(403);
    expect((await agents.MGT.post(`${API}/parameters/${draft.body._id}/reject`).send({ reason: 'Test draft' })).status).toBe(200);
  });
});

describe('US-027 Scenario: QO changes a grading rule -> saved as Draft, never used', () => {
  it('editing an ACTIVE parameter creates a new DRAFT version; v1 is untouched and still the one in force', async () => {
    const v1Row = await prisma.inspectionParameter.findUnique({ where: { id: v1('FINE_LEAF').id } });
    const res = await agents.QO.post(`${API}/parameters`).send(body('FINE_LEAF', { standardMin: 70, adjustmentMin: 55, adjustmentMax: 70, deductionPct: 3 }));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({
      code: 'FINE_LEAF', version: 2, status: 'DRAFT', inForce: false, unit: '%',
      standard: { min: 70, max: 100 }, adjustment: { min: 55, max: 70 }, deductionPct: 3,
      createdBy: { _id: ctx.users.QO.id }, approvedBy: null,
    });
    expect(await prisma.inspectionParameter.findUnique({ where: { id: v1Row.id } })).toEqual(v1Row);

    // A draft is never returned by activeLeafParameters nor used by assess.
    expect((await activeLeafParameters()).find((p) => p.code === 'FINE_LEAF').id).toBe(v1Row.id);
    const listed = await agents.QO.get(`${API}/parameters`);
    expect(listed.body.items.find((p) => p.code === 'FINE_LEAF')).toMatchObject({ _id: v1Row.id, version: 1 });
    const assess = await agents.QO.post(`${API}/assess`).send({
      results: { [v1('FINE_LEAF').id]: 66, [v1('MOISTURE').id]: 2, [v1('DAMAGED').id]: 3 },
    });
    expect(assess.body.decision).toBe('ACCEPTED'); // 66 is standard under v1 (>= 65); the draft would say adjustment

    const log = await prisma.auditLog.findFirst({ where: { action: 'LEAF_PARAMETER_PROPOSED', entityId: res.body._id } });
    expect(log).toMatchObject({ userId: ctx.users.QO.id, oldValue: { version: 1, standardMin: 65 }, newValue: { version: 2, status: 'DRAFT', standardMin: 70 } });
  });

  it('only one open draft per code; the draft can be edited (audited) while DRAFT', async () => {
    const draft = (await agents.QO.get(`${API}/parameters/versions?code=FINE_LEAF&status=DRAFT`)).body.items[0];
    const dup = await agents.QO.post(`${API}/parameters`).send(body('FINE_LEAF'));
    expect(dup.status).toBe(409);
    expect(fieldsOf(dup).code).toMatch(/open draft/);

    const res = await agents.QO.patch(`${API}/parameters/${draft._id}`).send({ deductionPct: 2.5, name: 'Fine leaf (2 leaves + bud)' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ version: 2, status: 'DRAFT', deductionPct: 2.5, name: 'Fine leaf (2 leaves + bud)' });
    const log = await prisma.auditLog.findFirst({ where: { action: 'LEAF_PARAMETER_EDITED', entityId: draft._id } });
    expect(log.oldValue).toMatchObject({ deductionPct: 3 });
    expect(log.newValue).toMatchObject({ deductionPct: 2.5 });

    const bad = await agents.QO.patch(`${API}/parameters/${draft._id}`).send({ code: 'OTHER' });
    expect(bad.status).toBe(400);
  });

  it('a brand-new code starts at version 1 as DRAFT', async () => {
    const res = await agents.QO.post(`${API}/parameters`).send({
      code: 'foreign_matter', name: 'Foreign matter', unitCode: '%', allowedMin: 0, allowedMax: 100, standardMax: 1,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ code: 'FOREIGN_MATTER', version: 1, status: 'DRAFT', isRequired: true });
    expect((await activeLeafParameters()).some((p) => p.code === 'FOREIGN_MATTER')).toBe(false);
  });
});

describe('US-027 Scenario: MGT approves a draft -> active from its effective date, past decisions unchanged', () => {
  it('a decision made under v1 still references v1 after v2 is approved', async () => {
    // Decide a batch under v1 (moisture 7 % = adjustment band under v1, 0..5 standard).
    const batch = await prisma.greenLeafBatch.findFirst({ where: { status: 'IN_TRANSIT' }, orderBy: { batchCode: 'asc' } });
    const decided = await agents.QO.post(`${API}/batches/${batch.id}/decision`).send({
      results: { [v1('FINE_LEAF').id]: 70, [v1('MOISTURE').id]: 7, [v1('DAMAGED').id]: 4 },
    });
    expect(decided.status, JSON.stringify(decided.body)).toBe(201);
    const inspectionBefore = await prisma.qualityInspection.findUnique({ where: { id: decided.body.inspectionId }, include: { results: true } });

    const draft = await agents.QO.post(`${API}/parameters`).send(body('MOISTURE', { standardMax: 8, adjustmentMin: 8, adjustmentMax: 14 }));
    expect(draft.status).toBe(201);
    const ok = await agents.MGT.post(`${API}/parameters/${draft.body._id}/approve`).send({});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ version: 2, status: 'ACTIVE', inForce: true, approvedBy: { _id: ctx.users.MGT.id } });
    expect(new Date(ok.body.effectiveFrom).getTime()).toBeLessThanOrEqual(Date.now());

    // v2 is now the rule in force; v1 is retired but unchanged.
    expect((await activeLeafParameters()).find((p) => p.code === 'MOISTURE').id).toBe(draft.body._id);
    const old = await prisma.inspectionParameter.findUnique({ where: { id: v1('MOISTURE').id } });
    expect(old).toMatchObject({ status: 'RETIRED', version: 1 });
    expect(Number(old.standardMax)).toBe(5);

    // The past decision is unchanged and still points at v1.
    const inspectionAfter = await prisma.qualityInspection.findUnique({ where: { id: decided.body.inspectionId }, include: { results: true } });
    expect(inspectionAfter).toEqual(inspectionBefore);
    expect(inspectionAfter.results.find((r) => Number(r.value) === 7).parameterId).toBe(v1('MOISTURE').id);
    const view = await agents.QO.get(`${API}/batches/${batch.id}`);
    expect(view.body.inspection.results.find((r) => r.parameter.code === 'MOISTURE').parameter.version).toBe(1);

    const log = await prisma.auditLog.findFirst({ where: { action: 'LEAF_PARAMETER_APPROVED', entityId: draft.body._id } });
    expect(log).toMatchObject({ userId: ctx.users.MGT.id, newValue: { status: 'ACTIVE', retiredVersions: [1] } });
  });

  it('approval with a future effective date: the current version stays in force until then', async () => {
    const current = (await activeLeafParameters()).find((p) => p.code === 'DAMAGED');
    const draft = await agents.QO.post(`${API}/parameters`).send(body('DAMAGED', { standardMax: 12, adjustmentMin: 12 }));
    expect(draft.status).toBe(201);
    const from = new Date(Date.now() + 7 * DAY);
    const ok = await agents.MGT.post(`${API}/parameters/${draft.body._id}/approve`).send({ effectiveFrom: from.toISOString() });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ status: 'ACTIVE', inForce: false });
    expect(new Date(ok.body.effectiveFrom).getTime()).toBe(from.getTime());

    // Future-dated ACTIVE is not used yet; the old version stays ACTIVE and in force.
    expect((await activeLeafParameters()).find((p) => p.code === 'DAMAGED').id).toBe(current.id);
    expect((await prisma.inspectionParameter.findUnique({ where: { id: current.id } })).status).toBe('ACTIVE');
    // ...and takes over from its date.
    expect((await activeLeafParameters(prisma, new Date(from.getTime() + 1000))).find((p) => p.code === 'DAMAGED').id).toBe(draft.body._id);
  });

  it('the date the QO proposed is used when MGT approves without one', async () => {
    const proposed = new Date(Date.now() + 3 * DAY);
    const draft = await agents.QO.post(`${API}/parameters`).send({
      code: 'STALK', name: 'Stalk', unitCode: '%', allowedMin: 0, allowedMax: 100, standardMax: 4, effectiveFrom: proposed.toISOString(),
    });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    expect(draft.body.status).toBe('DRAFT');
    expect(await activeLeafParameters(prisma, new Date(proposed.getTime() + 1000))).not.toContainEqual(expect.objectContaining({ code: 'STALK' }));
    const ok = await agents.MGT.post(`${API}/parameters/${draft.body._id}/approve`).send({});
    expect(new Date(ok.body.effectiveFrom).getTime()).toBe(proposed.getTime());
  });

  it('effective date in the past -> 400 field error; decided drafts cannot be decided or edited again', async () => {
    const draft = (await agents.QO.get(`${API}/parameters/versions?code=FINE_LEAF&status=draft`)).body.items[0];
    const past = await agents.MGT.post(`${API}/parameters/${draft._id}/approve`).send({ effectiveFrom: new Date(Date.now() - DAY).toISOString() });
    expect(past.status).toBe(400);
    expect(past.body.error).toMatchObject({ code: 'VALIDATION_ERROR', fields: [{ field: 'effectiveFrom', message: 'Effective date cannot be in the past' }] });

    const ok = await agents.MGT.post(`${API}/parameters/${draft._id}/approve`).send({});
    expect(ok.status).toBe(200);
    expect((await agents.MGT.post(`${API}/parameters/${draft._id}/approve`).send({})).status).toBe(409);
    expect((await agents.MGT.post(`${API}/parameters/${draft._id}/reject`).send({ reason: 'Too late' })).status).toBe(409);
    expect((await agents.QO.patch(`${API}/parameters/${draft._id}`).send({ standardMin: 60 })).status).toBe(409);
  });

  it('reject ("Return to QO") needs a reason, stores it, and a rejected draft is never used', async () => {
    const draft = (await agents.QO.get(`${API}/parameters/versions?code=FOREIGN_MATTER`)).body.items[0];
    const noReason = await agents.MGT.post(`${API}/parameters/${draft._id}/reject`).send({});
    expect(noReason.status).toBe(400);
    expect(fieldsOf(noReason).reason).toBe('A reason is required');

    const before = await activeIds();
    const res = await agents.MGT.post(`${API}/parameters/${draft._id}/reject`).send({ reason: 'Use the factory limit of 0.5 %' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'REJECTED', rejectionReason: 'Use the factory limit of 0.5 %', approvedBy: { _id: ctx.users.MGT.id } });
    expect(await activeIds()).toEqual(before);
    const log = await prisma.auditLog.findFirst({ where: { action: 'LEAF_PARAMETER_REJECTED', entityId: draft._id } });
    expect(log.reason).toBe('Use the factory limit of 0.5 %');

    // The QO can propose again after a rejection.
    const again = await agents.QO.post(`${API}/parameters`).send({ code: 'FOREIGN_MATTER', name: 'Foreign matter', unitCode: '%', standardMax: 0.5 });
    expect(again.body).toMatchObject({ version: 2, status: 'DRAFT' });
  });

  it('a user holding QO and MGT cannot approve their own draft', async () => {
    const qo = await prisma.user.findUnique({ where: { id: ctx.users.QO.id }, omit: { passwordHash: false } });
    await prisma.user.create({ data: { fullName: 'Dual Role', email: 'dual@smarttea.lk', passwordHash: qo.passwordHash, roles: ['QO', 'MGT'] } });
    const dual = request.agent(app);
    expect((await dual.post('/api/v1/auth/login').send({ email: 'dual@smarttea.lk', password: DEMO_PASSWORD })).status).toBe(200);
    const draft = await dual.post(`${API}/parameters`).send({ code: 'BUD_RATIO', name: 'Bud ratio', unitCode: '%', standardMin: 10 });
    expect(draft.status).toBe(201);
    const res = await dual.post(`${API}/parameters/${draft.body._id}/approve`).send({});
    expect(res.status).toBe(403);
    expect((await prisma.inspectionParameter.findUnique({ where: { id: draft.body._id } })).status).toBe('DRAFT');
    expect((await agents.MGT.post(`${API}/parameters/${draft.body._id}/approve`).send({})).status).toBe(200);
  });
});

describe('US-027 validation (agreed error format, mirrors the DB CHECKs)', () => {
  const post = (b) => agents.QO.post(`${API}/parameters`).send(b);

  it('required fields', async () => {
    const res = await post({});
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION_ERROR', message: 'Validation failed' });
    expect(Object.keys(fieldsOf(res)).sort()).toEqual(['code', 'name', 'unitCode']);
  });

  it('min <= max, ranges inside the allowed range, deduction 0..100 and required with an adjustment range', async () => {
    const base = { code: 'TEST_RULE', name: 'Test', unitCode: '%', allowedMin: 0, allowedMax: 100 };
    let f = fieldsOf(await post({ ...base, standardMin: 50, standardMax: 40, adjustmentMin: 30, adjustmentMax: 20, deductionPct: 1 }));
    expect(f.standardMax).toMatch(/greater than or equal/);
    expect(f.adjustmentMax).toMatch(/greater than or equal/);

    f = fieldsOf(await post({ ...base, allowedMin: 50, allowedMax: 10 }));
    expect(f.allowedMax).toMatch(/greater than or equal/);

    f = fieldsOf(await post({ ...base, standardMin: -5, adjustmentMax: 120, deductionPct: 1 }));
    expect(f.standardMin).toMatch(/inside the allowed range/);
    expect(f.adjustmentMax).toMatch(/inside the allowed range/);

    f = fieldsOf(await post({ ...base, adjustmentMin: 10, adjustmentMax: 20 }));
    expect(f.deductionPct).toBe('Deduction % is required when an adjustment range is set');

    f = fieldsOf(await post({ ...base, deductionPct: 101 }));
    expect(f.deductionPct).toBe('Deduction % must be between 0 and 100');

    f = fieldsOf(await post({ ...base, standardMin: 'abc' }));
    expect(f.standardMin).toBe('Standard min must be a number');

    f = fieldsOf(await post({ ...base, code: 'bad code!' }));
    expect(f.code).toMatch(/letters, digits/);

    f = fieldsOf(await post({ ...base, unitCode: 'furlong' }));
    expect(f.unitCode).toBe('Unknown unit "furlong"');

    f = fieldsOf(await post({ ...base, effectiveFrom: new Date(Date.now() - DAY).toISOString() }));
    expect(f.effectiveFrom).toBe('Effective date cannot be in the past');

    expect(await prisma.inspectionParameter.count({ where: { code: 'TEST_RULE' } })).toBe(0);
  });

  it('editing a draft re-checks the ranges against the draft values', async () => {
    const draft = (await agents.QO.get(`${API}/parameters/versions?code=FOREIGN_MATTER&status=DRAFT`)).body.items[0];
    const res = await agents.QO.patch(`${API}/parameters/${draft._id}`).send({ standardMin: 5 }); // standardMax is 0.5
    expect(res.status).toBe(400);
    expect(fieldsOf(res).standardMax).toMatch(/greater than or equal/);
    expect((await agents.QO.patch(`${API}/parameters/${draft._id}`).send({})).status).toBe(400); // nothing to update
  });

  it('unknown or malformed ids -> 404; bad status filter -> 400', async () => {
    expect((await agents.MGT.post(`${API}/parameters/not-a-uuid/approve`).send({})).status).toBe(404);
    expect((await agents.MGT.post(`${API}/parameters/01234567-89ab-4cde-8f01-23456789abcd/approve`).send({})).status).toBe(404);
    expect((await agents.QO.get(`${API}/parameters/versions?status=NOPE`)).status).toBe(400);
  });

  it('the existing GET /parameters response is unchanged in shape', async () => {
    const res = await agents.QO.get(`${API}/parameters`);
    for (const p of res.body.items) {
      expect(Object.keys(p).sort()).toEqual(['_id', 'adjustment', 'allowed', 'code', 'deductionPct', 'isRequired', 'name', 'standard', 'unit', 'version']);
    }
  });
});
