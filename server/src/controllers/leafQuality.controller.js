// Incoming leaf quality – US-025 (ESPTSCMS-85): the Quality Officer records the measured values for a
// green-leaf batch and decides Accepted / Accepted with adjustment / Rejected. The system suggests the decision
// from the approved inspection parameters; the officer can override it with a reason.
import { prisma } from '../config/db.js';
import { ApiError } from '../middleware/errors.js';
import { BATCH_STATUSES } from '../rules/enums.js';
import { BATCH_STATUS_FOR, DECIDABLE_STATUSES, acceptedKgFor, assessLeaf } from '../rules/leafQuality.js';
import { audit } from '../services/audit.js';
import { TX_OPTIONS } from '../services/collection.service.js';
import { nextSeq } from '../services/counter.js';
import { num } from '../serializers.js';
import { assertUuid, icontains, pageParams } from './util.js';

const DECIDED_STATUSES = ['ACCEPTED', 'ADJUSTED', 'REJECTED'];
export const formatInspectionNo = (seq) => `QI-${String(seq).padStart(5, '0')}`;

/** Approved green-leaf parameters in force now; the newest version of each code. */
export async function activeLeafParameters(db = prisma, at = new Date()) {
  const rows = await db.inspectionParameter.findMany({
    where: { subject: 'GREEN_LEAF', status: 'ACTIVE', OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: at } }] },
    orderBy: [{ code: 'asc' }, { version: 'desc' }],
  });
  const seen = new Set();
  return rows.filter((p) => !seen.has(p.code) && seen.add(p.code));
}

const paramOut = (p) => ({
  _id: p.id, code: p.code, version: p.version, name: p.name, unit: p.unitCode, isRequired: p.isRequired,
  allowed: { min: num(p.allowedMin), max: num(p.allowedMax) },
  standard: { min: num(p.standardMin), max: num(p.standardMax) },
  adjustment: { min: num(p.adjustmentMin), max: num(p.adjustmentMax) },
  deductionPct: num(p.deductionPct),
});

const INSPECTION_INCLUDE = {
  inspector: { select: { id: true, fullName: true } },
  decidedBy: { select: { id: true, fullName: true } },
  results: { include: { parameter: true } },
};
const BATCH_INCLUDE = {
  collection: {
    select: {
      receiptNo: true, collectedAt: true,
      producer: { select: { id: true, code: true, fullName: true } },
      field: { select: { id: true, code: true } },
      centre: { select: { code: true, name: true } },
    },
  },
  factoryReceipt: { select: { receivedKg: true, receivedAt: true } },
  inspections: { where: { subject: 'GREEN_LEAF' }, orderBy: { inspectedAt: 'desc' }, take: 1, include: INSPECTION_INCLUDE },
};

function inspectionOut(i) {
  if (!i) return null;
  return {
    _id: i.id, inspectionNo: i.inspectionNo, inspectedAt: i.inspectedAt, notes: i.notes,
    decision: i.decision, adjustedKg: num(i.adjustedKg), deductionPct: num(i.deductionPct), reason: i.decisionReason,
    inspector: i.inspector && { _id: i.inspector.id, fullName: i.inspector.fullName },
    decidedBy: i.decidedBy && { _id: i.decidedBy.id, fullName: i.decidedBy.fullName },
    decidedAt: i.decidedAt,
    results: (i.results ?? []).map((r) => ({
      parameter: { _id: r.parameter.id, code: r.parameter.code, version: r.parameter.version, name: r.parameter.name, unit: r.parameter.unitCode },
      value: num(r.value), withinStandard: r.withinStandard, withinAdjustment: r.withinAdjustment,
    })),
  };
}

function batchOut(b) {
  const c = b.collection;
  return {
    _id: b.id, batchCode: b.batchCode, status: b.status,
    netKg: num(b.netKg), receivedKg: num(b.factoryReceipt?.receivedKg) ?? null,
    acceptedKg: num(b.acceptedKg), availableKg: num(b.availableKg),
    receiptNo: c?.receiptNo, collectedAt: c?.collectedAt,
    producer: c?.producer && { _id: c.producer.id, code: c.producer.code, fullName: c.producer.fullName },
    field: c?.field && { _id: c.field.id, code: c.field.code },
    centre: c?.centre && { code: c.centre.code, name: c.centre.name },
    inspection: inspectionOut(b.inspections?.[0]),
  };
}

/** GET /leaf-quality/parameters */
export async function listParameters(req, res) {
  res.json({ items: (await activeLeafParameters()).map(paramOut) });
}

/** GET /leaf-quality/batches?status=PENDING|DECIDED|<BatchStatus>&q=&page=&limit= – oldest pending first. */
export async function listBatches(req, res) {
  const { page, limit, skip } = pageParams(req.query);
  const status = String(req.query.status ?? 'PENDING').toUpperCase();
  const where = {};
  if (status === 'PENDING') where.status = { in: DECIDABLE_STATUSES };
  else if (status === 'DECIDED') where.status = { in: DECIDED_STATUSES };
  else if (BATCH_STATUSES.includes(status)) where.status = status;
  else throw ApiError.badRequest('Validation failed', [{ field: 'status', message: 'Unknown status' }]);
  if (req.query.q) {
    const q = String(req.query.q).trim();
    where.OR = [
      { batchCode: icontains(q) },
      { collection: { receiptNo: icontains(q) } },
      { collection: { producer: { code: icontains(q) } } },
      { collection: { producer: { fullName: icontains(q) } } },
    ];
  }
  const orderBy = status === 'PENDING' ? { createdAt: 'asc' } : { updatedAt: 'desc' };
  const [items, total] = await Promise.all([
    prisma.greenLeafBatch.findMany({ where, include: BATCH_INCLUDE, orderBy, skip, take: limit }),
    prisma.greenLeafBatch.count({ where }),
  ]);
  res.json({ items: items.map(batchOut), total, page, limit });
}

/** GET /leaf-quality/batches/:id */
export async function getBatch(req, res) {
  assertUuid(req.params.id, 'Batch');
  const batch = await prisma.greenLeafBatch.findUnique({ where: { id: req.params.id }, include: BATCH_INCLUDE });
  if (!batch) throw ApiError.notFound('Batch not found');
  res.json(batchOut(batch));
}

async function assessOrFail(values, db = prisma) {
  const params = await activeLeafParameters(db);
  if (!params.length) throw ApiError.conflict('No approved leaf-quality parameters are in effect');
  const a = assessLeaf(params, values);
  if (a.errors.length) throw ApiError.badRequest('Validation failed', a.errors);
  return a;
}

/** POST /leaf-quality/assess { results } – the suggested decision, nothing is saved. */
export async function assess(req, res) {
  const a = await assessOrFail(req.body.results);
  res.json({
    decision: a.decision, deductionPct: a.deductionPct, findings: a.findings,
    results: a.results.map((r) => ({ parameterId: r.parameter.id, code: r.parameter.code, value: r.value,
      withinStandard: r.withinStandard, withinAdjustment: r.withinAdjustment })),
  });
}

/**
 * POST /leaf-quality/batches/:id/decision { results: { parameterId: value }, decision?, deductionPct?, reason?, notes? }
 * In ONE transaction: the batch moves to ACCEPTED / ADJUSTED / REJECTED (only if still undecided), the inspection
 * with its results is saved and the decision is audited.
 */
export async function decide(req, res) {
  assertUuid(req.params.id, 'Batch');
  const { results, decision: chosen, deductionPct: chosenPct, reason, notes } = req.body;

  const batch = await prisma.greenLeafBatch.findUnique({ where: { id: req.params.id }, include: { factoryReceipt: true } });
  if (!batch) throw ApiError.notFound('Batch not found');
  if (!DECIDABLE_STATUSES.includes(batch.status)) {
    throw ApiError.conflict(`Batch ${batch.batchCode} is already ${batch.status.toLowerCase()}`);
  }

  const a = await assessOrFail(results);
  const decision = chosen ?? a.decision;
  const overridden = decision !== a.decision;
  const fields = [];
  if (overridden && !reason) {
    fields.push({ field: 'reason', message: 'Give a reason for not following the suggested decision' });
  }
  let deductionPct = null;
  if (decision === 'ACCEPTED_WITH_ADJUSTMENT') {
    deductionPct = chosenPct ?? a.deductionPct;
    if (deductionPct === null || deductionPct === undefined) {
      fields.push({ field: 'deductionPct', message: 'Enter the deduction (%) for the adjustment' });
    }
  }
  if (fields.length) throw ApiError.badRequest('Validation failed', fields);

  // ACCEPTED_WITH_ADJUSTMENT and REJECTED need a reason (DB CHECK); default to what the readings showed.
  const decisionReason = reason
    ?? (decision === 'ACCEPTED' ? null : a.findings.join('; ') || null);
  if (decision !== 'ACCEPTED' && !decisionReason) {
    throw ApiError.badRequest('Validation failed', [{ field: 'reason', message: 'A reason is required for this decision' }]);
  }
  const baseKg = num(batch.factoryReceipt?.receivedKg) ?? num(batch.netKg);
  const acceptedKg = acceptedKgFor(decision, baseKg, deductionPct);
  const now = new Date();

  const inspection = await prisma.$transaction(async (tx) => {
    // Conditional update = row lock + "still undecided" check, so two officers can't both decide the batch.
    const moved = await tx.greenLeafBatch.updateMany({
      where: { id: batch.id, status: { in: DECIDABLE_STATUSES } },
      data: { status: BATCH_STATUS_FOR[decision], acceptedKg, availableKg: acceptedKg },
    });
    if (moved.count !== 1) throw ApiError.conflict(`Batch ${batch.batchCode} has already been decided`);

    const created = await tx.qualityInspection.create({
      data: {
        inspectionNo: formatInspectionNo(await nextSeq('QI', tx)),
        subject: 'GREEN_LEAF',
        greenLeafBatchId: batch.id,
        inspectorId: req.user.id,
        inspectedAt: now,
        notes: notes ?? null,
        decision,
        adjustedKg: decision === 'ACCEPTED_WITH_ADJUSTMENT' ? acceptedKg : null,
        deductionPct,
        decisionReason,
        decidedById: req.user.id,
        decidedAt: now,
        results: {
          create: a.results.map((r) => ({
            parameterId: r.parameter.id, value: r.value, withinStandard: r.withinStandard, withinAdjustment: r.withinAdjustment,
          })),
        },
      },
    });
    await audit({
      req, tx, action: 'LEAF_QUALITY_DECIDED', entityType: 'GreenLeafBatch', entityId: batch.id,
      oldValue: { status: batch.status },
      newValue: {
        batchCode: batch.batchCode, inspectionNo: created.inspectionNo, decision, suggested: a.decision, overridden,
        baseKg, acceptedKg, deductionPct, status: BATCH_STATUS_FOR[decision],
      },
      reason: decisionReason,
    });
    return created;
  }, TX_OPTIONS);

  const saved = await prisma.greenLeafBatch.findUnique({ where: { id: batch.id }, include: BATCH_INCLUDE });
  res.status(201).json({ ...batchOut(saved), suggested: { decision: a.decision, deductionPct: a.deductionPct }, inspectionId: inspection.id });
}
