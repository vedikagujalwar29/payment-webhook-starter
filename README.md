# Payment Webhook Idempotency — Starter Project

This is a small **learning/demo project**, not production payment software.
It intentionally contains a bug for the Software Engineering task: the event
model has a unique identifier, but the webhook controller does not handle
MongoDB duplicate-key errors as an already-received event.

## 1. Install the basics

1. Install the current Node.js LTS release from https://nodejs.org/.
2. Install Visual Studio Code from https://code.visualstudio.com/.
3. Open this folder in VS Code.
4. In VS Code, choose **Terminal → New Terminal**.

Check the installations:

```bash
node --version
npm --version
```

If both commands print version numbers, continue.

## 2. Install project dependencies

Run this in the VS Code terminal:

```bash
npm install
```

The first run may take a little longer because the test database package
downloads a MongoDB binary. You do not need to install MongoDB separately.

## 3. Run the starter tests

```bash
npm test
```

The first-time event and missing-id tests should pass. The duplicate-delivery
test is intentionally expected to fail until you implement the task.

Do not change the test merely to make it pass. Use it as an acceptance test
for the required behaviour.

## 4. Start the API

```bash
npm run dev
```

The app starts with a temporary in-memory MongoDB by default. It is suitable
for this demonstration; data is lost when the app stops.

Open a second VS Code terminal and check:

```bash
curl http://localhost:3000/health
```

Expected response:

```json
{"status":"ok"}
```

## 5. Try the webhook endpoint

Send a first event:

```bash
curl -i -X POST http://localhost:3000/webhooks/payment \
  -H "Content-Type: application/json" \
  -d '{"id":"evt_1001","type":"payment.succeeded","data":{"amount":2500}}'
```

Send the exact same request again. The starter currently returns a server
error for the duplicate. That is the defect to investigate and fix.

## 6. Your task

Improve `src/routes/paymentWebhook.js` so that:

- A valid new event is stored and returns HTTP 200 with `duplicate: false`.
- A repeated event with the same provider event ID returns HTTP 200 with
  `duplicate: true`.
- The repeated event does not create a second database record.
- Missing required fields still return HTTP 400.
- Unrelated database errors are not silently treated as duplicates.

Keep the existing route and model structure unless you have a clear reason
to change it. Add or improve tests to prove the behaviour.

## 7. Useful files

- `src/app.js` — Express app and shared error handler.
- `src/server.js` — application startup and demo database.
- `src/models/PaymentEvent.js` — Mongoose event model and unique event ID.
- `src/routes/paymentWebhook.js` — webhook controller containing the defect.
- `tests/paymentWebhook.test.js` — baseline and acceptance tests.

## Important limitations

This project does not verify real payment-provider signatures and does not
perform real payment capture or refunds. Do not connect it to a live payment
account. It is a controlled example for learning idempotency, database
constraints, error handling and automated testing.
