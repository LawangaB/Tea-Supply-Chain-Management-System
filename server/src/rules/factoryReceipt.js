/**
 * US-023 (ESPTSCMS-21): factory receipt weight check (pure functions, no database).
 *
 *   discrepancyKg  = receivedKg - collected netKg                      (3 dp, like every weight)
 *   discrepancyPct = discrepancyKg / netKg * 100                        (3 dp; null when it can't be expressed)
 *   flagged        = |discrepancy| > tolerance.value, in % when tolerance.isPercent, otherwise in kg.
 *                    Exactly at the tolerance is still within it.
 * A flagged receipt waits for a Management review (PENDING); otherwise no review is needed (NOT_REQUIRED).
 */
import { roundKg } from './netWeight.js';

/** factory_receipt.received_kg CHECK (0..10000). */
export const MAX_RECEIVED_KG = 10000;
/** factory_receipt.discrepancy_pct is numeric(7,3): |value| must stay below this. */
export const MAX_DISCREPANCY_PCT = 10000;

const noNegZero = (n) => (n === 0 ? 0 : n);

/** { discrepancyKg, discrepancyPct } of a received weight against the collected net weight. */
export function receiptDiscrepancy(netKg, receivedKg) {
  const net = Number(netKg);
  const discrepancyKg = noNegZero(roundKg(Number(receivedKg) - net));
  let discrepancyPct = net > 0 ? noNegZero(roundKg((discrepancyKg / net) * 100)) : null;
  if (discrepancyPct !== null && Math.abs(discrepancyPct) >= MAX_DISCREPANCY_PCT) discrepancyPct = null;
  return { discrepancyKg, discrepancyPct };
}

/** True when the discrepancy is outside the tolerance ({ value, isPercent }). */
export function isBeyondTolerance({ discrepancyKg, discrepancyPct }, tolerance) {
  const limit = Number(tolerance.value);
  if (tolerance.isPercent) {
    // No percentage (net 0 or out of range): any difference at all is outside a percentage tolerance.
    return discrepancyPct === null ? discrepancyKg !== 0 : Math.abs(discrepancyPct) > limit;
  }
  return Math.abs(discrepancyKg) > limit;
}

/** Everything the receipt stores about the weight check. */
export function assessReceipt(netKg, receivedKg, tolerance) {
  const d = receiptDiscrepancy(netKg, receivedKg);
  const isFlagged = isBeyondTolerance(d, tolerance);
  return { ...d, isFlagged, reviewStatus: isFlagged ? 'PENDING' : 'NOT_REQUIRED' };
}

/** "2 %" / "5 kg" for messages. */
export const toleranceText = (t) => `${Number(t.value)}${t.isPercent ? ' %' : ' kg'}`;
