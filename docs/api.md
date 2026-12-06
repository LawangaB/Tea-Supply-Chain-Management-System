# Smart Tea API – v1 (Sprint 1)

Base URL: `http://localhost:5000/api/v1` (production: `https://<your-api>.onrender.com/api/v1`)

- **Auth:** `POST /auth/login` sets an `httpOnly` cookie `st_session` (JWT; lifetime = the session timeout in Settings, default 8 h). Browsers send it automatically
  (`axios` with `withCredentials: true`). For Postman/curl you can also send `Authorization: Bearer <token>`.
- **Body format:** JSON. Every body is validated with zod.
- **Permissions:** every route below `/auth` is checked against the Role & Permission Matrix. The actions and their
  defaults (Matrix v2) are in [`server/src/rules/permissions.js`](../server/src/rules/permissions.js); they seed the
  `permission` / `role_permission` tables, and an administrator can change grants per role (`/roles`, below). Changes
  apply on the next request. FRM users get *own* scope: only their own producer record and its collections.
- **Time zone:** dates are stored in UTC. "Today", batch months and receipts use Sri Lanka time (Asia/Colombo).

## Error format

Every error has the same shape:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Validation failed",
             "fields": [ { "field": "tareKg", "message": "Tare weight must be less than gross weight" } ] } }
```

| Status | `code` | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Body, query parameter or field invalid (see `fields`); body is not valid JSON |
| 401 | `UNAUTHENTICATED`, `INVALID_CREDENTIALS` | No or expired session; wrong email or password (generic message) |
| 403 | `FORBIDDEN`, `ACCOUNT_DEACTIVATED` | Role is not allowed, or the record is not the user's own |
| 404 | `NOT_FOUND` | Unknown id or route |
| 409 | `CONFLICT`, `PRODUCER_NOT_VERIFIED` | Duplicate (email, NIC…), wrong state (already verified), collecting from an unverified producer |
| 413 | `PAYLOAD_TOO_LARGE` | Request body over 100 kB |
| 423 | `ACCOUNT_LOCKED` | 5 failed logins → locked for 15 min (both configurable in Settings) |
| 429 | `RATE_LIMITED` | More than 50 login attempts per IP per 15 min |

Validation rules (US-004, ESPTSCMS-70):
- `fields` has **at most one entry per field** (the first problem found). `field` is the request property, dotted for
  nested values (`gps.lat`, `results.MOISTURE`, `fields.0.areaHa`); `_` means the body as a whole (e.g. not a JSON object).
- Messages are plain language and name the field: `"Full name must be text"`, `"Status must be one of: Active,
  Deactivated"`, `"Estimated (kg) must be at least 1"`. Schemas with their own wording keep it
  (`server/src/validation/messages.js` is the default for everything else).
- Database rules that are also CHECK / unique / foreign-key constraints come back as the same field errors
  (`collection_request_estimated_kg_check` → `estimatedKg`), never as a 500.
- List endpoints: `page` must be a whole number ≥ 1 and `limit` 1–100 (default 20); `from` / `to` must be valid
  dates. Anything else is a 400 on that parameter instead of being ignored.
- The web client shows each field error under its input and lists any other field errors in a summary at the top of
  the form (`FormErrors` in `client/src/components/ui.jsx`).

## Endpoints

### Health
| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/api/health` | public | `{ "status": "ok" }` (note: not under `/v1`) |

### Auth – US-001 (ESPTSCMS-15)
| Method | Path | Who | Body / response |
|---|---|---|---|
| POST | `/auth/login` | public | `{ email, password }` → `200 { user, permissions, menu, producer }` + cookie |
| POST | `/auth/logout` | anyone | Clears the cookie → `204` |
| GET | `/auth/me` | signed in | `{ user: { id, fullName, email, phone, roles, roleNames }, permissions: [action], menu: [{ key, label, path, comingInSprint? }], producer }` (`producer` = the FRM user's own producer, else `null`) |
| GET | `/auth/password-policy` | signed in | US-009 (ESPTSCMS-75): `{ minLength, requireUppercase, requireLowercase, requireNumber, requireSymbol, rules: ["at least 8 characters", ...] }` |
| PATCH | `/auth/me` | signed in (`profile:update`) | US-006 (ESPTSCMS-72): `{ fullName?, phone? }` (`phone: ""` or `null` clears it). Any other key (email, roles…) → 400. Returns the same payload as `GET /auth/me`. Audited `PROFILE_UPDATED`. There is no `:id`: it is always the signed-in user. |
| POST | `/auth/password` | signed in (`profile:update`) | US-006: `{ currentPassword, newPassword }` → `204`. New password must meet the password policy in Settings (default ≥ 8 chars with upper case, lower case and a digit); one `newPassword` error names every rule it breaks (e.g. `Password needs at least 8 characters, an uppercase letter and a number`). Wrong current password → 400 on `currentPassword`; same as current → 400 on `newPassword`. Sets `passwordChangedAt`, clears `mustChangePassword`. Audited `PASSWORD_CHANGED` (category SECURITY, no password stored). Rate limited per IP (20 / 15 min). |

### Lookups
| GET | `/lookups` | signed in | `{ centres, orgs, roles }` for forms |
|---|---|---|---|

### Users – ADM only
| Method | Path | Body |
|---|---|---|
| GET | `/users?q=&role=&status=` | – |
| POST | `/users` | `{ fullName, email, phone?, password, roles: ["COL", ...] }` – password must meet the password policy in Settings |
| PATCH | `/users/:id` | any of `{ fullName, phone, password, roles, status: "ACTIVE"\|"DEACTIVATED" }`. Reactivating also clears a lockout. An admin can't deactivate themselves or remove their own ADM role (409). |

### Roles & permissions – US-002/008 (ESPTSCMS-74), ADM only
| Method | Path | Body / response |
|---|---|---|
| GET | `/roles` | `{ roles: [{ code, name, activeUsers }], permissions: [{ code, module, description, isSensitive, scopes: ["ALL","OWN"?], grants: { ROLE: "ALL"\|"OWN" }, defaults: { ROLE: scope }, lastChange: { at, by: { _id, fullName } }\|null }], locked: { ADM: [action] } }` |
| PUT | `/roles/:role/permissions` | `{ grants: { "producer:read": "OWN", ... }, reason? }` – the role's complete set of grants (actions left out = no access). `OWN` only where `scopes` allows it. Unknown action / bad scope → 400 on `grants.<action>`; removing a `locked` grant from ADM → 409; unknown role → 404. Returns `{ role, name, grants, changes: [{ permission, from, to }] }`. Audited as `ROLE_PERMISSIONS_CHANGED` (category `SECURITY`) when something changed. |
| POST | `/roles/:role/reset` | `{ reason? }` – back to the Matrix v2 defaults. Same response; audited as `ROLE_PERMISSIONS_RESET`. |

### Producers – US-014 (ESPTSCMS-17)
| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/producers?q=&status=&type=&centre=&page=&limit=` | MGT, COL, FRM (own) | `q` searches code, name, NIC/reg. no. and phone. Returns `{ items, total, page, limit }` |
| POST | `/producers` | MGT, COL | `{ type: SMALLHOLDER\|ESTATE\|ORG_MEMBER, fullName, nicOrRegNo, phone?, address?, centreId, orgId? (required for ORG_MEMBER), fields?: [{ division?, areaHa, variety?, gps?: {lat,lng} }] }` → `201`, status **PENDING**, code `PRD-NNNNN`, field codes `F-NNNNN-A…`. Non-estates need a valid NIC (`851234567V` / `198512345678`). Duplicate NIC → 409. |
| GET | `/producers/:id` | MGT, COL, FRM (own) | Producer + `fields` + `collections: { count, totalNetKg, lastCollectedAt }` |
| POST | `/producers/:id/verify` | MGT | US-015: only from PENDING → `VERIFIED` (409 if already verified or rejected). Status change and `PRODUCER_VERIFIED` audit entry are one transaction; of two simultaneous decisions exactly one succeeds, the other gets 409. |
| POST | `/producers/:id/reject` | MGT | `{ reason }` (3–300 chars). Only from PENDING → `REJECTED`; the reason is returned as `rejectionReason` on the producer, so officers see it. Audited as `PRODUCER_REJECTED` with the reason. |
| GET | `/producers/:id/fields` | MGT, COL, FRM (own) | `{ items, total }` |
| POST | `/producers/:id/fields` | MGT, COL, FRM (own) | `{ division?, areaHa, variety?, gps? }` (area rounded to 3 dp). Rejected producer → 409. |
| GET | `/fields?q=&producerId=&status=ACTIVE\|INACTIVE&page=&limit=` | MGT, COL, FRM (own) | US-016 field search: `q` matches field code, division, variety, producer code/name. FRM only ever gets their own fields. `{ items: [field + producer: { _id, code, fullName }], total, page, limit }` |
| GET | `/fields/:id` | MGT, COL, FRM (own) | One field + producer. Another farmer's field → 403. |
| PATCH | `/fields/:id` | MGT, FRM (own) | US-016 edit: any of `{ division?, areaHa?, variety?, gps?: {lat,lng}\|null, status?: ACTIVE\|INACTIVE }`. `gps: null` clears the location; fields are deactivated, never deleted. COL can view but not edit (403). Audited as `FIELD_UPDATED` / `FIELD_DEACTIVATED` / `FIELD_REACTIVATED`. |
| GET | `/harvests?producerId=&fieldId=&from=YYYY-MM-DD&to=YYYY-MM-DD&page=&limit=` | MGT, COL, FRM (own) | US-017: newest first. `{ items: [{ _id, harvestDate: 'YYYY-MM-DD', estimatedKg, notes, field: { _id, code, division }, producer: { _id, code, fullName }, enteredBy: { _id, fullName }, onBehalf, createdAt }], total, page, limit, totalEstimatedKg }`. FRM only gets harvests on their own fields. |
| POST | `/harvests` | FRM (own fields), COL | US-017: `{ fieldId, harvestDate: 'YYYY-MM-DD', estimatedKg, notes? }` → `201`. `estimatedKg` > 0 and ≤ 100000 (rounded to 3 dp; negative → 400 on `estimatedKg`). Date at most 30 days ahead / 365 days back (Sri Lanka time). Field must be ACTIVE; rejected producer → 409; another farmer's field → 403. `enteredBy` is the signed-in user, `onBehalf` is true when an officer recorded it. Audited as `HARVEST_RECORDED`. |

### Collections – US-020/021/022 (ESPTSCMS-20, -83, -84)
| Method | Path | Who | Notes |
|---|---|---|---|
| POST | `/collections` | COL | `{ producerId, fieldId, grossKg, tareKg, collectedAt?, requestId? }` → `201` receipt (below) |
| GET | `/collections?q=&producerId=&today=true&mine=true&from=&to=&page=&limit=` | ADM, MGT, COL, FAC, QO, FRM (own) | `{ items, total, totalNetKg, page, limit }`. `batchCode` is omitted for roles that can't view batch IDs (FRM). |
| GET | `/collections/:id/receipt` | MGT, COL, FRM (own) | Receipt (below) |

Rules for `POST /collections`:
- `netKg = grossKg − tareKg` is computed **on the server** (a `netKg` sent by the client is ignored), rounded to 3 dp.
- The request is rejected with field errors when `grossKg ≤ 0`, `tareKg < 0`, `tareKg ≥ grossKg`, or either value is not a JSON
  number (strings such as `"438"` are refused). `collectedAt` can't be in the future.
- The producer must be **VERIFIED** (409 `PRODUCER_NOT_VERIFIED`), and the field must belong to it and be active.
- Weights are stored at gram precision (3 dp); the database also enforces `net_kg = round(gross_kg − tare_kg, 3)`,
  `0 < gross_kg ≤ 10000` and `0 ≤ tare_kg < gross_kg` with CHECK constraints.
- One PostgreSQL transaction does all of the following: it takes the next receipt number `RC-NNNNN` and the next batch ID
  `GL-YYYY-MM-NNNN` (an atomic `INSERT … ON CONFLICT DO UPDATE … RETURNING` counter per month, plus unique constraints), and
  creates the `Collection` and its `GreenLeafBatch` (status `IN_TRANSIT`). It also stores the APPROVED green-leaf price version
  used and writes an `AuditLog` entry. If any step fails, nothing is saved and the numbers are not used up (no gaps).
- `requestId` (US-019, optional): the collection request this collection fulfils. It must be the same producer's and still
  `REQUESTED` or `SCHEDULED` (400 on `requestId` otherwise). In the same transaction the request moves to `COLLECTED` and
  `Collection.requestId` links them.

Receipt shape:

```json
{ "id": "…", "receiptNo": "RC-00011", "batchCode": "GL-2026-11-0006", "batchStatus": "IN_TRANSIT",
  "producer": { "id": "…", "code": "PRD-00417", "fullName": "K. Sunil Jayasinghe", "type": "SMALLHOLDER" },
  "field": { "id": "…", "code": "F-00417-B", "division": "Upper slope" },
  "centre": { "code": "GAL", "name": "Galaha" }, "collector": { "id": "…", "fullName": "Pradeep Kumara" },
  "collectedAt": "2026-11-06T03:15:00.000Z", "grossKg": 438, "tareKg": 26, "netKg": 412,
  "quality": null }
```

`quality` (US-024, ESPTSCMS-22) is the latest green-leaf inspection of the delivery's batch, or `null` until the leaf
has been inspected. It is read-only and visible to everyone who may see the collection, so a farmer sees the result of
their own delivery without any `leafquality:*` permission:

```json
{ "inspectionNo": "QI-00003", "inspectedAt": "…", "inspector": "N. Perera", "decision": "ACCEPTED_WITH_ADJUSTMENT",
  "deductionPct": 9, "acceptedKg": 374.92, "reason": "Fine leaf 60 % (standard ≥ 65 %): -5 %; …",
  "results": [{ "code": "MOISTURE", "name": "Surface moisture", "unit": "%", "value": 8, "withinStandard": false, "withinAdjustment": true }] }
```

`GET /collections` items carry the same object without `results`.

### Collection requests – US-019 (ESPTSCMS-19)
`REQUESTED → SCHEDULED → COLLECTED`, or `CANCELLED`. "Own" scope: FRM = requests of their own producer; TRN = requests whose
transport job is assigned to their transporter (a user with both roles sees either).
| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/collection-requests?status=&producerId=&from=&to=&q=&page=&limit=` | MGT, COL, FRM (own), TRN (own) | `{ items, total, page, limit }`. Open requests by `preferredDate` ascending, `SCHEDULED` by `scheduledAt`, closed ones newest first. `from`/`to` filter the preferred date; `q` matches the request no. and producer code/name. Item: `{ _id, requestNo, status, preferredDate, estimatedKg, notes, producer, field, harvest, requestedBy, scheduledAt, route, officer, scheduledBy, transportJob: { _id, jobNo, status, scheduledAt, transporter }, collection: { _id, receiptNo }, cancelReason }` |
| GET | `/collection-requests/:id` | MGT, COL, FRM (own), TRN (own) | One request; 403 outside the user's scope |
| GET | `/collection-requests/options` | COL | `{ routes (active, with centre), officers (ACTIVE users with COL), transporters (active) }` for the schedule form |
| POST | `/collection-requests` | FRM (own), COL | `{ producerId?, fieldId?, harvestId?, preferredDate: 'YYYY-MM-DD', estimatedKg?, notes? }` → `201` `REQUESTED`, `requestNo` `CR-NNNNN`. FRM: defaults to their producer, another one → 403; COL must give `producerId`. Producer must be VERIFIED (409 `PRODUCER_NOT_VERIFIED`). `harvestId` must be the producer's; field and kg default from it. Field must be the producer's and active. `preferredDate` today … +30 days (Sri Lanka time). `0 < estimatedKg ≤ 100000`. Another open request for the same harvest → 409. Audited `COLLECTION_REQUESTED` |
| POST | `/collection-requests/:id/schedule` | COL | `{ scheduledAt, routeId?, assignedOfficerId?, transporterId?, notes? }` → `SCHEDULED`. Needs a route or an officer (400). `scheduledAt` not in the past; route active; officer an ACTIVE COL user; transporter active. From `REQUESTED` or `SCHEDULED` (reschedule), otherwise 409; a concurrent change → 409. With a transporter a `TransportJob` (`COLLECTION`, `ASSIGNED`, `TJ-NNNNN`) is created and linked; on reschedule it gets the new time while the same transporter has it `ASSIGNED`, otherwise it is cancelled (and a new one created). Audited `COLLECTION_SCHEDULED` / `COLLECTION_RESCHEDULED` with old and new values (incl. `notes`) |
| POST | `/collection-requests/:id/cancel` | FRM (own, `REQUESTED` only), COL (`REQUESTED` or `SCHEDULED`) | `{ reason }` (3–300) → `CANCELLED`; an `ASSIGNED` transport job is cancelled too. Audited `COLLECTION_REQUEST_CANCELLED` |

<!-- US-023 (ESPTSCMS-21) -->
### Factory receiving – US-023 (ESPTSCMS-21)
Batch `IN_TRANSIT → RECEIVED` with one `FactoryReceipt`. `discrepancyKg = receivedKg − netKg` (3 dp), `discrepancyPct = discrepancyKg / netKg × 100` (3 dp). The receipt is checked against the `ACTIVE` `RECEIPT_WEIGHT` tolerance (in effect, highest version; its id is stored): `|discrepancy| > value` (in % when `isPercent`, else kg) → `isFlagged`, `reviewStatus` `PENDING`; otherwise `NOT_REQUIRED`. Exactly at the tolerance is within it. Permissions: `factoryreceipt:read` (ADM, MGT, FAC), `factoryreceipt:confirm` (FAC), `factoryreceipt:review` (MGT). WH and other roles → 403.
| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/factory-receipts/incoming?q=&page=&limit=` | ADM, MGT, FAC | `IN_TRANSIT` batches, oldest first: `{ items: [{ _id, batchCode, status, netKg, receiptNo, collectedAt, producer, field, centre }], total, page, limit }`. `q` matches batch code, receipt no., producer code/name |
| GET | `/factory-receipts/options` | ADM, MGT, FAC | `{ factories: [{ _id, code, name }] (active), tolerance: { _id, type, version, value, isPercent } \| null }` |
| POST | `/factory-receipts/incoming/:batchId` | FAC | `{ receivedKg, factoryId?, note? }` → `201` receipt. `0 < receivedKg ≤ 10000` (stored at 3 dp); `note` ≤ 300 (kept in the audit entry). `factoryId` must be an active factory; without it the only active factory is used (several → 400 `factoryId`). Missing batch → 404; batch not `IN_TRANSIT` or already received (also a concurrent confirm) → 409. No `ACTIVE` tolerance → 409 `NO_ACTIVE_TOLERANCE`, batch unchanged. One transaction; audited `FACTORY_RECEIPT_CONFIRMED` |
| GET | `/factory-receipts?reviewStatus=NOT_REQUIRED\|PENDING\|RESOLVED&flagged=true\|false&q=&page=&limit=` | ADM, MGT, FAC | `{ items, total, page, limit }`; `PENDING` oldest first (the review queue), otherwise newest first. Item: `{ _id, batch, factory, receivedKg, discrepancyKg, discrepancyPct, tolerance, isFlagged, reviewStatus, reviewNote, reviewedBy, reviewedAt, receivedBy, receivedAt }` |
| POST | `/factory-receipts/:id/resolve` | MGT | `{ note }` (required, ≤ 500) → `RESOLVED` with `reviewNote`, `reviewedBy`, `reviewedAt`. Only `PENDING` receipts (otherwise 409); missing → 404. Audited `FACTORY_RECEIPT_RESOLVED` |

### Incoming leaf quality – US-025 (ESPTSCMS-85)
| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/leaf-quality/parameters` | MGT, QO, FAC, COL | Approved (`ACTIVE`, in effect) green-leaf inspection parameters, newest version per code: `{ items: [{ _id, code, version, name, unit, isRequired, allowed, standard, adjustment: { min, max }, deductionPct }] }` |
| GET | `/leaf-quality/batches?status=PENDING\|DECIDED\|<BatchStatus>&q=&page=&limit=` | MGT, QO, FAC, COL | `PENDING` (default) = `IN_TRANSIT`/`RECEIVED`, oldest first; `DECIDED` = `ACCEPTED`/`ADJUSTED`/`REJECTED`. `q` matches batch code, receipt no., producer code/name. Items: `{ _id, batchCode, status, netKg, receivedKg, acceptedKg, availableKg, receiptNo, collectedAt, producer, field, centre, inspection }` |
| GET | `/leaf-quality/batches/:id` | MGT, QO, FAC, COL | One batch with its inspection (`inspectionNo`, `decision`, `adjustedKg`, `deductionPct`, `reason`, `notes`, `decidedBy`, `decidedAt`, `results: [{ parameter, value, withinStandard, withinAdjustment }]`) |
| POST | `/leaf-quality/assess` | QO | `{ results: { <parameterId>: value } }` → `{ decision, deductionPct, findings, results }`. Suggestion only, nothing saved. |
| POST | `/leaf-quality/batches/:id/decision` | QO | `{ results: { <parameterId>: value }, decision?, deductionPct?, reason?, notes? }` → `201` batch + inspection + `suggested`. Rule: all readings within standard → `ACCEPTED`; outside standard but within the adjustment range → `ACCEPTED_WITH_ADJUSTMENT` (parameter deductions add up); outside both → `REJECTED`. A missing reading or one outside the allowed range → 400 on `results.<CODE>`. `decision` overrides the suggestion and then needs `reason` (400). Adjustment needs `deductionPct` (0 < x < 100, defaults to the suggested one). Accepted kg = received kg (or net kg) × (1 − deduction); rejected = 0; it becomes the batch's `acceptedKg` and `availableKg`. Batch moves to `ACCEPTED` / `ADJUSTED` / `REJECTED` in the same transaction as the inspection; an already decided batch → 409; no approved parameters → 409. `reason` defaults to the out-of-standard readings. Audited as `LEAF_QUALITY_DECIDED`. |

### Inspection parameters & grading rules – US-027 (ESPTSCMS-87)
Green-leaf `InspectionParameter` rows, versioned by `code`. A change is a new row (version max + 1) saved as `DRAFT`; `ACTIVE` / `REJECTED` / `RETIRED` rows are never edited, so past inspections keep their version. Drafts are never used by `GET /parameters`, `/assess` or `/decision`.
| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/leaf-quality/parameters/versions?code=&status=` | MGT, QO, FAC, COL | Every version, newest first per code: `{ items: [{ _id, code, version, name, unit, isRequired, allowed, standard, adjustment, deductionPct, status, effectiveFrom, inForce, createdBy, createdAt, approvedBy, approvedAt, rejectionReason }], total }`. `inForce` = the version inspections use now |
| POST | `/leaf-quality/parameters` | QO | `{ code, name, unitCode, allowedMin?, allowedMax?, standardMin?, standardMax?, adjustmentMin?, adjustmentMax?, deductionPct?, isRequired?, effectiveFrom? }` → `201` `DRAFT` (new code = v1, existing code = next version). 400: each min ≤ max, standard/adjustment inside allowed, `deductionPct` 0..100 and required with an adjustment range, unit must exist, `effectiveFrom` (proposed) not in the past. 409: the code already has an open draft. Audited `LEAF_PARAMETER_PROPOSED` |
| PATCH | `/leaf-quality/parameters/:id` | QO | Any of the fields above except `code`, on a `DRAFT` only (409 otherwise); ranges re-checked on the merged values. Audited `LEAF_PARAMETER_EDITED` |
| POST | `/leaf-quality/parameters/:id/approve` | MGT | `{ effectiveFrom? }` (default: the proposed date if still ahead, else now; never in the past) → `ACTIVE` with approver + time. Not by the user who proposed it (403). Effective now: older `ACTIVE` versions of the code become `RETIRED` in the same transaction. Audited `LEAF_PARAMETER_APPROVED` |
| POST | `/leaf-quality/parameters/:id/reject` | MGT | `{ reason }` (3–300 chars) → `REJECTED` ("Return to QO"). Audited `LEAF_PARAMETER_REJECTED` |
### Settings – US-009 (ESPTSCMS-75), ADM only
Security settings and technical configuration, stored in `system_setting` (a missing row = the default). The settings
and their rules are defined in `services/settings.service.js`. Business rules and prices are **not** settings: they have
their own screens with approval (master data, leaf-quality rules, prices).

| Method | Path | Body / response |
|---|---|---|
| GET | `/settings` | `{ items: [{ key, category: SECURITY\|TECHNICAL, group, label, description, type: int\|bool, min?, max?, unit?, value, default, updatedAt, updatedBy: { id, fullName }\|null }] }` |
| PUT | `/settings` | `{ values: { "security.password.minLength": 12, ... }, reason? }` → same as GET. Each value is checked against its rule (400 on `values.<key>`); unknown keys and business settings (category BUSINESS) → 400; nothing is saved if any value fails. Each changed key is audited `SETTING_UPDATED` (category SECURITY or TECHNICAL, old/new value, reason). |

Keys: `security.password.minLength` (8–64, 8), `security.password.requireUppercase|requireLowercase|requireNumber` (true),
`security.password.requireSymbol` (false), `security.login.maxFailedAttempts` (3–20, 5), `security.login.lockMinutes`
(1–1440, 15), `security.session.timeoutMinutes` (15–1440, 480; applies to new sign-ins),
`technical.systemLog.retentionDays` (30–3650, 365). The password policy applies to new passwords (create user, reset,
change own); existing passwords keep working.

### Master data – US-007 (ESPTSCMS-73)
`:type` = `grades` (TeaGrade) · `tea-parameters` (InspectionParameter, subject FINISHED_TEA) · `tolerances` (Tolerance,
key = `type`) · `units` (Unit, no status). Any other `:type` → 404. Green-leaf parameters are **not** served here: they
have their own draft → approve flow under `/leaf-quality/parameters` (US-027, below), so there is one place to change the
rules incoming-leaf decisions use. Parameter codes are unique across both subjects (409). Inspection parameters are the grading rules: `allowed` range = valid input, `standard` = Accepted,
`adjustment` = Accepted with adjustment (`deductionPct`), anything else = Rejected.

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/master-data/:type?status=DRAFT\|ACTIVE\|REJECTED\|RETIRED&code=&q=` | ADM, MGT, QO, FAC, WH | `{ items, total }` – every version, by key then newest version first. Each item: values + `_id, code, version, status, effectiveFrom, createdBy { _id, fullName }, approvedBy, approvedAt, rejectionReason, isEffective` (`isEffective` = the version in force now). Units: `{ _id: code, code, name }`. |
| GET | `/master-data/:type/:id` | same | The item + `history` (all versions of its key, newest first). Units: `:id` is the unit code. |
| POST | `/master-data/:type` | QO, MGT | New key → version 1 **DRAFT**; existing key → new version (max + 1) **DRAFT**; ACTIVE/RETIRED rows are never changed. One open draft per key (409). Bodies: grades `{ code, name, description?, sortOrder? }`; parameters `{ code, name, unitCode, allowedMin?, allowedMax?, standardMin?, standardMax?, adjustmentMin?, adjustmentMax?, deductionPct? (0–100), isRequired? }` (each min ≤ max, standard and adjustment inside allowed, `unitCode` must exist, a code can't be used by both subjects – 409); tolerances `{ type: RECEIPT_WEIGHT\|PROCESSING_VARIANCE\|STOCK_COUNT, value ≥ 0, isPercent?, description? }`. **Units**: MGT only, `{ code, name }`, created directly (audited `UNIT_CREATED`). Audited `MASTER_DATA_PROPOSED` with the version in force as old value. |
| PATCH | `/master-data/:type/:id` | QO, MGT | Edit a DRAFT (any subset of the values; the code/type can't change → 400). Only while DRAFT (409) and only by its creator or any QO (403). Range rules are re-checked on the merged values. Units → 409. |
| POST | `/master-data/:type/:id/approve` | MGT | `{ effectiveFrom? }` (ISO date-time, default now, may be future, not past → 400). DRAFT → ACTIVE, sets `approvedBy/At`. If effective now, older ACTIVE versions of the key become RETIRED in the same transaction. Approver = creator → 409. Audited `MASTER_DATA_APPROVED`. |
| POST | `/master-data/:type/:id/reject` | MGT | `{ reason }` (3–300) → REJECTED with `rejectionReason`. Audited `MASTER_DATA_REJECTED`. |

For other stories: `services/masterData.service.js` exports `getEffective(type, code, at = now)` (e.g. `getEffective('tea-parameters', 'FT_MOISTURE')`) (ACTIVE version with the
latest `effectiveFrom <= at`, tie → highest version; drafts never returned) and `listEffective(type, at)` (one per key).
Store the returned row's `id` (e.g. `InspectionResult.parameterId`, `FactoryReceipt.toleranceId`) so later changes don't alter past decisions.

### Dashboard – ESPTSCMS-145
| GET | `/dashboard/today` | MGT | `{ date, totalNetKg, collectionsCount, producersSupplied, pendingProducers, verifiedProducers, byCentre: [{ centre, netKg, count }], recent: [...] }` |
|---|---|---|---|

## Data model (PostgreSQL / Prisma)

`User` (table `app_user`), `CollectionCentre`, `ProducerOrg`, `Producer`, `Field`, `PriceVersion`, `Collection`, `GreenLeafBatch`,
`Counter`, `AuditLog`. The schema is [`server/prisma/schema.prisma`](../server/prisma/schema.prisma) and follows the ERD:
UUID primary keys, foreign keys for every reference, Postgres enums for roles and statuses. `GreenLeafBatch.collectionId` is a
unique 1:1 link to its `Collection`. Business rules the database enforces itself (CHECK constraints, append-only audit log) are
in [`migrations/*_db_rules`](../server/prisma/migrations).

Ids are UUID strings. Responses keep the shapes of the first version: producers, fields, users, centres and organisations carry
their id as **`_id`**, while collections and receipts use **`id`**. A malformed id in a URL returns 404. `AuditLog` is append-only:
it has no routes, and a database trigger refuses `UPDATE` and `DELETE`.

Audited actions: `LOGIN_SUCCESS`, `LOGIN_FAILED`, `LOGIN_BLOCKED`, `LOGOUT`, `USER_CREATED`, `USER_UPDATED`, `USER_ROLES_CHANGED`,
`USER_DEACTIVATED`, `USER_REACTIVATED`, `PRODUCER_REGISTERED`, `PRODUCER_VERIFIED`, `PRODUCER_REJECTED`, `FIELD_CREATED`, `COLLECTION_CREATED`.
