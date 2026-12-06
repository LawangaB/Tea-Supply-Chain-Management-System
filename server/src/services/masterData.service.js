// Master data with draft -> Management approval – US-007 (ESPTSCMS-73).
//
// ONE generic service for every versioned master-data type (grades, finished-tea inspection parameters,
// tolerances). Green-leaf parameters have their own flow (US-027, leafQualityConfig.controller.js). Units have no status column: listed, and added directly by MGT.
//
// Rules (docs/DATABASE.md "Versioned rules"):
// - Rows are versioned by their key (`code`, or `type` for tolerances). A new key starts at version 1 as DRAFT;
//   changing an existing key creates a NEW row (version = max + 1) as DRAFT. The values of an ACTIVE or RETIRED
//   row are never updated, so results that reference a version (InspectionResult.parameterId,
//   FactoryReceipt.toleranceId, ...) keep meaning what they meant.
// - Only one open DRAFT per key. A DRAFT can be edited only while DRAFT, by its creator or any QO.
// - Approve (MGT, not the draft's creator): DRAFT -> ACTIVE from `effectiveFrom` (default now, may be future).
//   If it is effective now, older ACTIVE versions of the key become RETIRED in the same transaction.
// - Reject (MGT): DRAFT -> REJECTED with a reason.
// - getEffective(type, key, at) = the ACTIVE version with the latest effectiveFrom <= at; DRAFTs never count.
import { prisma } from '../config/db.js';
import { ApiError } from '../middleware/errors.js';
import { TOLERANCE_TYPES } from '../rules/enums.js';
import { num } from '../serializers.js';
import { audit } from './audit.js';
import { TX_OPTIONS } from './collection.service.js';

/** Clock skew allowed when an approver picks "now" as the effective date in the browser. */
const PAST_TOLERANCE_MS = 5 * 60 * 1000;

const PERSON = { select: { id: true, fullName: true } };

const VALUE_FIELDS = {
  grade: ['name', 'description', 'sortOrder'],
  parameter: ['name', 'unitCode', 'allowedMin', 'allowedMax', 'standardMin', 'standardMax', 'adjustmentMin',
    'adjustmentMax', 'deductionPct', 'isRequired'],
  tolerance: ['value', 'isPercent', 'description'],
};
const DECIMALS = new Set(['allowedMin', 'allowedMax', 'standardMin', 'standardMax', 'adjustmentMin', 'adjustmentMax',
  'deductionPct', 'value']);

/**
 * The master-data types served under /master-data/:type.
 * model = Prisma delegate, key = the versioned business key, fixed = column values implied by the type.
 */
export const MASTER_TYPES = {
  grades: { model: 'teaGrade', entity: 'TeaGrade', key: 'code', label: 'Tea grade', values: VALUE_FIELDS.grade, fixed: {} },
  // Green-leaf parameters are NOT served here: they have their own draft -> approve flow with the leaf-quality
  // rules (US-027, /leaf-quality/parameters, leafquality:configure / leafquality:approve), so there is one place
  // to change the rules that incoming-leaf decisions use.
  'tea-parameters': {
    model: 'inspectionParameter', entity: 'InspectionParameter', key: 'code', label: 'Finished-tea parameter',
    values: VALUE_FIELDS.parameter, fixed: { subject: 'FINISHED_TEA' },
  },
  tolerances: { model: 'tolerance', entity: 'Tolerance', key: 'type', label: 'Tolerance', values: VALUE_FIELDS.tolerance, fixed: {} },
  units: { model: 'unit', entity: 'Unit', key: 'code', label: 'Unit', simple: true },
};

export function masterType(type) {
  const t = MASTER_TYPES[type];
  if (!t) throw ApiError.notFound(`Unknown master-data type "${type}"`);
  return { name: type, ...t };
}

const db = (t, client = prisma) => client[t.model];

/** Row -> API shape: `_id`, Decimals as numbers, people as { _id, fullName }. */
export function masterOut(row, t) {
  if (!row) return row;
  if (t.simple) return { _id: row.code, code: row.code, name: row.name };
  const out = { _id: row.id, code: row[t.key] };
  for (const [k, v] of Object.entries(row)) {
    if (k === 'id' || k === 'createdBy' || k === 'approvedBy') continue;
    out[k] = DECIMALS.has(k) ? num(v) : v;
  }
  out.createdBy = row.createdBy ? { _id: row.createdBy.id, fullName: row.createdBy.fullName } : row.createdById;
  out.approvedBy = row.approvedBy ? { _id: row.approvedBy.id, fullName: row.approvedBy.fullName } : (row.approvedById ?? null);
  return out;
}

/** Only the value columns (for audit old/new values). */
const valuesOf = (row, t) => Object.fromEntries(t.values.map((k) => [k, DECIMALS.has(k) ? num(row[k]) : row[k] ?? null]));

/** Which rows are in force now: per key, the ACTIVE row with the latest effectiveFrom <= now. */
function effectiveIds(rows, t, at = new Date()) {
  const best = new Map();
  for (const r of rows) {
    if (r.status !== 'ACTIVE' || !r.effectiveFrom || r.effectiveFrom > at) continue;
    const cur = best.get(r[t.key]);
    if (!cur || r.effectiveFrom > cur.effectiveFrom || (+r.effectiveFrom === +cur.effectiveFrom && r.version > cur.version)) {
      best.set(r[t.key], r);
    }
  }
  return new Set([...best.values()].map((r) => r.id));
}

const withFlags = (rows, t) => {
  const eff = effectiveIds(rows, t);
  return rows.map((r) => ({ ...masterOut(r, t), isEffective: eff.has(r.id) }));
};

/**
 * GET /master-data/:type?status=&code=&q= – every version (newest first within a key).
 * `isEffective` marks the version in force right now.
 */
export async function listMasterData(t, { status, code, q } = {}) {
  if (t.simple) {
    const where = q ? { OR: [{ code: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }] } : {};
    const items = (await prisma.unit.findMany({ where, orderBy: { code: 'asc' } })).map((u) => masterOut(u, t));
    return { items, total: items.length };
  }
  const where = { ...t.fixed };
  if (status) where.status = status;
  if (code) {
    if (t.key === 'type' && !TOLERANCE_TYPES.includes(code.toUpperCase())) return { items: [], total: 0 };
    where[t.key] = t.key === 'type' ? code.toUpperCase() : { equals: code, mode: 'insensitive' };
  }
  if (q) {
    const term = { contains: q, mode: 'insensitive' };
    if (t.key === 'type') {
      const types = TOLERANCE_TYPES.filter((x) => x.includes(q.toUpperCase().replace(/ /g, '_')));
      where.OR = [{ description: term }, ...(types.length ? [{ type: { in: types } }] : [])];
    } else {
      where.OR = [{ code: term }, { name: term }];
    }
  }
  const rows = await db(t).findMany({
    where,
    include: { createdBy: PERSON, approvedBy: PERSON },
    orderBy: [{ [t.key]: 'asc' }, { version: 'desc' }],
    take: 500,
  });
  // `isEffective` needs every ACTIVE row of the listed keys, even when the list itself is filtered.
  const pool = (!status || status === 'ACTIVE') && !q ? rows : await db(t).findMany({
    where: { ...t.fixed, status: 'ACTIVE', [t.key]: { in: [...new Set(rows.map((r) => r[t.key]))] } },
  });
  const eff = effectiveIds(pool, t);
  const flagged = rows.map((r) => ({ ...masterOut(r, t), isEffective: eff.has(r.id) }));
  return { items: flagged, total: flagged.length };
}

/** GET /master-data/:type/:id – the row plus the full version history of its key. */
export async function getMasterData(t, id) {
  if (t.simple) {
    const unit = await prisma.unit.findUnique({ where: { code: id } });
    if (!unit) throw ApiError.notFound(`${t.label} not found`);
    return masterOut(unit, t);
  }
  const row = await db(t).findFirst({ where: { id, ...t.fixed }, include: { createdBy: PERSON, approvedBy: PERSON } });
  if (!row) throw ApiError.notFound(`${t.label} not found`);
  const history = await db(t).findMany({
    where: { ...t.fixed, [t.key]: row[t.key] },
    include: { createdBy: PERSON, approvedBy: PERSON },
    orderBy: { version: 'desc' },
  });
  const flagged = withFlags(history, t);
  return { ...flagged.find((h) => h._id === row.id), history: flagged };
}

/** Column data for a draft from validated input (Decimals rounded to their column scale). */
function toData(t, input) {
  const data = {};
  for (const k of t.values) {
    if (input[k] === undefined) continue;
    const v = input[k];
    data[k] = v !== null && DECIMALS.has(k) ? Math.round(v * (k === 'deductionPct' ? 100 : 1000)) / (k === 'deductionPct' ? 100 : 1000) : v;
  }
  return data;
}

async function assertUnitExists(tx, unitCode) {
  if (unitCode === undefined) return;
  if (!(await tx.unit.findUnique({ where: { code: unitCode } }))) {
    throw ApiError.badRequest('Validation failed', [{ field: 'unitCode', message: `Unknown unit "${unitCode}"` }]);
  }
}

/**
 * POST /master-data/:type – propose a new key (version 1) or a change to an existing key (version max + 1).
 * Always saved as DRAFT; nothing uses it until Management approves it.
 */
export async function proposeMasterData({ req, t, input }) {
  const key = input[t.key];
  return prisma.$transaction(async (tx) => {
    if (t.model === 'inspectionParameter') {
      await assertUnitExists(tx, input.unitCode);
      // Parameter codes are unique across both subjects (unique [code, version]).
      const other = await tx.inspectionParameter.findFirst({ where: { code: key, subject: { not: t.fixed.subject } }, select: { subject: true } });
      if (other) {
        throw ApiError.conflict(`Code ${key} is already used by a ${other.subject === 'GREEN_LEAF' ? 'green-leaf' : 'finished-tea'} parameter`,
          [{ field: 'code', message: 'Code already used by the other parameter type' }]);
      }
    }
    const openDraft = await db(t, tx).findFirst({ where: { [t.key]: key, status: 'DRAFT' }, select: { id: true, version: true } });
    if (openDraft) {
      throw ApiError.conflict(`${t.label} ${key} already has an open draft (version ${openDraft.version}). Edit that draft or wait for its decision.`,
        [{ field: t.key, message: 'An open draft already exists' }]);
    }
    const latest = await db(t, tx).findFirst({ where: { [t.key]: key }, orderBy: { version: 'desc' } });
    const version = (latest?.version ?? 0) + 1;
    const row = await db(t, tx).create({
      data: { ...t.fixed, [t.key]: key, version, status: 'DRAFT', createdById: req.user.id, ...toData(t, input) },
      include: { createdBy: PERSON, approvedBy: PERSON },
    });
    // The version this draft would replace (the one in force now), for the audit trail.
    const current = await getEffective(t.name, key, new Date(), tx);
    await audit({
      req, tx, action: 'MASTER_DATA_PROPOSED', entityType: t.entity, entityId: row.id,
      oldValue: current ? { [t.key]: key, version: current.version, ...valuesOf(current, t) } : null,
      newValue: { [t.key]: key, version, status: 'DRAFT', ...valuesOf(row, t) },
    });
    return masterOut(row, t);
  }, TX_OPTIONS);
}

/**
 * PATCH /master-data/:type/:id – edit a DRAFT (creator or any QO). `validate(merged)` re-checks the cross-field
 * rules on the draft's values merged with the changes and throws a ZodError (field errors) when they break.
 */
export async function updateDraft({ req, t, id, changes, validate }) {
  return prisma.$transaction(async (tx) => {
    const draft = await db(t, tx).findFirst({ where: { id, ...t.fixed } });
    if (!draft) throw ApiError.notFound(`${t.label} not found`);
    if (draft.status !== 'DRAFT') {
      throw ApiError.conflict(`Only drafts can be edited (this version is ${draft.status}). Propose a change to create a new draft.`);
    }
    if (draft.createdById !== req.user.id && !req.user.roles.includes('QO')) {
      throw ApiError.forbidden('Only the creator of this draft or a Quality Officer can edit it');
    }
    const before = valuesOf(draft, t);
    validate?.({ ...before, ...changes });
    if (t.model === 'inspectionParameter') await assertUnitExists(tx, changes.unitCode);

    // Conditional update: a draft approved / rejected meanwhile is not changed.
    const { count } = await db(t, tx).updateMany({ where: { id, status: 'DRAFT' }, data: toData(t, changes) });
    if (count === 0) throw ApiError.conflict('This draft was decided meanwhile and can no longer be edited');
    const row = await db(t, tx).findUnique({ where: { id }, include: { createdBy: PERSON, approvedBy: PERSON } });
    const after = valuesOf(row, t);
    const keys = t.values.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
    if (keys.length) {
      await audit({
        req, tx, action: 'MASTER_DATA_PROPOSED', entityType: t.entity, entityId: id,
        oldValue: { [t.key]: row[t.key], version: row.version, ...Object.fromEntries(keys.map((k) => [k, before[k]])) },
        newValue: { [t.key]: row[t.key], version: row.version, ...Object.fromEntries(keys.map((k) => [k, after[k]])) },
        reason: 'draft edited',
      });
    }
    return masterOut(row, t);
  }, TX_OPTIONS);
}

async function loadDraftForDecision(tx, t, id) {
  const draft = await db(t, tx).findFirst({ where: { id, ...t.fixed } });
  if (!draft) throw ApiError.notFound(`${t.label} not found`);
  if (draft.status !== 'DRAFT') throw ApiError.conflict(`Only drafts can be decided (this version is ${draft.status})`);
  return draft;
}

/** POST /master-data/:type/:id/approve – MGT; DRAFT -> ACTIVE from effectiveFrom. */
export async function approveDraft({ req, t, id, effectiveFrom }) {
  const now = new Date();
  const from = effectiveFrom ?? now;
  if (from.getTime() < now.getTime() - PAST_TOLERANCE_MS) {
    throw ApiError.badRequest('Validation failed', [{ field: 'effectiveFrom', message: 'Effective date cannot be in the past' }]);
  }
  return prisma.$transaction(async (tx) => {
    const draft = await loadDraftForDecision(tx, t, id);
    if (draft.createdById === req.user.id) {
      throw ApiError.conflict('You cannot approve a draft you created. Another manager must approve it.');
    }
    const { count } = await db(t, tx).updateMany({
      where: { id, status: 'DRAFT' },
      data: { status: 'ACTIVE', effectiveFrom: from, approvedById: req.user.id, approvedAt: now },
    });
    if (count === 0) throw ApiError.conflict('This draft was decided meanwhile');

    let retired = [];
    if (from <= now) {
      const older = await db(t, tx).findMany({
        where: { [t.key]: draft[t.key], status: 'ACTIVE', version: { lt: draft.version } }, select: { id: true, version: true },
      });
      if (older.length) {
        await db(t, tx).updateMany({ where: { id: { in: older.map((o) => o.id) } }, data: { status: 'RETIRED' } });
        retired = older.map((o) => o.version);
      }
    }
    await audit({
      req, tx, action: 'MASTER_DATA_APPROVED', entityType: t.entity, entityId: id,
      oldValue: { [t.key]: draft[t.key], version: draft.version, status: 'DRAFT' },
      newValue: { [t.key]: draft[t.key], version: draft.version, status: 'ACTIVE', effectiveFrom: from.toISOString(), retiredVersions: retired, ...valuesOf(draft, t) },
    });
    const row = await db(t, tx).findUnique({ where: { id }, include: { createdBy: PERSON, approvedBy: PERSON } });
    return masterOut(row, t);
  }, TX_OPTIONS);
}

/** POST /master-data/:type/:id/reject – MGT; DRAFT -> REJECTED with a reason (DB CHECK needs it). */
export async function rejectDraft({ req, t, id, reason }) {
  return prisma.$transaction(async (tx) => {
    const draft = await loadDraftForDecision(tx, t, id);
    const { count } = await db(t, tx).updateMany({
      where: { id, status: 'DRAFT' },
      data: { status: 'REJECTED', rejectionReason: reason, approvedById: req.user.id, approvedAt: new Date() },
    });
    if (count === 0) throw ApiError.conflict('This draft was decided meanwhile');
    await audit({
      req, tx, action: 'MASTER_DATA_REJECTED', entityType: t.entity, entityId: id, reason,
      oldValue: { [t.key]: draft[t.key], version: draft.version, status: 'DRAFT', ...valuesOf(draft, t) },
      newValue: { [t.key]: draft[t.key], version: draft.version, status: 'REJECTED' },
    });
    const row = await db(t, tx).findUnique({ where: { id }, include: { createdBy: PERSON, approvedBy: PERSON } });
    return masterOut(row, t);
  }, TX_OPTIONS);
}

/** POST /master-data/units – MGT adds a unit directly (units have no approval status). */
export async function createUnit({ req, input }) {
  return prisma.$transaction(async (tx) => {
    if (await tx.unit.findUnique({ where: { code: input.code } })) {
      throw ApiError.conflict(`Unit ${input.code} already exists`, [{ field: 'code', message: 'Already exists' }]);
    }
    const unit = await tx.unit.create({ data: { code: input.code, name: input.name } });
    await audit({ req, tx, action: 'UNIT_CREATED', entityType: 'Unit', entityId: unit.code, newValue: { code: unit.code, name: unit.name } });
    return masterOut(unit, MASTER_TYPES.units);
  });
}

/**
 * The version in force at `at`: ACTIVE, effectiveFrom <= at, latest effectiveFrom (tie -> highest version).
 * DRAFT / REJECTED rows are never returned. For the inspection stories (ESPTSCMS-22, ESPTSCMS-85):
 *   const p = await getEffective('tea-parameters', 'FT_MOISTURE');   // store p.id on InspectionResult
 *   const tol = await getEffective('tolerances', 'RECEIPT_WEIGHT');
 * Pass a transaction client as `client` to read inside a transaction. Returns the Prisma row or null.
 */
export async function getEffective(type, code, at = new Date(), client = prisma) {
  const t = masterType(type);
  if (t.simple) return client.unit.findUnique({ where: { code } });
  return client[t.model].findFirst({
    where: { ...t.fixed, [t.key]: code, status: 'ACTIVE', effectiveFrom: { lte: at } },
    orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
  });
}

/** All versions in force at `at` for a type, one per key (e.g. every green-leaf parameter for an inspection form). */
export async function listEffective(type, at = new Date(), client = prisma) {
  const t = masterType(type);
  if (t.simple) return client.unit.findMany({ orderBy: { code: 'asc' } });
  const rows = await client[t.model].findMany({
    where: { ...t.fixed, status: 'ACTIVE', effectiveFrom: { lte: at } },
    orderBy: [{ [t.key]: 'asc' }, { effectiveFrom: 'desc' }, { version: 'desc' }],
  });
  const seen = new Set();
  return rows.filter((r) => (seen.has(r[t.key]) ? false : seen.add(r[t.key])));
}
