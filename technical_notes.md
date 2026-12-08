# Technical Notes: Payment Webhook Reliability

## Problem

The payment-notification service can receive repeated notifications and notifications that reuse an existing event ID with different contents. These scenarios can make event history difficult to reconcile and can lead to unreliable delivery outcomes.

The objective is to preserve canonical event identity, retain delivery history, distinguish identical retries from conflicting deliveries, and return appropriate HTTP responses when persistence fails.

## Root Cause

The original route treated every MongoDB duplicate-key error (`11000`) as a successful duplicate. It did not compare the incoming event with the existing event or maintain a separate record of each delivery attempt.

This made it difficult to distinguish a legitimate repeated delivery from a conflicting event using an existing identifier.

## Implementation

### 1. Canonical event storage

- `PaymentEvent` stores the canonical payment event.
- The `providerEventId` field has a unique database index.
- The unique index prevents multiple canonical records from being created for the same provider event ID.
- The original event remains unchanged when a conflicting delivery arrives.

### 2. Delivery history

- `DeliveryAttempt` stores each delivery separately from the canonical event.
- Each attempt retains the provider event ID, event type, payload, outcome, detail, and timestamps.
- Supported outcomes are:
  - `accepted`
  - `duplicate`
  - `conflict`
- This separation preserves information about repeated and conflicting deliveries without overwriting the canonical event.

### 3. Event comparison

- Object keys are recursively sorted before payload comparison.
- Array order is preserved.
- Both the event type and normalized payload must match for a delivery to be classified as an identical duplicate.
- If the same event ID arrives with different contents, the request is classified as a conflict.

## HTTP Response Behaviour

| Scenario | HTTP status | Behaviour |
|---|---:|---|
| Valid first delivery | 200 | Stores canonical event and accepted attempt |
| Identical repeated delivery | 200 | Records duplicate attempt |
| Same ID with different contents | 409 | Preserves original event and records conflict attempt |
| Missing event ID or type | 400 | Rejects malformed request |
| Persistence or unexpected failure | 500 | Passes error to application error handling |

## Concurrency Handling

The unique index on `providerEventId` provides database-level protection against simultaneous insertions.

When two identical deliveries arrive concurrently:

- One request creates the canonical event.
- The other encounters a duplicate-key error.
- The second request looks up the existing canonical event and compares its contents.
- The two delivery attempts are recorded as `accepted` and `duplicate`.

The automated concurrency test confirms that two simultaneous identical requests result in one canonical event and two delivery-attempt records.

## Automated Testing

The test suite currently contains eight passing tests.

| # | Test scenario | Verified behaviour |
|---:|---|---|
| 1 | First-time event | Valid event is accepted and stored |
| 2 | Missing event ID | Request is rejected with HTTP 400 |
| 3 | Identical repeated delivery | Duplicate is identified without creating another canonical event |
| 4 | Conflicting event contents | Original event remains unchanged and conflict is recorded |
| 5 | Complete delivery history | Accepted, duplicate, and conflict attempts are retained |
| 6 | Simultaneous identical deliveries | One canonical event and two delivery attempts are created |
| 7 | Delivery-history persistence failure | API returns HTTP 500 while the previously saved canonical event remains |
| 8 | Retry after partial failure | Retry is recorded as a duplicate, without reconstructing the missing original accepted attempt |

**Latest test result:**

- Test suites: 1 passed
- Tests: 8 passed
- Tests failed: 0

The simulated persistence failures generate error logs through the Express error handler. These expected logs are suppressed during the test run so the test output remains readable. Production error handling is unchanged.

## Persistence Failure and Recovery Analysis

Canonical event storage and delivery-history storage currently use separate database writes. They are not wrapped in a transaction.

A failure can therefore occur after the canonical event has been saved but before its delivery attempt is recorded.

The automated failure test demonstrates this behaviour:

1. The canonical event is successfully stored.
2. The delivery-history write fails.
3. The API returns HTTP 500.
4. The canonical event remains in the database.
5. No corresponding delivery-attempt record is created.

### Retry behaviour

A retry with the same event ID and identical contents is classified as a duplicate.

The retry can create a new `duplicate` delivery-attempt record, but it does not reconstruct the missing original `accepted` attempt.

This means the service retains evidence of the retry but cannot currently provide a complete history of the original delivery outcome.

This limitation is documented and remains an area for future improvement.

## Design Decisions and Trade-offs

### Preserve the original event

The original canonical event is retained when a conflicting delivery arrives.

An alternative would be to replace the original event with the latest payload. This was not selected because it would silently overwrite previously stored event information and weaken traceability.

### Store delivery attempts separately

Separate delivery records provide an audit trail for accepted, duplicate, and conflicting deliveries.

The trade-off is additional database writes and the possibility of partial persistence when one write succeeds and another fails.

### Use the unique database index

The unique index protects canonical event identity under concurrent delivery. An application-level lookup alone would not provide the same database-level guarantee.

### Return errors for persistence failures

Unexpected persistence failures are passed to Express error handling and return HTTP 500 rather than being reported as successful saves.

## Limitations and Future Improvements

- Canonical event and delivery-history writes are separate and are not transactionally consistent.
- A retry after a partial write does not reconstruct the missing original delivery outcome.
- Transaction-based persistence and recovery have not been implemented.
- Provider-specific webhook signature verification is not implemented.
- The demo does not execute payment side effects.
- The current tests do not establish production load capacity.
- Additional recovery mechanisms and operational monitoring may be considered in future work.

## Conclusion

The current implementation improves webhook reliability by distinguishing identical repeated deliveries from conflicting event IDs, preserving canonical event data, and maintaining separate delivery history.

Eight automated tests verify normal delivery, duplicate handling, conflict handling, concurrent delivery, and simulated persistence failures.

The remaining partial-write recovery limitation is understood, tested, and documented rather than being treated as solved.