/**
 * ESPTSCMS-140: money rules for pricing and farmer payments (pure, no database).
 *
 * Money is LKR with 2 decimals (numeric(12,2) prices, numeric(14,2) amounts); weights are kg with 3 decimals.
 * Amounts are computed with exact decimal arithmetic (BigInt), never with floating point, and rounded half away
 * from zero like Postgres round(numeric, 2). Inputs are first rounded to the scale they are stored at, so the
 * result is what the database CHECKs expect (e.g. order_line.line_total = round(quantity_kg * unit_price, 2)).
 * Numbers, numeric strings and Prisma Decimal values are all accepted; results are plain numbers.
 *
 * Prices are copied into every transaction (collection.pricePerKg, order_line.unitPrice,
 * farmer_payment_line.pricePerKg), so a later price change never changes a past amount.
 */
import { ADJUSTMENT_BASES, ADJUSTMENT_RULE_TYPES } from './enums.js';

export const MONEY_SCALE = 2;
export const KG_SCALE = 3;
/** numeric(12,2): largest price that fits. */
export const MAX_PRICE_PER_KG = 9999999999.99;

export class PricingError extends Error {
  constructor(message, field = null) {
    super(message);
    this.name = 'PricingError';
    this.field = field;
  }
}

const DECIMAL_RE = /^([+-])?(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i;
const pow10 = (n) => 10n ** BigInt(n);

/** Divides with rounding half away from zero (Postgres numeric rounding). */
function divRound(n, d) {
  const q = n / d;
  const r = n % d;
  if (r === 0n) return q;
  const twice = (r < 0n ? -r : r) * 2n;
  if (twice < d) return q;
  return n < 0n ? q - 1n : q + 1n;
}

/**
 * The value as an integer number of 10^-scale units, rounded half away from zero: toUnits('1.005', 2) === 101n.
 * Throws PricingError for anything that is not a finite number.
 */
export function toUnits(value, scale) {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new PricingError(`Not a finite number: ${value}`);
  if (value === null || value === undefined || typeof value === 'boolean')
    throw new PricingError(`Not a number: ${value}`);
  const text = String(value).trim();
  const m = DECIMAL_RE.exec(text);
  if (!m || (!m[2] && !m[3])) throw new PricingError(`Not a number: ${text}`);
  const [, sign, int = '', frac = '', exp = '0'] = m;
  // digits * 10^(shift) where shift counts the decimals and the exponent.
  const digits = BigInt(`${int}${frac}` || '0');
  const shift = Number(exp) - frac.length + scale;
  const units = shift >= 0 ? digits * pow10(shift) : divRound(digits, pow10(-shift));
  return sign === '-' ? -units : units;
}

/** Back from 10^-scale units to a number. */
export const fromUnits = (units, scale) => Number(units) / 10 ** scale;

/** Rounds money to 2 decimals, half away from zero: roundMoney(1.005) === 1.01 (Math.round would give 1). */
export const roundMoney = (value) => fromUnits(toUnits(value, MONEY_SCALE), MONEY_SCALE);

/** kg x price per kg, rounded to cents: collection value, order line total, farmer payment line. */
export function lineAmount(kg, pricePerKg) {
  const cents = divRound(toUnits(kg, KG_SCALE) * toUnits(pricePerKg, MONEY_SCALE), pow10(KG_SCALE));
  return fromUnits(cents, MONEY_SCALE);
}

/** Field errors for a price per kg ({field, message}[]; empty when valid). Matches CHECK price_per_kg >= 0. */
export function priceErrors(pricePerKg, field = 'pricePerKg') {
  if (typeof pricePerKg !== 'number' || !Number.isFinite(pricePerKg))
    return [{ field, message: 'Price must be a number' }];
  if (pricePerKg < 0) return [{ field, message: 'Price cannot be negative' }];
  if (pricePerKg > MAX_PRICE_PER_KG) return [{ field, message: `Price cannot exceed ${MAX_PRICE_PER_KG}` }];
  if (fromUnits(toUnits(pricePerKg, MONEY_SCALE), MONEY_SCALE) !== pricePerKg) {
    return [{ field, message: 'Price can have at most 2 decimal places' }];
  }
  return [];
}

/**
 * True when a bonus / deduction rule (US-060) applies to a payment.
 * @param rule  { condition, decision, gradeId, minPeriodKg }
 * @param ctx   { decision, gradeId, periodKg } of the collection or the payment period
 */
export function adjustmentApplies(rule, ctx = {}) {
  switch (rule.condition ?? 'ALWAYS') {
    case 'ALWAYS':
      return true;
    case 'QUALITY_DECISION':
      return rule.decision != null && ctx.decision === rule.decision;
    case 'GRADE':
      return rule.gradeId != null && ctx.gradeId === rule.gradeId;
    case 'MIN_PERIOD_KG':
      return (
        rule.minPeriodKg != null &&
        ctx.periodKg != null &&
        toUnits(ctx.periodKg, KG_SCALE) >= toUnits(rule.minPeriodKg, KG_SCALE)
      );
    default:
      throw new PricingError(`Unknown adjustment condition: ${rule.condition}`);
  }
}

/**
 * Signed amount of a bonus (+) or deduction (-) rule (US-060), rounded to cents.
 *   PER_KG  value LKR per kg of netKg
 *   PERCENT value % of baseAmount
 *   FIXED   value LKR
 * @param rule { type: BONUS | DEDUCTION, basis, value }  (value >= 0, numeric(12,3))
 */
export function adjustmentAmount(rule, { netKg = 0, baseAmount = 0 } = {}) {
  if (!ADJUSTMENT_RULE_TYPES.includes(rule.type)) throw new PricingError(`Unknown adjustment type: ${rule.type}`);
  if (!ADJUSTMENT_BASES.includes(rule.basis)) throw new PricingError(`Unknown adjustment basis: ${rule.basis}`);
  const value = toUnits(rule.value, KG_SCALE); // numeric(12,3)
  if (value < 0n) throw new PricingError('Adjustment value cannot be negative', 'value');

  let cents;
  if (rule.basis === 'PER_KG') cents = divRound(value * toUnits(netKg, KG_SCALE), pow10(2 * KG_SCALE - MONEY_SCALE));
  else if (rule.basis === 'PERCENT') cents = divRound(value * toUnits(baseAmount, MONEY_SCALE), pow10(KG_SCALE + 2));
  else cents = divRound(value, pow10(KG_SCALE - MONEY_SCALE));

  if (rule.type === 'DEDUCTION') cents = -cents;
  return fromUnits(cents, MONEY_SCALE);
}

/**
 * Totals of a farmer payment (US-061..064), as farmer_payment and farmer_payment_line store them:
 *   line.amount = lineAmount(netKg, pricePerKg); baseAmount = sum of line amounts;
 *   totalAmount = baseAmount + adjustmentsTotal, which must not be negative (CHECK total_amount >= 0).
 * @param lines        [{ netKg, pricePerKg, ... }] - pricePerKg is the price copied into each collection
 * @param adjustments  signed amounts (from adjustmentAmount or entered manually)
 */
export function paymentTotals(lines, adjustments = []) {
  let kg = 0n;
  let base = 0n;
  const priced = lines.map((line) => {
    const amount = lineAmount(line.netKg, line.pricePerKg);
    kg += toUnits(line.netKg, KG_SCALE);
    base += toUnits(amount, MONEY_SCALE);
    return { ...line, amount };
  });
  const adj = adjustments.reduce((sum, a) => sum + toUnits(a, MONEY_SCALE), 0n);
  const total = base + adj;
  if (total < 0n) throw new PricingError('Deductions cannot be more than the payment amount', 'adjustments');
  return {
    lines: priced,
    totalNetKg: fromUnits(kg, KG_SCALE),
    baseAmount: fromUnits(base, MONEY_SCALE),
    adjustmentsTotal: fromUnits(adj, MONEY_SCALE),
    totalAmount: fromUnits(total, MONEY_SCALE),
  };
}

/** Invoice totals (US-056): subtotal = sum of line totals, total = subtotal + tax (CHECK amounts >= 0). */
export function invoiceTotals(lineTotals, taxAmount = 0) {
  const subtotal = lineTotals.reduce((sum, t) => sum + toUnits(t, MONEY_SCALE), 0n);
  const tax = toUnits(taxAmount, MONEY_SCALE);
  if (subtotal < 0n) throw new PricingError('Line totals cannot be negative', 'lines');
  if (tax < 0n) throw new PricingError('Tax cannot be negative', 'taxAmount');
  return {
    subtotal: fromUnits(subtotal, MONEY_SCALE),
    taxAmount: fromUnits(tax, MONEY_SCALE),
    total: fromUnits(subtotal + tax, MONEY_SCALE),
  };
}
