/**
 * Enum values used by validation and business rules. They mirror the Postgres enums in
 * prisma/schema.prisma (a test checks that they stay in sync). Role codes are ROLE_CODES in permissions.js.
 */
export const USER_STATUSES = ['ACTIVE', 'DEACTIVATED'];
export const PERMISSION_SCOPES = ['ALL', 'OWN', 'ASSIGNED'];
export const PRODUCER_TYPES = ['SMALLHOLDER', 'ESTATE', 'ORG_MEMBER'];
export const VERIFICATION_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED'];
export const FIELD_STATUSES = ['ACTIVE', 'INACTIVE'];
export const BATCH_STATUSES = ['IN_TRANSIT', 'RECEIVED', 'ACCEPTED', 'ADJUSTED', 'REJECTED', 'CONSUMED'];
export const LEAF_DECISIONS = ['ACCEPTED', 'ACCEPTED_WITH_ADJUSTMENT', 'REJECTED'];
export const PRICE_TYPES = ['PURCHASE_GL', 'SELLING_FT'];
export const PRICE_STATUSES = ['DRAFT', 'APPROVED', 'RETIRED', 'REJECTED'];
export const COLLECTION_REQUEST_STATUSES = ['REQUESTED', 'SCHEDULED', 'COLLECTED', 'CANCELLED'];
export const TRANSPORT_JOB_STATUSES = ['ASSIGNED', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'DELAYED', 'FAILED', 'CANCELLED'];
// US-023 (ESPTSCMS-21)
export const RECEIPT_REVIEW_STATUSES = ['NOT_REQUIRED', 'PENDING', 'RESOLVED'];
export const APPROVAL_STATUSES = ['DRAFT', 'ACTIVE', 'REJECTED', 'RETIRED'];
export const AUDIT_CATEGORIES = ['BUSINESS', 'SECURITY', 'TECHNICAL'];
export const INSPECTION_SUBJECTS = ['GREEN_LEAF', 'FINISHED_TEA'];
export const TOLERANCE_TYPES = ['RECEIPT_WEIGHT', 'PROCESSING_VARIANCE', 'STOCK_COUNT'];
// ESPTSCMS-140: used by the shared rules in transitions.js and pricing.js
export const FARMER_PAYMENT_STATUSES = ['PREPARED', 'APPROVED', 'REJECTED', 'PAID'];
export const ADJUSTMENT_RULE_TYPES = ['BONUS', 'DEDUCTION'];
export const ADJUSTMENT_BASES = ['PER_KG', 'PERCENT', 'FIXED'];
