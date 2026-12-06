# ParikshaHub: Initial Solution Plan

> Status: planning draft. The implementation and scenario results are not yet available. Update this document as features are built and verified; do not report a scenario as passing until its automated test and runner both pass.

## Goal and scope

ParikshaHub takes an applicant from fee payment through exam scoring and result publication. Correctness under retries, crashes, duplicate events, and delayed work matters more than a polished interface.

The assessment is too large to complete fully in the available time. The first target is the stated minimum: a fresh-clone, one-command local environment; at least three independently runnable services and two worker types communicating through events and queues; and working, automated, repeatable scenarios 1, 2, 4, 7, and 10. Later work should add the strongest value without weakening these invariants.

## Requirements derived from the brief

- Payment callbacks and status queries may be delayed, duplicated, or disagree. A payment must be reconciled to one application and must not charge it twice.
- Allocation must honor district preferences and accessibility constraints, enforce centre-and-shift capacity, assign one seat per candidate, and be deterministic for a fixed input snapshot.
- Bulk jobs must be resumable and idempotent. Repeated uploads and worker restarts must not lose or duplicate answer sheets or generated cards.
- Scores must be reproducible from the source sheet, versioned answer key, and versioned normalization inputs.
- Results must not become visible before publication time. A result correction must be a numbered revision with an explanation, not a silent overwrite.
- Events and database state must stay consistent across crashes. Consumers must tolerate retries, duplicate, delayed, and versioned events.
- Public reads should use a read model so result queries do not depend on scoring workers being online.
- Personal data and files must be access-controlled. Demo data must be synthetic.
- Time, random seeds, and simulated vendors must be controllable so failure scenarios are repeatable.

## Decisions and open questions

| Topic | Initial decision | Reason / open question |
|---|---|---|
| Service boundaries | Separate payment, exam operations, and notifications as independently runnable Node/TypeScript services. Keep the first implementation small and avoid premature business-domain fragmentation. | Meets the independent-service requirement while keeping a weekend-sized codebase. Confirm whether each service will use a separate database or isolated schemas after the first vertical slice. |
| Event broker and jobs | RabbitMQ for durable queues, acknowledgements, retry queues, and dead-letter queues. | The work is task-oriented and needs explicit retries and back-pressure. Keep event contracts versioned and consumers idempotent. |
| State and event consistency | PostgreSQL transactional outbox; consumers record processed message IDs in the same transaction as their state change. | Prevents a committed state change from losing its event and makes redelivery safe. |
| Data store | PostgreSQL with migrations and explicit uniqueness/foreign-key constraints. | Transactions and constraints are central to payment, seat, and scoring invariants. Choose Prisma or Drizzle when the application scaffold is created; do not mix ORMs. |
| Object storage | RustFS locally, with opaque object keys and checksums for sheet images and generated PDFs. | S3-compatible local setup; the MinIO image was not pullable in this environment. Avoid putting large files in relational tables. |
| Cache and read models | Build durable result and status read tables first; use Redis only where measured or needed for caching/queues. | A cache is not the source of truth, and result reads must survive scoring service outages. |
| Allocation | Snapshot inputs, sort deterministically by application timestamp then stable application ID, and make assignments in a transaction with database-enforced capacity and uniqueness. | Re-running against the same snapshot must give the same allocation. Accessibility feasibility and the handling of inaccessible candidates with no available eligible seat need an explicit failure/reporting policy. |
| Result publication | Prepare a complete immutable result revision, then atomically switch the active revision at the configured publication time using an injected clock. | Avoid partial visibility. Decide the exact publication scheduler and API behavior during implementation. |
| Notification delivery | Persist per-candidate, per-channel delivery state and idempotency keys; retry failures and fall back to another channel. | The brief requires eventual reach and no same-channel duplicates. Vendor delivery receipts may be delayed or absent, so delivery guarantees need to be stated precisely. |
| Frontend | React with Vite; build a plain operator/candidate interface only after the core APIs and scenarios work. | The brief explicitly prioritizes core behavior over screens. |

## Initial architecture

```mermaid
flowchart LR
  Web[React and Vite] --> API[HTTP APIs]
  API --> PayDB[(Payment PostgreSQL)]
  API --> ExamDB[(Exam PostgreSQL)]
  PayDB --> Outbox[Transactional outboxes]
  ExamDB --> Outbox
  Outbox --> MQ[RabbitMQ]
  MQ --> Payment[Payment service]
  MQ --> Exam[Exam operations service]
  MQ --> Notify[Notification service]
  MQ --> Workers[Allocation, card, scan, and scoring workers]
  Workers --> ExamDB
  Workers --> Store[(RustFS S3-compatible object storage)]
  ExamDB --> ReadModel[Result and status read models]
  ReadModel --> API
  Sim[Gateway, hub, SMS, WhatsApp, department simulators] --> API
```

This is a target, not a claim about the current code. Keep APIs and event schemas documented. A worker should be independently scalable and stoppable through the local container setup.

## Build order

1. Scaffold the repository and one-command Docker Compose environment: PostgreSQL, RabbitMQ, MinIO, and independently runnable TypeScript services/workers. Add health checks, migrations, synthetic seed data, and a smoke test.
2. Implement payment reconciliation (scenario 1) with a gateway simulator, idempotency constraints, outbox publishing, and duplicate/late callback tests.
3. Implement deterministic, capacity-safe allocation (scenario 2) and property-based tests for capacity, accessibility, uniqueness, and repeatability.
4. Implement resumable admit-card generation (scenario 4), storing artifacts in MinIO and exposing per-candidate generation status.
5. Implement chunked, checksum-verified, idempotent scan-batch upload/resume (scenario 7).
6. Implement versioned answer keys, scoring, normalization, and a complete result revision workflow (scenario 10), with a crash/retry test and traceable mark inputs.
7. Add a seeded scenario runner that injects faults against the running services and checks invariants. Add load testing and operational numbers only after the read path exists.
8. Add remaining scenarios in order of value, then complete OpenAPI/events/operations documentation, demo UI, deployment, and walkthrough.

## Scenario status

No scenarios have been implemented or verified yet.

| Scenario | Status | Evidence |
|---|---|---|
| 1. Duplicate and late payment success callback | Implemented; automated live test added | Payment service API test verifies duplicate callbacks and one charge |
| 2. Deterministic capacity-safe allocation | Implemented; automated live test added | Exam service test verifies repeatability, capacity, and accessibility limits |
| 3. Cancelled centre moves affected candidates and invalidates old cards | Implemented; automated live test added | Cancellation preserves unaffected seats, moves affected candidates deterministically, invalidates cards, and queues once-only replacements |
| 4. Admit-card generation resumes after worker death | Implemented; automated live test added | Exam worker test verifies crash recovery, no gaps, and no duplicate generation |
| 5. Photo update replaces and invalidates only that card ahead of bulk work | Implemented; automated live test added | Photo update creates one urgent replacement job and skips bulk priority |
| 6. Candidates check card status and download during bulk generation | Implemented; automated live test added | Candidate status/download endpoints distinguish pending, ready, and invalid cards under concurrent lookups |
| 7. Interrupted and duplicate scan-batch upload | Implemented; automated live test added | Exam service test verifies partial chunk state, duplicate chunk delivery, completion, and conflicting batch reuse |
| 9. Objection fees and upheld refunds are exactly once | Implemented; automated live test added | Payment service test verifies ₹100 objection charges, one refund for upheld objections, and no refund for rejected objections |
| 18. Merit list is deleted and rebuilt exactly from published scoring history | Implemented; automated live test added | Merit rows are deleted and rebuilt from answer sheets and score history, with rank comparison and rebuild audit |
| 17. Event shape changes run old and new consumers side by side | Implemented; automated live test added | Versioned event envelope accepts v1/v2 payloads, projects v1-compatible fields, and deduplicates by event ID |
| 16. Corrupt sheet image is quarantined without blocking later items | Implemented; automated live test added | Image items are inspected by signature/base64, corrupt items are quarantined once, valid items continue, and manual review is supported |
| 15. Late out-of-order attendance prevents absent candidate sheets from scoring | Implemented; automated live test added | Attendance events are deduplicated and ordered by occurrence time; ABSENT sheets are flagged and excluded from rescoring and publication |
| 14. Corrected revision changes ranks and department notifications survive endpoint outage | Implemented; automated live test added | Exam test verifies numbered correction revisions, rank changes, affected department events, offline 503 retry, and deduplicated delivery |
| 13. SMS delivery with silent drops and WhatsApp fallback | Implemented; automated live test added | Notification service test verifies per-channel idempotency, silent SMS detection, and exactly one WhatsApp fallback |
| 12. Results go live at the announced minute and lookups survive scoring downtime | Implemented; automated live test added | Published result rows and live-result lookup remain available independently of scoring state |
| 11. Rescoring worker crashes halfway through a rescore | Implemented; automated live test added | Exam service test verifies crash after a checkpoint, restart from missing sheets, and no reprocessing |
| 10. Revised answer key causes reproducible rescoring and normalization | Implemented; automated live test added | Exam service test verifies changed keys, multi-correct answers, dropped questions, and historical marks |

## Current limitations

Scenario status is based on source and live/automated test runs where each implementation is present. Docker/live runner verification must be repeated after storage recovery because the final container state may be stale. The repository does not yet have a public deployment or verified live URL. No real candidate information or credentials belong in this repository.
