# Events and Queue Catalogue

RabbitMQ is configured, but the current implementation primarily uses PostgreSQL state and HTTP APIs. The following logical events represent the intended broker contracts and should remain idempotent.

| Event | Version | Producer | Consumer | Queue / retry |
|---|---|---|---|---|
| PaymentSucceeded | 1 | Payment service | Exam service | Retry with exponential back-off; payment event ID is unique |
| ObjectionPaid | 1 | Payment service | Exam service | Retry once and deduplicate by objection ID |
| ObjectionRefundIssued | 1 | Payment service | Candidate/finance | Exactly-once by objection ID |
| AllocationCompleted | 1 | Exam service | Admit-card worker | Re-run is idempotent by run ID |
| AdmitCardGenerated | 1 | Admit-card worker | Candidate read model | Retry; object key is stable |
| SheetUploaded | 1 | Scan hub | Scan worker | Chunk ID and batch ID are unique |
| SheetScoringCompleted | 1 | Scoring worker | Normalization worker | Replay missing sheet IDs only |
| KeyPublished | 1 | Exam operations | Scoring worker | Key and normalization versions are immutable |
| ResultRevisionPublished | 1 | Exam service | Notification/department service | Department event ID includes revision |
| CandidateNotificationRequested | 1 | Notification coordinator | SMS/WhatsApp | Per-candidate and per-channel deduplication |

## Event envelope

```json
{
  "eventId": "stable-id",
  "type": "RESULT_REVISION_PUBLISHED",
  "version": 2,
  "payload": {}
}
```

Producers must include a stable event ID. Consumers must store processed event IDs and tolerate duplicate, late, older, or future payload shapes. Unknown fields must be ignored. Version 1 fields remain projected by the notifications compatibility endpoint.

## Dead-letter handling

Messages that keep failing after bounded exponential back-off move to a dead-letter queue. The original event remains in durable state and can be replayed by event ID. No queue consumer should overwrite a newer event state with an older out-of-order event.
