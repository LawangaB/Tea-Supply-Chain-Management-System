/**
 * US-004 (ESPTSCMS-70 / ESPTSCMS-162): plain-language validation messages for every zod schema.
 *
 * Schemas that give their own message keep it (zod uses the schema's message first). For everything else this global
 * error map replaces zod's technical defaults ("Invalid input: expected string, received number") with a message
 * that names the field and says what is expected, e.g. "Full name must be text", "Status must be one of: Active,
 * Deactivated". Imported once, before any schema is built (validation/schemas.js).
 */
import { z } from 'zod';

/** "fullName" -> "Full name", "producerId" -> "Producer", "estimatedKg" -> "Estimated (kg)", "gps.lat" -> "Lat". */
export function fieldLabel(path = []) {
  const key = [...path].reverse().find((p) => typeof p === 'string');
  if (!key) return 'Value';
  const words = key
    .replace(/Id$/, '')
    .replace(/Kg$/, ' (kg)')
    .replace(/Pct$/, ' (%)')
    .replace(/Ha$/, ' (ha)')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_.]+/g, ' ')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const TYPE_WORDS = {
  string: 'text', number: 'a number', int: 'a whole number', boolean: 'true or false', date: 'a valid date',
  array: 'a list', object: 'an object', record: 'an object',
};
const pretty = (v) => (typeof v === 'string' ? v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, ' ') : String(v));
const FORMATS = {
  email: 'a valid email address', uuid: 'a valid id', url: 'a valid URL', datetime: 'a valid date and time',
  date: 'a date (YYYY-MM-DD)', time: 'a valid time', regex: 'in the expected format',
};

/** Message for one zod issue, or undefined to fall back to zod's own. */
export function friendlyMessage(iss) {
  const path = iss.path ?? [];
  const label = fieldLabel(path);
  switch (iss.code) {
    case 'invalid_type': {
      if (!path.length && iss.expected === 'object') return 'The request body must be a JSON object';
      if (iss.input === undefined || iss.input === null) return `${label} is required`;
      if (iss.expected === 'date') return `${label} must be a valid date`;
      if (iss.expected === 'number' && Number.isNaN(iss.input)) return `${label} must be a number`;
      return `${label} must be ${TYPE_WORDS[iss.expected] ?? iss.expected}`;
    }
    case 'too_small': {
      const min = Number(iss.minimum);
      if (iss.origin === 'string') return min <= 1 ? `${label} is required` : `${label} must be at least ${min} characters`;
      if (iss.origin === 'array' || iss.origin === 'set') return min <= 1 ? `${label} must have at least one item` : `${label} must have at least ${min} items`;
      if (iss.origin === 'date') return `${label} is too early`;
      return iss.inclusive === false ? `${label} must be greater than ${min}` : `${label} must be at least ${min}`;
    }
    case 'too_big': {
      const max = Number(iss.maximum);
      if (iss.origin === 'string') return `${label} must be at most ${max} characters`;
      if (iss.origin === 'array' || iss.origin === 'set') return `${label} can have at most ${max} items`;
      if (iss.origin === 'date') return `${label} is too late`;
      return iss.inclusive === false ? `${label} must be less than ${max}` : `${label} must be at most ${max}`;
    }
    case 'invalid_value':
      return iss.values?.length
        ? `${label} must be one of: ${iss.values.map(pretty).join(', ')}`
        : `${label} has an invalid value`;
    case 'invalid_format':
      return `${label} must be ${FORMATS[iss.format] ?? 'in the expected format'}`;
    case 'not_multiple_of':
      return `${label} must be a multiple of ${iss.divisor}`;
    case 'unrecognized_keys':
      return `Unknown field${iss.keys.length > 1 ? 's' : ''}: ${iss.keys.join(', ')}`;
    case 'invalid_key':
      return `${label} has an invalid key`;
    case 'invalid_union':
      return `${label} has an invalid value`;
    default:
      return undefined;
  }
}

z.config({ customError: friendlyMessage });
