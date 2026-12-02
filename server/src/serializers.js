/**
 * Turn Prisma rows into the JSON shapes the API has always returned (Mongo-era shapes):
 * `id` → `_id`, Decimal → number, FK columns under their old names (centreId → centre, …),
 * GPS as a nested { lat, lng } object (left out when not set). The client depends on these shapes.
 */

/** Decimal / number / null → number / null. */
export const num = (v) => (v === null || v === undefined ? v : Number(v));

const ref = (included, fkValue, out) => (included ? out(included) : (fkValue ?? null));
const pickRef = (r) => r && { _id: r.id, ...Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'id')) };

export function centreOut(c) {
  return c && { _id: c.id, code: c.code, name: c.name, district: c.district };
}

export function orgOut(o) {
  return o && { _id: o.id, regNo: o.regNo, name: o.name };
}

export function userOut(u) {
  if (!u) return u;
  const { id, passwordHash, ...rest } = u; // eslint-disable-line no-unused-vars
  return { _id: id, ...rest };
}

export function fieldOut(f) {
  if (!f) return f;
  const { id, producerId, gpsLat, gpsLng, areaHa, producer, ...rest } = f; // eslint-disable-line no-unused-vars
  return {
    _id: id,
    code: rest.code,
    producer: producerId,
    division: rest.division,
    areaHa: num(areaHa),
    variety: rest.variety,
    ...(gpsLat !== null && gpsLat !== undefined ? { gps: { lat: gpsLat, lng: gpsLng } } : {}),
    status: rest.status,
    createdAt: rest.createdAt,
    updatedAt: rest.updatedAt,
  };
}

/** Prisma @db.Date (UTC midnight) -> 'YYYY-MM-DD'. */
export const dayOut = (d) => (d ? new Date(d).toISOString().slice(0, 10) : d);

/** US-017 harvest. `enteredBy` + `onBehalf` show whether an officer recorded it for the farmer. */
export function harvestOut(h) {
  if (!h) return h;
  return {
    _id: h.id,
    harvestDate: dayOut(h.harvestDate),
    estimatedKg: num(h.estimatedKg),
    notes: h.notes,
    field: h.field ? { _id: h.field.id, code: h.field.code, division: h.field.division } : h.fieldId,
    producer: h.field?.producer
      ? { _id: h.field.producer.id, code: h.field.producer.code, fullName: h.field.producer.fullName }
      : undefined,
    enteredBy: h.enteredBy ? { _id: h.enteredBy.id, fullName: h.enteredBy.fullName } : h.enteredById,
    onBehalf: h.field?.producer ? h.field.producer.userId !== h.enteredById : undefined,
    createdAt: h.createdAt,
  };
}

/** Producer with whatever relations were included (centre, org, registeredBy, verifiedBy). */
export function producerOut(p) {
  if (!p) return p;
  return {
    _id: p.id,
    code: p.code,
    type: p.type,
    fullName: p.fullName,
    nicOrRegNo: p.nicOrRegNo,
    phone: p.phone,
    address: p.address,
    centre: ref(p.centre, p.centreId, centreOut),
    org: ref(p.org, p.orgId, orgOut),
    user: p.userId ?? null,
    verificationStatus: p.verificationStatus,
    rejectionReason: p.rejectionReason,
    registeredBy: ref(p.registeredBy, p.registeredById, pickRef),
    verifiedBy: ref(p.verifiedBy, p.verifiedById, pickRef),
    verifiedAt: p.verifiedAt,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

const person = (u) => (u ? { _id: u.id, fullName: u.fullName } : null);

/** US-019 collection request with its producer, field, harvest, schedule and transport job (whatever was included). */
export function collectionRequestOut(r) {
  if (!r) return r;
  const job = r.transportJob;
  return {
    _id: r.id,
    requestNo: r.requestNo,
    status: r.status,
    preferredDate: dayOut(r.preferredDate),
    estimatedKg: num(r.estimatedKg) ?? null,
    notes: r.notes,
    producer: r.producer ? { _id: r.producer.id, code: r.producer.code, fullName: r.producer.fullName } : r.producerId,
    field: r.field ? { _id: r.field.id, code: r.field.code, division: r.field.division } : (r.fieldId ?? null),
    harvest: r.harvest
      ? { _id: r.harvest.id, harvestDate: dayOut(r.harvest.harvestDate), estimatedKg: num(r.harvest.estimatedKg) }
      : (r.harvestId ?? null),
    requestedBy: r.requestedBy ? person(r.requestedBy) : r.requestedById,
    scheduledAt: r.scheduledAt,
    route: r.route ? { _id: r.route.id, code: r.route.code, name: r.route.name } : (r.routeId ?? null),
    officer: r.assignedOfficer ? person(r.assignedOfficer) : (r.assignedOfficerId ?? null),
    scheduledBy: r.scheduledBy ? person(r.scheduledBy) : (r.scheduledById ?? null),
    transportJob: job
      ? {
        _id: job.id, jobNo: job.jobNo, status: job.status, scheduledAt: job.scheduledAt,
        transporter: job.transporter ? { _id: job.transporter.id, code: job.transporter.code, name: job.transporter.name } : job.transporterId,
      }
      : (r.transportJobId ?? null),
    collection: r.collection ? { _id: r.collection.id, receiptNo: r.collection.receiptNo } : null,
    cancelReason: r.cancelReason,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

// US-023 (ESPTSCMS-21)
const brief = (u) => (u ? { _id: u.id, fullName: u.fullName } : null);
const producerBrief = (p) => (p ? { _id: p.id, code: p.code, fullName: p.fullName } : null);

/** A green-leaf batch waiting at (or arriving at) the factory, with what the receiving page needs. */
export function incomingBatchOut(b) {
  if (!b) return b;
  const c = b.collection;
  return {
    _id: b.id,
    batchCode: b.batchCode,
    status: b.status,
    netKg: num(b.netKg),
    receiptNo: c?.receiptNo ?? null,
    collectedAt: c?.collectedAt ?? null,
    producer: producerBrief(c?.producer),
    field: c?.field ? { _id: c.field.id, code: c.field.code } : null,
    centre: c?.centre ? { code: c.centre.code, name: c.centre.name } : null,
  };
}

export function toleranceOut(t) {
  return t ? { _id: t.id, type: t.type, version: t.version, value: num(t.value), isPercent: t.isPercent } : null;
}

/** US-023 factory receipt with its batch, factory, tolerance version and review. */
export function factoryReceiptOut(r) {
  if (!r) return r;
  return {
    _id: r.id,
    batch: r.batch ? incomingBatchOut(r.batch) : r.batchId,
    factory: r.factory ? { _id: r.factory.id, code: r.factory.code, name: r.factory.name } : r.factoryId,
    receivedKg: num(r.receivedKg),
    discrepancyKg: num(r.discrepancyKg),
    discrepancyPct: num(r.discrepancyPct) ?? null,
    tolerance: r.tolerance ? toleranceOut(r.tolerance) : (r.toleranceId ?? null),
    isFlagged: r.isFlagged,
    reviewStatus: r.reviewStatus,
    reviewNote: r.reviewNote ?? null,
    reviewedBy: r.reviewedBy ? brief(r.reviewedBy) : (r.reviewedById ?? null),
    reviewedAt: r.reviewedAt ?? null,
    receivedBy: r.receivedBy ? brief(r.receivedBy) : r.receivedById,
    receivedAt: r.receivedAt,
  };
}
