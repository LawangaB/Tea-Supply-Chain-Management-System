// Security settings & technical configuration – US-009 (ESPTSCMS-75), matrix M1-R5/R6 (ADM).
// Every setting the administrator may change is defined here with its default and its rule. The `system_setting`
// table only holds values that were changed; a missing row means "use the default". Business rules and prices are
// never settings here: they live in their own tables (master data, leaf-quality rules, prices) behind approvals.
import { z } from 'zod';
import { prisma } from '../config/db.js';
import { ApiError } from '../middleware/errors.js';
import { audit } from './audit.js';

const int = (label, min, max, unit = '') => z.number({ message: `${label} must be a number` })
  .int(`${label} must be a whole number`)
  .min(min, `${label} must be at least ${min}${unit}`)
  .max(max, `${label} must be at most ${max}${unit}`);
const bool = (label) => z.boolean({ message: `${label} must be on or off` });

/** key -> definition. `type` / `min` / `max` / `unit` are sent to the client to build the form. */
export const SETTINGS = {
  'security.password.minLength': {
    category: 'SECURITY', group: 'Password policy', label: 'Minimum password length', type: 'int',
    min: 8, max: 64, unit: ' characters', default: 8,
    description: 'New and changed passwords must have at least this many characters',
  },
  'security.password.requireUppercase': {
    category: 'SECURITY', group: 'Password policy', label: 'Require an uppercase letter', type: 'bool', default: true,
  },
  'security.password.requireLowercase': {
    category: 'SECURITY', group: 'Password policy', label: 'Require a lowercase letter', type: 'bool', default: true,
  },
  'security.password.requireNumber': {
    category: 'SECURITY', group: 'Password policy', label: 'Require a number', type: 'bool', default: true,
  },
  'security.password.requireSymbol': {
    category: 'SECURITY', group: 'Password policy', label: 'Require a symbol (e.g. ! # @)', type: 'bool', default: false,
  },
  'security.login.maxFailedAttempts': {
    category: 'SECURITY', group: 'Sign-in', label: 'Failed sign-ins before lock', type: 'int', min: 3, max: 20, default: 5,
    description: 'The account is locked after this many wrong passwords in a row',
  },
  'security.login.lockMinutes': {
    category: 'SECURITY', group: 'Sign-in', label: 'Lock duration', type: 'int', min: 1, max: 1440, unit: ' minutes', default: 15,
  },
  'security.session.timeoutMinutes': {
    category: 'SECURITY', group: 'Sign-in', label: 'Session timeout', type: 'int', min: 15, max: 1440, unit: ' minutes', default: 480,
    description: 'Users are signed out this long after signing in (applies to new sign-ins)',
  },
  'technical.systemLog.retentionDays': {
    category: 'TECHNICAL', group: 'Logs', label: 'System log retention', type: 'int', min: 30, max: 3650, unit: ' days', default: 365,
    description: 'Technical (system) log entries older than this may be purged. The audit log is never purged.',
  },
};
export const SETTING_KEYS = Object.keys(SETTINGS);

const ruleFor = (def) => (def.type === 'bool' ? bool(def.label) : int(def.label, def.min, def.max, def.unit ?? ''));

/** { key: value } of every defined setting (stored value, or the default). */
export async function getSettingValues(db = prisma) {
  const rows = await db.systemSetting.findMany({ where: { key: { in: SETTING_KEYS } } });
  const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return Object.fromEntries(SETTING_KEYS.map((k) => [k, ruleFor(SETTINGS[k]).safeParse(stored[k]).success ? stored[k] : SETTINGS[k].default]));
}

/** GET /settings: every setting with its definition, current value and who changed it last. */
export async function listSettings() {
  const rows = await prisma.systemSetting.findMany({
    where: { key: { in: SETTING_KEYS } },
    include: { updatedBy: { select: { id: true, fullName: true } } },
  });
  const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
  const values = await getSettingValues();
  return {
    items: SETTING_KEYS.map((key) => {
      const { default: def, ...info } = SETTINGS[key];
      const row = byKey[key];
      return {
        key, ...info, description: info.description ?? null, value: values[key], default: def,
        updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy ?? null,
      };
    }),
  };
}

/**
 * PUT /settings: change some settings in one transaction. Each changed key gets its own audit entry
 * (SECURITY or TECHNICAL). Unknown keys and business settings are refused with a field error and nothing is saved.
 */
export async function updateSettings({ req, values, reason }) {
  const keys = Object.keys(values);
  const businessRows = await prisma.systemSetting.findMany({
    where: { key: { in: keys.filter((k) => !SETTINGS[k]) }, category: 'BUSINESS' }, select: { key: true },
  });
  const business = new Set(businessRows.map((r) => r.key));
  const fields = [];
  const parsed = {};
  for (const key of keys) {
    const field = `values.${key}`;
    if (business.has(key) || key.startsWith('business.')) {
      fields.push({ field, message: 'Business rules and prices cannot be changed here. Use Master Data or Pricing.' });
    } else if (!SETTINGS[key]) {
      fields.push({ field, message: `Unknown setting "${key}"` });
    } else {
      const r = ruleFor(SETTINGS[key]).safeParse(values[key]);
      if (r.success) parsed[key] = r.data;
      else fields.push({ field, message: r.error.issues[0].message });
    }
  }
  if (fields.length) throw ApiError.badRequest('Validation failed', fields);

  await prisma.$transaction(async (tx) => {
    const before = await getSettingValues(tx);
    for (const [key, value] of Object.entries(parsed)) {
      if (before[key] === value) continue;
      const { category } = SETTINGS[key];
      await tx.systemSetting.upsert({
        where: { key },
        create: { key, category, value, description: SETTINGS[key].label, updatedById: req.user.id },
        update: { value, updatedById: req.user.id },
      });
      await audit({
        req, tx, action: 'SETTING_UPDATED', entityType: 'SystemSetting', entityId: key, category,
        oldValue: { value: before[key] }, newValue: { value }, reason,
      });
    }
  });
  return listSettings();
}

// ---------------------------------------------------------------- values used by sign-in and passwords

/** Password policy from the settings, e.g. { minLength: 8, requireUppercase: true, ... }. */
export async function getPasswordPolicy() {
  const v = await getSettingValues();
  return {
    minLength: v['security.password.minLength'],
    requireUppercase: v['security.password.requireUppercase'],
    requireLowercase: v['security.password.requireLowercase'],
    requireNumber: v['security.password.requireNumber'],
    requireSymbol: v['security.password.requireSymbol'],
  };
}

/** Rules of a policy as [test, wording] pairs, in the order they are named in the message. */
export function passwordRules(policy) {
  return [
    [(p) => p.length >= policy.minLength, `at least ${policy.minLength} characters`],
    policy.requireLowercase && [(p) => /[a-z]/.test(p), 'a lowercase letter'],
    policy.requireUppercase && [(p) => /[A-Z]/.test(p), 'an uppercase letter'],
    policy.requireNumber && [(p) => /[0-9]/.test(p), 'a number'],
    policy.requireSymbol && [(p) => /[^A-Za-z0-9]/.test(p), 'a symbol'],
  ].filter(Boolean);
}

const listWords = (w) => (w.length > 1 ? `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}` : w[0]);

/** One message naming every rule the password breaks, or null when it meets the policy. */
export function passwordProblem(policy, password) {
  const missing = passwordRules(policy).filter(([ok]) => !ok(password)).map(([, rule]) => rule);
  return missing.length ? `Password needs ${listWords(missing)}` : null;
}

/** Lockout and session settings for sign-in. */
export async function getLoginSettings() {
  const v = await getSettingValues();
  return {
    maxFailedAttempts: v['security.login.maxFailedAttempts'],
    lockMinutes: v['security.login.lockMinutes'],
    sessionMinutes: v['security.session.timeoutMinutes'],
  };
}
