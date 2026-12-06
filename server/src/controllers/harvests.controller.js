// Harvests – US-017 (ESPTSCMS-81): a farmer records a harvest for their own field, or a Leaf Collection
// Officer records it on the farmer's behalf. enteredBy shows who entered it.
import { prisma } from '../config/db.js';
import { ApiError } from '../middleware/errors.js';
import { assertOwnProducer } from '../middleware/auth.js';
import { localParts } from '../rules/codes.js';
import { roundKg } from '../rules/netWeight.js';
import { audit } from '../services/audit.js';
import { harvestOut } from '../serializers.js';
import { listHarvestsQuerySchema } from '../validation/schemas.js';

/** How far from today (Sri Lanka time) a harvest date may be: planned harvests ahead, late entries back. */
export const HARVEST_DAYS_AHEAD = 30;
export const HARVEST_DAYS_BACK = 365;

const DAY_MS = 24 * 60 * 60 * 1000;
const toDay = (iso) => new Date(`${iso}T00:00:00Z`);
const todayUtc = () => {
  const { year, month, day } = localParts();
  return toDay(`${year}-${month}-${day}`);
};

const INCLUDE = {
  field: { select: { id: true, code: true, division: true, producer: { select: { id: true, code: true, fullName: true, userId: true } } } },
  enteredBy: { select: { id: true, fullName: true } },
};

/** POST /harvests { fieldId, harvestDate, estimatedKg, notes? } */
export async function createHarvest(req, res) {
  const { fieldId, harvestDate, estimatedKg, notes } = req.body;

  const field = await prisma.field.findUnique({
    where: { id: fieldId }, include: { producer: { select: { id: true, code: true, verificationStatus: true } } },
  });
  if (!field) throw ApiError.badRequest('Validation failed', [{ field: 'fieldId', message: 'Field not found' }]);
  await assertOwnProducer(req, field.producerId); // FRM: only their own fields (403 otherwise)
  if (field.producer.verificationStatus === 'REJECTED') {
    throw ApiError.conflict('Cannot record harvests for a rejected producer');
  }
  if (field.status !== 'ACTIVE') {
    throw ApiError.badRequest('Validation failed', [{ field: 'fieldId', message: 'Field is inactive' }]);
  }

  const day = toDay(harvestDate);
  const diffDays = Math.round((day - todayUtc()) / DAY_MS);
  if (diffDays > HARVEST_DAYS_AHEAD) {
    throw ApiError.badRequest('Validation failed',
      [{ field: 'harvestDate', message: `Harvest date can be at most ${HARVEST_DAYS_AHEAD} days ahead` }]);
  }
  if (diffDays < -HARVEST_DAYS_BACK) {
    throw ApiError.badRequest('Validation failed',
      [{ field: 'harvestDate', message: `Harvest date can be at most ${HARVEST_DAYS_BACK} days in the past` }]);
  }

  const harvest = await prisma.$transaction(async (tx) => {
    const h = await tx.harvest.create({
      data: { fieldId, harvestDate: day, estimatedKg: roundKg(estimatedKg), notes: notes ?? null, enteredById: req.user.id },
      include: INCLUDE,
    });
    await audit({
      req, tx, action: 'HARVEST_RECORDED', entityType: 'Harvest', entityId: h.id,
      newValue: {
        producer: field.producer.code, field: field.code, harvestDate, estimatedKg: Number(h.estimatedKg),
        onBehalf: h.field.producer.userId !== req.user.id,
      },
    });
    return h;
  });
  res.status(201).json(harvestOut(harvest));
}

/** GET /harvests?producerId=&fieldId=&from=&to= – newest first. FRM only sees harvests on their own fields. */
export async function listHarvests(req, res) {
  const { producerId, fieldId, from, to, page, limit } = listHarvestsQuerySchema.parse(req.query);
  const fieldWhere = {};
  if (req.scope === 'own') fieldWhere.producer = { userId: req.user.id };
  if (producerId) fieldWhere.producerId = producerId;
  const where = { field: fieldWhere };
  if (fieldId) where.fieldId = fieldId;
  if (from || to) where.harvestDate = { ...(from ? { gte: toDay(from) } : {}), ...(to ? { lte: toDay(to) } : {}) };

  const [items, total, sum] = await Promise.all([
    prisma.harvest.findMany({
      where, include: INCLUDE, orderBy: [{ harvestDate: 'desc' }, { createdAt: 'desc' }], skip: (page - 1) * limit, take: limit,
    }),
    prisma.harvest.count({ where }),
    prisma.harvest.aggregate({ where, _sum: { estimatedKg: true } }),
  ]);
  res.json({
    items: items.map(harvestOut), total, page, limit, totalEstimatedKg: roundKg(Number(sum._sum.estimatedKg ?? 0)),
  });
}
