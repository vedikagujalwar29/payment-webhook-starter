
const mongoose = require("mongoose");

// Stores each delivery attempt separately from the canonical event.
const deliveryAttemptSchema = new mongoose.Schema(
  {
    providerEventId: {
      type: String,
      required: true,
      index: true
    },
    eventType: {
      type: String,
      required: true
    },
    payload: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    },
    outcome: {
      type: String,
      enum: ["accepted", "duplicate", "conflict", "failed"],
      required: true
    },
    detail: {
      type: String
    },
    failureStage: {
      type: String
    },
    errorMessage: {
      type: String
    }
  },
  { timestamps: true }
);

module.exports = mongoose.model("DeliveryAttempt", deliveryAttemptSchema);
