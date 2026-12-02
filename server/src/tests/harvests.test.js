import { describe, it, expect } from 'vitest';
import { prisma } from '../config/db.js';
import { localParts } from '../rules/codes.js';
import { useSeededDb, loginAs } from './helpers.js';

const ctx = useSeededDb();
const ownField = () => ctx.fields['PRD-00417'][0]; // demo farmer's field
const otherField = () => ctx.fields['PRD-00419'][0];

/** Today (Sri Lanka) shifted by n days, as YYYY-MM-DD. */
function day(n = 0) {
  const { year, month, day: d } = localParts();
  const t = new Date(`${year}-${month}-${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

describe('US-017 record harvest (ESPTSCMS-81)', () => {
  it('Scenario: a farmer records a harvest for their field -> saved against that field', async () => {
    const frm = await loginAs('FRM');
    const res = await frm.post('/api/v1/harvests')
      .send({ fieldId: ownField().id, harvestDate: day(0), estimatedKg: 85.4567, notes: 'Morning plucking' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      harvestDate: day(0), estimatedKg: 85.457, notes: 'Morning plucking',
      field: { _id: ownField().id, code: ownField().code },
      producer: { code: 'PRD-00417' },
      enteredBy: { _id: ctx.users.FRM.id, fullName: 'K. Sunil Jayasinghe' },
      onBehalf: false,
    });
    const row = await prisma.harvest.findUnique({ where: { id: res.body._id } });
    expect(row.fieldId).toBe(ownField().id);
    expect(row.enteredById).toBe(ctx.users.FRM.id);
    expect(await prisma.auditLog.findFirst({ where: { action: 'HARVEST_RECORDED', entityId: res.body._id } })).toBeTruthy();

    const mine = await frm.get('/api/v1/harvests');
    expect(mine.body.items.map((h) => h._id)).toContain(res.body._id);
  });

  it('Scenario: a collection officer records on behalf of a farmer -> saved and shows who entered it', async () => {
    const col = await loginAs('COL');
    const res = await col.post('/api/v1/harvests').send({ fieldId: ownField().id, harvestDate: day(2), estimatedKg: 120 });
    expect(res.status).toBe(201);
    expect(res.body.enteredBy).toEqual({ _id: ctx.users.COL.id, fullName: ctx.users.COL.fullName });
    expect(res.body.onBehalf).toBe(true);

    // The farmer sees the officer's entry against their field, with who entered it.
    const seen = (await (await loginAs('FRM')).get(`/api/v1/harvests?fieldId=${ownField().id}`)).body.items
      .find((h) => h._id === res.body._id);
    expect(seen).toMatchObject({ onBehalf: true, enteredBy: { fullName: ctx.users.COL.fullName } });
  });

  it('Scenario: invalid quantity - negative, zero or non-numeric quantities are rejected', async () => {
    const frm = await loginAs('FRM');
    for (const estimatedKg of [-5, 0, 'abc', 100001]) {
      const res = await frm.post('/api/v1/harvests').send({ fieldId: ownField().id, harvestDate: day(0), estimatedKg });
      expect(res.status, String(estimatedKg)).toBe(400);
      expect(res.body.error.fields.map((f) => f.field)).toContain('estimatedKg');
    }
    const neg = await frm.post('/api/v1/harvests').send({ fieldId: ownField().id, harvestDate: day(0), estimatedKg: -5 });
    expect(neg.body.error.fields[0].message).toBe('Estimated quantity must be greater than 0');
    expect(await prisma.harvest.count({ where: { estimatedKg: { lte: 0 } } })).toBe(0);
  });

  it('validates the date and the field', async () => {
    const frm = await loginAs('FRM');
    const post = (body) => frm.post('/api/v1/harvests').send({ fieldId: ownField().id, harvestDate: day(0), estimatedKg: 10, ...body });
    const errField = async (body) => (await post(body)).body.error.fields.map((f) => f.field);

    expect(await errField({ harvestDate: '2026-02-30' })).toContain('harvestDate');
    expect(await errField({ harvestDate: '27/11/2026' })).toContain('harvestDate');
    expect(await errField({ harvestDate: day(31) })).toContain('harvestDate');
    expect(await errField({ harvestDate: day(-366) })).toContain('harvestDate');
    expect((await post({ harvestDate: day(30) })).status).toBe(201);
    expect(await errField({ fieldId: 'not-a-uuid' })).toContain('fieldId');
    expect(await errField({ fieldId: '01234567-89ab-4cde-8f01-23456789abcd' })).toContain('fieldId');
  });

  it("a farmer cannot record or see harvests on another farmer's field", async () => {
    const col = await loginAs('COL');
    const theirs = await col.post('/api/v1/harvests').send({ fieldId: otherField().id, harvestDate: day(0), estimatedKg: 300 });
    expect(theirs.status).toBe(201);

    const frm = await loginAs('FRM');
    const res = await frm.post('/api/v1/harvests').send({ fieldId: otherField().id, harvestDate: day(0), estimatedKg: 10 });
    expect(res.status).toBe(403);
    expect(await prisma.harvest.count({ where: { fieldId: otherField().id, enteredById: ctx.users.FRM.id } })).toBe(0);

    const list = await frm.get(`/api/v1/harvests?fieldId=${otherField().id}`);
    expect(list.body.total).toBe(0);
    const all = await frm.get('/api/v1/harvests?limit=100');
    expect(all.body.items.every((h) => h.producer.code === 'PRD-00417')).toBe(true);
  });

  it('refuses inactive fields and rejected producers', async () => {
    const mgt = await loginAs('MGT');
    const frm = await loginAs('FRM');
    const extra = await frm.post(`/api/v1/producers/${ctx.producers['PRD-00417'].id}/fields`).send({ division: 'Retired', areaHa: 0.1 });
    await frm.patch(`/api/v1/fields/${extra.body._id}`).send({ status: 'INACTIVE' });
    const inactive = await frm.post('/api/v1/harvests').send({ fieldId: extra.body._id, harvestDate: day(0), estimatedKg: 10 });
    expect(inactive.status).toBe(400);
    expect(inactive.body.error.fields[0]).toEqual({ field: 'fieldId', message: 'Field is inactive' });

    const col = await loginAs('COL');
    const p = await col.post('/api/v1/producers').send({
      type: 'SMALLHOLDER', fullName: 'Rejected Grower', nicOrRegNo: '199011112222', centreId: ctx.centres.GAL.id,
      fields: [{ areaHa: 0.4 }],
    });
    await mgt.post(`/api/v1/producers/${p.body._id}/reject`).send({ reason: 'Not eligible' });
    const f = await prisma.field.findFirst({ where: { producerId: p.body._id } });
    expect((await col.post('/api/v1/harvests').send({ fieldId: f.id, harvestDate: day(0), estimatedKg: 10 })).status).toBe(409);
  });

  it('permissions: MGT can view but not record; other roles have no access', async () => {
    const mgt = await loginAs('MGT');
    expect((await mgt.get('/api/v1/harvests')).status).toBe(200);
    expect((await mgt.post('/api/v1/harvests').send({ fieldId: ownField().id, harvestDate: day(0), estimatedKg: 5 })).status).toBe(403);
    for (const role of ['ADM', 'FAC', 'QO', 'WH', 'BUY', 'TRN']) {
      expect((await (await loginAs(role)).get('/api/v1/harvests')).status).toBe(403);
    }
  });

  it('lists newest first with filters and an estimated total', async () => {
    const col = await loginAs('COL');
    const field = ctx.fields['PRD-00418'][0];
    for (const [n, kg] of [[-10, 40], [-3, 60], [-1, 25.5]]) {
      await col.post('/api/v1/harvests').send({ fieldId: field.id, harvestDate: day(n), estimatedKg: kg });
    }
    const res = await col.get(`/api/v1/harvests?fieldId=${field.id}&from=${day(-5)}`);
    expect(res.body.items.map((h) => h.harvestDate)).toEqual([day(-1), day(-3)]);
    expect(res.body.totalEstimatedKg).toBe(85.5);
    const byProducer = await col.get(`/api/v1/harvests?producerId=${ctx.producers['PRD-00418'].id}`);
    expect(byProducer.body.total).toBe(3);
  });
});
