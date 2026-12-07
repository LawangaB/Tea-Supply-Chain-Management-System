/**
 * ESPTSCMS-140: allowed status transitions (pure, no database).
 *
 * One table per record type: TRANSITIONS[machine][from] = the statuses it may move to. The flows are the
 * ones documented in prisma/schema.prisma; every status in a machine is a value of the matching enum (a test
 * checks this). Services still do the move as a conditional update inside their transaction
 * (`updateMany({ where: { id, status: { in: fromStatuses(machine, to) } } })`), so two users acting on the
 * same record at once cannot both win; these rules only decide which moves exist.
 */
import {
  APPROVAL_STATUSES,
  BATCH_STATUSES,
  COLLECTION_REQUEST_STATUSES,
  FARMER_PAYMENT_STATUSES,
  PRICE_STATUSES,
  RECEIPT_REVIEW_STATUSES,
  VERIFICATION_STATUSES,
} from './enums.js';

export const TRANSITIONS = Object.freeze({
  /** Green-leaf batch: IN_TRANSIT -> RECEIVED (factory, US-023) -> ACCEPTED | ADJUSTED | REJECTED (QO, US-025)
   *  -> CONSUMED (processing). QO may also decide a batch still IN_TRANSIT while factory receipt is optional. */
  greenLeafBatch: {
    IN_TRANSIT: ['RECEIVED', 'ACCEPTED', 'ADJUSTED', 'REJECTED'],
    RECEIVED: ['ACCEPTED', 'ADJUSTED', 'REJECTED'],
    ACCEPTED: ['CONSUMED'],
    ADJUSTED: ['CONSUMED'],
    REJECTED: [],
    CONSUMED: [],
  },
  /** Collection request (US-019): requested -> scheduled (may be rescheduled) -> collected; cancel while open. */
  collectionRequest: {
    REQUESTED: ['SCHEDULED', 'COLLECTED', 'CANCELLED'],
    SCHEDULED: ['SCHEDULED', 'COLLECTED', 'CANCELLED'],
    COLLECTED: [],
    CANCELLED: [],
  },
  /** Producer verification (US-015): Management verifies or rejects a pending producer, once. */
  producerVerification: {
    PENDING: ['VERIFIED', 'REJECTED'],
    VERIFIED: [],
    REJECTED: [],
  },
  /** Factory receipt weight review (US-023): only a flagged (PENDING) receipt is reviewed. */
  receiptReview: {
    NOT_REQUIRED: [],
    PENDING: ['RESOLVED'],
    RESOLVED: [],
  },
  /** Versioned master data and rules (US-007, US-027, US-060): draft -> Management approves or rejects;
   *  an approved version is retired when a newer one is approved. */
  approval: {
    DRAFT: ['ACTIVE', 'REJECTED'],
    ACTIVE: ['RETIRED'],
    REJECTED: [],
    RETIRED: [],
  },
  /** Price versions (US-057..059): same idea, with APPROVED instead of ACTIVE. */
  priceVersion: {
    DRAFT: ['APPROVED', 'REJECTED'],
    APPROVED: ['RETIRED'],
    RETIRED: [],
    REJECTED: [],
  },
  /** Farmer payment (US-061..064): PREPARED -> APPROVED | REJECTED; APPROVED -> PAID. */
  farmerPayment: {
    PREPARED: ['APPROVED', 'REJECTED'],
    APPROVED: ['PAID'],
    REJECTED: [],
    PAID: [],
  },
});

/** The enum each machine's statuses belong to. */
export const MACHINE_ENUMS = Object.freeze({
  greenLeafBatch: BATCH_STATUSES,
  collectionRequest: COLLECTION_REQUEST_STATUSES,
  producerVerification: VERIFICATION_STATUSES,
  receiptReview: RECEIPT_REVIEW_STATUSES,
  approval: APPROVAL_STATUSES,
  priceVersion: PRICE_STATUSES,
  farmerPayment: FARMER_PAYMENT_STATUSES,
});

function machineOf(name) {
  const machine = TRANSITIONS[name];
  if (!machine) throw new Error(`Unknown status machine: ${name}`);
  return machine;
}

function checkStatus(name, status) {
  if (!(status in machineOf(name))) throw new Error(`Unknown ${name} status: ${status}`);
}

/** True when a record in status `from` may move to `to`. Throws on an unknown machine or status (a bug). */
export function canTransition(name, from, to) {
  checkStatus(name, from);
  checkStatus(name, to);
  return machineOf(name)[from].includes(to);
}

/** Statuses a record may move to from `from`. */
export function nextStatuses(name, from) {
  checkStatus(name, from);
  return [...machineOf(name)[from]];
}

/** Statuses from which a record may move to `to`, in enum order: use it in the WHERE of a conditional update. */
export function fromStatuses(name, to) {
  checkStatus(name, to);
  return Object.entries(machineOf(name))
    .filter(([, next]) => next.includes(to))
    .map(([from]) => from);
}

/** True when nothing can happen to a record in this status any more. */
export function isFinal(name, status) {
  return nextStatuses(name, status).length === 0;
}

/** Thrown by assertTransition; services turn it into a 409 Conflict. */
export class TransitionError extends Error {
  constructor(name, from, to) {
    super(`Cannot change ${name} status from ${from} to ${to}`);
    this.name = 'TransitionError';
    this.machine = name;
    this.from = from;
    this.to = to;
  }
}

/** Throws TransitionError when the move is not allowed. */
export function assertTransition(name, from, to) {
  if (!canTransition(name, from, to)) throw new TransitionError(name, from, to);
}
