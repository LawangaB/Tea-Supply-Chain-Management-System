// US-019 (ESPTSCMS-19, ESPTSCMS-41): request and schedule a green-leaf collection.
import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../config/db.js';
import { localParts } from '../rules/codes.js';
import { useSeededDb, loginAs } from './helpers.js';

const ctx = useSeededDb();
const API = '/api/v1/collection-requests';
const agents = {};
beforeAll(async () => {
  for (const role of ['ADM', 'MGT', 'FRM', 'COL', 'QO', 'TRN']) agents[role] = await loginAs(role);
});

const ownProducer = () => ctx.producers['PRD-00417']; // linked to the demo farmer
const ownField = (i = 0) => ctx.fields['PRD-00417'][i];
const other = () => ctx.producers['PRD-00419'];
const otherField = () => ctx.fields['PRD-00419'][0];

/** Today (Sri Lanka) shifted by n days, as YYYY-MM-DD. */
function day(n = 0) {
  const { year, month, day: d } = localParts();
  const t = new Date(`${year}-${month}-${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
/** n days ahead at hh:00 Sri Lanka time, as an ISO timestamp. */
const at = (n, hh = 8) => new Date(`${day(n)}T${String(hh).padStart(2, '0')}:00:00+05:30`).toISOString();
const fieldsOf = (res) => Object.fromEntries((res.body.error?.fields ?? []).map((f) => [f.field, f.message]));

async function harvestFor(field, estimatedKg = 75) {
  return prisma.harvest.create({ data: { fieldId: field.id, harvestDate: new Date(`${day(0)}T00:00:00Z`), estimatedKg, enteredById: ctx.users.FRM.id } });
}
/** COL requests a collection for a producer (optionally with a harvest). */
async function colRequest(producer, field, extra = {}) {
  const res = await agents.COL.post(API).send({ producerId: producer.id, fieldId: field.id, preferredDate: day(1), estimatedKg: 50, ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}
const schedule = (id, body, agent = agents.COL) => agent.post(`${API}/${id}/schedule`).send(body);
const auditOf = (action, entityId) => prisma.auditLog.findFirst({ where: { action, entityId }, orderBy: { createdAt: 'desc' } });

describe('US-019 Scenario: a farmer requests a collection for a harvest', () => {
  it('saved against their own producer (field + quantity from the harvest) and officers can see it', async () => {
    const harvest = await harvestFor(ownField(1), 82.5);
    const res = await agents.FRM.post(API).send({ harvestId: harvest.id, preferredDate: day(1), notes: 'Leaf ready by 7 am' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({
      requestNo: expect.stringMatching(/^CR-\d{5}$/), status: 'REQUESTED', preferredDate: day(1), estimatedKg: 82.5,
      notes: 'Leaf ready by 7 am', producer: { _id: ownProducer().id, code: 'PRD-00417' },
      field: { _id: ownField(1).id, code: ownField(1).code }, harvest: { _id: harvest.id, estimatedKg: 82.5 },
      requestedBy: { _id: ctx.users.FRM.id }, scheduledAt: null, route: null, officer: null, transportJob: null,
    });
    const row = await prisma.collectionRequest.findUnique({ where: { id: res.body._id } });
    expect(row).toMatchObject({ producerId: ownProducer().id, requestedById: ctx.users.FRM.id, status: 'REQUESTED' });
    expect(await auditOf('COLLECTION_REQUESTED', res.body._id)).toMatchObject({
      userId: ctx.users.FRM.id, newValue: { requestNo: res.body.requestNo, producer: 'PRD-00417', onBehalf: false },
    });

    for (const role of ['COL', 'MGT']) {
      const list = await agents[role].get(`${API}?status=REQUESTED`);
      expect(list.status).toBe(200);
      expect(list.body.items.map((r) => r._id)).toContain(res.body._id);
      expect((await agents[role].get(`${API}/${res.body._id}`)).status).toBe(200);
    }
    expect((await agents.FRM.get(API)).body.items.map((r) => r._id)).toContain(res.body._id);
  });

  it('a collection officer can request on a farmer\'s behalf (producer required)', async () => {
    const missing = await agents.COL.post(API).send({ preferredDate: day(1) });
    expect(missing.status).toBe(400);
    expect(fieldsOf(missing).producerId).toBe('Select the producer');

    const body = await colRequest(other(), otherField());
    expect(body).toMatchObject({ producer: { code: 'PRD-00419' }, requestedBy: { _id: ctx.users.COL.id }, estimatedKg: 50 });
    expect((await auditOf('COLLECTION_REQUESTED', body._id)).newValue.onBehalf).toBe(true);
  });
});

describe('US-019 Scenario: an officer schedules a request', () => {
  it('date + route + officer + transporter -> SCHEDULED with an ASSIGNED collection job', async () => {
    const r = await colRequest(ownProducer(), ownField(0));
    const res = await schedule(r._id, {
      scheduledAt: at(1, 7), routeId: ctx.routes['GAL-R1'].id, assignedOfficerId: ctx.users.COL.id, transporterId: ctx.transporter.id,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      status: 'SCHEDULED', scheduledAt: at(1, 7),
      route: { _id: ctx.routes['GAL-R1'].id, code: 'GAL-R1', name: 'Galaha North' },
      officer: { _id: ctx.users.COL.id }, scheduledBy: { _id: ctx.users.COL.id },
      transportJob: { jobNo: expect.stringMatching(/^TJ-\d{5}$/), status: 'ASSIGNED', scheduledAt: at(1, 7),
        transporter: { _id: ctx.transporter.id, code: 'TRP-001' } },
    });
    const job = await prisma.transportJob.findUnique({ where: { id: res.body.transportJob._id } });
    expect(job).toMatchObject({ type: 'COLLECTION', status: 'ASSIGNED', assignedById: ctx.users.COL.id, transporterId: ctx.transporter.id });
    expect(await auditOf('COLLECTION_SCHEDULED', r._id)).toMatchObject({
      userId: ctx.users.COL.id,
      oldValue: { status: 'REQUESTED', scheduledAt: null },
      newValue: { status: 'SCHEDULED', route: 'GAL-R1', transporter: 'TRP-001', jobNo: job.jobNo },
    });
  });

  it('a route alone or an officer alone is enough; neither -> 400', async () => {
    const r1 = await colRequest(other(), otherField());
    expect((await schedule(r1._id, { scheduledAt: at(2), routeId: ctx.routes['PUS-R1'].id })).body).toMatchObject({ status: 'SCHEDULED', officer: null, transportJob: null });
    const r2 = await colRequest(other(), otherField());
    expect((await schedule(r2._id, { scheduledAt: at(2), assignedOfficerId: ctx.users.COL.id })).body).toMatchObject({ status: 'SCHEDULED', route: null });

    const r3 = await colRequest(other(), otherField());
    const none = await schedule(r3._id, { scheduledAt: at(2) });
    expect(none.status).toBe(400);
    expect(none.body.error).toMatchObject({ code: 'VALIDATION_ERROR', fields: [{ field: 'routeId', message: 'Select a route or a collection officer' }] });
    expect((await prisma.collectionRequest.findUnique({ where: { id: r3._id } })).status).toBe('REQUESTED');
  });

  it('validates time, route, officer and transporter', async () => {
    const r = await colRequest(other(), otherField());
    let res = await schedule(r._id, { scheduledAt: at(-1), routeId: ctx.routes['PUS-R1'].id });
    expect(fieldsOf(res).scheduledAt).toBe('Collection date and time cannot be in the past');

    await prisma.collectionRoute.update({ where: { id: ctx.routes['PUS-R2'].id }, data: { isActive: false } });
    res = await schedule(r._id, {
      scheduledAt: at(1), routeId: ctx.routes['PUS-R2'].id, assignedOfficerId: ctx.users.QO.id, transporterId: '01234567-89ab-4cde-8f01-23456789abcd',
    });
    expect(res.status).toBe(400);
    expect(fieldsOf(res)).toEqual({
      routeId: 'Select an active route', assignedOfficerId: 'Select an active collection officer', transporterId: 'Select an active transporter',
    });
    const options = await agents.COL.get(`${API}/options`);
    expect(options.status).toBe(200);
    expect(options.body.routes.map((x) => x.code)).not.toContain('PUS-R2');
    expect(options.body.routes).toHaveLength(5);
    expect(options.body.officers).toEqual([{ _id: ctx.users.COL.id, fullName: ctx.users.COL.fullName }]);
    expect(options.body.transporters).toEqual([expect.objectContaining({ _id: ctx.transporter.id, code: 'TRP-001' })]);
  });

  it('reschedule: same transporter keeps the job (new time); another transporter cancels it and creates a new one', async () => {
    const r = await colRequest(ownProducer(), ownField(0));
    const first = (await schedule(r._id, { scheduledAt: at(1), routeId: ctx.routes['GAL-R2'].id, transporterId: ctx.transporter.id })).body;

    const moved = await schedule(r._id, { scheduledAt: at(2, 9), routeId: ctx.routes['GAL-R2'].id, transporterId: ctx.transporter.id, notes: 'Rain' });
    expect(moved.status).toBe(200);
    expect(moved.body.transportJob).toMatchObject({ _id: first.transportJob._id, status: 'ASSIGNED', scheduledAt: at(2, 9) });
    expect(await auditOf('COLLECTION_RESCHEDULED', r._id)).toMatchObject({
      oldValue: { scheduledAt: at(1) }, newValue: { scheduledAt: at(2, 9), notes: 'Rain', cancelledJob: null },
    });

    const second = await prisma.transporter.create({ data: { code: 'TRP-002', name: 'Hill Country Lorries' } });
    const swapped = (await schedule(r._id, { scheduledAt: at(2, 9), routeId: ctx.routes['GAL-R2'].id, transporterId: second.id })).body;
    expect(swapped.transportJob._id).not.toBe(first.transportJob._id);
    expect(swapped.transportJob.transporter.code).toBe('TRP-002');
    expect((await prisma.transportJob.findUnique({ where: { id: first.transportJob._id } })).status).toBe('CANCELLED');

    const noTransport = (await schedule(r._id, { scheduledAt: at(3), routeId: ctx.routes['GAL-R2'].id })).body;
    expect(noTransport.transportJob).toBeNull();
    expect((await prisma.transportJob.findUnique({ where: { id: swapped.transportJob._id } })).status).toBe('CANCELLED');
  });

  it('a cancelled or collected request cannot be scheduled (409)', async () => {
    const r = await colRequest(other(), otherField());
    await agents.COL.post(`${API}/${r._id}/cancel`).send({ reason: 'Field flooded' });
    const res = await schedule(r._id, { scheduledAt: at(1), routeId: ctx.routes['PUS-R1'].id });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/cancelled/);

    const c = await colRequest(other(), otherField());
    await prisma.collectionRequest.update({ where: { id: c._id }, data: { status: 'COLLECTED' } });
    expect((await schedule(c._id, { scheduledAt: at(1), routeId: ctx.routes['PUS-R1'].id })).status).toBe(409);
  });

  it('only COL schedules', async () => {
    const r = await colRequest(other(), otherField());
    for (const role of ['FRM', 'MGT', 'TRN', 'QO']) {
      expect((await schedule(r._id, { scheduledAt: at(1), routeId: ctx.routes['PUS-R1'].id }, agents[role])).status).toBe(403);
    }
    expect((await prisma.collectionRequest.findUnique({ where: { id: r._id } })).status).toBe('REQUESTED');
  });
});

describe('US-019 Scenario: a transporter sees only their own assigned jobs', () => {
  it('lists and opens only requests whose job is assigned to their transporter', async () => {
    const mine = await colRequest(other(), otherField());
    await schedule(mine._id, { scheduledAt: at(1), routeId: ctx.routes['PUS-R1'].id, transporterId: ctx.transporter.id });
    const noJob = await colRequest(other(), otherField());
    await schedule(noJob._id, { scheduledAt: at(1), routeId: ctx.routes['PUS-R1'].id });
    const stranger = await prisma.transporter.create({ data: { code: 'TRP-009', name: 'Other Haulage' } });
    const theirs = await colRequest(other(), otherField());
    await schedule(theirs._id, { scheduledAt: at(1), routeId: ctx.routes['PUS-R1'].id, transporterId: stranger.id });

    const list = await agents.TRN.get(API);
    expect(list.status).toBe(200);
    const ids = list.body.items.map((r) => r._id);
    expect(ids).toContain(mine._id);
    expect(ids).not.toContain(noJob._id);
    expect(ids).not.toContain(theirs._id);
    expect(list.body.items.every((r) => r.transportJob?.transporter?._id === ctx.transporter.id)).toBe(true);
    expect(list.body.total).toBe(list.body.items.length);

    expect((await agents.TRN.get(`${API}/${mine._id}`)).status).toBe(200);
    expect((await agents.TRN.get(`${API}/${noJob._id}`)).status).toBe(403);
    expect((await agents.TRN.get(`${API}/${theirs._id}`)).status).toBe(403);
    // Read-only for TRN
    expect((await agents.TRN.post(API).send({ producerId: other().id, preferredDate: day(1) })).status).toBe(403);
    expect((await agents.TRN.post(`${API}/${mine._id}/cancel`).send({ reason: 'Lorry broken' })).status).toBe(403);
    expect((await agents.TRN.get(`${API}/options`)).status).toBe(403);
  });
});

describe('US-019 request validation', () => {
  it('preferred date: not in the past, at most 30 days ahead', async () => {
    let res = await agents.FRM.post(API).send({ fieldId: ownField(0).id, preferredDate: day(-1) });
    expect(res.status).toBe(400);
    expect(fieldsOf(res).preferredDate).toBe('Preferred date cannot be in the past');
    res = await agents.FRM.post(API).send({ fieldId: ownField(0).id, preferredDate: day(31) });
    expect(fieldsOf(res).preferredDate).toBe('Preferred date can be at most 30 days ahead');
    res = await agents.FRM.post(API).send({ fieldId: ownField(0).id, preferredDate: '2026-02-30' });
    expect(fieldsOf(res).preferredDate).toBe('Preferred date is not a valid date');
    expect((await agents.FRM.post(API).send({ fieldId: ownField(0).id, preferredDate: day(30) })).status).toBe(201);
    expect((await agents.FRM.post(API).send({ fieldId: ownField(0).id, preferredDate: day(0) })).status).toBe(201);
  });

  it('estimated kg > 0 and <= 100000', async () => {
    for (const [kg, msg] of [[0, 'Estimated quantity must be greater than 0'], [-5, 'Estimated quantity must be greater than 0'],
      [100001, 'Estimated quantity must be at most 100000 kg'], ['lots', 'Estimated quantity (kg) must be a number']]) {
      const res = await agents.FRM.post(API).send({ fieldId: ownField(0).id, preferredDate: day(1), estimatedKg: kg });
      expect(res.status).toBe(400);
      expect(fieldsOf(res).estimatedKg).toBe(msg);
    }
  });

  it('field must be the producer\'s and active; harvest must be the producer\'s', async () => {
    let res = await agents.FRM.post(API).send({ fieldId: otherField().id, preferredDate: day(1) });
    expect(res.status).toBe(400);
    expect(fieldsOf(res).fieldId).toBe('Field does not belong to this producer');

    const inactive = ctx.fields['PRD-00421'][1];
    await prisma.field.update({ where: { id: inactive.id }, data: { status: 'INACTIVE' } });
    res = await agents.COL.post(API).send({ producerId: ctx.producers['PRD-00421'].id, fieldId: inactive.id, preferredDate: day(1) });
    expect(fieldsOf(res).fieldId).toBe('Field is inactive');

    const foreign = await harvestFor(otherField());
    res = await agents.FRM.post(API).send({ harvestId: foreign.id, preferredDate: day(1) });
    expect(fieldsOf(res).harvestId).toBe('Harvest does not belong to this producer');
    const own = await harvestFor(ownField(0));
    res = await agents.FRM.post(API).send({ harvestId: own.id, fieldId: ownField(1).id, preferredDate: day(1) });
    expect(fieldsOf(res).fieldId).toBe('Field does not match the harvest');
  });

  it('unverified producer -> 409 (same wording as collections)', async () => {
    const pending = ctx.producers['PRD-00422'];
    const res = await agents.COL.post(API).send({ producerId: pending.id, preferredDate: day(1) });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'PRODUCER_NOT_VERIFIED', message: 'Producer PRD-00422 is pending — only verified producers can supply leaf',
      fields: [{ field: 'producerId', message: 'Producer is not verified' }],
    });
  });

  it('only one open request per harvest (409); allowed again after cancelling', async () => {
    const h = await harvestFor(ownField(0));
    const first = await agents.FRM.post(API).send({ harvestId: h.id, preferredDate: day(2) });
    expect(first.status).toBe(201);
    const dup = await agents.COL.post(API).send({ producerId: ownProducer().id, harvestId: h.id, preferredDate: day(3) });
    expect(dup.status).toBe(409);
    expect(fieldsOf(dup).harvestId).toBe(`Already requested (${first.body.requestNo})`);
    await agents.FRM.post(`${API}/${first.body._id}/cancel`).send({ reason: 'Plucked late' });
    expect((await agents.FRM.post(API).send({ harvestId: h.id, preferredDate: day(3) })).status).toBe(201);
  });

  it('FRM cannot request for, see or open another producer\'s requests', async () => {
    const before = await prisma.collectionRequest.count();
    const res = await agents.FRM.post(API).send({ producerId: other().id, fieldId: otherField().id, preferredDate: day(1) });
    expect(res.status).toBe(403);
    expect(await prisma.collectionRequest.count()).toBe(before);

    const foreign = await colRequest(other(), otherField());
    const list = await agents.FRM.get(`${API}?limit=100`);
    expect(list.body.items.map((r) => r._id)).not.toContain(foreign._id);
    expect(list.body.items.every((r) => r.producer._id === ownProducer().id)).toBe(true);
    expect((await agents.FRM.get(`${API}?producerId=${other().id}`)).body.items).toEqual([]);
    expect((await agents.FRM.get(`${API}/${foreign._id}`)).status).toBe(403);
  });

  it('list filters and ordering: status, producer, q, preferred-date range; bad status -> 400', async () => {
    const a = await colRequest(ctx.producers['PRD-00420'], ctx.fields['PRD-00420'][0], { preferredDate: day(5) });
    const b = await colRequest(ctx.producers['PRD-00420'], ctx.fields['PRD-00420'][0], { preferredDate: day(4) });
    const res = await agents.COL.get(`${API}?status=requested&producerId=${ctx.producers['PRD-00420'].id}`);
    expect(res.body.items.map((r) => r._id)).toEqual([b._id, a._id]); // earliest preferred date first
    expect((await agents.COL.get(`${API}?q=${a.requestNo}`)).body.items.map((r) => r._id)).toEqual([a._id]);
    expect((await agents.COL.get(`${API}?q=Nimal&from=${day(5)}&to=${day(5)}`)).body.items.map((r) => r._id)).toEqual([a._id]);
    expect((await agents.COL.get(`${API}?status=NOPE`)).status).toBe(400);
  });
});

describe('US-019 cancel', () => {
  it('FRM cancels their own request while REQUESTED (reason required, audited)', async () => {
    const r = (await agents.FRM.post(API).send({ fieldId: ownField(0).id, preferredDate: day(1) })).body;
    const noReason = await agents.FRM.post(`${API}/${r._id}/cancel`).send({});
    expect(noReason.status).toBe(400);
    expect(fieldsOf(noReason).reason).toBeTruthy();

    const res = await agents.FRM.post(`${API}/${r._id}/cancel`).send({ reason: 'Sold to another factory' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'CANCELLED', cancelReason: 'Sold to another factory' });
    expect(await auditOf('COLLECTION_REQUEST_CANCELLED', r._id)).toMatchObject({ userId: ctx.users.FRM.id, reason: 'Sold to another factory' });
    expect((await agents.FRM.post(`${API}/${r._id}/cancel`).send({ reason: 'again' })).status).toBe(409);
  });

  it('FRM cannot cancel once SCHEDULED or another producer\'s request; COL can cancel a scheduled one (job cancelled too)', async () => {
    const r = await colRequest(ownProducer(), ownField(0));
    await schedule(r._id, { scheduledAt: at(1), routeId: ctx.routes['GAL-R1'].id, transporterId: ctx.transporter.id });
    const frm = await agents.FRM.post(`${API}/${r._id}/cancel`).send({ reason: 'Changed my mind' });
    expect(frm.status).toBe(409);
    expect(frm.body.error.message).toMatch(/already scheduled/);

    const foreign = await colRequest(other(), otherField());
    expect((await agents.FRM.post(`${API}/${foreign._id}/cancel`).send({ reason: 'Not mine' })).status).toBe(403);
    expect((await prisma.collectionRequest.findUnique({ where: { id: foreign._id } })).status).toBe('REQUESTED');

    const res = await agents.COL.post(`${API}/${r._id}/cancel`).send({ reason: 'Road closed' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'CANCELLED', transportJob: { status: 'CANCELLED' } });
    expect((await auditOf('COLLECTION_REQUEST_CANCELLED', r._id)).newValue.cancelledJob).toBe(res.body.transportJob.jobNo);
  });
});

describe('US-019 recording the collection fulfils the request', () => {
  it('POST /collections with requestId -> request COLLECTED and linked to the collection', async () => {
    const r = await colRequest(ownProducer(), ownField(0));
    await schedule(r._id, { scheduledAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(), routeId: ctx.routes['GAL-R1'].id });
    const res = await agents.COL.post('/api/v1/collections')
      .send({ producerId: ownProducer().id, fieldId: ownField(0).id, grossKg: 60, tareKg: 2, requestId: r._id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);

    const after = await agents.COL.get(`${API}/${r._id}`);
    expect(after.body).toMatchObject({ status: 'COLLECTED', collection: { _id: res.body.id, receiptNo: res.body.receiptNo } });
    expect((await prisma.collection.findUnique({ where: { id: res.body.id } })).requestId).toBe(r._id);
    expect((await auditOf('COLLECTION_CREATED', res.body.id)).newValue.requestId).toBe(r._id);
    // The farmer sees it collected too.
    expect((await agents.FRM.get(`${API}/${r._id}`)).body.status).toBe('COLLECTED');

    const again = await agents.COL.post('/api/v1/collections')
      .send({ producerId: ownProducer().id, fieldId: ownField(0).id, grossKg: 60, tareKg: 2, requestId: r._id });
    expect(again.status).toBe(400);
    expect(fieldsOf(again).requestId).toMatch(/collected/);
  });

  it('requestId of another producer or a cancelled request -> 400 and nothing is recorded', async () => {
    const foreign = await colRequest(other(), otherField());
    const before = await prisma.collection.count();
    let res = await agents.COL.post('/api/v1/collections')
      .send({ producerId: ownProducer().id, fieldId: ownField(0).id, grossKg: 60, tareKg: 2, requestId: foreign._id });
    expect(res.status).toBe(400);
    expect(fieldsOf(res).requestId).toBe('Collection request is for another producer');

    const cancelled = await colRequest(ownProducer(), ownField(0));
    await agents.COL.post(`${API}/${cancelled._id}/cancel`).send({ reason: 'Duplicate' });
    res = await agents.COL.post('/api/v1/collections')
      .send({ producerId: ownProducer().id, fieldId: ownField(0).id, grossKg: 60, tareKg: 2, requestId: cancelled._id });
    expect(fieldsOf(res).requestId).toMatch(/cancelled/);
    expect(await prisma.collection.count()).toBe(before);
    expect((await prisma.collectionRequest.findUnique({ where: { id: foreign._id } })).status).toBe('REQUESTED');
  });
});
