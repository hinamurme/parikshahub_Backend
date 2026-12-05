# ParikshaHub events

Services never read each other's tables. Everything one service needs from another arrives as an event over RabbitMQ.

## Envelope (every event)

```json
{
  "eventId": "6b0c8a0e-1f0b-4f5e-9d3a-6e3c2b1f9a10",
  "eventType": "payment.succeeded",
  "eventVersion": 1,
  "occurredAt": "2026-12-05T06:10:00.000Z",
  "correlationId": "c0ffee00-0000-4000-8000-000000000001",
  "source": "payment-service",
  "payload": { }
}
```

| Field | Meaning |
|---|---|
| `eventId` | Unique id (= outbox row id). Consumers de-duplicate on it. |
| `eventType` | Also the RabbitMQ routing key. |
| `eventVersion` | Payload version. See [Versioning](#versioning). |
| `occurredAt` | When the change was committed. |
| `correlationId` | Taken from the HTTP request (`X-Correlation-Id`) or the event that caused it, so one id follows a flow through every service and log line. |
| `source` | Producing service. |

## Delivery guarantees

**Transactional outbox (producer side).** A service writes its event into `platform.OutboxEvent` in **the same database transaction** as the business change (`createPublisher(source)` → `recordEvent(tx, type, payload)`). If the change rolls back, so does the event; if the process crashes after the commit, the event is still in the outbox. Nothing is ever published straight from request code.

**Outbox relay.** Each service process and worker process runs a relay for its own `source`. It locks unpublished rows with `FOR UPDATE SKIP LOCKED` (so many relays can run), publishes each one to the topic exchange `parikshahub.events` on a **confirm channel**, and sets `publishedAt` only after RabbitMQ confirms. A crash between publish and update republishes the event later → delivery is **at-least-once**. Before publishing, the relay declares every consumer queue and binding (`src/events/consumers/index.js`), so an event cannot be dropped because its consumer had not started yet.

**Idempotent consumers.** `handleEvent()` inserts `(consumer, eventId)` into `platform.ProcessedEvent` and runs the handler **in one transaction**. A redelivered event finds the row and is skipped; a failed handler rolls back both, so it is retried. Handlers additionally use natural unique keys (e.g. one payment per application, one refund per idempotency key), so even the same fact arriving under a *different* event id has no second effect.

**Ordering.** Events are not assumed to arrive in order. Handlers that depend on an earlier event throw if it has not been processed yet (e.g. `payment.succeeded` before `application.submitted` in exam-service) and are retried; state transitions only move forward (`updateMany … where status in (...)`).

## Queues, retries and dead letters

| Queue | Bound event types |
|---|---|
| `<service-name>` (one per consuming service) | the event types that service handles (table below) |
| `<service-name>.retry.1` / `.retry.2` / `.retry.3` | TTL 5 s / 30 s / 120 s, then dead-lettered back to `<service-name>` |
| `<service-name>.dlq` | messages that failed 4 times, malformed JSON, or an unsupported `eventVersion` |

Messages are persistent; consumers use manual ack with prefetch 10. On failure the consumer copies the message to the next retry queue (header `x-retries`, `x-last-error`), waits for the broker's confirm, and only then acks the original. Nothing is lost if the consumer crashes in between (the original is redelivered). Messages in a `.dlq` can be inspected in the RabbitMQ UI (http://localhost:15672) and shovelled back after a fix.

Workers do **not** consume RabbitMQ. Their jobs live in database tables (see the README) because those need priorities, leases and backoff that are visible to operators.

## Event catalogue (all version 1)

| Event | Producer | Consumers | Payload |
|---|---|---|---|
| `candidate.registered` | application | notification (stores contact) | `candidateId, fullName, phone` |
| `application.submitted` | application | payment (creates fee payment or waiver), exam (allocation input) | `applicationId, applicationNumber, candidateId, examId, submittedAt, preferences[3], needsScribe, needsGroundFloor, candidate{fullName, fatherName, dateOfBirth, gender, category, isPwd, photoKey}` |
| `payment.initiated` | payment | – (audit) | `paymentId, attemptId, purpose, referenceId` |
| `payment.succeeded` | payment | application (status PAID / FEE_WAIVED), exam (ELIGIBLE), scoring (objection SUBMITTED), notification | `paymentId, purpose (APPLICATION_FEE \| OBJECTION_FEE), referenceId, candidateId, amountPaise, waived, attemptId?` |
| `payment.failed` | payment | – (audit) | `paymentId, attemptId, purpose, referenceId` |
| `payment.timeout` | payment | – (outcome unknown; reconciliation required) | `paymentId, attemptId, purpose, referenceId, outcomeUnknown` |
| `payment.reconciled` | payment | – (audit) | `paymentId, attemptId, outcome` |
| `payment.refunded` | payment | notification | `paymentId, refundId, reason, purpose, referenceId, candidateId, amountPaise` |
| `refund.requested` | payment | – (refund worker audit) | `paymentId, refundId?, attemptId?, amountPaise, reason, idempotencyKey` |
| `refund.success` | payment | – (audit) | `paymentId, refundId, amountPaise` |
| `refund.failed` | payment | – (dead-letter audit) | `paymentId, refundId, reason, deadLetter` |
| `fee.waived` | payment | – (audit) | `paymentId, applicationId, candidateId, reason, basis, approvedBy?` |
| `objection.payment.success` | payment | – (audit) | `paymentId, purpose, referenceId, candidateId, amountPaise, attemptId` |
| `allocation.completed` | exam | application (SEAT_ALLOCATED), admit-card (queue card), result (candidate identity) | `examId, examCode, examName, applicationId, candidateId, rollNumber, allocationVersion, isReallocation, seatNumber, isGroundFloor, needsScribe, preferenceMatched, submittedAt, candidate{...}, centre{code, name, address, district}, shift{id, code, startsAt, endsAt}` (one event per candidate) |
| `allocation.cancelled` | exam | admit-card (invalidate), notification | `examId, applicationId, candidateId, rollNumber, reason` |
| `admitcard.generation.requested` | admit-card | – (audit; the worker reads the job table) | `admitCardId, version, applicationId, rollNumber, priority` |
| `admitcard.generated` | admit-card worker | application (ADMIT_CARD_ISSUED), notification | `admitCardId, version, examId, applicationId, candidateId, rollNumber, examName, centre, shiftStartsAt` |
| `admitcard.invalidated` | admit-card | – (audit) | `admitCardId, applicationId, candidateId, rollNumber, reason` |
| `scanning.batch.created` | scanning | – (audit) | `batchId, hubId, batchCode, examId, shiftId, expectedSheets` |
| `scanning.batch.completed` | scanning | – (audit) | `batchId, examId, shiftId, sheets` |
| `answer_sheet.uploaded` | scanning | scoring (stores responses, scores if a final key exists) | `answerSheetId, examId, shiftId, rollNumber, responses` (emitted once per accepted sheet) |
| `answer_key.revised` | scoring | – (audit; scoring queues its own re-score job in the same transaction) | `examId, shiftId, answerKeyVersionId, version, previousVersionId, reason` |
| `objection.created` | scoring | payment (objection fee) | `objectionId, candidateId, answerKeyVersionId, questionNumber` |
| `objection.decided` | scoring | payment (refund once if UPHELD) | `objectionId, candidateId, answerKeyVersionId, questionNumber, decision` |
| `scoring.completed` | scoring worker | result (raw marks) | `jobId, type, examId, shiftId, answerKeyVersionId, answerKeyVersion, scoringVersion, scores[{scoreId, answerSheetId, rollNumber, rawScore, correctCount, wrongCount, scoredAt}]` |
| `result.publication.scheduled` | result | – (audit) | `examId, revisionId, revisionNumber, releaseAt` |
| `result.published` | result (scheduler) | department (selections + webhooks), notification | `examId, revisionId, revisionNumber, previousRevisionNumber: null, ranks[{rollNumber, candidateId, candidateName, category, overallRank, categoryRank, normalisedScore}]` |
| `result.revised` | result (scheduler) | department, notification | same as `result.published`, with `previousRevisionNumber` |
| `notification.requested` | application (OTP) – any service | notification | `idempotencyKey, phone? \| candidateId, templateCode, variables, priority?, campaign?` |
| `notification.delivered` | notification | – (audit) | `notificationId, channel` |
| `notification.failed` | notification worker | – (audit / alerting) | `notificationId, candidateId, templateCode, reason` |
| `department.selection.updated` | department | – (audit) | `examId, resultRevision, departments[], selectedCount` |

"– (audit)" events have no consumer today. They are kept in the outbox table (a permanent event log) and are available for future consumers.

## Versioning

* Every type starts at version 1 (`src/events/eventTypes.js`: `CURRENT_VERSION`, `SUPPORTED_VERSIONS`).
* **Adding** an optional field is backward compatible: no version change.
* **Removing / renaming / changing** a field: bump the producer's `CURRENT_VERSION`, add the new version to every consumer's `SUPPORTED_VERSIONS`, and keep handling the old one until no old events remain (outbox drained, queues empty).
* A consumer receiving a version it does not support sends the message straight to its `.dlq` (no retries), so nothing is processed with the wrong shape.

## Background jobs (database queues)

| Table | Worker | Claimable when | Priority use |
|---|---|---|---|
| `admitcard.AdmitCardVersion` | `admitCardWorker.js` | `QUEUED` and due, or `GENERATING` with an expired lease | re-allocated / regenerated cards = 10 |
| `scoring.ScoringJob` | `scoringWorker.js` | `QUEUED` and due, or `RUNNING` with an expired lease | re-score = 10 |
| `notification.Notification` | `notificationWorker.js` | `QUEUED` / `AWAITING_DELIVERY` (receipt timed out) and due, or `SENDING` with an expired lease | OTP = 10, centre change = 8, admit card = 5 |
| `department.DepartmentDelivery` | `departmentDeliveryWorker.js` | `PENDING` and due, or `SENDING` with an expired lease | revisions = 10 |

Claiming is one `UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED)` that also sets `lockedBy`, `lockedUntil` and increments `attempts`. Failures go back with exponential backoff (2 s, 4 s, 8 s … max 5 min) until `maxAttempts`, then `FAILED` (each area has a "retry failed" endpoint). Completion only succeeds for the worker that still holds the lease, so a worker that crashes, stalls and wakes up late cannot complete a job twice. On `SIGTERM` a worker finishes its current job, stops its relay and exits.
