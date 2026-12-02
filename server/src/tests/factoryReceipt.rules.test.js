// US-023 (ESPTSCMS-21): unit tests for the factory receipt weight rule (no database).
import { describe, it, expect } from 'vitest';
import { assessReceipt, isBeyondTolerance, receiptDiscrepancy, toleranceText } from '../rules/factoryReceipt.js';

const PCT2 = { value: 2, isPercent: true };
const KG5 = { value: 5, isPercent: false };

describe('factory receipt discrepancy (US-023)', () => {
  it('zero discrepancy -> 0 kg / 0 %, never flagged', () => {
    expect(receiptDiscrepancy(412, 412)).toEqual({ discrepancyKg: 0, discrepancyPct: 0 });
    expect(assessReceipt(412, 412, PCT2)).toEqual({ discrepancyKg: 0, discrepancyPct: 0, isFlagged: false, reviewStatus: 'NOT_REQUIRED' });
    expect(assessReceipt(412, 412, { value: 0, isPercent: true }).isFlagged).toBe(false);
  });

  it('negative discrepancy (less received) and positive discrepancy (more received)', () => {
    expect(receiptDiscrepancy(1212.5, 1190)).toEqual({ discrepancyKg: -22.5, discrepancyPct: -1.856 });
    expect(receiptDiscrepancy(60.5, 62)).toEqual({ discrepancyKg: 1.5, discrepancyPct: 2.479 });
    expect(assessReceipt(1212.5, 1180, PCT2)).toMatchObject({ discrepancyKg: -32.5, discrepancyPct: -2.68, isFlagged: true, reviewStatus: 'PENDING' });
    expect(assessReceipt(60.5, 62, PCT2)).toMatchObject({ isFlagged: true, reviewStatus: 'PENDING' });
  });

  it('removes floating-point noise and rounds to 3 dp', () => {
    expect(receiptDiscrepancy(0.3, 0.1)).toEqual({ discrepancyKg: -0.2, discrepancyPct: -66.667 });
    expect(receiptDiscrepancy(412.5, 420.75)).toEqual({ discrepancyKg: 8.25, discrepancyPct: 2 });
    expect(Object.is(receiptDiscrepancy(100.0004, 100).discrepancyKg, 0)).toBe(true); // no -0
  });

  it('exact tolerance boundary is within tolerance (percent), just above it is flagged', () => {
    expect(assessReceipt(100, 102, PCT2).isFlagged).toBe(false);
    expect(assessReceipt(100, 98, PCT2).isFlagged).toBe(false);
    expect(assessReceipt(412.5, 420.75, PCT2).isFlagged).toBe(false); // 2.000 % after rounding
    expect(assessReceipt(100, 102.001, PCT2).isFlagged).toBe(true);
    expect(assessReceipt(100, 97.999, PCT2).isFlagged).toBe(true);
  });

  it('kg tolerances compare the kg difference', () => {
    expect(assessReceipt(1000, 1005, KG5).isFlagged).toBe(false);
    expect(assessReceipt(1000, 995, KG5).isFlagged).toBe(false);
    expect(assessReceipt(1000, 1005.001, KG5).isFlagged).toBe(true);
    expect(assessReceipt(10, 4.999, KG5).isFlagged).toBe(true);
  });

  it('no percentage when net is 0 or the percentage does not fit the column', () => {
    expect(receiptDiscrepancy(0, 5)).toEqual({ discrepancyKg: 5, discrepancyPct: null });
    expect(isBeyondTolerance({ discrepancyKg: 5, discrepancyPct: null }, PCT2)).toBe(true);
    expect(isBeyondTolerance({ discrepancyKg: 0, discrepancyPct: null }, PCT2)).toBe(false);
    expect(receiptDiscrepancy(0.01, 5000).discrepancyPct).toBeNull(); // +49999900 % does not fit numeric(7,3)
    expect(assessReceipt(0.01, 5000, PCT2).isFlagged).toBe(true);
  });

  it('accepts Decimal-like strings from Prisma and formats the tolerance', () => {
    expect(assessReceipt('100.000', 103, { value: '2.000', isPercent: true }).isFlagged).toBe(true);
    expect(toleranceText(PCT2)).toBe('2 %');
    expect(toleranceText(KG5)).toBe('5 kg');
  });
});
