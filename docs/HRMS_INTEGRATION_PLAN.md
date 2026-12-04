# TOMS ↔ company HRMS: attendance and leave

## Proposed scope

The company owns the HRMS and can modify its backend. The proposed workflow lets trainers use TOMS
for attendance and leave rather than enter the same information in two apps.
The read-only AFH attendance integration is implemented; see [AFH attendance](AFH_ATTENDANCE.md).
This document proposes future two-way integration. HRMS production writes are not configured.

## Recommended ownership

| Data / action | Authority | What TOMS does |
| --- | --- | --- |
| Employee identity and employment status | HRMS | Map an immutable HRMS employee ID to the existing trainer; display and periodically reconcile permitted profile fields |
| Training timetable, replacements and PLP | TOMS | Own operations and publish permitted duty/performance summaries under the expanded contract below |
| Daily attendance captured through TOMS | TOMS captures; HRMS owns payroll acceptance | Send normalized daily attendance and corrections; display HRMS acceptance or validation errors |
| Leave policies, holidays used for payroll and balances | HRMS | Read balances/policies; translate TOMS leave types using an agreed mapping |
| Leave application | Trainer uses TOMS | Create one local request, queue it for HRMS, then display the returned HRMS request ID/status |
| Approval / rejection / cancellation authority | HRMS (recommended) | Mirror confirmed decisions; do not allow independent conflicting approval decisions in both apps |

TOMS has training-specific attendance types and a 21st–20th reporting cycle.
Agree explicitly how leave, break, comp-off, week-off, holiday, OIF, half days,
late punches, retrospective edits and transferred/archived trainers map to HRMS.
Do not infer payroll treatment from a training attendance label. Store calendar
dates in `YYYY-MM-DD` with the agreed business timezone `Asia/Kolkata`; use UTC
timestamps and explicit offsets for individual punches.

## Data flow

```mermaid
flowchart LR
  Trainer --> TOMS[TOMS interface]
  TOMS --> API[TOMS backend]
  API --> DB[(Local record + durable outbox)]
  DB --> Worker[Integration worker]
  Worker --> HRMS[Company HRMS API]
  HRMS --> Webhook[Signed status webhook]
  Webhook --> API
  API --> TOMS
```

Do not put HRMS credentials in the browser or require trainers to sign in to
HRMS to complete ordinary attendance/leave tasks. Single sign-on is a separate
optional improvement, not a prerequisite for backend integration.

## API contract to agree with the HRMS team

These are proposed HRMS endpoints, not existing TOMS routes.

| Endpoint | Purpose / required behavior |
| --- | --- |
| `GET /integration/v1/employees?updatedSince=...&cursor=...` | Paginated employee changes with stable employee ID, active status and source version |
| `GET /integration/v1/employees/{employeeId}/leave-balances` | Balance by leave type, effective date and policy version |
| `PUT /integration/v1/attendance/{employeeId}/{date}` | Idempotent daily upsert; unique employee/date identity, source version and acknowledgement |
| `POST /integration/v1/leave-requests` | Create with `Idempotency-Key` and unique `sourceRequestId`; repeat returns the same request, never a second record |
| `GET /integration/v1/leave-requests/{id}` | Authoritative current status and version, including validation/rejection reason |
| `POST /integration/v1/leave-requests/{id}/cancellations` | Idempotent cancellation request with selected dates; HRMS confirms resulting balance/status |
| `GET /integration/v1/changes?cursor=...` | Recovery feed for missed webhooks and scheduled reconciliation |
| TOMS `POST /api/integrations/hrms/events` | Proposed receiver for signed HRMS approval/rejection/cancellation/balance events |

For every response/event agree: contract version, stable IDs, source version,
timestamps, trace ID and machine-readable error code. Attendance acknowledgements
must distinguish accepted from queued/rejected. Use a company/site identifier
where employee IDs are not globally unique. Map immutable IDs rather than names
or email addresses; names and email can change.

Example leave fields:

```json
{
  "sourceSystem": "toms",
  "sourceRequestId": "stable-toms-leave-id",
  "employeeId": "immutable-hrms-employee-id",
  "leaveType": "agreed-leave-type-code",
  "startDate": "2026-11-10",
  "endDate": "2026-11-12",
  "dayFraction": 1,
  "reason": "Employee-provided reason",
  "sourceVersion": 1
}
```

The HRMS must store/enforce uniqueness of `(sourceSystem, sourceRequestId)`.
If the same key arrives with different data, return a conflict rather than
silently changing the original. Corrections should use a versioned update or
cancellation endpoint defined in the contract.

## Reliability and user-visible behavior

1. Save the TOMS change and its outbox event in the same MongoDB transaction.
   The HTTP request should not wait for a slow HRMS call. Do not call HRMS inside
   a transaction that MongoDB may retry.
2. A persistent worker claims queued work with a lease, processes dependent
   changes in order per employee/request, and records the acknowledgement.
   Unrelated employees can process concurrently with a bounded worker limit.
3. Retry network/time-limit/5xx/429 failures with backoff and jitter, honoring
   `Retry-After`. Reuse the original idempotency key. Do not endlessly retry
   validation or permission failures.
4. If HRMS cannot support an idempotent create, query by sourceRequestId before
   resending a timed-out request. An uncertain response is not proof of failure.
5. Verify webhook signatures and timestamps, deduplicate event IDs, and reject
   stale source versions. Persist receipt before acknowledging. Poll the changes
   feed to recover missed events.
6. Reconcile daily totals and leave statuses on a schedule. Surface mismatches
   and stuck requests in an admin view with trace IDs and a safe retry action.

Show trainers separate **request status** and **sync status**:

| Situation | Trainer sees |
| --- | --- |
| Saved in TOMS, not yet acknowledged | Pending HRMS sync |
| Accepted by HRMS, awaiting approval | Pending approval |
| Approved/rejected by HRMS | Confirmed decision and reason where permitted |
| HRMS is temporarily unavailable | Saved; sync delayed — do not reapply |
| Invalid employee mapping or leave type | Needs administrator attention; existing request retained |
| Cancellation sent but not confirmed | Cancellation pending; balance not assumed restored |

Existing TOMS replacement/attendance effects should follow confirmed leave
decisions. Decide whether tentative requests reserve timetable availability;
do not automatically treat a queued request as approved leave.

## Authentication and operational boundaries

- Use separate sandbox and production service credentials, held only by the
  backend/secret store. Agree on service-to-service OAuth credentials or an
  equivalent company-approved mechanism with minimum attendance/leave scopes.
- TOMS still authenticates the trainer and checks whether they can act for that
  employee. HRMS must independently restrict the integration account's scope.
- HTTPS and approved destination allowlists; no user-supplied integration URLs.
- Webhooks have a dedicated signing secret, replay window and event-ID store.
- Redact tokens and sensitive leave text from logs. Send only the attendance
  fields HRMS needs; photos/location/raw punch evidence require a separate
  explicit data contract and access policy.
- Define credential rotation, rate limits, retention, outage ownership and
  alerting. A Mongo-backed outbox is enough initially; introduce another queue
  service only if measured throughput requires it.

## Delivery phases and acceptance

| Phase | Deliverable | Acceptance |
| --- | --- | --- |
| 1 — joint contract | Field/type mapping, ownership decisions, endpoint schemas, auth and sandbox fixtures | TOMS and HRMS teams approve examples and all edge cases |
| 2 — read-only connection | Employee mapping and leave-balance display | No cross-employee access; transfer/deactivation and changed emails handled |
| 3 — leave pilot | Apply/cancel in TOMS; queued delivery; HRMS decision webhook | Double clicks, retries, lost response, duplicate/out-of-order events, insufficient balance and partial cancellation create no duplicates |
| 4 — attendance pilot | Daily upserts and versioned corrections | Correct timezone/pay-period boundaries; older updates cannot overwrite newer corrections; daily reconciliation matches |
| 5 — controlled rollout | Small trainer group, monitored queue/reconciliation, then broader rollout | Trainers complete both workflows through TOMS; rollback can pause new outbound sync without losing queued records |

Before coding the connector, the joint team needs to settle: HRMS approval owner,
attendance/leave type mapping, half-day and comp-off rules, immutable employee
IDs, whether historical records should be imported, API limits, and the pilot
group. Historical import and payroll acceptance should follow a reviewed pilot.

## Expanded trainer integration inventory — 24 November 2026

This section expands the proposal against the TOMS repository. HRMS source,
API documentation, identity infrastructure and company policy documents have not
been provided. HRMS capabilities, approval ownership and delivery targets below
are recommendations for joint confirmation. The earlier attendance/leave API
proposal and the expanded responsibilities should be reviewed together.

### Complete ownership matrix

| Domain | Authority | HRMS team delivers | TOMS team delivers |
| --- | --- | --- | --- |
| Employee identity | HRMS | Immutable employee UUID, employee number/history, names and employment dates | Trainer mapping and historical identity preservation |
| Company organization | HRMS | Legal entity, business unit, department, designation, manager and effective dates | Company-to-campus mapping and cost attribution |
| Teaching profile | TOMS for operational fields | Permitted training-profile view | Skills, subjects, trainer codes and local workload |
| Login and permissions | Company identity provider and each app | Identity lifecycle and HR permissions | Account linking, campus and subject scope |
| Attendance capture | TOMS | Daily ingestion, validation and acknowledgement | Punches, OIF, manual entries, corrections and provenance |
| Payroll attendance | HRMS | Payable units, deductions, overtime, locks and adjustments | Acceptance and correction status display |
| Leave policy and balance | HRMS | Entitlement, accrual, eligibility, charge units and balances | Policy/balance display with freshness |
| Leave application | Either app as an interface | Canonical application and deduplication | Trainer submission and class-impact preview |
| Campus recommendation | TOMS | Accept operational recommendation and actor context | Review coverage and replacement requirement |
| Final leave decision | HRMS recommended | Authorize decisions and update balances | Mirror confirmed outcomes and apply training effects |
| Comp-off earned evidence | TOMS | Validate eligibility and amount | Worked date, OIF, source attendance and operational approval |
| Comp-off balance/redemption | HRMS recommended | Ledger, expiry, reservation, consumption and release | Authoritative balance display and redemption requests |
| Food allowance | TOMS capture; HRMS settlement | Rates, eligibility, approval, payment and adjustment | Meal claims and corrections |
| Timetable and replacement | TOMS | Relevant duty summaries | Scheduling, coverage, cancellations and notifications |
| Academic calendar | TOMS | Campus closure context | Teaching holidays and class exceptions |
| Employment calendar | HRMS | Shifts, base holidays, weekly offs and payroll periods | Effective work-policy context |
| Late/compliance | TOMS training review; HRMS HR cases | Reviewed summary and separate company case handling | Warnings, misconduct review and local compliance |
| PLP/observations/feedback | TOMS | Approved appraisal summaries | Calculations, source inputs, overrides and release |
| Tickets | Originating app by case type | HR-case intake and outcomes | Training cases and linked escalations |
| Notifications and audit | Each app for its own actions | HR notifications and audit | Operational notifications and audit |

Approval controls can appear in TOMS while HRMS validates and commits the final
decision. HR must decide whether campus recommendation precedes HR approval.
Configure one workflow per employee population and effective period. Every
request retains its authority through a cutover.

### Verified TOMS surfaces and integration implications

| Source | Existing behavior | Required integration treatment |
| --- | --- | --- |
| `backend/models/Trainer.js` | Contact/employee details, skills, joining date, operational/employment states, resignation, successor and transfer dates | Immutable mapping and effective-dated lifecycle |
| `backend/models/User.js`, `AcademicUserAssignment.js` | Trainer links, roles, subject coordinator/evaluator assignments and session/reset state | Separate company and teaching permission mappings |
| `backend/models/TrainerDailyAttendance.js` | Unique trainer/date, attendance type, OIF, hours, meals, punch source/time and optional evidence | Stable source identity, revision and provenance |
| `backend/controllers/trainerAttendanceController.js` | Resolves saved rows with schedule, approved leave, Sunday, holiday and employment context | Export the resolved view and its recorded/derived sources |
| `backend/routes/photoPunchRoutes.js`, `webhookRoutes.js` | Camera/location capture and WhatsApp punch ingestion | Publish after commit with source/deduplication preserved |
| `backend/models/Leave.js`, `controllers/leaveController.js` | Full-day/slot leave, breaks, replacements, cancellation and partial splits | Canonical HR request plus segment/root lineage |
| `backend/models/CompOff.js`, `utils/compOffService.js` | Worked date, UID, fractional count, pending/closed, availed date and consume/release | Explicit legacy-state mapping and ledger allocations |
| `backend/utils/foodAllowanceTypes.js` | Seven combinations of three meals plus empty selection | Explicit meal booleans and clearing semantics |
| `backend/models/LatePunchReview.js`, `TrainerCompliance.js` | Reviewed outcomes, monthly marks and remarks | Reviewed-state export and restricted access |
| `backend/models/TrainerObservation.js`, `TrainerPlpOverride.js`, `controllers/plpController.js` | Observations, feedback, attendance/compliance components and overrides | Score scale, cycle, version and publication state |
| `backend/models/Ticket.js` | Trainer-linked cases, statuses and updates | Restricted escalation contract |
| `backend/utils/academicTermContext.js` | Term-specific teaching references and partitions | Employee mapping across terms and term IDs for teaching records |

The daily record stores punch-in and optional teaching/preparation hours. Complete
shift punch-out and verified working duration need additional implementation if
HR requires them. Planned teaching hours and payroll hours require distinct
definitions.

### General company information and lifecycle

| Group | HRMS publishes where required | TOMS usage |
| --- | --- | --- |
| Identity | Company ID, immutable employee UUID, employee number/history, display name | Mapping and directory |
| Employment | Join/last-working date, category, probation/confirmation and active/suspended/exited state | Effective eligibility |
| Organization | Legal entity, business unit, company department, designation, manager UUID and HR contact | Routing and attribution |
| Assignment | Base, campus/client, effective from/to and timezone | Roster and local policy |
| Work policy | Shift/calendar, weekly off, attendance/leave/allowance policy IDs | Policy display and validation |
| Contact | Approved work email and required phone | Communication and permitted punch matching |
| Lifecycle | Transfer, relocation, manager change, absence, exit and rehire | Effective local changes and history |

Recruitment, offers, contracts, salary, bank/tax/statutory identifiers, benefits,
insurance, medical documents, dependants, assets and final settlement remain
HRMS-owned. TOMS receives an eligibility/status reference only for a defined
dependency. Each extension needs a field allowlist and recipient role. HRMS can
provide verified qualifications; TOMS can provide training skills and development
summaries through an agreed field mapping.

Add employee mapping with company ID, immutable UUID, TOMS trainer ID, current
and previous employee numbers, validity dates, mapping state and last verified
source version. Login subject mapping is separate. Review roster matches by
employee number; aliases such as K Divya/Divya K need confirmed identity. Route
ambiguous records to an administrator before delivery.

On joining, create/link the trainer and provision local access. On transfer,
effective-date the assignment while preserving past attendance/subject context.
On resignation, stop future assignment eligibility and revoke access according to
company policy while retaining authorised history/corrections. Rehire should
preserve person identity and add an employment episode where supported.
Operational unavailable/archived and HR employment status need separate fields.
Shared trainer identity and term-specific teaching roles both need lifecycle
handling.

### Attendance details and code mapping

The daily contract includes company/employee UUID, source attendance ID, date,
source revision, changed-at time, recorded/resolved type, OIF array, original OIF
text, source, punch-in instant, class/preparation minutes, meal flags, evidence
status and rule version. Mark fields as missing, recorded or derived. Normalize
slash/comma OIF lists through an agreed parser and effective assignment catalog.

| TOMS code | Context sent | HRMS meaning to agree |
| --- | --- | --- |
| `oif` | Working assignment and evidence | Payable presence |
| `leave` | Canonical request and date segment | HR leave category and charge |
| `leave_oif` | Leave with duty attribution | Permitted mixed duty and units |
| `lwo` | L.W.O context, including Sunday leave resolution | Exact company classification |
| `comp_off` | Credit allocation and leave date | Debit/release |
| `exit` | Operational exit date/context | Employment episode and payroll stop |
| `break` | Operational break | Paid/unpaid or assignment effect |
| `week_off` | Calendar weekly off | Payable treatment |
| `week_off_oif` | Weekly-off duty | Comp-off/overtime eligibility |
| `e_leave` | Existing special leave context | HR code and conditions |
| `holiday_oif` | Holiday duty | Holiday-work policy |
| `holiday` | Applicable holiday | Company/base calendar |
| `other_base` | Receiving base and assignment | Attendance owner and costs |

Preserve raw codes alongside HR classification. Missing punches, scheduled
classes, default labels and meal-only entries cannot independently establish a
verified shift. Transmit incomplete evidence explicitly. TOMS dates are canonical
calendar keys stored at UTC midnight; some older leave/comp-off helpers depend on
process timezone. Validate historical dates and consolidate adapter conversions.

HRMS distinguishes durable receipt from business acceptance. Attendance edits,
punch deletion, OIF/meal corrections and derived leave/calendar effects generate
new revisions. After payroll closure, HRMS routes corrections through an audited
adjustment workflow and retains the settled revision. HRMS publishes explicit
period boundaries. TOMS PLP has a 21st–20th cycle; agree payroll bounds separately.

### Leave workflow, segment lineage and replacement effects

1. TOMS reads current balance/policy and previews affected classes.
2. Trainer submits dates, type, day/time units, reason and operational scope.
3. TOMS atomically commits local request and outbox work.
4. HRMS creates the canonical request idempotently, checks overlap/eligibility and reserves balance per policy.
5. Campus manager recommends coverage where required.
6. HRMS validates the actual approver, commits decision/balance and emits its versioned outcome.
7. TOMS applies confirmed attendance, availability and replacement effects through recoverable operations.

Introduce business states for submitted, under-review, approved, rejected,
cancellation-requested and cancelled alongside local drafts. Integration delivery
states remain separate. Record approver UUID, decision timestamp, reason, policy
version and decision revision. TOMS slot scope describes teaching coverage; HR
half-day AM/PM or hourly charge needs a separate explicit mapping.

Route final local approval actions to HRMS for integrated populations. Handle
HRMS-originated requests as well. Existing TOMS partial cancellation can create
new remaining-range records. Add root/group ID, segment IDs and superseded-record
references so HRMS charges active dates once. Full/partial cancellations remain
pending until balance release is confirmed. Approved date/type changes use an
agreed amendment or cancellation/reapply flow.

Show HR approval confirmed separately if local operational effects still need
retry. Replacement revocation updates availability and workload. Deduplicate
notifications by decision/effect ID.

### Comp-off state and ledger

Current TOMS pending means available earned credit; closed means availed. The
UID index is non-unique, historical seed rows include intentional duplicates,
and counts may be fractional. The helper consumes whole rows and can reject a
larger row when only a smaller amount is needed. Review opening balances before
import.

The trainer profile's latest employee ID is authoritative for the Comp Offs
screen and totals. Historical role-related ID changes are expected and should
not produce multiple-ID warnings. Stable trainer mapping keeps earlier credits
available after an employee-number change.

HRMS should maintain ledger entries for earned, approved, reserved, consumed,
released, expired, corrected and reversed units. Keep approval state separate
from available balance. Every entry has canonical ID and stable source credit
identity. An employee-prefixed UID can remain a display reference; source
uniqueness must be enforced independently.

TOMS sends worked date, attendance revision, OIF, proposed units and operational
approver. HRMS decides eligibility, amount, expiry and policy. Redemption
atomically allocates eligible credit to the request/date. Concurrent requests
cannot spend the same units. Cancellation releases the exact allocation and
partial use preserves lineage. For integrated employees, route existing local
attendance consume/release effects through the HRMS ledger with acknowledgements.

Agree fractional units, same-date multiple credits, retroactive changes, expiry,
relocation and exit handling. Historical duplicate UIDs and ambiguous trainer links
must be resolved before accepting an opening balance.

### Meals, expenses and settlement

Send explicit breakfast/lunch/dinner booleans, employee, date, base, OIF, source
claim ID and revision. Clearing meals sets all flags false. Omitted patch fields
mean unchanged. HRMS owns rates, currency, eligibility, duplicate checking,
settlement and adjustment. Claimed meals and approved amounts remain separate.

Dinner on 21 November and breakfast/dinner on 22 November are separate daily
claims. A meal-only row carries limited evidence provenance so its default OIF
label does not establish a verified payroll day. Corrections after settlement
produce linked adjustments. Travel, accommodation, advances and receipts can
use a later HRMS expense contract linked from relevant training tickets.

### Performance, training activity and employee cases

| Record | HRMS receives | TOMS owns/retains |
| --- | --- | --- |
| Assignments | Campus/client, subject, dates and duty summary | Timetable, venues, classes and students |
| Replacements | Coverage identity, duty date and delivery status | Assignment, acceptance and cancellation |
| Hours | Planned/delivered/preparation units and calculation version | Timetable and evidence |
| Topic tracking | Completion/compliance summary where required | Topics and class/student detail |
| Late review | Reviewed outcome and policy version | Capture evidence and review |
| Compliance | Authorised summary and count | Restricted remarks and history |
| Observations | Released score/date/evaluator/rubric | Demo/class context |
| Feedback | Aggregate score, response count and period | Student identity and raw answers |
| PLP | Cycle, component/final scores, override and release state | Calculation inputs/rules and override history |
| Tickets | Escalated HR summary and cross-linked status | Training workflow |

TOMS currently reviews punches after 08:40 IST with a first-monthly-mark warning
and compliance for later marks. Send effective policy identity. HRMS owns any
separately authorised payroll/disciplinary consequence.

PLP snapshots include score scale, exact cycle, calculation version and
provisional/final state. Preserve override provenance. Missing observations or
feedback need eligibility context. Months without conducted monthly assessments
are omitted from assessment reporting under the current rule. HR defines how
missing eligible components affect company appraisal.

Training tickets cover college, coordinator, venue, accommodation and trainer
issues. Map HR escalations to canonical HR case IDs. Agree sensitive case access,
attachment permissions, notification recipients and retention.

### Secure gateway design

Use OAuth 2.0 client credentials with separate directional clients and sandbox/
production identities. Prefer private-key JWT or mutual TLS client authentication
where supported. Validate issuer, audience, expiry and scope on every call and
rotate keys with overlap. Use short-lived access tokens and backend secret
storage. These recommendations follow current OAuth security guidance.
[OAuth security BCP, RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html)

Each app checks company/employee boundaries, service scopes, permitted fields,
action and decision state. Human approvals require trusted actor context through
company identity/token exchange or an agreed signed delegation; a user ID in a
JSON body alone cannot confer authority. Check object permissions on each
employee-specific operation.
[OWASP API Security Top 10](https://api-security.owasp.org/editions/2023/en/0x11-t10/)

Proposed scopes include employees.read, attendance.read/write, leave.submit/read/
decide, compoff.earn/redeem, allowances.write, performance.read and events.write.
Restrict each service to authorised employee populations. Record service and
human actor separately. HRMS validates reporting hierarchy and company approval
rules, including any adopted self-approval restriction.

Optional company SSO uses OpenID Connect authorization code with PKCE and an
account-linking/recovery plan. User authentication and machine credentials have
separate lifecycles. Integration serializers explicitly allow exported fields.
TOMS CAMU credentials, app passwords and session fields require exclusion from
employee payloads. Logs redact tokens and unnecessary leave/case text. Evidence
access requires its own permission, expiry and audit trail.

### Expanded endpoint contract

The paths below extend the earlier API proposal. They describe new integration
interfaces. Existing browser-session routes need service-authenticated adapters
and reusable business services.

| Provider | Proposed endpoint | Required behavior |
| --- | --- | --- |
| HRMS | `GET /integration/v1/employees/{id}/policies` | Effective leave/shift/calendar/allowance context |
| HRMS | `GET /integration/v1/periods?employeeId=...` | Period boundaries, lock and correction rules |
| HRMS | `POST /integration/v1/attendance-corrections` | Audited correction of settled attendance |
| HRMS | `POST /integration/v1/leave-requests/{id}/recommendations` | Campus coverage recommendation |
| HRMS | `POST /integration/v1/leave-requests/{id}/decisions` | Version-checked authorised approval/rejection |
| HRMS | `POST /integration/v1/comp-off-credits` | Idempotent earned-credit proposal |
| HRMS | `GET /integration/v1/employees/{id}/comp-off-balance` | Available, reserved, expired units and as-of version |
| HRMS | `POST /integration/v1/comp-off-allocations` | Atomic reserve/consume tied to request/date |
| HRMS | `POST /integration/v1/comp-off-allocations/{id}/releases` | Idempotent allocation release/reversal |
| HRMS | `PUT /integration/v1/meal-claims/{sourceClaimId}` | Versioned claim and explicit clearing |
| HRMS | `PUT /integration/v1/performance-snapshots/{sourceSnapshotId}` | Published performance input |
| HRMS | `POST /integration/v1/employee-cases` | Restricted case escalation |
| TOMS | `GET /api/integrations/hrms/v1/attendance?cursor=...` | Authorised source recovery feed |
| TOMS | `GET /api/integrations/hrms/v1/assignments?employeeId=...` | Duty summary |
| TOMS | `GET /api/integrations/hrms/v1/performance?employeeId=...&cycle=...` | Published score summary |
| TOMS | `GET /api/integrations/hrms/v1/records/{sourceId}` | Authorised source state for reconciliation |

Version the HRMS event receiver as `/api/integrations/hrms/v1/events` when
finalizing the contract. Define all payloads and errors in OpenAPI 3.1, with
event schemas and synthetic examples in the same shared contract repository.

Every event contains schema version, unique event ID, company/employee identity,
source system, entity type/ID/revision, event type, occurrence time, effective
date, correlation ID and allowlisted data. Updates use an expected revision or
If-Match. Creates enforce unique source identity and idempotency key scoped to
company/client/operation; changed payload under the same key returns conflict.
Keep permanent source uniqueness for credits and retain command receipts across
the agreed replay horizon.

Use stable cursor/high-water semantics for feeds, including tombstones and
reversals. Standard errors contain safe code/message, field errors, trace ID and
retryability. Agree validation, authentication, permission, conflict, rate limit
and transient-service errors. Asynchronous acceptance returns a status resource;
durable receipt and business success have distinct response semantics.

### Consistency, support and monitoring

Both producers commit business changes and outbox events together. Workers use
durable leases, bounded concurrency and entity dependency order. Receivers
persist an inbox event before acknowledgement and apply effects idempotently.
Never perform a remote call inside a transaction that the database may retry.

Sign webhooks over raw body, delivery timestamp and key ID. Agree replay window,
clock tolerance, key overlap and deduplication retention. Compare entity versions;
fetch canonical state or replay gaps when an event arrives out of order. Carry
origin/provenance so mirrored changes cannot loop as new user actions.

Daily reconciliation compares identity mappings, attendance revisions, accepted
days, leave segments/states, credit ledger units, meals and settlements using
counts, canonical checksums and balances. Provide last-sync time, queue age,
retry/permanent failures, mapping issues, stale balances and record-specific
replay/fetch-current-state controls. Audit repairs and restrict maintenance writes
to processes that also publish events or trigger reconciliation.

Initial targets for discussion are 95% of ordinary events synced within one
minute, stuck/permanent-failure alerts within 15 minutes, nightly reconciliation
and a pre-payroll comparison. Agree deactivation revocation deadlines, support
ownership, retention and recovery targets after measuring the pilot. HR/security
must establish record-specific retention obligations.

### TOMS engineering backlog

| Item | Deliverable |
| --- | --- |
| Employee mapping | Immutable HRMS identity, employment episode and effective mapping history |
| Configuration/auth | Environment-specific clients, endpoints, issuer/audience, scopes and population flags |
| Outbox/inbox | Transactional events, deduplication, revisions, leases, retries and operator queue |
| Serializers | Field allowlists, canonical dates, OIF parser, units and evidence provenance |
| Attendance | Revisions for capture/edit/delete and derived dependency changes; payroll acceptance |
| Leave | Canonical request/group/segment IDs, recommendation, owner and confirmed decision version |
| Comp-off | Ledger/allocation references and explicit legacy/integrated authority mode |
| Meals | Source claim revision, acceptance, settlement and adjustment linkage |
| Shared services | Reusable leave/attendance/credit effects for browser and integration callers |
| Audit | Source, before/after, service actor, human actor, reason and correlation ID |
| Screens | Business/sync states, freshness, failures, payroll lock and mapping review |
| Operations | Recovery feeds, reconciliation, replay and dashboard |

Existing updatedAt values can help initial discovery but do not replace a durable
change log. Earlier operational database changes to attendance, meals and comp-off
need initial backfill. Recurring changes should use instrumented business services.

### HRMS engineering backlog

1. Supply sandbox, API specification, employee fixtures, authentication capabilities and support contact.
2. Provide canonical UUIDs and effective organization/calendar/policy feeds with lifecycle events.
3. Define canonical leave/comp-off state machines, eligibility, daily units, reservations and decision rules.
4. Implement idempotent attendance/claim ingestion, validation feedback and payroll lock/correction paths.
5. Commit decisions/balance effects atomically with concurrency checks and approver authorization.
6. Publish signed durable change events and replay feeds, including HRMS-originated requests.
7. Provide consolidated employee views with source links and restricted performance/case access.
8. Operate reconciliation, monitoring, key rotation, backups and incident response.

### Joint team delivery plan

| Phase | HRMS delivers | TOMS delivers | Exit criterion |
| --- | --- | --- | --- |
| Discovery/contract | HR policies and service capabilities | Verified field/state inventory and scenarios | Approved ownership matrix and mappings |
| Identity/security | Clients, employee/policy feeds, permissions | Mapping, service adapter and monitoring | Lifecycle and scoped access checks pass |
| Attendance/meals shadow | Ingestion and discrepancy feedback | Daily feed, evidence provenance and outbox | Compare against HR records before payroll effects |
| Leave pilot | Requests, decisions, cancellation and balances | Submission/recommendation UI, segment lineage and effects | Full/slot/partial scenarios pass |
| Comp-off pilot | Ledger and reviewed opening balances | Earning evidence and canonical redemption routing | No duplicate earning or double spending |
| Payroll/allowances | Locks, settlement and adjustment | Acceptance display and corrections | Reconciliation and HR sign-off |
| Performance/cases | Restricted ingestion/views | Released summaries and case links | Scales, missing-data rules and privacy checks pass |
| Wider rollout | Production support and monitoring | Cohort expansion and operator tools | Pilot metrics and HR approval |

Assign one integration lead per team, a joint QA owner, an identity/security
owner and an HR/payroll decision owner. Review schema changes in the shared
contract repository. Mock endpoints and synthetic employees let both teams build
independently. Define version compatibility and deprecation windows together.

### Required acceptance scenarios

- Identity aliases, duplicate employee numbers, changed number/email, transfers, exits and rehire.
- Duplicate submissions, timeout after remote commit, repeated/stale events, missing event versions and token/key rotation.
- Full-day, supported AM/PM, slot-only, overlap, multi-day, rejection and middle-date partial cancellation.
- Cross-employee/company access, forged actor, unauthorised approver and excessive property updates.
- Replacement creation/revocation, external coverage and failed local effects followed by safe replay.
- Week-off/holiday duty, other-base work, missing punches, removed evidence and conflicting calendars.
- Fractional credits, duplicate historical UID, concurrent redemption, insufficient balance, cancellation, expiry and reversal.
- Meal combinations/clearing, duplicate claims, allowance-only rows and settled-period corrections.
- Academic term transition, shared employee identity and historical schedule references.
- PLP cycle boundary, provisional/final publication, override and missing assessment months.
- Remote outage, worker crash after send, lease expiry, restart and reconciliation repair.

Verify independently in both apps with contract tests and an authorization
matrix. HTTP success alone cannot establish balance or payroll correctness.

### Historical migration and cutover

Agree population, record types, date range, opening balances and snapshot
watermarks. Review duplicate credits, legacy labels, timezone conventions and
already-settled periods. Export source IDs/revisions/checksums; import through
idempotent interfaces with dry-run validation.

Resolve requests already present in both apps and select one owner for each
pre-cutover pending item. Provide notification suppression for historical imports.
Capture changes after the snapshot watermark while backfill runs, then replay
and reconcile. Enable a small cohort with per-domain authority flags and an
effective date. HR approves opening balances before payroll acceptance.

Rollback pauses the affected delivery path and preserves queued work and existing
decision ownership. Resume from watermarks after reconciliation. A transfer of
approval/balance authority requires a reviewed handover.

### Decisions to settle before implementation

| Decision | Recommended starting point | Owner |
| --- | --- | --- |
| Machine authentication | Company OAuth infrastructure with asymmetric client authentication where supported | Identity/security and HRMS |
| Approval authority | TOMS controls can submit; HRMS commits final HR decisions | HR and both product owners |
| Campus recommendation | Configurable coverage stage | HR and campus operations |
| Comp-off balance | HRMS ledger after opening-balance review | HR/payroll |
| Existing pending credit | Map to available legacy credit after validation | HR/payroll and TOMS |
| Attendance/OIF codes | Preserve source plus effective HR mapping | Payroll and campus operations |
| Punch-out and duration | Define requirement and new capture scope | HR/payroll |
| Slot versus half-day | Separate class coverage and HR charge | HR and campus operations |
| Calendars and periods | Effective company/base calendars and explicit boundaries | HR/payroll |
| Meal settlement | TOMS claims; HRMS eligibility/rates/payment | HR/finance |
| Performance publication | Authorised aggregate snapshots and score scales | HR and training leadership |
| Evidence and retention | Restricted access and approved retention periods | Security/HR |
| Pilot/history | Small mapped cohort and reviewed date range | Both leads and HR |
| Service levels | Measure pilot, then commit support/recovery targets | Both engineering leads |

The first joint deliverable is the reviewed ownership/mapping decision log and
OpenAPI contract for identity, attendance, meals, leave and comp-offs.
