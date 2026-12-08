
# Technical Notes: Payment Webhook Reliability

## Problem

The payment-notification service can receive repeated notifications and notifications that reuse an existing event ID with different contents. The original implementation does not reliably distinguish these cases. This makes delivery failures harder to understand and event history harder to reconcile.

## Root Cause

The original route attempted to create a payment event and treated every MongoDB duplicate-key error (code 11000) as a successful duplicate. It did not compare the incoming event with the existing event or retain a separate record of each delivery attempt.

## Implementation

### Canonical event storage

- `PaymentEvent` stores the canonical event.
- The unique index on `providerEventId` prevents more than one canonical event from being stored for the same provider event ID.
- The database constraint protects against concurrent insert attempts; an application-level lookup alone would not provide that guarantee.

### Delivery history

- `DeliveryAttempt` stores each accepted, duplicate, or conflicting delivery separately.
- Each attempt retains the event ID, event type, payload, outcome, detail, and timestamps.
- This keeps the canonical event separate from the history of deliveries.

### Event comparison

- Object keys are recursively sorted before payload comparison.
- Array order is preserved.
- The event type and normalized payload must both match for a delivery to be classified as an identical duplicate.

## Response Behaviour

| Scenario | HTTP status | Behaviour |
|---|---:|---|
| Valid first delivery | 200 | Stores canonical event and accepted attempt |
| Identical repeated delivery | 200 | Retains duplicate attempt |
| Same ID with different contents | 409 | Retains conflict attempt |
| Missing event ID or type | 400 | Rejects malformed request |
| Persistence or other unexpected failure | 500 | Passes error to application error handling |

## Concurrency

The unique index on `providerEventId` is the final protection against simultaneous insertions. If two requests attempt to create the same event, one insert succeeds and the other receives a duplicate-key error. The route then looks up the canonical event and classifies the second delivery.

## Testing

The current automated test suite contains three tests:

1. Accepts a valid first-time event.
2. Rejects a request missing its event ID.
3. Records an identical repeated delivery as a duplicate and ensures only one canonical event is stored.

All three tests passed in the restored project.

Additional scenarios, including conflicting event contents, concurrent deliveries, and persistence failures, are not currently covered by the automated test suite.

## Design Trade-offs and Limitations

- The unique database index provides stronger concurrency protection than a query-before-insert check by itself.
- Separate delivery records preserve an audit trail but add database writes and storage overhead.
- Canonical event storage and delivery-history storage are separate writes, not a transaction. A history write can fail after the canonical event has already been saved.
- The demo does not verify provider signatures or execute payment side effects.
- The test suite does not establish production load capacity or guarantee transactional consistency.
