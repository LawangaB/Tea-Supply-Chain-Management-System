/**
 * US-024/025 (ESPTSCMS-85): green-leaf quality decision from measured values.
 *
 * Each inspection parameter has three ranges (any bound may be null = open):
 *   allowed    – a value outside it is not a valid reading (input error, US-024);
 *   standard   – inside it the parameter meets the standard;
 *   adjustment – outside standard but inside this range the leaf is still usable with a weight
 *                deduction (deductionPct of that parameter).
 * Decision:
 *   every parameter within standard                     → ACCEPTED
 *   some outside standard, all within adjustment range  → ACCEPTED_WITH_ADJUSTMENT (deductions add up, max 100 %)
 *   any parameter outside both standard and adjustment  → REJECTED
 */
import { roundKg } from './netWeight.js';
import { LEAF_DECISIONS } from './enums.js';
import { fromStatuses } from './transitions.js';

export { LEAF_DECISIONS };
/** Batch status each decision moves a green-leaf batch to. */
export const BATCH_STATUS_FOR = { ACCEPTED: 'ACCEPTED', ACCEPTED_WITH_ADJUSTMENT: 'ADJUSTED', REJECTED: 'REJECTED' };
/** Batches the quality officer may still decide (RECEIVED once factory receipt, US-023, is in use). */
export const DECIDABLE_STATUSES = fromStatuses('greenLeafBatch', 'ACCEPTED'); // IN_TRANSIT, RECEIVED
/**
 * US-024 (ESPTSCMS-47): only leaf that passed inspection may go to processing (Sprint 3). A REJECTED batch, or one
 * that has not been inspected yet, cannot; processing must check this inside its transaction.
 */
export const PROCESSABLE_STATUSES = fromStatuses('greenLeafBatch', 'CONSUMED'); // ACCEPTED, ADJUSTED
export const canProceedToProcessing = (batchStatus) => PROCESSABLE_STATUSES.includes(batchStatus);

const n = (v) => (v === null || v === undefined ? null : Number(v));
const inRange = (v, min, max) => (n(min) === null || v >= n(min)) && (n(max) === null || v <= n(max));

/** "60–100 %", "≤ 5 %", "≥ 60 %" */
export function rangeText(min, max, unit = '') {
  const u = unit ? ` ${unit}` : '';
  if (n(min) !== null && n(max) !== null) return `${n(min)}–${n(max)}${u}`;
  if (n(min) !== null) return `≥ ${n(min)}${u}`;
  if (n(max) !== null) return `≤ ${n(max)}${u}`;
  return 'any';
}

/** Classifies one reading. Returns null when the value is outside the allowed range (invalid input). */
export function classify(param, value) {
  if (!inRange(value, param.allowedMin, param.allowedMax)) return null;
  const withinStandard = inRange(value, param.standardMin, param.standardMax);
  const hasAdjustment = n(param.adjustmentMin) !== null || n(param.adjustmentMax) !== null;
  const withinAdjustment = !withinStandard && hasAdjustment && inRange(value, param.adjustmentMin, param.adjustmentMax);
  return { withinStandard, withinAdjustment };
}

/**
 * Suggested decision for a set of readings.
 * @param params  active parameters [{ id, code, name, unitCode, allowed/standard/adjustment Min/Max, deductionPct, isRequired }]
 * @param values  { [parameterId]: number }
 * @returns {{ errors: {field,message}[], results, decision, deductionPct, findings: string[] }}
 */
export function assessLeaf(params, values = {}) {
  const errors = [];
  const results = [];
  for (const p of params) {
    const raw = values[p.id];
    const field = `results.${p.code}`;
    if (raw === undefined || raw === null || raw === '') {
      if (p.isRequired) errors.push({ field, message: `${p.name} is required` });
      continue;
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) { errors.push({ field, message: `${p.name} must be a number` }); continue; }
    const c = classify(p, value);
    if (!c) {
      errors.push({ field, message: `${p.name} must be within ${rangeText(p.allowedMin, p.allowedMax, p.unitCode)}` });
      continue;
    }
    results.push({ parameter: p, value: roundKg(value), ...c });
  }
  if (errors.length) return { errors, results, decision: null, deductionPct: null, findings: [] };

  const fail = results.filter((r) => !r.withinStandard && !r.withinAdjustment);
  const adjust = results.filter((r) => r.withinAdjustment);
  const describe = (r) => `${r.parameter.name} ${r.value} ${r.parameter.unitCode} (standard ${rangeText(r.parameter.standardMin, r.parameter.standardMax, r.parameter.unitCode)})`;

  if (fail.length) {
    return { errors, results, decision: 'REJECTED', deductionPct: null, findings: fail.map(describe) };
  }
  if (adjust.length) {
    const pct = Math.min(100, adjust.reduce((s, r) => s + (n(r.parameter.deductionPct) ?? 0), 0));
    return {
      errors, results, decision: 'ACCEPTED_WITH_ADJUSTMENT', deductionPct: Math.round(pct * 100) / 100,
      findings: adjust.map((r) => `${describe(r)}: -${n(r.parameter.deductionPct) ?? 0} %`),
    };
  }
  return { errors, results, decision: 'ACCEPTED', deductionPct: null, findings: [] };
}

/** Kg the factory accepts for a decision, from the batch weight (received kg when known, else net kg). */
export function acceptedKgFor(decision, baseKg, deductionPct) {
  if (decision === 'REJECTED') return 0;
  if (decision === 'ACCEPTED_WITH_ADJUSTMENT') return roundKg(baseKg * (1 - (deductionPct ?? 0) / 100));
  return roundKg(baseKg);
}
