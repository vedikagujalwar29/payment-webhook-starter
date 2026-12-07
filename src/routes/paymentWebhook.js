const express = require("express");
const PaymentEvent = require("../models/PaymentEvent");

const router = express.Router();

// Demo endpoint: in a real payment integration, verify the provider signature
// before trusting the incoming request.
router.post("/payment", async (req, res, next) => {
  try {
    const { id, type, data } = req.body;

    if (!id || !type) {
      return res.status(400).json({
        error: "Webhook event must include id and type"
      });
    }

    // STARTER DEFECT:
    // The database has a unique index, but duplicate-key errors are not
    // distinguished from genuine database failures. A repeated delivery
    // currently becomes a 500 response instead of an idempotent success.
    const savedEvent = await PaymentEvent.create({
      providerEventId: id,
      eventType: type,
      payload: data || {}
    });

    return res.status(200).json({
      received: true,
      duplicate: false,
      eventId: savedEvent.providerEventId
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(200).json({
        received: true,
        duplicate: true,
        eventId: req.body.id
      });
    }
    return next(error);
  }
});

module.exports = router;
