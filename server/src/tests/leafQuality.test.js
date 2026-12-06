import { describe, it, expect } from 'vitest';
import { prisma } from '../config/db.js';
import { ROLE_CODES } from '../rules/permissions.js';
import { acceptedKgFor, assessLeaf, canProceedToProcessing, classify } from '../rules/leafQuality.js';
import { BATCH_STATUSES } from '../rules/enums.js';
import { LEAF_PARAMETERS } from '../seed/seed.js';
import { useSeededDb, loginAs } from './helpers.js';

const ctx = useSeededDb();

// ---------- pure rule ----------
const P = LEAF_PARAMETERS.map((p, i) => ({ ...p, id: `p${i}`, isRequired: true }));
const vals = (fine, moisture, damaged) => ({ p0: fine, p1: moisture, p2: damaged });

describe('leaf quality rule (US-025)', () => {
  it('all within standard -> ACCEPTED', () => {
    expect(assessLeaf(P, vals(70, 3, 5))).toMatchObject({ errors: [], decision: 'ACCEPTED', deductionPct: null });
  });
  it('outside standard but within adjustment -> ACCEPTED_WITH_ADJUSTMENT, deductions add up', () => {
    expect(assessLeaf(P, vals(60, 3, 5))).toMatchObject({ decision: 'ACCEPTED_WITH_ADJUSTMENT', deductionPct: 5 });
    const two = assessLeaf(P, vals(60, 8, 5));
    expect(two).toMatchObject({ decision: 'ACCEPTED_WITH_ADJUSTMENT', deductionPct: 9 });
    expect(two.findings).toHaveLength(2);
  });
  it('any value outside the adjustment range -> REJECTED', () => {
    const r = assessLeaf(P, vals(40, 8, 5));
    expect(r.decision).toBe('REJECTED');
    expect(r.findings[0]).toMatch(/Fine leaf.*40/);
  });
  it('boundaries: standard wins over adjustment at the shared edge', () => {
    expect(classify(P[0], 65)).toEqual({ withinStandard: true, withinAdjustment: false });
    expect(classify(P[0], 50)).toEqual({ withinStandard: false, withinAdjustment: true });
    expect(classify(P[0], 49.999)).toEqual({ withinStandard: false, withinAdjustment: false });
  });
  it('missing, non-numeric and out-of-allowed-range readings are input errors', () => {
    const r = assessLeaf(P, { p0: 120, p1: 'wet' });
    expect(r.decision).toBeNull();
    expect(r.errors.map((e) => e.field)).toEqual(['results.FINE_LEAF', 'results.MOISTURE', 'results.DAMAGED']);
  });
  it('accepted kg per decision', () => {
    expect(acceptedKgFor('ACCEPTED', 100.5)).toBe(100.5);
    expect(acceptedKgFor('ACCEPTED_WITH_ADJUSTMENT', 100, 9)).toBe(91);
    expect(acceptedKgFor('ACCEPTED_WITH_ADJUSTMENT', 33.333, 5)).toBe(31.666);
    expect(acceptedKgFor('REJECTED', 100)).toBe(0);
  });
  it('US-024: only accepted or adjusted leaf may proceed to processing', () => {
    const allowed = BATCH_STATUSES.filter(canProceedToProcessing);
    expect(allowed).toEqual(['ACCEPTED', 'ADJUSTED']);
    expect(canProceedToProcessing('REJECTED')).toBe(false);
    expect(canProceedToProcessing('IN_TRANSIT')).toBe(false);
  });
});

// ---------- API ----------
const param = (code) => ctx.leafParameters[code].id;
const readings = (fine, moisture, damaged) => ({
  [param('FINE_LEAF')]: fine, [param('MOISTURE')]: moisture, [param('DAMAGED')]: damaged,
});
let pick = 0;
/** A different undecided seeded batch for each test. */
async function nextBatch() {
  const all = await prisma.greenLeafBatch.findMany({ where: { status: 'IN_TRANSIT' }, orderBy: { batchCode: 'asc' } });
  return all[pick++ % all.length];
}

describe('US-025 decide Accepted / Accepted with adjustment / Rejected (ESPTSCMS-85)', () => {
  it('lists the approved parameters and pending batches', async () => {
    const qo = await loginAs('QO');
    const params = await qo.get('/api/v1/leaf-quality/parameters');
    expect(params.body.items.map((p) => p.code).sort()).toEqual(['DAMAGED', 'FINE_LEAF', 'MOISTURE']);
    expect(params.body.items.find((p) => p.code === 'MOISTURE')).toMatchObject({
      unit: '%', standard: { min: 0, max: 5 }, adjustment: { min: 5, max: 12 }, deductionPct: 4,
    });
    const pending = await qo.get('/api/v1/leaf-quality/batches');
    expect(pending.body.total).toBe(10);
    expect(pending.body.items[0]).toMatchObject({ status: 'IN_TRANSIT', inspection: null, producer: { code: expect.any(String) } });
  });

  it('assess suggests a decision without saving anything', async () => {
    const qo = await loginAs('QO');
    const res = await qo.post('/api/v1/leaf-quality/assess').send({ results: readings(60, 8, 5) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ decision: 'ACCEPTED_WITH_ADJUSTMENT', deductionPct: 9 });
    expect(await prisma.qualityInspection.count()).toBe(0);
  });

  it('Scenario: within standard -> Accepted, full weight available for processing', async () => {
    const qo = await loginAs('QO');
    const b = await nextBatch();
    const res = await qo.post(`/api/v1/leaf-quality/batches/${b.id}/decision`).send({ results: readings(72, 2, 4), notes: 'Good flush' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({
      status: 'ACCEPTED', acceptedKg: Number(b.netKg), availableKg: Number(b.netKg),
      inspection: { decision: 'ACCEPTED', inspectionNo: expect.stringMatching(/^QI-\d{5}$/), reason: null, notes: 'Good flush',
        decidedBy: { _id: ctx.users.QO.id } },
      suggested: { decision: 'ACCEPTED' },
    });
    expect(res.body.inspection.results).toHaveLength(3);
    expect(res.body.inspection.results.every((r) => r.withinStandard)).toBe(true);
    const log = await prisma.auditLog.findFirst({ where: { action: 'LEAF_QUALITY_DECIDED', entityId: b.id } });
    expect(log.newValue).toMatchObject({ decision: 'ACCEPTED', overridden: false });
  });

  it('Scenario: minor deviation -> Accepted with adjustment, deduction applied to the weight', async () => {
    const qo = await loginAs('QO');
    const b = await nextBatch();
    const res = await qo.post(`/api/v1/leaf-quality/batches/${b.id}/decision`).send({ results: readings(60, 8, 5) });
    expect(res.status).toBe(201);
    const expected = Math.round(Number(b.netKg) * 0.91 * 1000) / 1000;
    expect(res.body).toMatchObject({
      status: 'ADJUSTED', acceptedKg: expected, availableKg: expected,
      inspection: { decision: 'ACCEPTED_WITH_ADJUSTMENT', deductionPct: 9, adjustedKg: expected },
    });
    expect(res.body.inspection.reason).toMatch(/Fine leaf/); // filled from the readings
    expect(res.body.inspection.reason).toMatch(/Surface moisture/);
    const row = await prisma.qualityInspection.findFirst({ where: { greenLeafBatchId: b.id }, include: { results: true } });
    expect(row.results.filter((r) => r.withinAdjustment)).toHaveLength(2);
  });

  it('Scenario: outside acceptable limits -> Rejected, nothing available for processing', async () => {
    const qo = await loginAs('QO');
    const b = await nextBatch();
    const res = await qo.post(`/api/v1/leaf-quality/batches/${b.id}/decision`).send({ results: readings(40, 3, 25) });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'REJECTED', acceptedKg: 0, availableKg: 0, inspection: { decision: 'REJECTED' } });
    expect(res.body.inspection.reason).toMatch(/Fine leaf/);
    expect(res.body.inspection.reason).toMatch(/Damaged/);
  });

  it('the officer can override the suggestion only with a reason', async () => {
    const qo = await loginAs('QO');
    const b = await nextBatch();
    const url = `/api/v1/leaf-quality/batches/${b.id}/decision`;
    const noReason = await qo.post(url).send({ results: readings(72, 2, 4), decision: 'REJECTED' });
    expect(noReason.status).toBe(400);
    expect(noReason.body.error.fields).toEqual([{ field: 'reason', message: expect.stringMatching(/reason/i) }]);
    expect((await prisma.greenLeafBatch.findUnique({ where: { id: b.id } })).status).toBe('IN_TRANSIT');

    const res = await qo.post(url).send({ results: readings(72, 2, 4), decision: 'ACCEPTED_WITH_ADJUSTMENT', deductionPct: 2.5, reason: 'Visible stalks in sample' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'ADJUSTED', inspection: { deductionPct: 2.5, reason: 'Visible stalks in sample' } });
    const log = await prisma.auditLog.findFirst({ where: { action: 'LEAF_QUALITY_DECIDED', entityId: b.id } });
    expect(log.newValue).toMatchObject({ suggested: 'ACCEPTED', decision: 'ACCEPTED_WITH_ADJUSTMENT', overridden: true });
  });

  it('adjustment without a deduction, or a deduction out of range, is rejected', async () => {
    const qo = await loginAs('QO');
    const b = await nextBatch();
    const url = `/api/v1/leaf-quality/batches/${b.id}/decision`;
    const none = await qo.post(url).send({ results: readings(72, 2, 4), decision: 'ACCEPTED_WITH_ADJUSTMENT', reason: 'x' });
    expect(none.body.error.fields.map((f) => f.field)).toEqual(['deductionPct']);
    for (const deductionPct of [0, 100, -1]) {
      const r = await qo.post(url).send({ results: readings(60, 2, 4), deductionPct });
      expect(r.status, String(deductionPct)).toBe(400);
      expect(r.body.error.fields.map((f) => f.field)).toContain('deductionPct');
    }
  });

  it('invalid or missing readings are field errors and save nothing', async () => {
    const qo = await loginAs('QO');
    const b = await nextBatch();
    const res = await qo.post(`/api/v1/leaf-quality/batches/${b.id}/decision`)
      .send({ results: { [param('FINE_LEAF')]: 130, [param('MOISTURE')]: 3 } });
    expect(res.status).toBe(400);
    expect(res.body.error.fields.map((f) => f.field).sort()).toEqual(['results.DAMAGED', 'results.FINE_LEAF']);
    expect(await prisma.qualityInspection.count({ where: { greenLeafBatchId: b.id } })).toBe(0);
    expect((await qo.post(`/api/v1/leaf-quality/batches/${b.id}/decision`).send({ results: readings(70, 2, 4), decision: 'MAYBE' })).status).toBe(400);
  });

  it('a batch can only be decided once (also when two officers submit at the same time)', async () => {
    const qo = await loginAs('QO');
    const b = await nextBatch();
    const url = `/api/v1/leaf-quality/batches/${b.id}/decision`;
    const [r1, r2] = await Promise.all([
      qo.post(url).send({ results: readings(70, 2, 4) }),
      (await loginAs('QO')).post(url).send({ results: readings(40, 2, 4) }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    expect(await prisma.qualityInspection.count({ where: { greenLeafBatchId: b.id } })).toBe(1);
    const again = await qo.post(url).send({ results: readings(70, 2, 4) });
    expect(again.status).toBe(409);
  });

  it('unknown batch -> 404; decided batches are listed with their inspection', async () => {
    const qo = await loginAs('QO');
    expect((await qo.post('/api/v1/leaf-quality/batches/01234567-89ab-4cde-8f01-23456789abcd/decision')
      .send({ results: readings(70, 2, 4) })).status).toBe(404);
    const decided = await qo.get('/api/v1/leaf-quality/batches?status=DECIDED');
    expect(decided.body.total).toBeGreaterThan(0);
    expect(decided.body.items.every((b) => b.inspection?.decision)).toBe(true);
    const one = await qo.get(`/api/v1/leaf-quality/batches/${decided.body.items[0]._id}`);
    expect(one.body.inspection.results.length).toBe(3);
    expect((await qo.get('/api/v1/leaf-quality/batches?status=NOPE')).status).toBe(400);
  });

  it('no approved parameters -> 409', async () => {
    const qo = await loginAs('QO');
    await prisma.inspectionParameter.updateMany({ where: { subject: 'GREEN_LEAF' }, data: { status: 'RETIRED' } });
    try {
      const res = await qo.post('/api/v1/leaf-quality/assess').send({ results: {} });
      expect(res.status).toBe(409);
    } finally {
      await prisma.inspectionParameter.updateMany({ where: { subject: 'GREEN_LEAF' }, data: { status: 'ACTIVE' } });
    }
  });

  it('permissions: only QO decides; MGT, FAC, COL can view', async () => {
    const b = await nextBatch();
    for (const role of ROLE_CODES) {
      const agent = await loginAs(role);
      const canView = ['MGT', 'QO', 'FAC', 'COL'].includes(role);
      expect((await agent.get('/api/v1/leaf-quality/batches')).status, role).toBe(canView ? 200 : 403);
      if (role !== 'QO') {
        expect((await agent.post(`/api/v1/leaf-quality/batches/${b.id}/decision`).send({ results: readings(70, 2, 4) })).status, role).toBe(403);
      }
    }
  });
});

describe('US-024 record inspection measurements for incoming leaf (ESPTSCMS-22)', () => {
  const farmerProducerId = () => ctx.producers['PRD-00417'].id;
  /** A new, not yet inspected delivery of the demo farmer (PRD-00417), recorded by the collection officer. */
  async function farmerBatch() {
    const res = await (await loginAs('COL')).post('/api/v1/collections')
      .send({ producerId: farmerProducerId(), fieldId: ctx.fields['PRD-00417'][0].id, grossKg: 120, tareKg: 4 });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return prisma.greenLeafBatch.findFirst({ where: { collectionId: res.body.id } });
  }

  it('Scenario: record measurements -> the inspection is saved with date and inspector', async () => {
    const qo = await loginAs('QO');
    const b = await nextBatch();
    const before = Date.now();
    const res = await qo.post(`/api/v1/leaf-quality/batches/${b.id}/decision`).send({ results: readings(70, 3, 5) });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.inspection.inspector).toEqual({ _id: ctx.users.QO.id, fullName: expect.any(String) });
    expect(new Date(res.body.inspection.inspectedAt).getTime()).toBeGreaterThanOrEqual(before - 1000);
    const row = await prisma.qualityInspection.findFirst({ where: { greenLeafBatchId: b.id }, include: { results: { include: { parameter: true } } } });
    expect(row).toMatchObject({ inspectorId: ctx.users.QO.id, subject: 'GREEN_LEAF' });
    expect(row.results.map((r) => [r.parameter.code, Number(r.value)]).sort()).toEqual([['DAMAGED', 5], ['FINE_LEAF', 70], ['MOISTURE', 3]]);
  });

  it('Scenario: a value outside the allowed range is rejected and nothing is saved', async () => {
    const qo = await loginAs('QO');
    const b = await nextBatch();
    const res = await qo.post(`/api/v1/leaf-quality/batches/${b.id}/decision`).send({ results: readings(70, -1, 5) });
    expect(res.status).toBe(400);
    expect(res.body.error.fields).toEqual([{ field: 'results.MOISTURE', message: expect.stringMatching(/within/) }]);
    expect(await prisma.qualityInspection.count({ where: { greenLeafBatchId: b.id } })).toBe(0);
    expect((await prisma.greenLeafBatch.findUnique({ where: { id: b.id } })).status).toBe('IN_TRANSIT');
  });

  it('Scenario: farmer sees the inspection result of their own delivery, read-only', async () => {
    const b = await farmerBatch();
    const frm = await loginAs('FRM');
    const url = `/api/v1/collections/${b.collectionId}/receipt`;

    // Not inspected yet -> no result.
    expect((await frm.get(url)).body.quality).toBeNull();

    const qo = await loginAs('QO');
    expect((await qo.post(`/api/v1/leaf-quality/batches/${b.id}/decision`).send({ results: readings(60, 8, 5) })).status).toBe(201);

    const receipt = await frm.get(url);
    expect(receipt.status).toBe(200);
    expect(receipt.body.quality).toMatchObject({
      inspectionNo: expect.stringMatching(/^QI-\d{5}$/), inspectedAt: expect.any(String), inspector: expect.any(String),
      decision: 'ACCEPTED_WITH_ADJUSTMENT', deductionPct: 9, acceptedKg: Math.round(Number(b.netKg) * 0.91 * 1000) / 1000,
      reason: expect.stringMatching(/Fine leaf/),
    });
    expect(receipt.body.quality.results.map((r) => r.code)).toEqual(['DAMAGED', 'FINE_LEAF', 'MOISTURE']);
    expect(receipt.body.quality.results.find((r) => r.code === 'MOISTURE')).toMatchObject({ value: 8, unit: '%', withinStandard: false, withinAdjustment: true });

    // The farmer's delivery list shows the decision (without the readings).
    const list = await frm.get('/api/v1/collections?limit=100');
    const row = list.body.items.find((c) => c.id === b.collectionId);
    expect(row.quality).toMatchObject({ decision: 'ACCEPTED_WITH_ADJUSTMENT', deductionPct: 9 });
    expect(row.quality).not.toHaveProperty('results');

    // Read-only: no access to the inspection screens or the decision.
    expect((await frm.get('/api/v1/leaf-quality/batches')).status).toBe(403);
    expect((await frm.get(`/api/v1/leaf-quality/batches/${b.id}`)).status).toBe(403);
    expect((await frm.post(`/api/v1/leaf-quality/batches/${b.id}/decision`).send({ results: readings(70, 2, 4) })).status).toBe(403);
  });

  it("a farmer cannot see another producer's inspection result", async () => {
    const other = await prisma.greenLeafBatch.findFirst({
      where: { status: 'IN_TRANSIT', collection: { producerId: { not: farmerProducerId() } } },
    });
    expect((await (await loginAs('QO')).post(`/api/v1/leaf-quality/batches/${other.id}/decision`).send({ results: readings(40, 3, 5) })).status).toBe(201);
    const frm = await loginAs('FRM');
    expect((await frm.get(`/api/v1/collections/${other.collectionId}/receipt`)).status).toBe(403);
    const list = await frm.get('/api/v1/collections?limit=100');
    expect(list.body.items.some((c) => c.id === other.collectionId)).toBe(false);
  });
});
