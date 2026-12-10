# Technical Notes: Payment Webhook Reliability

## Problem

The payment-notification service can receive repeated notifications and notifications that reuse an existing event ID with different contents. These scenarios can make event history difficult to reconcile and can lead to unreliable delivery outcomes.

The objective is to preserve canonical event identity, retain delivery history, distinguish identical retries from conflicting deliveries, verify webhook authenticity, and return appropriate HTTP responses when validation or persistence fails.

## Root Cause

The original route treated every MongoDB duplicate-key error (`11000`) as a successful duplicate. It did not compare the incoming event with the existing event or maintain a separate record of each delivery attempt.

The service also did not verify webhook signatures, so it had no implemented mechanism to authenticate incoming webhook requests.

This made it difficult to distinguish legitimate repeated deliveries from conflicting events and to establish whether incoming requests came from the expected provider.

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
  - `failed`
- Failed attempts can also retain:
  - `failureStage`
  - `errorMessage`
- This separation preserves information about repeated and conflicting deliveries without overwriting the canonical event.

### 3. Event comparison

- Object keys are recursively sorted before payload comparison.
- Array order is preserved.
- Both the event type and normalized payload must match for a delivery to be classified as an identical duplicate.
- If the same event ID arrives with different contents, the request is classified as a conflict.

### 4. Webhook signature verification

- Incoming webhook requests are verified using HMAC-SHA256.
- The application reads the signing secret from the `WEBHOOK_SECRET` environment variable.
- The signature is supplied through the `x-webhook-signature` request header.
- The expected signature is calculated from the original raw request body.
- The signature is compared using Node.js `crypto.timingSafeEqual`, after checking that the signature lengths match.
- Requests with missing or invalid signatures are rejected with HTTP 401.
- The original raw request body is captured by the JSON middleware in `src/app.js` so verification uses the exact bytes received rather than a re-serialized JSON object.

The signing secret should be configured through the environment and should not be hard-coded into application source code.

### 5. Failed delivery tracking

- Processing failures are recorded as `failed` delivery attempts where possible.
- Each failed attempt can identify the processing stage and retain the associated error message.
- Failure stages currently cover:
  - `event_persistence`
  - `duplicate_lookup`
  - `accepted_history`
  - `duplicate_history`
  - `conflict_history`
- Failure recording is best-effort. If the database cannot save the failure record, the application logs that recording error and continues with the existing error-handling path.

This makes partial failures more visible in delivery history, although it cannot guarantee a failure record when persistence itself is unavailable.

## HTTP Response Behaviour

| Scenario | HTTP status | Behaviour |
|---|---:|---|
| Valid first delivery with valid signature | 200 | Stores canonical event and accepted attempt |
| Identical repeated delivery | 200 | Records duplicate attempt |
| Same ID with different contents | 409 | Preserves original event and records conflict attempt |
| Missing or invalid signature | 401 | Rejects unauthenticated request |
| Missing event ID or type | 400 | Rejects malformed request |
| Persistence or unexpected processing failure | 500 | Passes error to application error handling |

## Concurrency Handling

The unique index on `providerEventId` provides database-level protection against simultaneous insertions.

When two identical deliveries arrive concurrently:

- One request creates the canonical event.
- The other encounters a duplicate-key error.
- The second request looks up the existing canonical event and compares its contents.
- The two delivery attempts are recorded as `