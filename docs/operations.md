# Operations Guide

## One-command startup

```powershell
npm install
docker compose up --build
npm run scenarios -- --seed=20261206
npm run load
```

## Service scaling

Payment, exam, notification, allocation, admit-card, scan, and scoring workloads are designed as independent service/worker surfaces. Scale workers by adding container replicas only after PostgreSQL constraints and queue consumers are in place. In Docker Compose, `docker compose up -d --scale exam=3` can scale the exam container once its worker queue implementation is connected.

## Admit-card release

Bulk admit-card work is lower priority than photo replacements and cancellations. Candidate status endpoints read persistent job state rather than waiting for a worker. If a worker is killed, the worker reprocesses pending jobs and preserves generated cards.

## Result day

Public result lookups read `published_result_rows`, not scoring tables. Publication creates a complete immutable revision before changing the live revision. Scoring can stop after publication without affecting reads.

## Scaling expectations

Without real benchmark data, no 9-lakh or 20-lakh result-day claim is made yet. A small local load test can measure the exam health endpoint:

```powershell
$env:LOAD_REQUESTS='1000'
$env:LOAD_CONCURRENCY='50'
$env:PARIKSHAHUB_BASE_URL='http://localhost:3002'
npm run load
```

Local measured baseline on Docker/Desktop: 200 health requests at 20-way concurrency completed in 642 ms, with 0 failures and 311.53 requests/second. This does not measure result-read throughput or 9-lakh scale.

## Failure controls

- PostgreSQL uniqueness and row locks enforce payment and allocation invariants.
- Duplicate event and request IDs produce no second effect.
- Worker restarts resume pending or unscored work.
- Corrupt sheets are quarantined.
- Absent candidate sheets are excluded from scoring.
- Retryable notifications persist status and attempt count.

## Monitoring

For a real deployment, monitor container restarts, PostgreSQL connections, queue depth, dead-letter depth, payment callback lag, card backlog age, incomplete score runs, publication status, HTTP error rate, and result lookup latency.

## Rough monthly cost

A production-grade hosted minimum would require application containers, managed PostgreSQL, Redis, RabbitMQ or a managed broker, object storage, and SMS/WhatsApp spend. A conservative single-region estimate is ₹25,000–₹60,000 per month before SMS/WhatsApp traffic and data transfer. This is not a production quote.
