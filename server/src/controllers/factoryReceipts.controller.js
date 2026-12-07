// Factory receipt of green-leaf batches – US-023 (ESPTSCMS-21, ESPTSCMS-45).
//
// - A Factory Officer (FAC) sees the batches that are IN_TRANSIT and confirms each one with the weight received at
//   the factory. In one transaction: the batch moves IN_TRANSIT -> RECEIVED (conditional update = race guard), a
//   FactoryReceipt stores the received weight, the discrepancy against the collected net weight and the ACTIVE
//   RECEIPT_WEIGHT tolerance version used, and an audit entry is written.
// - A discrepancy beyond that tolerance flags the receipt (reviewStatus PENDING). Management (MGT) resolves it
//   with a required note (RESOLVED), also audited.
// - Without an ACTIVE RECEIPT_WEIGHT tolerance nothing can be received (409, batch unchanged).
import { prisma } from '../config/db.js';
import { ApiError } from '../middleware/errors.js';
import { assessReceipt, toleranceText } from '../rules/factoryReceipt.js';
import { roundKg } from '../rules/netWeight.js';
import { canTransition, fromStatuses } from '../rules/transitions.js';
import { audit } from '../services/audit.js';
import { TX_OPTIONS } from '../services/collection.service.js';
import { factoryReceiptOut, incomingBatchOut, toleranceOut } from '../serializers.js';
import { listFactoryReceiptsQuerySchema, listIncomingBatchesQuerySchema } from '../validation/schemas.js';
import { assertUuid, icontains } from './util.js';

const PERSON = { select: { id: true, fullName: true } };
const BATCH_INCLUDE = {
  collection: {
    select: {
      receiptNo: true,
      collectedAt: true,
      producer: { select: { id: true, code: true, fullName: true } },
      field: { select: { id: true, code: true } },
      centre: { select: { code: true, name: true } },
    },
  },
};
const RECEIPT_INCLUDE = {
  batch: { include: BATCH_INCLUDE },
  factory: { select: { id: true, code: true, name: true } },
  tolerance: true,
  receivedBy: PERSON,
  reviewedBy: PERSON,
};

const invalid = (field, message) => ApiError.badRequest('Validation failed', [{ field, message }]);

/** The RECEIPT_WEIGHT tolerance in force: ACTIVE, already effective, highest version. */
export function activeReceiptTolerance(db = prisma, now = new Date()) {
  return db.tolerance.findFirst({
    where: {
      type: 'RECEIPT_WEIGHT',
      status: 'ACTIVE',
      OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: now } }],
    },
    orderBy: { version: 'desc' },
  });
}

const batchSearch = (q) => {
  const term = icontains(q);
  return {
    OR: [
      { batchCode: term },
      { collection: { receiptNo: term } },
      { collection: { producer: { OR: [{ code: term }, { fullName: term }] } } },
    ],
  };
};

/** GET /factory-receipts/incoming – batches on their way to the factory, oldest collection first. */
export async function listIncoming(req, res) {
  const { q, page, limit } = listIncomingBatchesQuerySchema.parse(req.query);
  const where = { status: 'IN_TRANSIT', ...(q ? batchSearch(q) : {}) };
  const [items, total] = await Promise.all([
    prisma.greenLeafBatch.findMany({
      where, include: BATCH_INCLUDE, orderBy: [{ createdAt: 'asc' }, { batchCode: 'asc' }],
      skip: (page - 1) * limit, take: limit,
    }),
    prisma.greenLeafBatch.count({ where }),
  ]);
  res.json({ items: items.map(incomingBatchOut), total, page, limit });
}

/** GET /factory-receipts/options – active factories and the tolerance the confirm form checks against. */
export async function receiptOptions(req, res) {
  const [factories, tolerance] = await Promise.all([
    prisma.factory.findMany({ where: { isActive: true }, select: { id: true, code: true, name: true }, orderBy: { code: 'asc' } }),
    activeReceiptTolerance(),
  ]);
  res.json({
    factories: factories.map((f) => ({ _id: f.id, code: f.code, name: f.name })),
    tolerance: toleranceOut(tolerance),
  });
}

/** Factory the batch is received at: the one given, or the only active factory. */
async function resolveFactory(tx, factoryId) {
  if (factoryId) {
    const f = await tx.factory.findUnique({ where: { id: factoryId } });
    if (!f || !f.isActive) throw invalid('factoryId', 'Select an active factory');
    return f;
  }
  const active = await tx.factory.findMany({ where: { isActive: true }, take: 2 });
  if (active.length === 0) throw ApiError.conflict('No active factory is configured');
  if (active.length > 1) throw invalid('factoryId', 'Select the factory');
  return active[0];
}

/** POST /factory-receipts/incoming/:batchId – FAC confirms the weight received at the factory. */
export async function confirmReceipt(req, res) {
  assertUuid(req.params.batchId, 'Batch');
  const { factoryId, note } = req.body;
  const receivedKg = roundKg(req.body.receivedKg);
  if (receivedKg <= 0) throw invalid('receivedKg', 'Received weight must be greater than 0');

  const saved = await prisma.$transaction(async (tx) => {
    const batch = await tx.greenLeafBatch.findUnique({ where: { id: req.params.batchId }, include: BATCH_INCLUDE });
    if (!batch) throw ApiError.notFound('Batch not found');
    if (!canTransition('greenLeafBatch', batch.status, 'RECEIVED')) {
      throw ApiError.conflict(`Batch ${batch.batchCode} is ${batch.status}; only IN_TRANSIT batches can be received`);
    }

    const tolerance = await activeReceiptTolerance(tx);
    if (!tolerance) throw new ApiError(409, 'NO_ACTIVE_TOLERANCE', 'No active receipt weight tolerance is configured; ask Management to set one');
    const factory = await resolveFactory(tx, factoryId);

    const result = assessReceipt(batch.netKg, receivedKg, tolerance);

    // Race guard: only one confirmation can move the batch out of IN_TRANSIT.
    const moved = await tx.greenLeafBatch.updateMany({
      where: { id: batch.id, status: { in: fromStatuses('greenLeafBatch', 'RECEIVED') } }, data: { status: 'RECEIVED' },
    });
    if (moved.count === 0) throw ApiError.conflict(`Batch ${batch.batchCode} has already been received`);

    const receipt = await tx.factoryReceipt.create({
      data: {
        batchId: batch.id,
        factoryId: factory.id,
        receivedKg,
        discrepancyKg: result.discrepancyKg,
        discrepancyPct: result.discrepancyPct,
        toleranceId: tolerance.id,
        isFlagged: result.isFlagged,
        reviewStatus: result.reviewStatus,
        receivedById: req.user.id,
      },
      include: RECEIPT_INCLUDE,
    });

    await audit({
      req, tx, action: 'FACTORY_RECEIPT_CONFIRMED', entityType: 'FactoryReceipt', entityId: receipt.id,
      oldValue: { batchCode: batch.batchCode, status: 'IN_TRANSIT', netKg: Number(batch.netKg) },
      newValue: {
        batchCode: batch.batchCode, status: 'RECEIVED', factory: factory.code, receivedKg,
        discrepancyKg: result.discrepancyKg, discrepancyPct: result.discrepancyPct,
        tolerance: { version: tolerance.version, value: Number(tolerance.value), isPercent: tolerance.isPercent },
        isFlagged: result.isFlagged, reviewStatus: result.reviewStatus,
      },
      reason: note ?? (result.isFlagged ? `Discrepancy outside the ${toleranceText(tolerance)} tolerance` : null),
    });
    return receipt;
  }, TX_OPTIONS);

  res.status(201).json(factoryReceiptOut(saved));
}

/** GET /factory-receipts – receipts; ?reviewStatus=PENDING is the Management review queue (oldest first). */
export async function listReceipts(req, res) {
  const { reviewStatus, flagged, q, page, limit } = listFactoryReceiptsQuerySchema.parse(req.query);
  const and = [];
  if (reviewStatus) and.push({ reviewStatus });
  if (flagged) and.push({ isFlagged: flagged === 'true' });
  if (q) and.push({ batch: batchSearch(q) });
  const where = and.length ? { AND: and } : {};
  const orderBy = reviewStatus === 'PENDING' ? [{ receivedAt: 'asc' }] : [{ receivedAt: 'desc' }];
  const [items, total] = await Promise.all([
    prisma.factoryReceipt.findMany({ where, include: RECEIPT_INCLUDE, orderBy, skip: (page - 1) * limit, take: limit }),
    prisma.factoryReceipt.count({ where }),
  ]);
  res.json({ items: items.map(factoryReceiptOut), total, page, limit });
}

/** POST /factory-receipts/:id/resolve – MGT resolves a flagged receipt with a note. */
export async function resolveReceipt(req, res) {
  assertUuid(req.params.id, 'Factory receipt');
  const { note } = req.body;

  const saved = await prisma.$transaction(async (tx) => {
    const r = await tx.factoryReceipt.findUnique({ where: { id: req.params.id }, include: { batch: { select: { batchCode: true } } } });
    if (!r) throw ApiError.notFound('Factory receipt not found');
    if (!canTransition('receiptReview', r.reviewStatus, 'RESOLVED')) {
      throw ApiError.conflict(r.reviewStatus === 'RESOLVED'
        ? 'This receipt has already been resolved'
        : 'This receipt is within tolerance and needs no review');
    }
    const reviewedAt = new Date();
    const updated = await tx.factoryReceipt.updateMany({
      where: { id: r.id, reviewStatus: { in: fromStatuses('receiptReview', 'RESOLVED') } },
      data: { reviewStatus: 'RESOLVED', reviewNote: note, reviewedById: req.user.id, reviewedAt },
    });
    if (updated.count === 0) throw ApiError.conflict('This receipt has already been resolved');

    await audit({
      req, tx, action: 'FACTORY_RECEIPT_RESOLVED', entityType: 'FactoryReceipt', entityId: r.id,
      oldValue: { batchCode: r.batch.batchCode, reviewStatus: 'PENDING' },
      newValue: {
        batchCode: r.batch.batchCode, reviewStatus: 'RESOLVED', receivedKg: Number(r.receivedKg),
        discrepancyKg: Number(r.discrepancyKg), discrepancyPct: r.discrepancyPct === null ? null : Number(r.discrepancyPct),
      },
      reason: note,
    });
    return tx.factoryReceipt.findUnique({ where: { id: r.id }, include: RECEIPT_INCLUDE });
  }, TX_OPTIONS);

  res.json(factoryReceiptOut(saved));
}
