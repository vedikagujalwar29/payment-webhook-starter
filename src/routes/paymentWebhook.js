
const express = require("express");
const PaymentEvent = require("../models/PaymentEvent");
const DeliveryAttempt = require("../models/DeliveryAttempt");

const router = express.Router();

// Normalize object keys so equivalent JSON payloads compare consistently,
// even when their properties arrive in a different order.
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

async function recordAttempt(event, outcome, detail) {
  return DeliveryAttempt.create({
    providerEventId: event.providerEventId,
    eventType: event.eventType,
    payload: event.payload,
    outcome,
    detail
  });
}

// Demo endpoint: a real payment integration must verify the provider
// signature before trusting the incoming request.
router.post("/payment", async (req, res, next) => {
  const { id, type, data } = req.body || {};

  if (!id || !type) {
    return res.status(400).json({
      error: "Webhook event must include id and type"
    });
  }

  const incomingEvent = {
    providerEventId: id,
    eventType: type,
    payload: data || {}
  };

  try {
    // Attempt to store the canonical event first. The unique database index
    // protects against two concurrent requests inserting the same event ID.
    const savedEvent = await PaymentEvent.create(incomingEvent);

    await recordAttempt(
      incomingEvent,
      "accepted",
      "First delivery accepted"
    );

    return res.status(200).json({
      received: true,
      duplicate: false,
      eventId: savedEvent.providerEventId
    });
  } catch (error) {
    if (error.code !== 11000) {
      return next(error);
    }

    try {
      // A duplicate key means this ID already exists. Compare its contents
      // before deciding whether this is a safe repeat or a genuine conflict.
      const existingEvent = await PaymentEvent.findOne({
        providerEventId: id
      });

      if (!existingEvent) {
        // The duplicate could not be reconciled with an existing record.
        return next(error);
      }

      if (sameEvent(existingEvent, incomingEvent)) {
        await recordAttempt(
          incomingEvent,
          "duplicate",
          "Identical event delivery received again"
        );

        return res.status(200).json({
          received: true,
          duplicate: true,
          eventId: id
        });
      }

      await recordAttempt(
        incomingEvent,
        "conflict",
        "Event ID already exists with different contents"
      );

      return res.status(409).json({
        received: false,
        conflict: true,
        eventId: id,
        error: "Event ID already exists with different contents"
      });
    } catch (handlingError) {
      return next(handlingError);
    }
  }
});

module.exports = router;
