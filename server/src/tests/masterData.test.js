// US-007 master data with draft and approval (ESPTSCMS-73) and
// US-027 inspection parameters and grading rules (ESPTSCMS-87).
import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../config/db.js';
import { app, request, useSeededDb, loginAs } from './helpers.js';
import { getEffective, listEffective } from '../services/masterData.service.js';

const ctx = useSeededDb();
const MD = '/api/v1/master-data';

const agents = {};
beforeAll(async () => {
  for (const r of ['ADM', 'MGT', 'QO', 'FAC', 'WH', 'COL', 'FRM', 'BUY']) agents[r] = await loginAs(r);
});

/** A second Management user, to approve drafts that the demo MGT created. */
async function secondManager() {
  const res = await agents.ADM.post('/api/v1/users').send({
    fullName: 'Second Manager', email: `mgt2.${Date.now()}@smarttea.lk`, password: 'Manager@123', roles: ['MGT'],
  });
  expect(res.status).toBe(201);
  const agent = request.agent(app);
  expect((await agent.post('/api/v1/auth/login').send({ email: res.body.email, password: 'Manager@123' })).status).toBe(200);
  return { agent, id: res.body._id };
}

const audits = (entityId, action) => prisma.auditLog.findMany({ where: { entityId, ...(action ? { action } : {}) }, orderBy: { createdAt: 'asc' } });

describe('US-007 Scenario: QO creates or edits a grade -> DRAFT, not used by the system', () => {
  it('a new grade code is saved as version 1 DRAFT and is never effective', async () => {
    const res = await agents.QO.post(`${MD}/grades`).send({ code: 'pekoe', name: 'Pekoe', description: 'Leaf grade' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ code: 'PEKOE', version: 1, status: 'DRAFT', effectiveFrom: null, approvedBy: null });
    expect(res.body.createdBy.fullName).toBe('Dilini Fernando');

    expect(await getEffective('grades', 'PEKOE')).toBeNull();
    expect((await listEffective('grades')).map((g) => g.code)).not.toContain('PEKOE');

    const [log] = await audits(res.body._id, 'MASTER_DATA_PROPOSED');
    expect(log).toMatchObject({ entityType: 'TeaGrade', userId: ctx.users.QO.id, oldValue: null });
    expect(log.newValue).toMatchObject({ code: 'PEKOE', version: 1, status: 'DRAFT', name: 'Pekoe' });
  });

  it('editing an ACTIVE grade creates a new DRAFT version; the active one keeps working unchanged', async () => {
    const v1 = ctx.masterData.grades.BOP;
    const res = await agents.QO.post(`${MD}/grades`).send({ code: 'BOP', name: 'Broken Orange Pekoe (revised)', sortOrder: 1 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ code: 'BOP', version: 2, status: 'DRAFT' });

    const active = await prisma.teaGrade.findUnique({ where: { id: v1.id } });
    expect(active).toMatchObject({ status: 'ACTIVE', name: 'Broken Orange Pekoe', version: 1 });
    expect((await getEffective('grades', 'BOP')).id).toBe(v1.id);

    const [log] = await audits(res.body._id, 'MASTER_DATA_PROPOSED');
    expect(log.oldValue).toMatchObject({ code: 'BOP', version: 1, name: 'Broken Orange Pekoe' });
    expect(log.newValue).toMatchObject({ code: 'BOP', version: 2, name: 'Broken Orange Pekoe (revised)' });

    // Only one open draft per code.
    const again = await agents.QO.post(`${MD}/grades`).send({ code: 'BOP', name: 'Another idea' });
    expect(again.status).toBe(409);
    expect(again.body.error.fields[0].field).toBe('code');
  });

  it('a draft can be edited while DRAFT by its creator or any QO, never after the decision', async () => {
    const draft = (await agents.MGT.post(`${MD}/grades`).send({ code: 'OPA', name: 'OPA' })).body;
    expect(draft.status).toBe('DRAFT');

    const byQo = await agents.QO.patch(`${MD}/grades/${draft._id}`).send({ name: 'Orange Pekoe A', description: 'Long leaf' });
    expect(byQo.status).toBe(200);
    expect(byQo.body).toMatchObject({ name: 'Orange Pekoe A', description: 'Long leaf', status: 'DRAFT', version: 1 });
    const byCreator = await agents.MGT.patch(`${MD}/grades/${draft._id}`).send({ sortOrder: 9 });
    expect(byCreator.status).toBe(200);

    const qoDraft = (await agents.QO.post(`${MD}/grades`).send({ code: 'OP1', name: 'OP1' })).body;
    const otherMgt = await agents.MGT.patch(`${MD}/grades/${qoDraft._id}`).send({ name: 'Changed by MGT' });
    expect(otherMgt.status).toBe(403);

    const codeChange = await agents.QO.patch(`${MD}/grades/${draft._id}`).send({ code: 'XYZ' });
    expect(codeChange.status).toBe(400);
    expect(codeChange.body.error.fields[0].message).toMatch(/cannot be changed/);

    const activeEdit = await agents.QO.patch(`${MD}/grades/${ctx.masterData.grades.OP.id}`).send({ name: 'Nope' });
    expect(activeEdit.status).toBe(409);
    expect((await prisma.teaGrade.findUnique({ where: { id: ctx.masterData.grades.OP.id } })).name).toBe('Orange Pekoe');
  });
});

describe('US-007 Scenario: MGT approves -> ACTIVE with an effective date', () => {
  it('approve now: draft becomes ACTIVE, the older version RETIRED, audit with old/new values', async () => {
    const v1 = ctx.masterData.grades.BOPF;
    const draft = (await agents.QO.post(`${MD}/grades`).send({ code: 'BOPF', name: 'BOP Fannings', sortOrder: 2 })).body;
    const res = await agents.MGT.post(`${MD}/grades/${draft._id}/approve`).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ACTIVE', version: 2 });
    expect(res.body.approvedBy.fullName).toBe('Ruwan Senanayake');
    expect(Date.now() - new Date(res.body.effectiveFrom).getTime()).toBeLessThan(60000);
    expect(res.body.approvedAt).toBeTruthy();

    const old = await prisma.teaGrade.findUnique({ where: { id: v1.id } });
    expect(old).toMatchObject({ status: 'RETIRED', name: 'Broken Orange Pekoe Fannings' }); // values unchanged
    expect((await getEffective('grades', 'BOPF')).id).toBe(draft._id);

    const [log] = await audits(draft._id, 'MASTER_DATA_APPROVED');
    expect(log).toMatchObject({ userId: ctx.users.MGT.id, oldValue: { status: 'DRAFT', version: 2 } });
    expect(log.newValue).toMatchObject({ status: 'ACTIVE', version: 2, retiredVersions: [1], name: 'BOP Fannings' });

    // History shows both versions, newest first, and which one is in force.
    const detail = await agents.FAC.get(`${MD}/grades/${v1.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.history.map((h) => [h.version, h.status, h.isEffective])).toEqual([[2, 'ACTIVE', true], [1, 'RETIRED', false]]);

    // A decided draft cannot be decided again.
    expect((await agents.MGT.post(`${MD}/grades/${draft._id}/approve`).send({})).status).toBe(409);
    expect((await agents.MGT.post(`${MD}/grades/${draft._id}/reject`).send({ reason: 'Too late' })).status).toBe(409);
  });

  it('approve with a future effective date: the old version stays in force until then', async () => {
    const v1 = ctx.masterData.tolerances.STOCK_COUNT;
    const draft = (await agents.QO.post(`${MD}/tolerances`).send({ type: 'STOCK_COUNT', value: 1.25, description: 'Relaxed' })).body;
    expect(draft).toMatchObject({ code: 'STOCK_COUNT', type: 'STOCK_COUNT', version: 2, value: 1.25, status: 'DRAFT' });
    const from = new Date(Date.now() + 7 * 86400000);
    const res = await agents.MGT.post(`${MD}/tolerances/${draft._id}/approve`).send({ effectiveFrom: from.toISOString() });
    expect(res.status).toBe(200);
    expect(new Date(res.body.effectiveFrom).toISOString()).toBe(from.toISOString());

    expect((await prisma.tolerance.findUnique({ where: { id: v1.id } })).status).toBe('ACTIVE');
    expect((await getEffective('tolerances', 'STOCK_COUNT')).id).toBe(v1.id);
    expect((await getEffective('tolerances', 'STOCK_COUNT', new Date(from.getTime() + 1000))).id).toBe(draft._id);

    const list = await agents.WH.get(`${MD}/tolerances?code=STOCK_COUNT`);
    expect(list.body.items.map((i) => [i.version, i.status, i.isEffective])).toEqual([[2, 'ACTIVE', false], [1, 'ACTIVE', true]]);
  });

  it('effective date in the past is refused', async () => {
    const draft = (await agents.QO.post(`${MD}/grades`).send({ code: 'PAST', name: 'Past' })).body;
    const res = await agents.MGT.post(`${MD}/grades/${draft._id}/approve`).send({ effectiveFrom: '2025-01-01T00:00:00Z' });
    expect(res.status).toBe(400);
    expect(res.body.error.fields[0].field).toBe('effectiveFrom');
    expect((await prisma.teaGrade.findUnique({ where: { id: draft._id } })).status).toBe('DRAFT');
  });

  it('the approver must not be the creator of the draft', async () => {
    const draft = (await agents.MGT.post(`${MD}/grades`).send({ code: 'SELF', name: 'Self approved' })).body;
    const res = await agents.MGT.post(`${MD}/grades/${draft._id}/approve`).send({});
    expect(res.status).toBe(409);
    expect((await prisma.teaGrade.findUnique({ where: { id: draft._id } })).status).toBe('DRAFT');

    const mgt2 = await secondManager();
    const ok = await mgt2.agent.post(`${MD}/grades/${draft._id}/approve`).send({});
    expect(ok.status).toBe(200);
    expect(ok.body.approvedBy._id).toBe(mgt2.id);
  });

  it('reject needs a reason and stores it; a rejected draft is never effective', async () => {
    const draft = (await agents.QO.post(`${MD}/grades`).send({ code: 'BAD', name: 'Bad grade' })).body;
    const missing = await agents.MGT.post(`${MD}/grades/${draft._id}/reject`).send({});
    expect(missing.status).toBe(400);
    expect(missing.body.error.fields[0].field).toBe('reason');

    const res = await agents.MGT.post(`${MD}/grades/${draft._id}/reject`).send({ reason: 'Not a grade we sell' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'REJECTED', rejectionReason: 'Not a grade we sell' });
    expect(await getEffective('grades', 'BAD')).toBeNull();
    const [log] = await audits(draft._id, 'MASTER_DATA_REJECTED');
    expect(log).toMatchObject({ reason: 'Not a grade we sell', newValue: { status: 'REJECTED' } });

    // After a rejection, a new draft for the same code gets the next version.
    const next = await agents.QO.post(`${MD}/grades`).send({ code: 'BAD', name: 'Better grade' });
    expect(next.body.version).toBe(2);
  });
});

describe('US-007 Scenario: FAC and WH can view but not change', () => {
  it('FAC / WH / ADM read every type; COL, FRM, BUY cannot', async () => {
    for (const r of ['FAC', 'WH', 'ADM', 'QO', 'MGT']) {
      for (const type of ['grades', 'tea-parameters', 'tolerances', 'units']) {
        const res = await agents[r].get(`${MD}/${type}`);
        expect(res.status, `${r} ${type}`).toBe(200);
        expect(res.body.items.length).toBeGreaterThan(0);
      }
    }
    for (const r of ['COL', 'FRM', 'BUY']) expect((await agents[r].get(`${MD}/grades`)).status).toBe(403);
  });

  it('FAC / WH get 403 on every change and nothing is saved', async () => {
    const draft = (await agents.QO.post(`${MD}/grades`).send({ code: 'VIEWONLY', name: 'View only' })).body;
    const before = await prisma.teaGrade.count();
    for (const r of ['FAC', 'WH']) {
      expect((await agents[r].post(`${MD}/grades`).send({ code: 'NEW', name: 'New' })).status).toBe(403);
      expect((await agents[r].patch(`${MD}/grades/${draft._id}`).send({ name: 'x' })).status).toBe(403);
      expect((await agents[r].post(`${MD}/grades/${draft._id}/approve`).send({})).status).toBe(403);
      expect((await agents[r].post(`${MD}/grades/${draft._id}/reject`).send({ reason: 'nope' })).status).toBe(403);
    }
    // QO proposes but cannot approve.
    expect((await agents.QO.post(`${MD}/grades/${draft._id}/approve`).send({})).status).toBe(403);
    expect(await prisma.teaGrade.count()).toBe(before);
    expect((await prisma.teaGrade.findUnique({ where: { id: draft._id } })).status).toBe('DRAFT');
  });

  it('lists filter by status, code and q; unknown type -> 404; bad status -> 400', async () => {
    const drafts = await agents.MGT.get(`${MD}/grades?status=DRAFT`);
    expect(drafts.body.items.every((i) => i.status === 'DRAFT')).toBe(true);
    expect((await agents.MGT.get(`${MD}/grades?q=fannings`)).body.items.map((i) => i.code)).toContain('BOPF');
    expect((await agents.MGT.get(`${MD}/tea-parameters?code=ft_moisture`)).body.items[0].code).toBe('FT_MOISTURE');
    expect((await agents.MGT.get(`${MD}/tolerances?q=receipt`)).body.items.map((i) => i.type)).toEqual(['RECEIPT_WEIGHT']);
    expect((await agents.MGT.get(`${MD}/tolerances?code=nope`)).body.items).toEqual([]);
    expect((await agents.MGT.get(`${MD}/colours`)).status).toBe(404);
    expect((await agents.QO.post(`${MD}/colours`).send({})).status).toBe(404);
    expect((await agents.MGT.get(`${MD}/grades?status=LIVE`)).status).toBe(400);
    expect((await agents.MGT.get(`${MD}/grades/not-a-uuid`)).status).toBe(404);
    // A green-leaf id is not found under tea-parameters.
    expect((await agents.MGT.get(`${MD}/tea-parameters/${ctx.masterData.parameters.MOISTURE.id}`)).status).toBe(404);
  });

  it('green-leaf rules are not master data here: they are changed on the leaf-quality rules (US-027) only', async () => {
    expect((await agents.MGT.get(`${MD}/leaf-parameters`)).status).toBe(404);
    expect((await agents.QO.post(`${MD}/leaf-parameters`).send({ code: 'MOISTURE', name: 'x', unitCode: '%' })).status).toBe(404);
    expect((await agents.MGT.get('/api/v1/leaf-quality/parameters/versions')).status).toBe(200);
  });
});

describe('US-007 finished-tea inspection parameters (draft -> approve)', () => {
  it('QO changes a parameter -> DRAFT; MGT approves -> in force, the old version RETIRED with its values unchanged', async () => {
    const v1 = ctx.masterData.parameters.FT_MOISTURE;
    const res = await agents.QO.post(`${MD}/tea-parameters`).send({
      code: 'FT_MOISTURE', name: 'Moisture content', unitCode: '%',
      allowedMin: 0, allowedMax: 20, standardMin: 2.5, standardMax: 4, adjustmentMin: 4, adjustmentMax: 6, deductionPct: 4,
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ code: 'FT_MOISTURE', subject: 'FINISHED_TEA', version: 2, status: 'DRAFT', standardMax: 4, deductionPct: 4 });
    expect((await getEffective('tea-parameters', 'FT_MOISTURE')).id).toBe(v1.id); // draft not used

    const ok = await agents.MGT.post(`${MD}/tea-parameters/${res.body._id}/approve`).send({});
    expect(ok.status).toBe(200);
    const eff = await getEffective('tea-parameters', 'FT_MOISTURE');
    expect(eff.id).toBe(res.body._id);
    expect(Number(eff.standardMax)).toBe(4);

    // Results that point at version 1 keep meaning what they meant: v1 is RETIRED, its values untouched.
    const old = await prisma.inspectionParameter.findUnique({ where: { id: v1.id } });
    expect(old).toMatchObject({ version: 1, status: 'RETIRED' });
    expect(Number(old.standardMax)).toBe(3.5);
    expect(Number(old.deductionPct)).toBe(5);
  });

  it('COL trying to change parameters is denied and nothing changes', async () => {
    const before = await prisma.inspectionParameter.findMany({ orderBy: { id: 'asc' } });
    const v1 = ctx.masterData.parameters.FT_STALK_FIBRE;
    const body = { code: 'FT_STALK_FIBRE', name: 'Stalk', unitCode: '%', standardMax: 50 };
    expect((await agents.COL.post(`${MD}/tea-parameters`).send(body)).status).toBe(403);
    expect((await agents.COL.patch(`${MD}/tea-parameters/${v1.id}`).send({ standardMax: 50 })).status).toBe(403);
    expect((await agents.COL.post(`${MD}/tea-parameters/${v1.id}/approve`).send({})).status).toBe(403);
    expect((await agents.COL.get(`${MD}/tea-parameters`)).status).toBe(403);
    expect(await prisma.inspectionParameter.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
    expect(await prisma.auditLog.count({ where: { userId: ctx.users.COL.id, action: { startsWith: 'MASTER_DATA' } } })).toBe(0);
  });

  it('validation mirrors the DB rules and keeps ranges inside the allowed range', async () => {
    const base = { code: 'TEST_P', name: 'Test', unitCode: '%', allowedMin: 0, allowedMax: 100 };
    const cases = [
      [{ standardMin: 10, standardMax: 5 }, 'standardMax'],
      [{ allowedMin: 50, allowedMax: 10 }, 'allowedMax'],
      [{ adjustmentMin: 9, adjustmentMax: 3 }, 'adjustmentMax'],
      [{ standardMax: 120 }, 'standardMax'],
      [{ adjustmentMin: -5 }, 'adjustmentMin'],
      [{ deductionPct: 150 }, 'deductionPct'],
      [{ deductionPct: -1 }, 'deductionPct'],
      [{ allowedMax: 'ten' }, 'allowedMax'],
      [{ code: 'bad code!' }, 'code'],
      [{ name: '' }, 'name'],
    ];
    for (const [extra, field] of cases) {
      const res = await agents.QO.post(`${MD}/tea-parameters`).send({ ...base, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(res.body.error.fields.map((f) => f.field), JSON.stringify(extra)).toContain(field);
    }
    const unit = await agents.QO.post(`${MD}/tea-parameters`).send({ ...base, unitCode: 'stones' });
    expect(unit.status).toBe(400);
    expect(unit.body.error.fields).toEqual([{ field: 'unitCode', message: 'Unknown unit "stones"' }]);

    const tol = await agents.QO.post(`${MD}/tolerances`).send({ type: 'RECEIPT_WEIGHT', value: -1 });
    expect(tol.status).toBe(400);
    expect(tol.body.error.fields[0].field).toBe('value');
    expect((await agents.QO.post(`${MD}/tolerances`).send({ type: 'SOMETHING', value: 1 })).body.error.fields[0].field).toBe('type');

    expect(await prisma.inspectionParameter.count({ where: { code: 'TEST_P' } })).toBe(0);
  });

  it('editing a draft re-checks the ranges against the draft values', async () => {
    const draft = (await agents.QO.post(`${MD}/tea-parameters`).send({
      code: 'FT_DENSITY', name: 'Bulk density', unitCode: 'g', allowedMin: 100, allowedMax: 500, standardMin: 200, standardMax: 300,
    })).body;
    expect(draft).toMatchObject({ subject: 'FINISHED_TEA', status: 'DRAFT', allowedMin: 100 });

    const bad = await agents.QO.patch(`${MD}/tea-parameters/${draft._id}`).send({ standardMax: 600 });
    expect(bad.status).toBe(400);
    expect(bad.body.error.fields[0].field).toBe('standardMax');
    const ok = await agents.QO.patch(`${MD}/tea-parameters/${draft._id}`).send({ standardMax: 350, deductionPct: 2.5 });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ standardMax: 350, deductionPct: 2.5 });
    const [, edit] = await audits(draft._id, 'MASTER_DATA_PROPOSED');
    expect(edit.oldValue).toMatchObject({ standardMax: 300, deductionPct: null });
    expect(edit.newValue).toMatchObject({ standardMax: 350, deductionPct: 2.5 });
  });

  it('a finished-tea parameter cannot reuse a green-leaf code', async () => {
    const res = await agents.QO.post(`${MD}/tea-parameters`).send({ code: 'DAMAGED', name: 'Damaged', unitCode: '%' });
    expect(res.status).toBe(409);
  });

  it('listEffective returns one in-force version per code, never drafts', async () => {
    const tea = await listEffective('tea-parameters');
    expect(tea.every((p) => p.status === 'ACTIVE' && p.subject === 'FINISHED_TEA')).toBe(true);
    expect(tea.map((p) => p.code)).toEqual(expect.arrayContaining(['FT_MOISTURE', 'FT_STALK_FIBRE']));
    expect(tea.map((p) => p.code)).not.toContain('FT_DENSITY'); // still a draft
  });
});

describe('units (no approval status)', () => {
  it('MGT adds a unit directly (audited); QO cannot; duplicates are refused', async () => {
    const res = await agents.MGT.post(`${MD}/units`).send({ code: 'ppm', name: 'Parts per million' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ _id: 'ppm', code: 'ppm', name: 'Parts per million' });
    expect(await prisma.auditLog.findFirst({ where: { action: 'UNIT_CREATED', entityId: 'ppm' } })).toBeTruthy();
    expect((await agents.QO.post(`${MD}/units`).send({ code: 'mm', name: 'Millimetre' })).status).toBe(403);
    expect((await agents.MGT.post(`${MD}/units`).send({ code: 'ppm', name: 'Again' })).status).toBe(409);
    expect((await agents.FAC.get(`${MD}/units/ppm`)).body.name).toBe('Parts per million');
    expect((await agents.MGT.patch(`${MD}/units/ppm`).send({ name: 'x' })).status).toBe(409);
    expect((await agents.MGT.post(`${MD}/units/ppm/approve`).send({})).status).toBe(409);
  });
});
