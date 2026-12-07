import { ApiError } from '../middleware/errors.js';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (id) => typeof id === 'string' && UUID_RE.test(id);

/** 404 instead of a database cast error for malformed ids in the URL. */
export function assertUuid(id, what = 'Record') {
  if (!isUuid(id)) throw ApiError.notFound(`${what} not found`);
}

/** Case-insensitive substring filter (replaces the escaped-regex search of the Mongo version). */
export const icontains = (s) => ({ contains: String(s), mode: 'insensitive' });

const given = (v) => v !== undefined && v !== '';

/**
 * ?page=&limit= – same rules as the zod list schemas (US-004, ESPTSCMS-70): page a whole number ≥ 1, limit 1–100.
 * Bad values are a 400 with field errors instead of being silently replaced.
 */
export function pageParams(query) {
  const fields = [];
  const intIn = (key, min, max, fallback, label) => {
    if (!given(query[key])) return fallback;
    const n = Number(query[key]);
    if (!Number.isInteger(n) || n < min || n > max) {
      fields.push({ field: key, message: max === Infinity ? `${label} must be a whole number of at least ${min}` : `${label} must be a whole number from ${min} to ${max}` });
    }
    return n;
  };
  const page = intIn('page', 1, Infinity, 1, 'Page');
  const limit = intIn('limit', 1, 100, 20, 'Limit');
  if (fields.length) throw ApiError.badRequest('Validation failed', fields);
  return { page, limit, skip: (page - 1) * limit };
}

/** Optional ?from= / ?to= dates; an unparseable value is a 400 on that field. */
export function dateParam(query, key, label) {
  if (!given(query[key])) return undefined;
  const t = Date.parse(String(query[key]));
  if (Number.isNaN(t)) throw ApiError.badRequest('Validation failed', [{ field: key, message: `${label} must be a valid date` }]);
  return new Date(t);
}
