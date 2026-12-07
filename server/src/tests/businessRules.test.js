// ESPTSCMS-140: unit tests of the shared business-rules component (pure functions, no database).
import { describe, it, expect } from 'vitest';
import {
  BATCH_CODE_RE,
  JOB_NO_RE,
  PRODUCER_CODE_RE,
  RECEIPT_NO_RE,
  REQUEST_NO_RE,
  batchCounterKey,
  formatBatchCode,
  formatJobNo,
  formatRequestNo,
  parseBatchCode,
} from '../rules/codes.js';
import { MAX_GROSS_KG, computeNetKg, roundKg, weightErrors } from '../rules/netWeight.js';
import {
  MACHINE_ENUMS,
  TRANSITIONS,
  TransitionError,
  assertTransition,
  canTransition,
  fromStatuses,
  isFinal,
  nextStatuses,
} from '../rules/transitions.js';
import {
  MAX_PRICE_PER_KG,
  PricingError,
  adjustmentAmount,
  adjustmentApplies,
  invoiceTotals,
  lineAmount,
  paymentTotals,
  priceErrors,
  roundMoney,
  toUnits,
} from '../rules/pricing.js';
import { DECIDABLE_STATUSES, PROCESSABLE_STATUSES } from '../rules/leafQuality.js';
import { OPEN_STATUSES } from '../controllers/collectionRequests.controller.js';
import * as rules from '../rules/index.js';

describe('batch identifiers', () => {
  const nov = new Date('2026-11-06T08:00:00+05:30');

  it('parses a batch code into year, month and sequence', () => {
    expect(parseBatchCode('GL-2026-11-0042')).toEqual({ year: 2026, month: 11, seq: 42 });
    expect(parseBatchCode(formatBatchCode(nov, 7))).toEqual({ year: 2026, month: 11, seq: 7 });
  });

  it('keeps working past 9999 batches in a month', () => {
    const code = formatBatchCode(nov, 12345);
    expect(code).toBe('GL-2026-11-12345');
    expect(BATCH_CODE_RE.test(code)).toBe(true);
    expect(parseBatchCode(code).seq).toBe(12345);
  });

  it('starts a new sequence in January at the year boundary in Sri Lanka time', () => {
    // 1 Jan 00:30 in Colombo = 31 Dec 19:00 UTC
    expect(batchCounterKey(new Date('2026-12-31T19:00:00Z'))).toBe('GL-2027-01');
  });

  it.each([
    ['month 13', 'GL-2026-13-0001'],
    ['month 00', 'GL-2026-00-0001'],
    ['3-digit sequence', 'GL-2026-11-001'],
    ['lower case', 'gl-2026-11-0001'],
    ['wrong prefix', 'RC-2026-11-0001'],
    ['trailing text', 'GL-2026-11-0001x'],
    ['empty', ''],
    ['not a string', 202611],
    ['null', null],
  ])('rejects %s', (_, code) => {
    expect(parseBatchCode(code)).toBeNull();
  });

  it('formats and validates request and transport job numbers', () => {
    expect(formatRequestNo(9)).toBe('CR-00009');
    expect(formatJobNo(123456)).toBe('TJ-123456');
    expect(REQUEST_NO_RE.test('CR-00009')).toBe(true);
    expect(JOB_NO_RE.test('TJ-123456')).toBe(true);
  });

  it.each([
    [RECEIPT_NO_RE, 'RC-0042'],
    [RECEIPT_NO_RE, 'RC00042'],
    [PRODUCER_CODE_RE, 'PRD-417'],
    [REQUEST_NO_RE, 'TJ-00001'],
    [JOB_NO_RE, 'tj-00001'],
  ])('%s rejects %s', (re, value) => {
    expect(re.test(value)).toBe(false);
  });
});

describe('weights', () => {
  it('accepts the maximum gross weight and rejects anything above it', () => {
    expect(weightErrors(MAX_GROSS_KG, 0)).toEqual([]);
    expect(weightErrors(MAX_GROSS_KG + 0.001, 0).map((e) => e.field)).toEqual(['grossKg']);
  });

  it('reports every invalid field at once', () => {
    expect(weightErrors('x', -1).map((e) => e.field)).toEqual(['grossKg', 'tareKg']);
  });

  it('rounds to gram precision', () => {
    expect(roundKg(12.3456)).toBe(12.346);
    expect(roundKg(0.1 + 0.2)).toBe(0.3);
    expect(computeNetKg(100.0005, 0.0005)).toBe(100);
  });
});

describe('status transitions', () => {
  it('every machine uses exactly the statuses of its enum, in enum order', () => {
    for (const [name, machine] of Object.entries(TRANSITIONS)) {
      expect(Object.keys(machine), name).toEqual(MACHINE_ENUMS[name]);
      for (const targets of Object.values(machine)) {
        for (const to of targets) expect(MACHINE_ENUMS[name], `${name} -> ${to}`).toContain(to);
      }
    }
  });

  it.each([
    ['greenLeafBatch', 'IN_TRANSIT', 'RECEIVED'],
    ['greenLeafBatch', 'IN_TRANSIT', 'REJECTED'],
    ['greenLeafBatch', 'RECEIVED', 'ACCEPTED'],
    ['greenLeafBatch', 'RECEIVED', 'ADJUSTED'],
    ['greenLeafBatch', 'RECEIVED', 'REJECTED'],
    ['greenLeafBatch', 'ACCEPTED', 'CONSUMED'],
    ['greenLeafBatch', 'ADJUSTED', 'CONSUMED'],
    ['collectionRequest', 'REQUESTED', 'SCHEDULED'],
    ['collectionRequest', 'SCHEDULED', 'SCHEDULED'],
    ['collectionRequest', 'REQUESTED', 'COLLECTED'],
    ['collectionRequest', 'SCHEDULED', 'COLLECTED'],
    ['collectionRequest', 'SCHEDULED', 'CANCELLED'],
    ['producerVerification', 'PENDING', 'VERIFIED'],
    ['producerVerification', 'PENDING', 'REJECTED'],
    ['receiptReview', 'PENDING', 'RESOLVED'],
    ['approval', 'DRAFT', 'ACTIVE'],
    ['approval', 'DRAFT', 'REJECTED'],
    ['approval', 'ACTIVE', 'RETIRED'],
    ['priceVersion', 'DRAFT', 'APPROVED'],
    ['priceVersion', 'APPROVED', 'RETIRED'],
    ['farmerPayment', 'PREPARED', 'APPROVED'],
    ['farmerPayment', 'PREPARED', 'REJECTED'],
    ['farmerPayment', 'APPROVED', 'PAID'],
  ])('%s: %s -> %s is allowed', (name, from, to) => {
    expect(canTransition(name, from, to)).toBe(true);
    expect(() => assertTransition(name, from, to)).not.toThrow();
  });

  it.each([
    ['greenLeafBatch', 'RECEIVED', 'RECEIVED'], // received twice
    ['greenLeafBatch', 'RECEIVED', 'IN_TRANSIT'],
    ['greenLeafBatch', 'IN_TRANSIT', 'CONSUMED'], // not inspected yet
    ['greenLeafBatch', 'REJECTED', 'CONSUMED'], // rejected leaf cannot be processed
    ['greenLeafBatch', 'REJECTED', 'ACCEPTED'], // a decision is final
    ['greenLeafBatch', 'ACCEPTED', 'REJECTED'],
    ['collectionRequest', 'COLLECTED', 'CANCELLED'],
    ['collectionRequest', 'CANCELLED', 'SCHEDULED'],
    ['collectionRequest', 'COLLECTED', 'SCHEDULED'],
    ['producerVerification', 'VERIFIED', 'REJECTED'],
    ['producerVerification', 'REJECTED', 'VERIFIED'],
    ['producerVerification', 'VERIFIED', 'VERIFIED'],
    ['receiptReview', 'NOT_REQUIRED', 'RESOLVED'], // within tolerance: nothing to review
    ['receiptReview', 'RESOLVED', 'RESOLVED'],
    ['approval', 'DRAFT', 'RETIRED'],
    ['approval', 'REJECTED', 'ACTIVE'],
    ['approval', 'RETIRED', 'ACTIVE'],
    ['priceVersion', 'REJECTED', 'APPROVED'],
    ['farmerPayment', 'PREPARED', 'PAID'], // payment must be approved first
    ['farmerPayment', 'REJECTED', 'PAID'],
    ['farmerPayment', 'PAID', 'APPROVED'],
  ])('%s: %s -> %s is refused', (name, from, to) => {
    expect(canTransition(name, from, to)).toBe(false);
    expect(() => assertTransition(name, from, to)).toThrow(TransitionError);
  });

  it('TransitionError says what was attempted', () => {
    try {
      assertTransition('farmerPayment', 'PREPARED', 'PAID');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(TransitionError);
      expect(e).toMatchObject({ machine: 'farmerPayment', from: 'PREPARED', to: 'PAID' });
      expect(e.message).toBe('Cannot change farmerPayment status from PREPARED to PAID');
    }
  });

  it('unknown machines and statuses are programming errors, not refused transitions', () => {
    expect(() => canTransition('nope', 'A', 'B')).toThrow('Unknown status machine: nope');
    expect(() => canTransition('greenLeafBatch', 'LOST', 'RECEIVED')).toThrow('Unknown greenLeafBatch status: LOST');
    expect(() => canTransition('greenLeafBatch', 'RECEIVED', 'accepted')).toThrow(
      'Unknown greenLeafBatch status: accepted',
    );
    expect(() => assertTransition('greenLeafBatch', 'RECEIVED', 'LOST')).not.toThrow(TransitionError);
  });

  it('lists next and previous statuses', () => {
    expect(nextStatuses('greenLeafBatch', 'RECEIVED')).toEqual(['ACCEPTED', 'ADJUSTED', 'REJECTED']);
    expect(fromStatuses('greenLeafBatch', 'RECEIVED')).toEqual(['IN_TRANSIT']);
    expect(fromStatuses('collectionRequest', 'COLLECTED')).toEqual(['REQUESTED', 'SCHEDULED']);
    expect(fromStatuses('collectionRequest', 'REQUESTED')).toEqual([]); // only ever created as REQUESTED
    expect(fromStatuses('receiptReview', 'RESOLVED')).toEqual(['PENDING']);
    expect(fromStatuses('producerVerification', 'VERIFIED')).toEqual(['PENDING']);
  });

  it('nextStatuses returns a copy that cannot change the rules', () => {
    nextStatuses('farmerPayment', 'PREPARED').push('PAID');
    expect(canTransition('farmerPayment', 'PREPARED', 'PAID')).toBe(false);
  });

  it('knows the final statuses', () => {
    const finals = (name) => MACHINE_ENUMS[name].filter((s) => isFinal(name, s));
    expect(finals('greenLeafBatch')).toEqual(['REJECTED', 'CONSUMED']);
    expect(finals('collectionRequest')).toEqual(['COLLECTED', 'CANCELLED']);
    expect(finals('farmerPayment')).toEqual(['REJECTED', 'PAID']);
  });

  it('the status lists used by the services come from these rules', () => {
    expect(DECIDABLE_STATUSES).toEqual(['IN_TRANSIT', 'RECEIVED']);
    expect(PROCESSABLE_STATUSES).toEqual(['ACCEPTED', 'ADJUSTED']);
    expect(OPEN_STATUSES).toEqual(['REQUESTED', 'SCHEDULED']);
  });
});

describe('money arithmetic', () => {
  it.each([
    ['1.005', 2, 101n],
    [1.005, 2, 101n], // 1.005 is 1.00499999... in binary; the decimal value is used
    [-1.005, 2, -101n],
    ['0.004', 2, 0n],
    ['-0.005', 2, -1n],
    ['12', 3, 12000n],
    ['.5', 2, 50n],
    ['1e-7', 2, 0n],
    [1e21, 2, 100000000000000000000000n],
    [{ toString: () => '245.50' }, 2, 24550n], // a Prisma Decimal
  ])('toUnits(%s, %i) = %s', (value, scale, units) => {
    expect(toUnits(value, scale)).toBe(units);
  });

  it.each([['abc'], [''], ['1.2.3'], ['.'], [null], [undefined], [Number.NaN], [Number.POSITIVE_INFINITY], [true]])(
    'toUnits rejects %s',
    (value) => {
      expect(() => toUnits(value, 2)).toThrow(PricingError);
    },
  );

  it('rounds money half away from zero, like Postgres round(numeric, 2)', () => {
    expect(roundMoney(1.005)).toBe(1.01); // Math.round(1.005 * 100) / 100 gives 1
    expect(roundMoney(2.675)).toBe(2.68);
    expect(roundMoney(-1.005)).toBe(-1.01);
    expect(roundMoney(0.125)).toBe(0.13);
    expect(roundMoney(10)).toBe(10);
  });
});

describe('pricing', () => {
  it.each([
    [412, 245, 100940], // the demo collection: 412 kg at LKR 245
    [60.5, 250, 15125],
    [12.345, 245.55, 3031.31], // 3031.31475
    [0.001, 5, 0.01], // 0.005 rounds up
    [0.1 + 0.2, 10, 3], // kg noise is removed first
    [0, 245, 0],
    [1000000, 9999.99, 9999990000],
    ['412.000', '245.00', 100940], // Decimal strings from the database
  ])('%s kg x %s/kg = %s', (kg, price, amount) => {
    expect(lineAmount(kg, price)).toBe(amount);
  });

  it.each([[245], [0], [245.5], [MAX_PRICE_PER_KG]])('price %s is valid', (price) => {
    expect(priceErrors(price)).toEqual([]);
  });

  it.each([
    ['text', '245', 'Price must be a number'],
    ['NaN', Number.NaN, 'Price must be a number'],
    ['negative', -1, 'Price cannot be negative'],
    ['3 decimals', 245.555, 'Price can have at most 2 decimal places'],
    ['too large', MAX_PRICE_PER_KG + 1, `Price cannot exceed ${MAX_PRICE_PER_KG}`],
  ])('price rejects %s', (_, price, message) => {
    expect(priceErrors(price, 'unitPrice')).toEqual([{ field: 'unitPrice', message }]);
  });
});

describe('bonus and deduction rules', () => {
  it.each([
    ['PER_KG bonus', { type: 'BONUS', basis: 'PER_KG', value: 2.5 }, 1030],
    ['PER_KG deduction', { type: 'DEDUCTION', basis: 'PER_KG', value: '1.125' }, -463.5],
    ['PERCENT deduction', { type: 'DEDUCTION', basis: 'PERCENT', value: 5 }, -5047],
    ['PERCENT with rounding', { type: 'BONUS', basis: 'PERCENT', value: 0.333 }, 336.13], // 336.1302
    ['FIXED bonus', { type: 'BONUS', basis: 'FIXED', value: 500 }, 500],
    ['FIXED rounds to cents', { type: 'BONUS', basis: 'FIXED', value: 12.345 }, 12.35],
    ['zero value', { type: 'DEDUCTION', basis: 'FIXED', value: 0 }, 0],
  ])('%s', (_, rule, amount) => {
    expect(adjustmentAmount(rule, { netKg: 412, baseAmount: 100940 })).toBe(amount);
  });

  it.each([
    ['unknown type', { type: 'GIFT', basis: 'FIXED', value: 1 }],
    ['unknown basis', { type: 'BONUS', basis: 'PER_BAG', value: 1 }],
    ['negative value', { type: 'BONUS', basis: 'FIXED', value: -1 }],
    ['missing value', { type: 'BONUS', basis: 'FIXED' }],
  ])('rejects %s', (_, rule) => {
    expect(() => adjustmentAmount(rule, { netKg: 1, baseAmount: 1 })).toThrow(PricingError);
  });

  it('decides when a rule applies', () => {
    expect(adjustmentApplies({ condition: 'ALWAYS' })).toBe(true);
    expect(adjustmentApplies({})).toBe(true);
    const quality = { condition: 'QUALITY_DECISION', decision: 'ACCEPTED_WITH_ADJUSTMENT' };
    expect(adjustmentApplies(quality, { decision: 'ACCEPTED_WITH_ADJUSTMENT' })).toBe(true);
    expect(adjustmentApplies(quality, { decision: 'ACCEPTED' })).toBe(false);
    expect(adjustmentApplies({ condition: 'GRADE', gradeId: 'g1' }, { gradeId: 'g1' })).toBe(true);
    expect(adjustmentApplies({ condition: 'GRADE', gradeId: 'g1' }, { gradeId: 'g2' })).toBe(false);
    expect(adjustmentApplies({ condition: 'GRADE', gradeId: null }, { gradeId: null })).toBe(false);
    const volume = { condition: 'MIN_PERIOD_KG', minPeriodKg: '500.000' };
    expect(adjustmentApplies(volume, { periodKg: 500 })).toBe(true); // exactly the minimum counts
    expect(adjustmentApplies(volume, { periodKg: 499.999 })).toBe(false);
    expect(adjustmentApplies(volume, {})).toBe(false);
    expect(() => adjustmentApplies({ condition: 'FULL_MOON' })).toThrow(PricingError);
  });
});

describe('payment and invoice totals', () => {
  const lines = [
    { collectionId: 'c1', netKg: 412, pricePerKg: 245 },
    { collectionId: 'c2', netKg: 60.5, pricePerKg: 250 }, // an older price stays on its collection
  ];

  it('adds line amounts and adjustments exactly', () => {
    const t = paymentTotals(lines, [1030, -5047]);
    expect(t.lines.map((l) => l.amount)).toEqual([100940, 15125]);
    expect(t.lines[0].collectionId).toBe('c1');
    expect(t).toMatchObject({ totalNetKg: 472.5, baseAmount: 116065, adjustmentsTotal: -4017, totalAmount: 112048 });
  });

  it('has no floating-point drift', () => {
    const tenths = Array.from({ length: 10 }, () => ({ netKg: 0.1, pricePerKg: 0.1 })); // 0.01 each
    expect(paymentTotals(tenths).baseAmount).toBe(0.1); // a float sum gives 0.09999999999999999
    expect(paymentTotals(tenths).totalNetKg).toBe(1);
  });

  it('an empty period totals zero', () => {
    expect(paymentTotals([])).toMatchObject({ totalNetKg: 0, baseAmount: 0, adjustmentsTotal: 0, totalAmount: 0 });
  });

  it('deductions cannot take the total below zero', () => {
    expect(paymentTotals(lines, [-116065]).totalAmount).toBe(0);
    expect(() => paymentTotals(lines, [-116065.01])).toThrow('Deductions cannot be more than the payment amount');
  });

  it('invoice total = subtotal + tax', () => {
    expect(invoiceTotals([100.1, 200.2], 45.05)).toEqual({ subtotal: 300.3, taxAmount: 45.05, total: 345.35 });
    expect(invoiceTotals([])).toEqual({ subtotal: 0, taxAmount: 0, total: 0 });
    expect(() => invoiceTotals([100], -1)).toThrow('Tax cannot be negative');
    expect(() => invoiceTotals([-100])).toThrow('Line totals cannot be negative');
  });
});

describe('rules entry point', () => {
  it('exports every rule from one place', () => {
    expect(Object.keys(rules)).toEqual(
      expect.arrayContaining([
        'computeNetKg',
        'formatBatchCode',
        'parseBatchCode',
        'canTransition',
        'fromStatuses',
        'lineAmount',
        'paymentTotals',
        'assessLeaf',
        'assessReceipt',
        'can',
        'BATCH_STATUSES',
      ]),
    );
  });
});
