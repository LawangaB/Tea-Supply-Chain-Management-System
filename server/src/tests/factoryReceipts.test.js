// US-023 (ESPTSCMS-21, ESPTSCMS-45): confirm factory receipt of a leaf batch.
import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../config/db.js';
import { useSeededDb, loginAs } from './helpers.js';

const ctx = useSeededDb();
const API = '/api/v1/factory-receipts';
const MISSING = '01234567-89ab-4cde-8f01-23456789abcd';
const agents = {};
beforeAll(async () => {
  for (const role of ['ADM', 'MGT', 'FAC', 'QO', 'WH', 'COL']) agents[role] = await loginAs(role);
});

const used = new Set();
/** Next seeded IN_TRANSIT batch not used by an earlier test. */
async function nextBatch() {
  const b = await prisma.greenLeafBatch.findFirst({
    where: { status: 'IN_TRANSIT', id: { notIn: [...used] } }, orderBy: { netKg: 'desc' },
  });
  expect(b, 'no IN_TRANSIT batch left').toBeTruthy();
  used.add(b.id);
  return b;
}
const kg3 = (n) => Math.round(n * 1000) / 1000;
const confirm = (batchId, body, agent = agents.FAC) => agent.post(`${API}/incoming/${batchId}`).send(body);
const resolve = (id, body, agent = agents.MGT) => agent.post(`${API}/${id}/resolve`).send(body);
const fieldsOf = (res) => Object.fromEntries((res.body.error?.fields ?? []).map((f) => [f.field, f.message]));
const auditOf = (action, entityId) => prisma.auditLog.findFirst({ where: { action, entityId }, orderBy: { createdAt: 'desc' } });
const counts = async () => ({
  receipts: await prisma.factoryReceipt.count(),
  received: await prisma.greenLeafBatch.count({ where: { status: 'RECEIVED' } }),
  audits: await prisma.auditLog.count(),
});

describe('US-023 Scenario: FAC confirms receipt of an IN_TRANSIT batch', () => {
  it('lists IN_TRANSIT batches and the options (factory + active tolerance)', async () => {
    const res = await agents.FAC.get(`${API}/incoming`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(10);
    expect(res.body.items[0]).toMatchObject({
      _id: expect.any(String), batchCode: expect.any(String), status: 'IN_TRANSIT', netKg: expect.any(Number),
      receiptNo: expect.any(String), producer: { code: expect.stringMatching(/^PRD-/) },
    });
    const opts = await agents.FAC.get(`${API}/options`);
    expect(opts.status).toBe(200);
    expect(opts.body).toEqual({
      factories: [{ _id: ctx.factory.id, code: 'GAL-F1', name: 'Galaha Tea Factory' }],
      tolerance: { _id: ctx.receiptTolerance.id, type: 'RECEIPT_WEIGHT', version: 1, value: 2, isPercent: true },
    });
  });

  it('within tolerance -> batch RECEIVED, receipt NOT_REQUIRED with the tolerance version, audited', async () => {
    const batch = await nextBatch();
    const net = Number(batch.netKg);
    const receivedKg = kg3(net * 0.99); // -1 %, inside 2 %
    const res = await confirm(batch.id, { receivedKg, note: 'Weighed at intake bay 2' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({
      batch: { _id: batch.id, batchCode: batch.batchCode, status: 'RECEIVED', netKg: net },
      factory: { _id: ctx.factory.id, code: 'GAL-F1' },
      receivedKg, discrepancyKg: kg3(receivedKg - net), isFlagged: false, reviewStatus: 'NOT_REQUIRED',
      tolerance: { _id: ctx.receiptTolerance.id, version: 1, value: 2, isPercent: true },
      reviewNote: null, reviewedBy: null, reviewedAt: null, receivedBy: { _id: ctx.users.FAC.id },
    });
    expect(res.body.discrepancyPct).toBeCloseTo(-1, 2);
    expect((await prisma.greenLeafBatch.findUnique({ where: { id: batch.id } })).status).toBe('RECEIVED');
    expect(await prisma.factoryReceipt.findUnique({ where: { batchId: batch.id } })).toMatchObject({
      toleranceId: ctx.receiptTolerance.id, receivedById: ctx.users.FAC.id, isFlagged: false,
    });
    expect(await auditOf('FACTORY_RECEIPT_CONFIRMED', res.body._id)).toMatchObject({
      userId: ctx.users.FAC.id, reason: 'Weighed at intake bay 2',
      newValue: { batchCode: batch.batchCode, status: 'RECEIVED', isFlagged: false, tolerance: { version: 1 } },
    });
    // no longer offered as incoming
    const incoming = await agents.FAC.get(`${API}/incoming`);
    expect(incoming.body.items.map((b) => b._id)).not.toContain(batch.id);
  });

  it('exactly at the tolerance is not flagged; a factoryId can be given', async () => {
    const batch = await nextBatch();
    const net = Number(batch.netKg);
    const res = await confirm(batch.id, { receivedKg: kg3(net * 1.02), factoryId: ctx.factory.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ isFlagged: false, reviewStatus: 'NOT_REQUIRED' });
  });

  it('beyond tolerance -> receipt flagged PENDING (batch still RECEIVED)', async () => {
    const batch = await nextBatch();
    const net = Number(batch.netKg);
    const res = await confirm(batch.id, { receivedKg: kg3(net * 0.95) });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ isFlagged: true, reviewStatus: 'PENDING', batch: { status: 'RECEIVED' } });
    expect(res.body.discrepancyPct).toBeCloseTo(-5, 1);
    expect(await auditOf('FACTORY_RECEIPT_CONFIRMED', res.body._id)).toMatchObject({
      reason: 'Discrepancy outside the 2 % tolerance', newValue: { isFlagged: true, reviewStatus: 'PENDING' },
    });

    const pending = await agents.MGT.get(`${API}?reviewStatus=pending`);
    expect(pending.status).toBe(200);
    expect(pending.body.items.map((r) => r._id)).toContain(res.body._id);
    expect(pending.body.items.every((r) => r.reviewStatus === 'PENDING')).toBe(true);
  });
});

describe('US-023 confirm: errors leave the data unchanged', () => {
  it('WH, QO, COL and MGT cannot confirm (403, no data change)', async () => {
    const batch = await nextBatch();
    const before = await counts();
    for (const role of ['WH', 'QO', 'COL', 'MGT', 'ADM']) {
      const res = await confirm(batch.id, { receivedKg: Number(batch.netKg) }, agents[role]);
      expect(res.status, role).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
    expect((await agents.WH.get(`${API}/incoming`)).status).toBe(403);
    expect((await agents.WH.get(API)).status).toBe(403);
    expect(await counts()).toEqual(before);
    expect((await prisma.greenLeafBatch.findUnique({ where: { id: batch.id } })).status).toBe('IN_TRANSIT');
    used.delete(batch.id);
  });

  it('bad bodies -> 400 with field errors', async () => {
    const batch = await prisma.greenLeafBatch.findFirst({ where: { status: 'IN_TRANSIT', id: { notIn: [...used] } } });
    const before = await counts();
    for (const [body, field] of [
      [{}, 'receivedKg'], [{ receivedKg: 0 }, 'receivedKg'], [{ receivedKg: -5 }, 'receivedKg'],
      [{ receivedKg: 10000.5 }, 'receivedKg'], [{ receivedKg: '12' }, 'receivedKg'],
      [{ receivedKg: 10, factoryId: 'nope' }, 'factoryId'], [{ receivedKg: 10, note: 'x'.repeat(301) }, 'note'],
      [{ receivedKg: 10, factoryId: MISSING }, 'factoryId'],
    ]) {
      const res = await confirm(batch.id, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(fieldsOf(res)[field], JSON.stringify(res.body)).toBeTruthy();
    }
    expect(await counts()).toEqual(before);
  });

  it('a missing batch -> 404', async () => {
    expect((await confirm(MISSING, { receivedKg: 10 })).status).toBe(404);
    expect((await confirm('not-a-uuid', { receivedKg: 10 })).status).toBe(404);
  });

  it('double confirm and a batch that is not IN_TRANSIT -> 409', async () => {
    const batch = await nextBatch();
    expect((await confirm(batch.id, { receivedKg: Number(batch.netKg) })).status).toBe(201);
    const before = await counts();
    const again = await confirm(batch.id, { receivedKg: Number(batch.netKg) });
    expect(again.status).toBe(409);
    expect(again.body.error.message).toMatch(/RECEIVED/);

    const rejected = await nextBatch();
    await prisma.greenLeafBatch.update({ where: { id: rejected.id }, data: { status: 'REJECTED' } });
    expect((await confirm(rejected.id, { receivedKg: 10 })).status).toBe(409);
    expect(await counts()).toEqual(before);
  });

  it('two officers confirming at the same time -> exactly one receipt', async () => {
    const batch = await nextBatch();
    const fac2 = await loginAs('FAC');
    const results = await Promise.all([
      confirm(batch.id, { receivedKg: Number(batch.netKg) }),
      confirm(batch.id, { receivedKg: Number(batch.netKg) }, fac2),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.factoryReceipt.count({ where: { batchId: batch.id } })).toBe(1);
  });
});

describe('US-023 Scenario: Management resolves a flagged receipt', () => {
  let flagged;
  let unflagged;
  beforeAll(async () => {
    const a = await nextBatch();
    flagged = (await confirm(a.id, { receivedKg: kg3(Number(a.netKg) * 1.1) })).body;
    const b = await nextBatch();
    unflagged = (await confirm(b.id, { receivedKg: Number(b.netKg) })).body;
    expect(flagged.reviewStatus).toBe('PENDING');
    expect(unflagged.reviewStatus).toBe('NOT_REQUIRED');
  });

  it('a note is required (400) and FAC / WH cannot resolve (403); nothing changes', async () => {
    const before = await counts();
    for (const body of [{}, { note: '   ' }, { note: 'x'.repeat(501) }]) {
      const res = await resolve(flagged._id, body);
      expect(res.status).toBe(400);
      expect(fieldsOf(res).note).toBeTruthy();
    }
    expect((await resolve(flagged._id, { note: 'ok' }, agents.FAC)).status).toBe(403);
    expect((await resolve(flagged._id, { note: 'ok' }, agents.WH)).status).toBe(403);
    expect(await counts()).toEqual(before);
    expect((await prisma.factoryReceipt.findUnique({ where: { id: flagged._id } })).reviewStatus).toBe('PENDING');
  });

  it('MGT resolves with a note -> RESOLVED with reviewer and time, audited', async () => {
    const res = await resolve(flagged._id, { note: 'Rain-soaked leaf dried in transit; accepted' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      _id: flagged._id, isFlagged: true, reviewStatus: 'RESOLVED', reviewNote: 'Rain-soaked leaf dried in transit; accepted',
      reviewedBy: { _id: ctx.users.MGT.id }, reviewedAt: expect.any(String),
    });
    expect(await auditOf('FACTORY_RECEIPT_RESOLVED', flagged._id)).toMatchObject({
      userId: ctx.users.MGT.id, reason: 'Rain-soaked leaf dried in transit; accepted',
      oldValue: { reviewStatus: 'PENDING' }, newValue: { reviewStatus: 'RESOLVED' },
    });
    const pending = await agents.MGT.get(`${API}?reviewStatus=PENDING`);
    expect(pending.body.items.map((r) => r._id)).not.toContain(flagged._id);
  });

  it('resolving a receipt that is not PENDING -> 409; a missing one -> 404', async () => {
    expect((await resolve(flagged._id, { note: 'again' })).status).toBe(409);
    expect((await resolve(unflagged._id, { note: 'nothing to review' })).status).toBe(409);
    expect((await resolve(MISSING, { note: 'x' })).status).toBe(404);
  });

  it('ADM, MGT and FAC can list receipts; the review status filter is validated', async () => {
    for (const role of ['ADM', 'MGT', 'FAC']) expect((await agents[role].get(API)).status).toBe(200);
    expect((await agents.MGT.get(`${API}?reviewStatus=RESOLVED`)).body.items.map((r) => r._id)).toContain(flagged._id);
    expect((await agents.MGT.get(`${API}?reviewStatus=DONE`)).status).toBe(400);
  });
});

describe('US-023 without an ACTIVE receipt weight tolerance', () => {
  it('confirm fails with a clear error and the batch is not received', async () => {
    const batch = await nextBatch();
    await prisma.tolerance.update({ where: { id: ctx.receiptTolerance.id }, data: { status: 'RETIRED' } });
    try {
      const before = await counts();
      const res = await confirm(batch.id, { receivedKg: Number(batch.netKg) });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({ code: 'NO_ACTIVE_TOLERANCE', message: expect.stringMatching(/tolerance/i) });
      expect((await prisma.greenLeafBatch.findUnique({ where: { id: batch.id } })).status).toBe('IN_TRANSIT');
      expect(await counts()).toEqual(before);
      expect((await agents.FAC.get(`${API}/options`)).body.tolerance).toBeNull();
    } finally {
      await prisma.tolerance.update({ where: { id: ctx.receiptTolerance.id }, data: { status: 'ACTIVE' } });
    }
  });

  it('with more than one active factory the factory must be chosen', async () => {
    const batch = await nextBatch();
    const second = await prisma.factory.create({ data: { code: 'GAL-F2', name: 'Second Factory' } });
    try {
      const res = await confirm(batch.id, { receivedKg: Number(batch.netKg) });
      expect(res.status).toBe(400);
      expect(fieldsOf(res).factoryId).toMatch(/Select the factory/);
      expect((await prisma.greenLeafBatch.findUnique({ where: { id: batch.id } })).status).toBe('IN_TRANSIT');
      const ok = await confirm(batch.id, { receivedKg: Number(batch.netKg), factoryId: second.id });
      expect(ok.status).toBe(201);
      expect(ok.body.factory.code).toBe('GAL-F2');
    } finally {
      await prisma.factory.update({ where: { id: second.id }, data: { isActive: false } });
    }
  });
});
