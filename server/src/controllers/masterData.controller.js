// Master data with draft -> approval – US-007 (ESPTSCMS-73). Rules live in
// services/masterData.service.js; this file picks the zod schema for the :type and maps HTTP to the service.
import { z } from 'zod';
import { ApiError } from '../middleware/errors.js';
import { can } from '../rules/permissions.js';
import {
  approveMasterDataSchema, checkParameterRanges, gradePatchSchema, gradeSchema, listMasterDataQuerySchema,
  parameterPatchSchema, parameterSchema, rejectMasterDataSchema, tolerancePatchSchema, toleranceSchema, unitSchema,
} from '../validation/schemas.js';
import {
  approveDraft, createUnit, getMasterData, listMasterData, masterType, proposeMasterData, rejectDraft, updateDraft,
} from '../services/masterData.service.js';
import { assertUuid } from './util.js';

const parameterRanges = z.any().superRefine(checkParameterRanges);

/** [create schema, draft patch schema, check on the merged draft] per type. */
const SCHEMAS = {
  grades: [gradeSchema, gradePatchSchema],
  'tea-parameters': [parameterSchema, parameterPatchSchema, parameterRanges],
  tolerances: [toleranceSchema, tolerancePatchSchema],
  units: [unitSchema],
};

function loadId(t, id) {
  if (!t.simple) assertUuid(id, t.label);
  return id;
}

export async function list(req, res) {
  const t = masterType(req.params.type);
  res.json(await listMasterData(t, listMasterDataQuerySchema.parse(req.query)));
}

export async function get(req, res) {
  const t = masterType(req.params.type);
  res.json(await getMasterData(t, loadId(t, req.params.id)));
}

/** New key -> version 1 DRAFT; existing key -> new version DRAFT. Units: MGT adds them directly. */
export async function propose(req, res) {
  const t = masterType(req.params.type);
  const [schema] = SCHEMAS[t.name];
  if (t.simple) {
    if (!can(req.user.roles, 'masterdata:approve')) throw ApiError.forbidden('Only Management can add units');
    return res.status(201).json(await createUnit({ req, input: schema.parse(req.body ?? {}) }));
  }
  res.status(201).json(await proposeMasterData({ req, t, input: schema.parse(req.body ?? {}) }));
}

export async function updateDraftItem(req, res) {
  const t = masterType(req.params.type);
  if (t.simple) throw ApiError.conflict('Units cannot be changed once added');
  const [, patchSchema, mergedCheck] = SCHEMAS[t.name];
  const changes = patchSchema.parse(req.body ?? {});
  res.json(await updateDraft({ req, t, id: loadId(t, req.params.id), changes, validate: mergedCheck && ((v) => mergedCheck.parse(v)) }));
}

export async function approve(req, res) {
  const t = masterType(req.params.type);
  if (t.simple) throw ApiError.conflict('Units have no approval step');
  const { effectiveFrom } = approveMasterDataSchema.parse(req.body ?? {});
  res.json(await approveDraft({ req, t, id: loadId(t, req.params.id), effectiveFrom }));
}

export async function reject(req, res) {
  const t = masterType(req.params.type);
  if (t.simple) throw ApiError.conflict('Units have no approval step');
  const { reason } = rejectMasterDataSchema.parse(req.body ?? {});
  res.json(await rejectDraft({ req, t, id: loadId(t, req.params.id), reason }));
}
