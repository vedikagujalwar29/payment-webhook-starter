
const express = require("express");
const crypto = require("crypto");
const PaymentEvent = require("../models/PaymentEvent");
const DeliveryAttempt = require("../models/DeliveryAttempt");

const router = express.Router();

// Verify the HMAC signature using the original request body.
function verifySignature(req) {
  const secret = process.env.WEBHOOK_SECRET;
  const signature = req.get("x-webhook-signature");

  if (!secret || !req.rawBody || !signature) {
    return false;
  }

  const expectedSignature =
    "sha256=" +
    crypto
      .createHmac("sha256", secret)
      .update(req.rawBody)
      .digest("hex");

  const receivedBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expectedSignature);

  return (
    receivedBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(receivedBuffer, expectedBuffer)
  );
}

// Normalize object keys so equivalent JSON payloads compare consistently.
function stableValue(value) {
  if (Array.isArray(value)) {
    return value.map(stableValue);
  }

  if (value && typeof value === "object") {
    return Object.keys(value)
      .sort()
      .reduce((result, key) => {
        result[key] = stableValue(value[key]);
        return result;
      }, {});
  }

  return value;
}

function sameEvent(existingEvent, incomingEvent) {
  return (
    existingEvent.eventType === incomingEvent.eventType &&
    JSON.stringify(stableValue(existingEvent.payload || {})) ===
      JSON.stringify(stableValue(incomingEvent.payload || {}))
  );
}

// Record a delivery attempt.
async function recordAttempt(event, outcome, detail, extra = {}) {
  return DeliveryAttempt.create({
    providerEventId: event.providerEventId,
    eventType: event.eventType,
    payload: event.payload,
    outcome,
    detail,
    ...extra
  });
}

// Best-effort recording of a processing failure.
// The original error is preserved if failure recording also fails.
async function recordFailure(event, failureStage, error) {
  try {
    await recordAttempt(
      event,
      "failed",
      `Processing failed during ${failureStage}`,
      {
        failureStage,
        errorMessage: error.message || "Unknown error"
      }
    );
  } catch (recordError) {
    console.error(
      "Could not record failed delivery:",
      recordError.message
    );
  }
}

router.post("/payment", async (req, res, next) => {
  // Reject requests if signature verification is not configured.
  if (!process.env.WEBHOOK_SECRET) {
    return res.status(500).json({
      error: "Webhook signature verification is not configured"
    });
  }

  // Reject missing or invalid signatures before processing the event.
  if (!verifySignature(req)) {
    return res.status(401).json({
      error: "Invalid or missing webhook signature"
    });
  }

  // Validate the request body.
  const body = req.body;

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({
      error: "Webhook request body must be a JSON object."
    });
  }

  const { id, type, data } = body;

  if (typeof id !== "string" || !id.trim()) {
    return res.status(400).json({
      error: "Webhook Id must be a non empty string"
    });
  }

  if (typeof type !== "string" || !type.trim()) {
    return res.status(400).json({
      error: "Webhook type must be a non empty string"
    });
  }

  if (
    data !== undefined &&
    (data === null || typeof data !== "object" || Array.isArray(data))
  ) {
    return res.status(400).json({
      error: "webhook data must be a JSON object"
    });
  }

  const incomingEvent = {
    providerEventId: id.trim(),
    eventType: type.trim(),
    payload: data === undefined ? {} : data
  };

  // Save the canonical event.
  let savedEvent;

  try {
    savedEvent = await PaymentEvent.create(incomingEvent);
  } catch (error) {
    // A duplicate key means this event ID already exists.
    if (error.code !== 11000) {
      await recordFailure(incomingEvent, "event_persistence", error);
      return next(error);
    }

    let existingEvent;

    try {
      existingEvent = await PaymentEvent.findOne({
        providerEventId: incomingEvent.providerEventId
      });
    } catch (lookupError) {
      await recordFailure(incomingEvent, "duplicate_lookup", lookupError);
      return next(lookupError);
    }

    if (!existingEvent) {
      await recordFailure(incomingEvent, "duplicate_lookup", error);
      return next(error);
    }

    // Identical event: record a duplicate delivery.
    if (sameEvent(existingEvent, incomingEvent)) {
      try {
        await recordAttempt(
          incomingEvent,
          "duplicate",
          "Identical event delivery received again"
        );
      } catch (historyError) {
        await recordFailure(
          incomingEvent,
          "duplicate_history",
          historyError
        );
        return next(historyError);
      }

      return res.status(200).json({
        received: true,
        duplicate: true,
        eventId: incomingEvent.providerEventId
      });
    }

    // Same ID with different contents: record a conflict.
    try {
      await recordAttempt(
        incomingEvent,
        "conflict",
        "Event ID already exists with different contents"
      );
    } catch (historyError) {
      await recordFailure(
        incomingEvent,
        "conflict_history",
        historyError
      );
      return next(historyError);
    }

    return res.status(409).json({
      received: false,
      conflict: true,
      eventId: incomingEvent.providerEventId,
      error: "Event ID already exists with different contents"
    });
  }

  // Record the first accepted delivery.
  try {
    await recordAttempt(
      incomingEvent,
      "accepted",
      "First delivery accepted"
    );
  } catch (historyError) {
    await recordFailure(
      incomingEvent,
      "accepted_history",
      historyError
    );
    return next(historyError);
  }

  return res.status(200).json({
    received: true,
    duplicate: false,
    eventId: savedEvent.providerEventId
  });
});

module.exports = router;
