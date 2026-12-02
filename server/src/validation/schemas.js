import { z } from 'zod';
import { ROLE_CODES } from '../rules/permissions.js';
import { FIELD_STATUSES, PRODUCER_TYPES, USER_STATUSES } from '../rules/enums.js';
import { UUID_RE } from '../controllers/util.js';

/** Record ids are UUIDs (Postgres). Same messages as the old ObjectId check. */
export const uuid = (label = 'id') => z.string({ message: `${label} is required` })
  .regex(UUID_RE, `Invalid ${label}`);

const optionalText = (max) => z.string().trim().max(max).optional().or(z.literal('').transform(() => undefined));

const phone = z.string().trim()
  .regex(/^\+?[0-9 ]{9,15}$/, 'Enter a valid phone number, e.g. 0771234567')
  .optional().or(z.literal('').transform(() => undefined));

// Password policy: >= 8 chars with upper, lower and a digit.
const password = z.string()
  .min(8, 'Password must be at least 8 characters')
  .max(128)
  .regex(/[a-z]/, 'Password needs a lowercase letter')
  .regex(/[A-Z]/, 'Password needs an uppercase letter')
  .regex(/[0-9]/, 'Password needs a number');

export const loginSchema = z.object({
  email: z.string({ message: 'Email is required' }).trim().toLowerCase().min(1, 'Email is required'),
  password: z.string({ message: 'Password is required' }).min(1, 'Password is required'),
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
 * US-002/008 (ESPTSCMS-74): the complete set of grants for one role, e.g. { "producer:read": "OWN" }.
 * Actions left out are not granted. ASSIGNED is not offered yet (no controller applies it).
 */
export const rolePermissionsSchema = z.object({
  grants: z.record(z.string(), z.enum(['ALL', 'OWN'], { message: 'Scope must be ALL or OWN' }),
    { message: 'Grants are required' }),
  reason: optionalText(300),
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
});

export const listQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
