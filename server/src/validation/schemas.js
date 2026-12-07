import { z } from 'zod';
import './messages.js'; // US-004 (ESPTSCMS-70): plain-language messages for every schema
import { ROLE_CODES } from '../rules/permissions.js';
import { APPROVAL_STATUSES, COLLECTION_REQUEST_STATUSES, FIELD_STATUSES, LEAF_DECISIONS, PRODUCER_TYPES, TOLERANCE_TYPES, USER_STATUSES } from '../rules/enums.js';
import { UUID_RE } from '../controllers/util.js';
import { RECEIPT_REVIEW_STATUSES } from '../rules/enums.js'; // US-023 (ESPTSCMS-21)
import { getPasswordPolicy, passwordProblem } from '../services/settings.service.js';

/** Record ids are UUIDs (Postgres). Same messages as the old ObjectId check. */
export const uuid = (label = 'id') => z.string({ message: `${label} is required` })
  .regex(UUID_RE, `Invalid ${label}`);

const optionalText = (max) => z.string().trim().max(max).optional().or(z.literal('').transform(() => undefined));

const phone = z.string().trim()
  .regex(/^\+?[0-9 ]{9,15}$/, 'Enter a valid phone number, e.g. 0771234567')
  .optional().or(z.literal('').transform(() => undefined));

/**
 * Password policy – US-009 (ESPTSCMS-75): configured by the administrator in Settings (default: >= 8 chars with upper,
 * lower and a digit) and read at request time, so schemas that contain `password` must be parsed with parseAsync
 * (validate() does). US-006 + US-004: every rule the password breaks is named in ONE message, e.g.
 * "Password needs at least 8 characters, an uppercase letter and a number".
 */
export const password = z.string()
  .max(128, 'Password must be at most 128 characters')
  .superRefine(async (p, ctx) => {
    const problem = passwordProblem(await getPasswordPolicy(), p);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });

export const loginSchema = z.object({
  email: z.string({ message: 'Email is required' }).trim().toLowerCase().min(1, 'Email is required'),
  password: z.string({ message: 'Password is required' }).min(1, 'Password is required'),
});

/** US-006 (ESPTSCMS-72): a user edits their own name / phone. Email and roles stay admin-only. */
export const updateProfileSchema = z.strictObject({
  fullName: z.string().trim().min(2, 'Full name is required').max(120).optional(),
  // '' or null clears the phone number.
  phone: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().trim()
    .regex(/^\+?[0-9 ]{9,15}$/, 'Enter a valid phone number, e.g. 0771234567').nullable()).optional(),
}, { error: (iss) => (iss.code === 'unrecognized_keys' ? 'Only your name and phone number can be changed here' : undefined) })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Nothing to update' });

/** US-006: change own password. The new password must meet the policy. */
export const changePasswordSchema = z.object({
  currentPassword: z.string({ message: 'Current password is required' }).min(1, 'Current password is required'),
  newPassword: password,
});

const roles = z.array(z.enum(ROLE_CODES)).min(1, 'Select at least one role')
  .transform((r) => [...new Set(r)]);

export const createUserSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required').max(120),
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  phone,
  password,
  roles,
});

/**
 * US-009 (ESPTSCMS-75): { values: { "security.password.minLength": 10, ... }, reason? }. Each value is checked
 * against its setting's rule in services/settings.service.js (errors on "values.<key>").
 */
export const updateSettingsSchema = z.object({
  values: z.record(z.string(), z.unknown(), { message: 'Values are required' })
    .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' }),
  reason: optionalText(300),
});

/**
 * US-002/008 (ESPTSCMS-74): the complete set of grants for one role, e.g. { "producer:read": "OWN" }.
 * Actions left out are not granted. ASSIGNED is not offered yet (no controller applies it).
 */
export const rolePermissionsSchema = z.object({
  grants: z.record(z.string(), z.enum(['ALL', 'OWN'], { message: 'Scope must be ALL or OWN' }),
    { message: 'Grants are required' }),
  reason: optionalText(300),
});

/** US-025: measured values keyed by inspection parameter id. Ranges are checked against the parameters. */
const leafResults = z.record(uuid('parameter'), z.union([z.number(), z.string(), z.null()]),
  { message: 'Enter the measured values' });

export const assessLeafSchema = z.object({ results: leafResults });

/** US-025 (ESPTSCMS-85): decide Accepted / Accepted with adjustment / Rejected. */
export const leafDecisionSchema = z.object({
  results: leafResults,
  decision: z.enum(LEAF_DECISIONS, { message: 'Select Accepted, Accepted with adjustment or Rejected' }).optional(),
  deductionPct: z.number({ message: 'Deduction must be a number' })
    .gt(0, 'Deduction must be greater than 0 %').lt(100, 'Deduction must be less than 100 % (use Rejected instead)')
    .optional(),
  reason: optionalText(500),
  notes: optionalText(500),
});

export const updateUserSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  phone,
  password: password.optional(),
  roles: roles.optional(),
  status: z.enum(USER_STATUSES).optional(),
}).refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

// Sri Lankan NIC: old format 9 digits + V/X, new format 12 digits.
export const NIC_RE = /^(\d{9}[VXvx]|\d{12})$/;

export const fieldSchema = z.object({
  division: optionalText(80),
  areaHa: z.number({ message: 'Area (ha) must be a number' }).positive('Area must be greater than 0').max(10000),
  variety: optionalText(80),
  gps: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }).optional(),
});

/** US-016: edit a field. Any subset of attributes; gps: null clears the location; INACTIVE deactivates. */
export const updateFieldSchema = z.object({
  division: z.string().trim().max(80).nullable().optional().transform((v) => (v === '' ? null : v)),
  areaHa: fieldSchema.shape.areaHa.optional(),
  variety: z.string().trim().max(80).nullable().optional().transform((v) => (v === '' ? null : v)),
  gps: fieldSchema.shape.gps.unwrap().nullable().optional(),
  status: z.enum(FIELD_STATUSES, { message: 'Status must be ACTIVE or INACTIVE' }).optional(),
}).refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Nothing to update' });

export const listFieldsQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  producerId: uuid('producer').optional(),
  status: z.enum(FIELD_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

/** Calendar day as YYYY-MM-DD (a real date, e.g. not 2026-02-30). */
export const isoDay = (label) => z.string({ message: `${label} is required` })
  .regex(/^\d{4}-\d{2}-\d{2}$/, `${label} must be a date (YYYY-MM-DD)`)
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s),
    `${label} is not a valid date`);

/** US-017: record a harvest. The date-window rule (not too far ahead / back) is checked in the controller. */
export const createHarvestSchema = z.object({
  fieldId: uuid('field'),
  harvestDate: isoDay('Harvest date'),
  estimatedKg: z.number({ message: 'Estimated quantity (kg) must be a number' })
    .positive('Estimated quantity must be greater than 0')
    .max(100000, 'Estimated quantity must be at most 100000 kg'),
  notes: optionalText(300),
});

export const listHarvestsQuerySchema = z.object({
  producerId: uuid('producer').optional(),
  fieldId: uuid('field').optional(),
  from: isoDay('From date').optional(),
  to: isoDay('To date').optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const createProducerSchema = z.object({
  type: z.enum(PRODUCER_TYPES, { message: 'Select a producer type' }),
  fullName: z.string({ message: 'Full name is required' }).trim().min(2, 'Full name is required').max(120),
  nicOrRegNo: z.string({ message: 'NIC / registration no. is required' }).trim().toUpperCase().min(5, 'NIC / registration no. is required').max(30),
  phone,
  address: optionalText(300),
  centreId: uuid('collection centre'),
  orgId: uuid('producer organisation').optional().or(z.literal('').transform(() => undefined)),
  fields: z.array(fieldSchema).max(20).optional().default([]),
}).superRefine((v, ctx) => {
  if (v.type !== 'ESTATE' && !NIC_RE.test(v.nicOrRegNo)) {
    ctx.addIssue({ code: 'custom', path: ['nicOrRegNo'], message: 'Enter a valid NIC (e.g. 851234567V or 198512345678)' });
  }
  if (v.type === 'ORG_MEMBER' && !v.orgId) {
    ctx.addIssue({ code: 'custom', path: ['orgId'], message: 'Select the producer organisation' });
  }
});

export const rejectProducerSchema = z.object({
  reason: z.string({ message: 'A reason is required' }).trim().min(3, 'A reason is required').max(300),
});

/** Weights are validated by rules/netWeight.js so that the messages are the same everywhere. */
export const createCollectionSchema = z.object({
  producerId: uuid('producer'),
  fieldId: uuid('field'),
  grossKg: z.unknown(),
  tareKg: z.unknown(),
  collectedAt: z.coerce.date({ message: 'Invalid date/time' }).optional(),
  /** US-019: the collection request this collection fulfils (moves it to COLLECTED). */
  requestId: uuid('collection request').optional(),
});

export const listQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

// --- Green-leaf inspection parameters / grading rules: US-027 (ESPTSCMS-87, ESPTSCMS-180) ---
// Mirrors the inspection_parameter CHECKs (each min <= max, deduction_pct 0..100) and adds: standard and
// adjustment ranges lie inside the allowed range; a deduction % is required when an adjustment range is set.

/** Clock skew allowed when "now" is picked in the browser as an effective date. */
export const EFFECTIVE_PAST_TOLERANCE_MS = 5 * 60 * 1000;
const notPast = (d) => d === null || d === undefined || d.getTime() >= Date.now() - EFFECTIVE_PAST_TOLERANCE_MS;
const effectiveDate = z.preprocess((v) => (v === '' ? null : v),
  z.coerce.date({ message: 'Invalid effective date' }).nullable().optional())
  .refine(notPast, 'Effective date cannot be in the past');

const measure = (label) => z.number({ message: `${label} must be a number` })
  .finite(`${label} must be a number`).gt(-1e9, `${label} is too small`).lt(1e9, `${label} is too large`)
  .nullable().optional();

const LEAF_PARAM_PAIRS = [['allowedMin', 'allowedMax', 'Allowed'], ['standardMin', 'standardMax', 'Standard'],
  ['adjustmentMin', 'adjustmentMax', 'Adjustment']];
const isSet = (v) => v !== null && v !== undefined;

/** Cross-field rules; used on create and on a draft's values merged with the changes (PATCH). */
export function checkLeafParameter(v, ctx) {
  for (const [lo, hi, label] of LEAF_PARAM_PAIRS) {
    if (isSet(v[lo]) && isSet(v[hi]) && v[lo] > v[hi]) {
      ctx.addIssue({ code: 'custom', path: [hi], message: `${label} max must be greater than or equal to ${label.toLowerCase()} min` });
    }
  }
  for (const [lo, hi, label] of LEAF_PARAM_PAIRS.slice(1)) {
    for (const k of [lo, hi]) {
      if (!isSet(v[k])) continue;
      if (isSet(v.allowedMin) && v[k] < v.allowedMin) {
        ctx.addIssue({ code: 'custom', path: [k], message: `${label} range must be inside the allowed range (min ${v.allowedMin})` });
      } else if (isSet(v.allowedMax) && v[k] > v.allowedMax) {
        ctx.addIssue({ code: 'custom', path: [k], message: `${label} range must be inside the allowed range (max ${v.allowedMax})` });
      }
    }
  }
  if ((isSet(v.adjustmentMin) || isSet(v.adjustmentMax)) && !isSet(v.deductionPct)) {
    ctx.addIssue({ code: 'custom', path: ['deductionPct'], message: 'Deduction % is required when an adjustment range is set' });
  }
}

const leafParameterShape = {
  code: z.string({ message: 'Code is required' }).trim().toUpperCase()
    .min(1, 'Code is required').max(30, 'Code can be at most 30 characters')
    .regex(/^[A-Z0-9][A-Z0-9_-]*$/, 'Use letters, digits, "-" or "_" (e.g. FINE_LEAF)'),
  name: z.string({ message: 'Name is required' }).trim().min(1, 'Name is required').max(80, 'Name can be at most 80 characters'),
  unitCode: z.string({ message: 'Unit is required' }).trim().min(1, 'Unit is required').max(20, 'Unit can be at most 20 characters'),
  allowedMin: measure('Allowed min'),
  allowedMax: measure('Allowed max'),
  standardMin: measure('Standard min'),
  standardMax: measure('Standard max'),
  adjustmentMin: measure('Adjustment min'),
  adjustmentMax: measure('Adjustment max'),
  deductionPct: z.number({ message: 'Deduction % must be a number' })
    .min(0, 'Deduction % must be between 0 and 100').max(100, 'Deduction % must be between 0 and 100').nullable().optional(),
  isRequired: z.boolean({ message: 'Required must be true or false' }).optional(),
  /** The effective date the Quality Officer proposes; Management confirms or changes it on approval. */
  effectiveFrom: effectiveDate,
};

/** POST /leaf-quality/parameters – a new parameter (v1) or a new version of an existing code. */
export const leafParameterSchema = z.object(leafParameterShape).superRefine(checkLeafParameter);

/** PATCH /leaf-quality/parameters/:id – any subset of the values of a DRAFT; the code cannot change. */
export const leafParameterPatchSchema = z.strictObject(
  Object.fromEntries(Object.entries(leafParameterShape).filter(([k]) => k !== 'code').map(([k, s]) => [k, s.optional()])),
  { error: (iss) => (iss.code === 'unrecognized_keys' ? `${iss.keys.join(', ')} cannot be changed on a draft` : undefined) },
).refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Nothing to update' });

export const approveLeafParameterSchema = z.object({ effectiveFrom: effectiveDate });

export const rejectLeafParameterSchema = z.object({
  reason: z.string({ message: 'A reason is required' }).trim().min(3, 'A reason is required').max(300, 'Reason can be at most 300 characters'),
});

// --- Collection requests and scheduling: US-019 (ESPTSCMS-19, ESPTSCMS-41) ---
// Mirrors the collection_request CHECKs (estimated_kg > 0, SCHEDULED needs scheduled_at, CANCELLED needs a reason).
// The preferred-date window and "not in the past" for scheduledAt are checked in the controller (Sri Lanka time).

export const createCollectionRequestSchema = z.object({
  producerId: uuid('producer').optional(),
  fieldId: uuid('field').optional(),
  harvestId: uuid('harvest').optional(),
  preferredDate: isoDay('Preferred date'),
  estimatedKg: z.number({ message: 'Estimated quantity (kg) must be a number' })
    .positive('Estimated quantity must be greater than 0')
    .max(100000, 'Estimated quantity must be at most 100000 kg')
    .optional(),
  notes: optionalText(300),
});

export const scheduleCollectionRequestSchema = z.object({
  scheduledAt: z.coerce.date({ message: 'Enter the collection date and time' }),
  routeId: uuid('route').optional().or(z.literal('').transform(() => undefined)),
  assignedOfficerId: uuid('officer').optional().or(z.literal('').transform(() => undefined)),
  transporterId: uuid('transporter').optional().or(z.literal('').transform(() => undefined)),
  notes: optionalText(300),
}).superRefine((v, ctx) => {
  if (!v.routeId && !v.assignedOfficerId) {
    ctx.addIssue({ code: 'custom', path: ['routeId'], message: 'Select a route or a collection officer' });
  }
});

export const cancelCollectionRequestSchema = z.object({
  reason: z.string({ message: 'A reason is required' }).trim().min(3, 'A reason is required (at least 3 characters)')
    .max(300, 'Reason can be at most 300 characters'),
});

export const listCollectionRequestsQuerySchema = z.object({
  status: z.preprocess((v) => (typeof v === 'string' ? v.toUpperCase() : v),
    z.enum(COLLECTION_REQUEST_STATUSES, { message: `Status must be one of ${COLLECTION_REQUEST_STATUSES.join(', ')}` }).optional()),
  producerId: uuid('producer').optional(),
  from: isoDay('From date').optional(),
  to: isoDay('To date').optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

// US-023 (ESPTSCMS-21): confirm factory receipt of a leaf batch.
// receivedKg mirrors the factory_receipt CHECK (0..10000 kg; here > 0) and is stored at 3 dp like every weight.
export const confirmFactoryReceiptSchema = z.object({
  receivedKg: z.number({ message: 'Received weight (kg) must be a number' })
    .positive('Received weight must be greater than 0')
    .max(10000, 'Received weight cannot exceed 10000 kg'),
  factoryId: uuid('factory').optional().or(z.literal('').transform(() => undefined)),
  note: optionalText(300),
});

export const resolveFactoryReceiptSchema = z.object({
  note: z.string({ message: 'A note is required' }).trim().min(1, 'A note is required')
    .max(500, 'Note can be at most 500 characters'),
});

export const listIncomingBatchesQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const listFactoryReceiptsQuerySchema = z.object({
  reviewStatus: z.preprocess((v) => (typeof v === 'string' ? v.toUpperCase() : v),
    z.enum(RECEIPT_REVIEW_STATUSES, { message: `Review status must be one of ${RECEIPT_REVIEW_STATUSES.join(', ')}` }).optional()),
  flagged: z.enum(['true', 'false'], { message: 'flagged must be true or false' }).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

// --- Master data: US-007 (ESPTSCMS-73): grades, finished-tea parameters, tolerances, units ---
// Mirrors the CHECKs in the full_schema_rules migration (min <= max per pair, deduction_pct 0..100,
// tolerance value >= 0, version >= 1 – the version is set by the service) and adds: standard and adjustment
// ranges must lie inside the allowed range. Whether unitCode exists is checked by the service.

const CODE_RE = /^[A-Z0-9][A-Z0-9_-]*$/;
const masterCode = (max) => z.string({ message: 'Code is required' }).trim().toUpperCase()
  .min(1, 'Code is required').max(max, `Code can be at most ${max} characters`)
  .regex(CODE_RE, 'Use letters, digits, "-" or "_" (e.g. BOPF, COARSE_LEAF)');
const requiredText = (label, max) => z.string({ message: `${label} is required` }).trim()
  .min(1, `${label} is required`).max(max, `${label} can be at most ${max} characters`);
const nullableText = (max) => z.string().trim().max(max).nullable().optional()
  .transform((v) => (v === '' ? null : v));
/** numeric(12,3): optional, null clears it. */
const masterMeasure = z.number({ message: 'Must be a number' }).finite().gt(-1e9).lt(1e9).nullable().optional();

export const gradeSchema = z.object({
  code: masterCode(20),
  name: requiredText('Name', 80),
  description: nullableText(300),
  sortOrder: z.number({ message: 'Sort order must be a number' }).int().min(0).max(10000).optional().default(0),
});

const PAIRS = [['allowedMin', 'allowedMax', 'Allowed'], ['standardMin', 'standardMax', 'Standard'], ['adjustmentMin', 'adjustmentMax', 'Adjustment']];
const has = (v) => v !== null && v !== undefined;

/** Cross-field rules for an inspection parameter (also used on the merged draft when a draft is edited). */
export function checkParameterRanges(v, ctx) {
  for (const [lo, hi, label] of PAIRS) {
    if (has(v[lo]) && has(v[hi]) && v[lo] > v[hi]) {
      ctx.addIssue({ code: 'custom', path: [hi], message: `${label} max must be greater than or equal to ${label.toLowerCase()} min` });
    }
  }
  for (const [lo, hi, label] of PAIRS.slice(1)) {
    for (const k of [lo, hi]) {
      if (!has(v[k])) continue;
      if (has(v.allowedMin) && v[k] < v.allowedMin) ctx.addIssue({ code: 'custom', path: [k], message: `${label} range must be inside the allowed range (min ${v.allowedMin})` });
      if (has(v.allowedMax) && v[k] > v.allowedMax) ctx.addIssue({ code: 'custom', path: [k], message: `${label} range must be inside the allowed range (max ${v.allowedMax})` });
    }
  }
}

const parameterShape = {
  code: masterCode(30),
  name: requiredText('Name', 80),
  unitCode: z.string({ message: 'Unit is required' }).trim().min(1, 'Unit is required').max(20),
  allowedMin: masterMeasure,
  allowedMax: masterMeasure,
  standardMin: masterMeasure,
  standardMax: masterMeasure,
  adjustmentMin: masterMeasure,
  adjustmentMax: masterMeasure,
  deductionPct: z.number({ message: 'Deduction % must be a number' }).min(0, 'Deduction % must be between 0 and 100')
    .max(100, 'Deduction % must be between 0 and 100').nullable().optional(),
  isRequired: z.boolean().optional().default(true),
};
export const parameterSchema = z.object(parameterShape).superRefine(checkParameterRanges);

export const toleranceSchema = z.object({
  type: z.enum(TOLERANCE_TYPES, { message: `Type must be one of ${TOLERANCE_TYPES.join(', ')}` }),
  value: z.number({ message: 'Value must be a number' }).min(0, 'Value must be 0 or more').lt(1e9),
  isPercent: z.boolean().optional().default(true),
  description: nullableText(300),
});

export const unitSchema = z.object({
  code: z.string({ message: 'Code is required' }).trim().min(1, 'Code is required').max(20)
    .regex(/^[A-Za-z0-9%/._-]+$/, 'Use letters, digits or % / . _ -'),
  name: requiredText('Name', 60),
});

/** Editing a draft: any subset of the values; the key (code / type) of a draft cannot change. */
const patchOf = (shape, key) => z.strictObject(
  Object.fromEntries(Object.entries(shape).filter(([k]) => k !== key)
    .map(([k, s]) => [k, (s instanceof z.ZodDefault ? s.removeDefault() : s).optional()])),
  { error: (iss) => (iss.code === 'unrecognized_keys' ? `${iss.keys.join(', ')} cannot be changed on a draft` : undefined) },
).refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Nothing to update' });

export const gradePatchSchema = patchOf(gradeSchema.shape, 'code');
export const parameterPatchSchema = patchOf(parameterShape, 'code');
export const tolerancePatchSchema = patchOf(toleranceSchema.shape, 'type');

export const approveMasterDataSchema = z.object({
  effectiveFrom: z.coerce.date({ message: 'Invalid effective date' }).optional(),
});

export const rejectMasterDataSchema = z.object({
  reason: z.string({ message: 'A reason is required' }).trim().min(3, 'A reason is required').max(300),
});

export const listMasterDataQuerySchema = z.object({
  status: z.enum(APPROVAL_STATUSES).optional(),
  code: z.string().trim().max(30).optional(),
  q: z.string().trim().max(100).optional(),
});
