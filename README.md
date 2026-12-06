# ParikshaHub backend

Node.js + Express (JavaScript, CommonJS) backend for a government recruitment examination platform: applications, fees, seat allocation, admit cards, OMR scanning, scoring, normalised results, notifications and department hand-off.

* **9 independent services**, each with its own routes / controllers / services / validators / `server.js`
* **PostgreSQL + Prisma**, one Postgres schema per service (a service only queries its own schema; a test enforces this)
* **RabbitMQ** events with a transactional outbox, idempotent consumers, tiered retries and dead-letter queues
* **Redis** for caching, OTP / login rate limits and the shared SMS rate limiter
* **MinIO** for photos, documents, answer-sheet scans and admit-card PDFs (never stored in PostgreSQL)
* **4 workers** (admit cards, scoring, notifications, department webhooks): multi-instance, crash-safe, retry with backoff, graceful shutdown
* **Simulators** for the payment gateway, SMS, WhatsApp, scanning hubs and department endpoints, all with failure switches

## Quick start

### Everything in Docker (one command)

```bash
cd backend
docker compose up --build
```

This starts PostgreSQL, Redis, RabbitMQ, MinIO, runs migrations and the demo seed, then starts all services, workers, simulators and an nginx gateway.

| What | Where |
|---|---|
| API gateway | http://localhost:8080/api/... |
| RabbitMQ UI | http://localhost:15672 (parikshahub / parikshahub) |
| MinIO console | http://localhost:9001 (parikshahub / parikshahub-secret) |
| Simulators | payment :5001, SMS :5002, WhatsApp :5003, department :5004 |

```bash
docker compose up -d --scale admit-card-worker=3     # scale a worker
docker compose restart scoring-worker                # restart one worker
docker compose --profile test run --rm tests         # run the automated tests
```

### Without Docker (development)

Needs Node 20.12+ and PostgreSQL. Redis, RabbitMQ and MinIO are optional in this mode.

```bash
cp .env.example .env              # set DATABASE_URL / TEST_DATABASE_URL
npm install
npm run db:migrate
npm run db:seed
EVENT_TRANSPORT=inline REDIS_URL= STORAGE_DRIVER=local npm start   # all services in one process on :4000
```

`npm start` (`src/app.js`) mounts every service in one process. `EVENT_TRANSPORT=inline` delivers events in-process through the same idempotent handlers. Use this only for development: production runs each service separately with RabbitMQ.

### Demo logins (from the seed)

Demo accounts are created only when `NODE_ENV` is not `production`. In production, the seed only creates RBAC reference data. To bootstrap the first administrator, set `BOOTSTRAP_SUPER_ADMIN_NAME`, `BOOTSTRAP_SUPER_ADMIN_EMAIL`, `BOOTSTRAP_SUPER_ADMIN_PHONE`, and `BOOTSTRAP_SUPER_ADMIN_PASSWORD` in the deployment environment before the migration/seed job. Use a unique 10-digit Indian mobile number (without +91) and a password of at least 8 characters with an uppercase letter and a digit (the same rule as every staff password). To run the bootstrap on demand against a database, use `npm run db:bootstrap:super-admin`. The password is read from the environment and is never committed or printed. The application service runs this bootstrap on every start (and `npm run db:seed` runs it too): it creates the account only if no user has that email or phone, never resets an existing password, and never promotes an existing non-admin account. Check the outcome in the logs (`super admin bootstrap: ...`) or with `npm run db:verify:identity`, which prints counts, user ids and a `passwordMatchesBootstrapEnv` true/false, never emails, phones or hashes.

Password for all: `Password@123`

| Role | Login |
|---|---|
| Super Admin | admin@parikshahub.local |
| Exam Controller | exam.controller@parikshahub.local |
| Finance Officer | finance@parikshahub.local |
| Scanning Operator | scanning@parikshahub.local |
| Evaluator | evaluator@parikshahub.local |
| Result Officer | results@parikshahub.local |
| Notification Officer | notifications@parikshahub.local |
| Department Officer (Railways) | rail.officer@parikshahub.local |
| Centre Manager (LKO-01) | centre.lko@parikshahub.local |
| Candidates | phone 9800000001 … 9800000040 |

Scanning hub key for the simulator: `hub_demo_key_lucknow`.

### Connecting the React frontend

Start the frontend with `VITE_API_URL=http://localhost:8080/api` (Docker) or `https://parikshahub-backend-1.onrender.com/api` (`npm start`). CORS allows `https://parikshahub-frontend.onrender.com` (`CORS_ORIGIN`).

## Architecture

```
                         nginx gateway (:8080)
                                  │  /api/<area>
 ┌──────────────┬──────────────┬──┴───────────┬──────────────┬──────────────┐
 application    payment        exam           admit-card     scanning     ...
 (identity,     (payment)      (exam)         (admitcard)    (scanning)
  application)
       │  each service: write data + outbox row in ONE transaction
       ▼
 platform.OutboxEvent ──relay──► RabbitMQ topic exchange "parikshahub.events"
                                   │ one durable queue per consuming service
                                   ▼  (+ .retry.1-3 and .dlq)
                          idempotent consumer (ProcessedEvent + handler, one tx)

 workers ──claim (SKIP LOCKED + lease)──► job tables (AdmitCardVersion, ScoringJob,
                                           Notification, DepartmentDelivery)
```

| Service | Port | Owns (schema) | Background |
|---|---|---|---|
| application-service | 4001 | `identity`, `application` | – |
| payment-service | 4002 | `payment` | reconciliation every 30 s |
| exam-service | 4003 | `exam` | – |
| admit-card-service | 4004 | `admitcard` | `admitCardWorker` |
| scanning-service | 4005 | `scanning` | – |
| scoring-service | 4006 | `scoring` | `scoringWorker` |
| result-service | 4007 | `result` | release scheduler every 5 s |
| notification-service | 4008 | `notification` | `notificationWorker` |
| department-service | 4009 | `department` | `departmentDeliveryWorker` |

Code layout:

```
src/
  app.js                    Express factory, per-service bootstrap, all-in-one mode
  config/                   env, database (Prisma), redis, rabbitmq, storage (MinIO / local)
  middlewares/              auth (JWT), role, error, validate (Zod), upload (multer + byte sniffing)
  services/<name>/          routes/ controllers/ services/ validators/ server.js
  events/                   eventTypes, publishers/ (outbox + relay), consumers/ (handlers per service)
  workers/                  workerRunner + one file per worker
  simulators/               payment, sms, whatsapp, scanning hub, department endpoint
  utils/                    small shared helpers (errors, job queue, crypto, cache, ...)
prisma/                     schema.prisma, migrations/, seed.js, referenceData.js
tests/                      unit/, scenarios/, ownership.test.js, helpers/
scripts/scenarioRunner.js   repeatable end-to-end run with a fixed seed
docs/                       openapi.yaml, events.md
```

Routes only wire middleware to controllers; controllers only translate HTTP; all logic and database access is in `services/`. Express 5 forwards errors from `async` controllers to the central error handler automatically, so controllers have no try/catch.

## How the hard requirements are met

**Payments: idempotent, with uncertain outcomes held open.** One `Payment` row per application or objection (unique `purpose + referenceId`). Initiation locks that payment row and reuses an existing `PENDING` or `TIMED_OUT` order, including concurrent requests with different keys. A new charge is allowed only after the prior attempt is verified failed. Gateway callbacks are HMAC signed, stored once per event id, and applied under a payment row lock. A successful extra charge on a separate attempt is recorded and gets its own auditable refund. Refunds use unique idempotency keys, check gateway state before retrying, and retry with persisted exponential backoff; exhausted requests enter `DEAD_LETTER`. Candidate receipts are generated by the server. Default fees are INR 500 per application and INR 100 per objection (`APPLICATION_FEE_PAISE=50000`, `OBJECTION_FEE_PAISE=10000`); eligible SC/ST/PwD/women applicants receive a server-calculated waiver. Finance summary and ledger reports are computed from payment and transaction records.

Candidate payment routes include `GET /api/payments/me`, `GET /api/payments/:id`, `GET /api/payments/:id/receipt`, `POST /api/payments/:id/attempts` (requires `Idempotency-Key`), and `GET /api/payments/:id/status`. Finance routes include `GET /api/payments`, `GET /api/payments/attempts`, `GET /api/payments/callbacks`, `GET /api/payments/audit`, `GET /api/payments/refunds`, `GET /api/payments/reports/summary`, `GET /api/payments/reports/ledger`, `POST /api/payments/reconcile`, refund retry, and payment waiver/refund actions. These endpoints are protected by existing candidate ownership and `payment:manage` permissions.

**Allocation: deterministic and within capacity.** `allocationEngine.js` is a pure function: candidates sorted by submission time (ties: seeded hash of the application id). Accessibility candidates are seated first on ground-floor seats. Each candidate tries preference 1 → 2 → 3, then any district (recorded as `preferenceMatched = 0`). Centres and shifts are ranked by stable business keys (`centreCode:shiftCode`), never database ids, so the same input and seed give the same result on any database. Capacity is enforced three times: the engine hands out seats only from free lists; the database has `UNIQUE(capacityId, seatNumber)` plus a trigger rejecting a seat number above `totalSeats`; and concurrent runs are serialised with an advisory lock. Cancelling a centre re-seats its candidates (roll numbers kept), invalidates their admit cards and regenerates them at high priority.

**Admit cards.** PDF (pdfkit) with photo and an HMAC-signed QR code, stored in MinIO at a fixed key per version. Versions are immutable; a new version supersedes or invalidates older ones, and the gate check (`/verify`) rejects them. Generation jobs are claimed with a lease. A crashed worker's job is re-claimed when the lease expires, and only the current lease holder can mark it done.

**Scanning.** `(hub, batchCode)` is unique. The same manifest again returns the existing batch; a different manifest returns 409. Sheets upload one at a time to `PUT …/sheets/{sequence}`. The same image again is a no-op, a different image is a 409, and `GET /batches/{id}` lists `missingSequences` for resuming. A batch can only complete when every sheet is present. Corrupt images (bad signature or truncated), roll numbers without attendance, and a second sheet for the same candidate go to the manual review queue. A partial unique index allows only one accepted sheet per candidate, and each sheet is sent to scoring once.

**Scoring.** +1 / −0.25 / 0; dropped questions +1 for everyone; any option listed in `correctOptions` is accepted; two or more filled bubbles count as wrong. Arithmetic is done in quarter-marks, so results are exact. Key versions are immutable. Publishing a FINAL version supersedes the previous one and queues a high-priority re-score. Old scores are kept (`isCurrent=false`). Every score row references the answer sheet, the answer-key version and the scoring-rules version.

**Results.** Raw marks → per-shift statistics → normalisation → ranking with a total tie-break order (normalised ↓, raw ↓, fewer wrong answers, older candidate, earlier application, roll number) → category merit lists. Each revision is a numbered, immutable snapshot (ranks are written once). Nothing is visible to candidates until a scheduled `releaseAt` passes and the scheduler publishes it; two schedulers cannot publish twice. A new revision supersedes the old one and emits `result.revised`.

**Notifications.** Each notification has a unique idempotency key. Channel order is SMS → WhatsApp → SMS → WhatsApp. A send counts as delivered only when the vendor's signed delivery receipt arrives. If no receipt arrives within the timeout (the SMS vendor silently loses about 2%), the worker falls back to the other channel. A Redis counter keeps all worker instances together under 100 SMS per second. After 4 failed sends the notification goes to the failed queue, where an officer can retry it.

**Departments.** Selection fills each post's open (UR) seats by overall merit, then reserved seats by category merit, one post per candidate. Each department receives only its own posts in a webhook signed with HMAC-SHA256 (`t=…,v1=…`) and carrying a delivery id for de-duplication. Deliveries are retried with backoff through downtime. Revisions are sent again with the list of changes. Department officers can only read their own department (JWT scope).

## Simulators and failure switches

Each simulator exposes `GET/POST /__switches` (and `SIM_*` environment variables):

| Simulator | Switches |
|---|---|
| payment (:5001) | `timeout`, `timeoutMs`, `networkFailure`, `duplicateCallback`, `delayedCallbackMs`, `dropCallback`, `declineAll`, `invalidCallbackSignature`, `amountMismatch`, `currencyMismatch`, `unknownTransaction`, `refundFailure`, `refundTimeout` |
| SMS (:5002) | `vendorFailure`, `silentFailureRate` (default 0.02), `explicitFailureRate`, `receiptDelayMs`, `ratePerSecond` (100) |
| WhatsApp (:5003) | same as SMS (rate 50/s, silent failure 0.5%) |
| department (:5004) | `downtime`, `slowMs`, `failureRate` |
| scanning hub (CLI / module) | `partialUpload`, `duplicateBatch`, `corruptSequences` |
| workers | `SIMULATE_WORKER_CRASH_RATE` (0–1): exit right after claiming a job |

```bash
curl -X POST localhost:5001/__switches -H 'content-type: application/json' -d '{"duplicateCallback":true}'
curl -X POST localhost:5004/__switches -H 'content-type: application/json' -d '{"downtime":true}'
```

The payment simulator also exposes local-only `POST /simulator/payments/:orderId/success`, `/fail`, `/timeout`, `/duplicate-callback`, `/delayed-callback` and `GET /simulator/payments/:orderId/status` controls. These are simulated outcomes only, not bank or real gateway payments. Failure switches can be reset with `POST /__switches`.

## Tests

```bash
npm test          # everything (needs TEST_DATABASE_URL; the test database is reset by the tests)
npm run test:unit # pure logic + data-ownership checks, no database needed
npm run scenario  # full lifecycle with a fixed seed; prints a summary and an outcome fingerprint
```

Database tests deliver events in-process (`EVENT_TRANSPORT=inline`) through the same idempotent handlers, and use local file storage and an in-memory Redis stand-in. They need only PostgreSQL.

| # | Required scenario | Test file |
|---|---|---|
| 1 | Duplicate payment callback and initiation safety | `tests/scenarios/01-duplicate-payment-callback.test.js` (also: concurrent callbacks and initiations, forged callback, uncertain timeout reuses the order, dropped callback → reconciliation) |
| 2 | Deterministic allocation | `02-deterministic-allocation.test.js` (fresh databases, reversed insert order, same seed → identical seats and roll numbers) |
| 3 | Centre capacity enforcement | `03-centre-capacity.test.js` (overflow, concurrent runs, DB trigger, centre cancellation) |
| 4 | Admit card worker crash and recovery | `04-admit-card-worker-crash.test.js` (includes a real worker process killed mid-job) |
| 5 | Resumable scanning upload | `05-resumable-scanning-upload.test.js` |
| 6 | Duplicate scanning batch | `06-duplicate-scanning-batch.test.js` |
| 7 | Revised answer key re-scoring | `07-answer-key-rescoring.test.js` |
| 8 | Duplicate objection refund prevention | `08-duplicate-objection-refund.test.js` |
| + | Notification fallback / rate limit, department webhooks, controlled result release, repeatable full pipeline | `09`–`12` |

## Assumptions and known limitations

* **Normalisation formula.** The assessment document was not available while building this, so `result-service/services/normalisation.js` uses mean/standard-deviation equating: `globalMean + (raw − shiftMean) × globalSD / shiftSD`. If the assessment specifies another formula, replace `normaliseScore()` in that file; nothing else changes.
* **Tie-breaking order, fee exemptions (SC/ST/PwD/women) and "multiple marks = wrong"** are common Indian recruitment rules, chosen as assumptions. Each lives in one small function.
* **RabbitMQ, Redis and MinIO were not available on the machine this was built on.** The automated tests exercise the event handlers in-process, plus local storage and the in-memory Redis stand-in. The RabbitMQ consumer/relay code, the MinIO driver and `docker-compose.yml` were written carefully but have **not been run**. Please run `docker compose up --build` and report anything that fails.
* `result.published` carries the full rank list in one message, which is fine for tens of thousands of candidates. At millions of candidates it should be paged or fetched.
* Department webhook secrets are stored in plain text, because HMAC signing needs the raw secret. In production, store them in a secrets manager or encrypt the column.
* `EXPOSE_DEV_OTP=true` (default outside production, and set in Docker for the demo) returns OTPs in API responses. Turn it off for any real deployment.
* All services share one PostgreSQL database with separate schemas. Ownership is enforced by code review plus `tests/ownership.test.js`, not by database permissions; per-service database users with schema grants would be the next step.

198 README.md
events.md
openapi.yaml
# Copy to .env for running outside Docker (docker-compose.yml sets its own values).

NODE_ENV=development
# All-in-one dev server port (npm start). Individual services use the *_SERVICE_PORT values below.
PORT=4000

# PostgreSQL (one database, one schema per service)
DATABASE_URL=postgresql://parikshahub:parikshahub@localhost:5432/parikshahub
TEST_DATABASE_URL=postgresql://parikshahub:parikshahub@localhost:5432/parikshahub_test

# Redis - leave empty to use an in-memory stand-in (single process only)
REDIS_URL=redis://localhost:6379

# Events: "rabbitmq" (default) or "inline" (in-process delivery, only for `npm start` all-in-one mode)
EVENT_TRANSPORT=rabbitmq
RABBITMQ_URL=amqp://parikshahub:parikshahub@localhost:5672

# Object storage: "minio" or "local" (files under STORAGE_LOCAL_DIR)
STORAGE_DRIVER=minio
STORAGE_LOCAL_DIR=./.storage
MINIO_ENDPOINT=localhost
MINIO_PORT=9000
MINIO_USE_SSL=false
MINIO_ACCESS_KEY=parikshahub
MINIO_SECRET_KEY=parikshahub-secret
MINIO_BUCKET=parikshahub
# Supabase Storage (STORAGE_DRIVER=supabase); keep the service-role key server-side.
SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=

# Secrets - change these
JWT_SECRET=change-me
JWT_EXPIRES_IN=8h
QR_SIGNING_SECRET=change-me-too
# true returns the OTP in the API response (demo/testing only; never in production)
EXPOSE_DEV_OTP=true
CORS_ORIGIN=https://parikshahub-frontend.onrender.com

# Service ports
APPLICATION_SERVICE_PORT=4001
PAYMENT_SERVICE_PORT=4002
EXAM_SERVICE_PORT=4003
ADMIT_CARD_SERVICE_PORT=4004
SCANNING_SERVICE_PORT=4005
SCORING_SERVICE_PORT=4006
RESULT_SERVICE_PORT=4007
NOTIFICATION_SERVICE_PORT=4008
DEPARTMENT_SERVICE_PORT=4009

# Payment gateway (simulator)
PAYMENT_GATEWAY_URL=http://localhost:5001
PAYMENT_GATEWAY_SECRET=dev-gateway-secret
PAYMENT_CALLBACK_URL=http://localhost:4002/api/payments/callbacks/gateway
PAYMENT_GATEWAY_TIMEOUT_MS=5000
APPLICATION_FEE_PAISE=50000
OBJECTION_FEE_PAISE=10000
PAYMENT_RECONCILE_AFTER_SECONDS=60

# SMS / WhatsApp vendors (simulators)
SMS_VENDOR_URL=http://localhost:5002
WHATSAPP_VENDOR_URL=http://localhost:5003
NOTIFICATION_DLR_URL=http://localhost:4008/api/notifications/delivery-receipts
VENDOR_WEBHOOK_SECRET=dev-vendor-secret
SMS_RATE_PER_SECOND=100
DELIVERY_RECEIPT_TIMEOUT_SECONDS=30

# Department webhooks (simulator secret for the seeded demo departments)
DEPARTMENT_WEBHOOK_SECRET=whsec_demo_department_secret

# Workers
WORKER_LEASE_SECONDS=60
WORKER_POLL_MS=1000
WORKER_CONCURRENCY=2
# Simulator switch: probability (0..1) that a worker process crashes right after claiming a job
SIMULATE_WORKER_CRASH_RATE=0


BOOTSTRAP_SUPER_ADMIN_NAME=Hina Murme
BOOTSTRAP_SUPER_ADMIN_EMAIL=admin@parikshahub.local
BOOTSTRAP_SUPER_ADMIN_PHONE=9284042371
BOOTSTRAP_SUPER_ADMIN_PASSWORD=Password@123
