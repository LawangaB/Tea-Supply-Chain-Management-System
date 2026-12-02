// Green-leaf inspection parameters / grading rules with an approval step – US-027 (ESPTSCMS-87, ESPTSCMS-180).
//
// - Versioned by `code` (docs/DATABASE.md "Versioned rules"): a new code starts at version 1 as DRAFT; changing an
//   existing code creates a NEW row (version = max + 1) as DRAFT. ACTIVE, REJECTED and RETIRED rows are never
//   edited, so every InspectionResult keeps pointing at the parameter version it was graded with.
// - One open DRAFT per code. A DRAFT is never used: activeLeafParameters() (US-025) only reads ACTIVE rows in effect.
// - QO creates and edits drafts. MGT approves (DRAFT -> ACTIVE from effectiveFrom: the date given, else the date the
//   QO proposed if still ahead, else now; never in the past) or rejects with a reason ("Return to QO").
//   Nobody approves a draft they proposed themselves (users can hold QO and MGT).
// - Approval effective now retires the older ACTIVE versions of the code in the same transaction; a future-dated
//   approval leaves the current version in force (and ACTIVE) until its date.
// - Every change is audited in the same transaction.
import { z } from 'zod';
import { prisma } from '../config/db.js';
import { $Enums } from '../generated/prisma/index.js';
import { ApiError } from '../middleware/errors.js';
import { audit } from '../services/audit.js';
import { TX_OPTIONS } from '../services/collection.service.js';
import { num } from '../serializers.js';
import { checkLeafParameter, EFFECTIVE_PAST_TOLERANCE_MS } from '../validation/schemas.js';
import { activeLeafParameters } from './leafQuality.controller.js';
import { assertUuid } from './util.js';

const SUBJECT = 'GREEN_LEAF';
const APPROVAL_STATUSES = Object.values($Enums.ApprovalStatus);
const PERSON = { select: { id: true, fullName: true } };
const INCLUDE = { createdBy: PERSON, approvedBy: PERSON };
const VALUE_FIELDS = ['name', 'unitCode', 'allowedMin', 'allowedMax', 'standardMin', 'standardMax',
  'adjustmentMin', 'adjustmentMax', 'deductionPct', 'isRequired', 'effectiveFrom'];
const DECIMALS = new Set(['allowedMin', 'allowedMax', 'standardMin', 'standardMax', 'adjustmentMin', 'adjustmentMax', 'deductionPct']);

const person = (u) => (u ? { _id: u.id, fullName: u.fullName } : null);

/** Same nested shape as GET /leaf-quality/parameters, plus the approval fields. */
function versionOut(p, inForceIds = new Set()) {
  return {
    _id: p.id, code: p.code, version: p.version, name: p.name, unit: p.unitCode, isRequired: p.isRequired,
    allowed: { min: num(p.allowedMin), max: num(p.allowedMax) },
    standard: { min: num(p.standardMin), max: num(p.standardMax) },
    adjustment: { min: num(p.adjustmentMin), max: num(p.adjustmentMax) },
    deductionPct: num(p.deductionPct),
    status: p.status, effectiveFrom: p.effectiveFrom, inForce: inForceIds.has(p.id),
    createdBy: person(p.createdBy), createdAt: p.createdAt,
    approvedBy: person(p.approvedBy), approvedAt: p.approvedAt, rejectionReason: p.rejectionReason,
  };
}

/** The value columns as plain JSON (for audit old/new values and the merged-draft check). */
function valuesOf(p) {
  const out = {};
  for (const k of VALUE_FIELDS) {
    const v = p[k];
    if (DECIMALS.has(k)) out[k] = num(v) ?? null;
    else if (v instanceof Date) out[k] = v.toISOString();
    else out[k] = v ?? null;
  }
  return out;
}

const inForceIds = async (db = prisma) => new Set((await activeLeafParameters(db)).map((p) => p.id));

async function assertUnit(tx, unitCode) {
  if (unitCode === undefined) return;
  if (!(await tx.unit.findUnique({ where: { code: unitCode } }))) {
    throw ApiError.badRequest('Validation failed', [{ field: 'unitCode', message: `Unknown unit "${unitCode}"` }]);
  }
}

async function loadDraft(tx, id) {
  assertUuid(id, 'Inspection parameter');
  const row = await tx.inspectionParameter.findFirst({ where: { id, subject: SUBJECT } });
  if (!row) throw ApiError.notFound('Inspection parameter not found');
  if (row.status !== 'DRAFT') {
    throw ApiError.conflict(`Only drafts can be changed or decided (${row.code} v${row.version} is ${row.status}). Propose a new version instead.`);
  }
  return row;
}

const listQuery = z.object({
  code: z.string().trim().max(30).optional(),
  status: z.preprocess((v) => (typeof v === 'string' ? v.toUpperCase() : v),
    z.enum(APPROVAL_STATUSES, { message: `Status must be one of ${APPROVAL_STATUSES.join(', ')}` }).optional()),
});

/** GET /leaf-quality/parameters/versions?code=&status= – every version, newest first per code. */
export async function listVersions(req, res) {
  const { code, status } = listQuery.parse(req.query);
  const where = { subject: SUBJECT };
  if (code) where.code = { equals: code, mode: 'insensitive' };
  if (status) where.status = status;
  const [rows, ids] = await Promise.all([
    prisma.inspectionParameter.findMany({ where, include: INCLUDE, orderBy: [{ code: 'asc' }, { version: 'desc' }], take: 500 }),
    inForceIds(),
  ]);
  res.json({ items: rows.map((r) => versionOut(r, ids)), total: rows.length });
}

/** POST /leaf-quality/parameters – new code (v1) or new version of a code; always DRAFT. */
export async function createParameter(req, res) {
  const input = req.body;
  const row = await prisma.$transaction(async (tx) => {
    await assertUnit(tx, input.unitCode);
    const other = await tx.inspectionParameter.findFirst({ where: { code: input.code, subject: { not: SUBJECT } }, select: { id: true } });
    if (other) {
      throw ApiError.conflict(`Code ${input.code} is used by a finished-tea parameter`, [{ field: 'code', message: 'Code already used by a finished-tea parameter' }]);
    }
    const open = await tx.inspectionParameter.findFirst({ where: { code: input.code, status: 'DRAFT' }, select: { version: true } });
    if (open) {
      throw ApiError.conflict(`${input.code} already has an open draft (v${open.version}). Edit that draft or wait for the decision.`,
        [{ field: 'code', message: 'An open draft already exists for this code' }]);
    }
    const latest = await tx.inspectionParameter.findFirst({ where: { code: input.code }, orderBy: { version: 'desc' }, select: { version: true } });
    const created = await tx.inspectionParameter.create({
      data: {
        code: input.code, version: (latest?.version ?? 0) + 1, subject: SUBJECT, status: 'DRAFT', createdById: req.user.id,
        name: input.name, unitCode: input.unitCode,
        allowedMin: input.allowedMin ?? null, allowedMax: input.allowedMax ?? null,
        standardMin: input.standardMin ?? null, standardMax: input.standardMax ?? null,
        adjustmentMin: input.adjustmentMin ?? null, adjustmentMax: input.adjustmentMax ?? null,
        deductionPct: input.deductionPct ?? null, isRequired: input.isRequired ?? true,
        effectiveFrom: input.effectiveFrom ?? null,
      },
      include: INCLUDE,
    });
    const current = (await activeLeafParameters(tx)).find((p) => p.code === input.code);
    await audit({
      req, tx, action: 'LEAF_PARAMETER_PROPOSED', entityType: 'InspectionParameter', entityId: created.id,
      oldValue: current ? { code: current.code, version: current.version, ...valuesOf(current) } : null,
      newValue: { code: created.code, version: created.version, status: 'DRAFT', ...valuesOf(created) },
    });
    return created;
  }, TX_OPTIONS);
  res.status(201).json(versionOut(row));
}

/** PATCH /leaf-quality/parameters/:id – edit a DRAFT; the ranges are re-checked on the merged values. */
export async function updateParameter(req, res) {
  const changes = req.body;
  const row = await prisma.$transaction(async (tx) => {
    const draft = await loadDraft(tx, req.params.id);
    const before = valuesOf(draft);
    z.any().superRefine(checkLeafParameter).parse({ ...before, ...changes });
    await assertUnit(tx, changes.unitCode);

    // Conditional update: a draft decided meanwhile is left alone.
    const { count } = await tx.inspectionParameter.updateMany({ where: { id: draft.id, status: 'DRAFT' }, data: changes });
    if (count !== 1) throw ApiError.conflict('This draft was decided meanwhile and can no longer be edited');
    const updated = await tx.inspectionParameter.findUnique({ where: { id: draft.id }, include: INCLUDE });
    const after = valuesOf(updated);
    const keys = VALUE_FIELDS.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
    if (keys.length) {
      await audit({
        req, tx, action: 'LEAF_PARAMETER_EDITED', entityType: 'InspectionParameter', entityId: draft.id,
        oldValue: { code: draft.code, version: draft.version, ...Object.fromEntries(keys.map((k) => [k, before[k]])) },
        newValue: { code: draft.code, version: draft.version, ...Object.fromEntries(keys.map((k) => [k, after[k]])) },
      });
    }
    return updated;
  }, TX_OPTIONS);
  res.json(versionOut(row));
}

/** POST /leaf-quality/parameters/:id/approve { effectiveFrom? } – MGT; DRAFT -> ACTIVE. */
export async function approveParameter(req, res) {
  const now = new Date();
  const result = await prisma.$transaction(async (tx) => {
    const draft = await loadDraft(tx, req.params.id);
    if (draft.createdById === req.user.id) {
      throw ApiError.forbidden('You cannot approve a draft you proposed. Another manager must approve it.');
    }
    const proposed = draft.effectiveFrom && draft.effectiveFrom.getTime() >= now.getTime() - EFFECTIVE_PAST_TOLERANCE_MS ? draft.effectiveFrom : null;
    const from = req.body.effectiveFrom ?? proposed ?? now;

    const { count } = await tx.inspectionParameter.updateMany({
      where: { id: draft.id, status: 'DRAFT' },
      data: { status: 'ACTIVE', effectiveFrom: from, approvedById: req.user.id, approvedAt: now },
    });
    if (count !== 1) throw ApiError.conflict('This draft was decided meanwhile');

    let retired = [];
    if (from <= now) {
      const older = await tx.inspectionParameter.findMany({
        where: { code: draft.code, subject: SUBJECT, status: 'ACTIVE', version: { lt: draft.version } },
        select: { id: true, version: true },
      });
      if (older.length) {
        await tx.inspectionParameter.updateMany({ where: { id: { in: older.map((o) => o.id) } }, data: { status: 'RETIRED' } });
        retired = older.map((o) => o.version);
      }
    }
    await audit({
      req, tx, action: 'LEAF_PARAMETER_APPROVED', entityType: 'InspectionParameter', entityId: draft.id,
      oldValue: { code: draft.code, version: draft.version, status: 'DRAFT' },
      newValue: { code: draft.code, version: draft.version, status: 'ACTIVE', ...valuesOf(draft), effectiveFrom: from.toISOString(), retiredVersions: retired },
    });
    const row = await tx.inspectionParameter.findUnique({ where: { id: draft.id }, include: INCLUDE });
    return versionOut(row, await inForceIds(tx));
  }, TX_OPTIONS);
  res.json(result);
}

/** POST /leaf-quality/parameters/:id/reject { reason } – MGT; DRAFT -> REJECTED ("Return to QO"). */
export async function rejectParameter(req, res) {
  const { reason } = req.body;
  const row = await prisma.$transaction(async (tx) => {
    const draft = await loadDraft(tx, req.params.id);
    const { count } = await tx.inspectionParameter.updateMany({
      where: { id: draft.id, status: 'DRAFT' },
      data: { status: 'REJECTED', rejectionReason: reason, approvedById: req.user.id, approvedAt: new Date() },
    });
    if (count !== 1) throw ApiError.conflict('This draft was decided meanwhile');
    await audit({
      req, tx, action: 'LEAF_PARAMETER_REJECTED', entityType: 'InspectionParameter', entityId: draft.id, reason,
      oldValue: { code: draft.code, version: draft.version, status: 'DRAFT', ...valuesOf(draft) },
      newValue: { code: draft.code, version: draft.version, status: 'REJECTED' },
    });
    return tx.inspectionParameter.findUnique({ where: { id: draft.id }, include: INCLUDE });
  }, TX_OPTIONS);
  res.json(versionOut(row));
}
