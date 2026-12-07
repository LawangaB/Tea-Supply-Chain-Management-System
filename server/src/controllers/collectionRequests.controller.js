// Collection requests and scheduling – US-019 (ESPTSCMS-19, ESPTSCMS-41).
//
// - A farmer (FRM, own producer) or a Leaf Collection Officer (COL, on the farmer's behalf) requests a collection:
//   REQUESTED, saved against the producer, visible to officers.
// - COL schedules it: date/time plus a route and/or an assigned officer -> SCHEDULED. With a transporter, a
//   TransportJob (COLLECTION, ASSIGNED) is created and linked. Rescheduling updates that job while it is still
//   ASSIGNED, or cancels it and creates a new one when the transporter changes.
// - TRN sees only the requests whose transport job is assigned to their own transporter.
// - Recording the collection with `requestId` (POST /collections) moves the request to COLLECTED.
// Every change runs in one transaction with its audit entry.
import { prisma } from '../config/db.js';
import { ApiError } from '../middleware/errors.js';
import { assertOwnProducer, ownProducerIds } from '../middleware/auth.js';
import { formatJobNo, formatRequestNo, localParts } from '../rules/codes.js';
import { roundKg } from '../rules/netWeight.js';
import { fromStatuses } from '../rules/transitions.js';
import { audit } from '../services/audit.js';
import { TX_OPTIONS } from '../services/collection.service.js';
import { nextSeq } from '../services/counter.js';
import { collectionRequestOut } from '../serializers.js';
import { listCollectionRequestsQuerySchema } from '../validation/schemas.js';
import { assertUuid, icontains } from './util.js';

/** A collection can be requested for today up to this many days ahead (Sri Lanka time). */
export const REQUEST_DAYS_AHEAD = 30;
/** Clock skew allowed when "now" is picked in the browser as the scheduled time. */
const PAST_TOLERANCE_MS = 5 * 60 * 1000;
export const OPEN_STATUSES = fromStatuses('collectionRequest', 'CANCELLED'); // REQUESTED, SCHEDULED

const DAY_MS = 24 * 60 * 60 * 1000;
const toDay = (iso) => new Date(`${iso}T00:00:00Z`);
const todayUtc = () => {
  const { year, month, day } = localParts();
  return toDay(`${year}-${month}-${day}`);
};

const PERSON = { select: { id: true, fullName: true } };
const INCLUDE = {
  producer: { select: { id: true, code: true, fullName: true, userId: true } },
  field: { select: { id: true, code: true, division: true } },
  harvest: { select: { id: true, harvestDate: true, estimatedKg: true } },
  requestedBy: PERSON,
  assignedOfficer: PERSON,
  scheduledBy: PERSON,
  route: { select: { id: true, code: true, name: true } },
  transportJob: { include: { transporter: { select: { id: true, code: true, name: true, userId: true } } } },
  collection: { select: { id: true, receiptNo: true } },
};

const invalid = (field, message) => ApiError.badRequest('Validation failed', [{ field, message }]);

/** 'own' scope: FRM -> requests of their producer; TRN -> requests whose job is assigned to their transporter (OR). */
const ownWhere = (req) => ({
  OR: [{ producer: { userId: req.user.id } }, { transportJob: { transporter: { userId: req.user.id } } }],
});
const isOwn = (req, r) => r.producer?.userId === req.user.id || r.transportJob?.transporter?.userId === req.user.id;

/** What an audit entry records about the schedule. */
const scheduleOf = (r) => ({
  status: r.status,
  scheduledAt: r.scheduledAt ? r.scheduledAt.toISOString() : null,
  route: r.route?.code ?? null,
  officer: r.assignedOfficer?.fullName ?? null,
  transporter: r.transportJob?.status === 'ASSIGNED' ? r.transportJob.transporter?.code ?? null : null,
  jobNo: r.transportJob?.jobNo ?? null,
});

/** GET /collection-requests?status=&producerId=&from=&to=&q=&page=&limit= */
export async function listRequests(req, res) {
  const { status, producerId, from, to, q, page, limit } = listCollectionRequestsQuerySchema.parse(req.query);
  const and = [];
  if (req.scope === 'own') and.push(ownWhere(req));
  if (status) and.push({ status });
  if (producerId) and.push({ producerId });
  if (from || to) and.push({ preferredDate: { ...(from ? { gte: toDay(from) } : {}), ...(to ? { lte: toDay(to) } : {}) } });
  if (q) {
    const term = icontains(q);
    and.push({ OR: [{ requestNo: term }, { producer: { OR: [{ code: term }, { fullName: term }] } }] });
  }
  const where = and.length ? { AND: and } : {};
  // Open requests: earliest preferred date first; scheduled: by collection time; closed: most recent first.
  const orderBy = status === 'SCHEDULED' ? [{ scheduledAt: 'asc' }, { requestNo: 'asc' }]
    : status === 'COLLECTED' || status === 'CANCELLED' ? [{ updatedAt: 'desc' }]
      : [{ preferredDate: 'asc' }, { createdAt: 'asc' }];

  const [items, total] = await Promise.all([
    prisma.collectionRequest.findMany({ where, include: INCLUDE, orderBy, skip: (page - 1) * limit, take: limit }),
    prisma.collectionRequest.count({ where }),
  ]);
  res.json({ items: items.map(collectionRequestOut), total, page, limit });
}

/** GET /collection-requests/:id – 403 outside the user's own scope. */
export async function getRequest(req, res) {
  assertUuid(req.params.id, 'Collection request');
  const r = await prisma.collectionRequest.findUnique({ where: { id: req.params.id }, include: INCLUDE });
  if (!r) throw ApiError.notFound('Collection request not found');
  if (req.scope === 'own' && !isOwn(req, r)) throw ApiError.forbidden();
  res.json(collectionRequestOut(r));
}

/** GET /collection-requests/options – choices for the schedule form. */
export async function scheduleOptions(req, res) {
  const [routes, officers, transporters] = await Promise.all([
    prisma.collectionRoute.findMany({
      where: { isActive: true }, include: { centre: { select: { code: true, name: true } } }, orderBy: { code: 'asc' },
    }),
    prisma.user.findMany({ where: { status: 'ACTIVE', roles: { has: 'COL' } }, select: { id: true, fullName: true }, orderBy: { fullName: 'asc' } }),
    prisma.transporter.findMany({ where: { isActive: true }, select: { id: true, code: true, name: true, companyName: true }, orderBy: { code: 'asc' } }),
  ]);
  res.json({
    routes: routes.map((r) => ({ _id: r.id, code: r.code, name: r.name, centre: { code: r.centre.code, name: r.centre.name } })),
    officers: officers.map((u) => ({ _id: u.id, fullName: u.fullName })),
    transporters: transporters.map((t) => ({ _id: t.id, code: t.code, name: t.name, companyName: t.companyName })),
  });
}

/** POST /collection-requests { producerId?, fieldId?, harvestId?, preferredDate, estimatedKg?, notes? } */
export async function createRequest(req, res) {
  const { harvestId, preferredDate, notes } = req.body;
  let { producerId, fieldId, estimatedKg } = req.body;

  // FRM: defaults to their own producer; anyone else's -> 403. COL must say which producer.
  if (!producerId) {
    const own = req.scope === 'own' ? await ownProducerIds(req) : [];
    if (own.length !== 1) throw invalid('producerId', 'Select the producer');
    [producerId] = own;
  }
  await assertOwnProducer(req, producerId);

  const producer = await prisma.producer.findUnique({ where: { id: producerId } });
  if (!producer) throw invalid('producerId', 'Producer not found');
  if (producer.verificationStatus !== 'VERIFIED') {
    throw new ApiError(409, 'PRODUCER_NOT_VERIFIED',
      `Producer ${producer.code} is ${producer.verificationStatus.toLowerCase()} — only verified producers can supply leaf`,
      [{ field: 'producerId', message: 'Producer is not verified' }]);
  }

  if (harvestId) {
    const harvest = await prisma.harvest.findUnique({ where: { id: harvestId }, include: { field: { select: { producerId: true } } } });
    if (!harvest || harvest.field.producerId !== producer.id) throw invalid('harvestId', 'Harvest does not belong to this producer');
    if (fieldId && fieldId !== harvest.fieldId) throw invalid('fieldId', 'Field does not match the harvest');
    fieldId = harvest.fieldId;
    estimatedKg = estimatedKg ?? Number(harvest.estimatedKg);
  }
  let field = null;
  if (fieldId) {
    field = await prisma.field.findFirst({ where: { id: fieldId, producerId: producer.id } });
    if (!field) throw invalid('fieldId', 'Field does not belong to this producer');
    if (field.status !== 'ACTIVE') throw invalid('fieldId', 'Field is inactive');
  }

  const diffDays = Math.round((toDay(preferredDate) - todayUtc()) / DAY_MS);
  if (diffDays < 0) throw invalid('preferredDate', 'Preferred date cannot be in the past');
  if (diffDays > REQUEST_DAYS_AHEAD) throw invalid('preferredDate', `Preferred date can be at most ${REQUEST_DAYS_AHEAD} days ahead`);

  const created = await prisma.$transaction(async (tx) => {
    // The counter row lock (nextSeq) serialises concurrent requests, so the duplicate check below sees any
    // request committed for the same harvest meanwhile.
    const requestNo = formatRequestNo(await nextSeq('CR', tx));
    if (harvestId) {
      const open = await tx.collectionRequest.findFirst({ where: { harvestId, status: { in: OPEN_STATUSES } }, select: { requestNo: true } });
      if (open) {
        throw ApiError.conflict(`This harvest already has an open collection request (${open.requestNo})`,
          [{ field: 'harvestId', message: `Already requested (${open.requestNo})` }]);
      }
    }
    const r = await tx.collectionRequest.create({
      data: {
        requestNo, producerId: producer.id, fieldId: fieldId ?? null, harvestId: harvestId ?? null, requestedById: req.user.id,
        preferredDate: toDay(preferredDate), estimatedKg: estimatedKg === undefined ? null : roundKg(estimatedKg),
        status: 'REQUESTED', notes: notes ?? null,
      },
      include: INCLUDE,
    });
    await audit({
      req, tx, action: 'COLLECTION_REQUESTED', entityType: 'CollectionRequest', entityId: r.id,
      newValue: {
        requestNo, producer: producer.code, field: field?.code ?? null, harvestId: harvestId ?? null, preferredDate,
        estimatedKg: r.estimatedKg === null ? null : Number(r.estimatedKg), onBehalf: producer.userId !== req.user.id,
      },
    });
    return r;
  }, TX_OPTIONS);
  res.status(201).json(collectionRequestOut(created));
}

/** POST /collection-requests/:id/schedule { scheduledAt, routeId?, assignedOfficerId?, transporterId?, notes? } */
export async function scheduleRequest(req, res) {
  assertUuid(req.params.id, 'Collection request');
  const { scheduledAt, routeId, assignedOfficerId, transporterId, notes } = req.body;
  if (scheduledAt.getTime() < Date.now() - PAST_TOLERANCE_MS) {
    throw invalid('scheduledAt', 'Collection date and time cannot be in the past');
  }

  const saved = await prisma.$transaction(async (tx) => {
    const r = await tx.collectionRequest.findUnique({ where: { id: req.params.id }, include: INCLUDE });
    if (!r) throw ApiError.notFound('Collection request not found');
    if (!OPEN_STATUSES.includes(r.status)) {
      throw ApiError.conflict(`Request ${r.requestNo} is ${r.status.toLowerCase()} and can no longer be scheduled`);
    }

    const fields = [];
    if (routeId) {
      const route = await tx.collectionRoute.findUnique({ where: { id: routeId } });
      if (!route || !route.isActive) fields.push({ field: 'routeId', message: 'Select an active route' });
    }
    if (assignedOfficerId) {
      const officer = await tx.user.findFirst({ where: { id: assignedOfficerId, status: 'ACTIVE', roles: { has: 'COL' } } });
      if (!officer) fields.push({ field: 'assignedOfficerId', message: 'Select an active collection officer' });
    }
    if (transporterId) {
      const transporter = await tx.transporter.findFirst({ where: { id: transporterId, isActive: true } });
      if (!transporter) fields.push({ field: 'transporterId', message: 'Select an active transporter' });
    }
    if (fields.length) throw ApiError.badRequest('Validation failed', fields);

    const oldJob = r.transportJob;
    if (oldJob && !['ASSIGNED', 'CANCELLED'].includes(oldJob.status)) {
      throw ApiError.conflict(`Transport job ${oldJob.jobNo} is already ${oldJob.status.toLowerCase().replace('_', ' ')}; the collection can no longer be rescheduled`);
    }

    // Conditional update (same status and version as read): two officers scheduling at once -> the second gets 409.
    const { count } = await tx.collectionRequest.updateMany({
      where: { id: r.id, status: r.status, updatedAt: r.updatedAt },
      data: { status: 'SCHEDULED', scheduledAt, routeId: routeId ?? null, assignedOfficerId: assignedOfficerId ?? null, scheduledById: req.user.id },
    });
    if (count !== 1) throw ApiError.conflict(`Request ${r.requestNo} was changed meanwhile. Reload and try again.`);

    // Transport job: keep (new time) while the same transporter has it ASSIGNED, otherwise cancel and re-create.
    let job = oldJob?.status === 'ASSIGNED' ? oldJob : null;
    let cancelledJob = null;
    if (job && job.transporterId !== transporterId) {
      await tx.transportJob.updateMany({ where: { id: job.id, status: 'ASSIGNED' }, data: { status: 'CANCELLED' } });
      cancelledJob = job.jobNo;
      job = null;
    }
    if (transporterId) {
      job = job
        ? await tx.transportJob.update({ where: { id: job.id }, data: { scheduledAt } })
        : await tx.transportJob.create({
          data: {
            jobNo: formatJobNo(await nextSeq('TJ', tx)), type: 'COLLECTION', status: 'ASSIGNED',
            transporterId, assignedById: req.user.id, scheduledAt,
          },
        });
    }
    const after = await tx.collectionRequest.update({ where: { id: r.id }, data: { transportJobId: job?.id ?? null }, include: INCLUDE });

    await audit({
      req, tx, action: r.status === 'SCHEDULED' ? 'COLLECTION_RESCHEDULED' : 'COLLECTION_SCHEDULED',
      entityType: 'CollectionRequest', entityId: r.id,
      oldValue: { requestNo: r.requestNo, ...scheduleOf(r) },
      newValue: { requestNo: r.requestNo, ...scheduleOf(after), cancelledJob, notes: notes ?? null },
    });
    return after;
  }, TX_OPTIONS);
  res.json(collectionRequestOut(saved));
}

/** POST /collection-requests/:id/cancel { reason } – FRM: own and still REQUESTED; COL: REQUESTED or SCHEDULED. */
export async function cancelRequest(req, res) {
  assertUuid(req.params.id, 'Collection request');
  const { reason } = req.body;
  const saved = await prisma.$transaction(async (tx) => {
    const r = await tx.collectionRequest.findUnique({ where: { id: req.params.id }, include: INCLUDE });
    if (!r) throw ApiError.notFound('Collection request not found');
    await assertOwnProducer(req, r.producerId);

    const allowed = req.scope === 'own' ? ['REQUESTED'] : OPEN_STATUSES;
    if (!allowed.includes(r.status)) {
      throw ApiError.conflict(r.status === 'SCHEDULED'
        ? `Request ${r.requestNo} is already scheduled. Ask the collection officer to cancel it.`
        : `Request ${r.requestNo} is ${r.status.toLowerCase()} and cannot be cancelled`);
    }
    const { count } = await tx.collectionRequest.updateMany({
      where: { id: r.id, status: { in: allowed } },
      data: { status: 'CANCELLED', cancelReason: reason },
    });
    if (count !== 1) throw ApiError.conflict(`Request ${r.requestNo} was changed meanwhile. Reload and try again.`);

    let cancelledJob = null;
    if (r.transportJob?.status === 'ASSIGNED') {
      await tx.transportJob.updateMany({ where: { id: r.transportJob.id, status: 'ASSIGNED' }, data: { status: 'CANCELLED' } });
      cancelledJob = r.transportJob.jobNo;
    }
    await audit({
      req, tx, action: 'COLLECTION_REQUEST_CANCELLED', entityType: 'CollectionRequest', entityId: r.id, reason,
      oldValue: { requestNo: r.requestNo, ...scheduleOf(r) },
      newValue: { requestNo: r.requestNo, status: 'CANCELLED', cancelledJob },
    });
    return tx.collectionRequest.findUnique({ where: { id: r.id }, include: INCLUDE });
  }, TX_OPTIONS);
  res.json(collectionRequestOut(saved));
}
