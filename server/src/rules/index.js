/**
 * Shared business-rules component (ESPTSCMS-140): pure functions with no database or HTTP code, used by the
 * services and controllers and unit-tested in src/tests/businessRules.test.js and rules.test.js.
 *
 *   codes.js          business identifiers (GL- batch codes, RC- receipts, PRD- producers, CR- requests, TJ- jobs)
 *   netWeight.js      weights: net = gross - tare, kg at 3 decimals
 *   factoryReceipt.js received weight against the collected weight and the tolerance
 *   leafQuality.js    green-leaf quality decision and accepted kg
 *   transitions.js    allowed status transitions per record type
 *   pricing.js        money: line amounts, bonus / deduction rules, payment and invoice totals
 *   permissions.js    Role & Permission Matrix v2
 *   enums.js          enum values (kept in step with prisma/schema.prisma by database.test.js)
 */
export * from './codes.js';
export * from './enums.js';
export * from './factoryReceipt.js';
export * from './netWeight.js';
export * from './pricing.js';
export * from './transitions.js';
export {
  BATCH_STATUS_FOR,
  DECIDABLE_STATUSES,
  PROCESSABLE_STATUSES,
  acceptedKgFor,
  assessLeaf,
  canProceedToProcessing,
  classify,
  rangeText,
} from './leafQuality.js';
export * from './permissions.js';
