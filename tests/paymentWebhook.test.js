
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const request = require("supertest");
const crypto = require("crypto");

const TEST_WEBHOOK_SECRET = "test_webhook_secret";
process.env.WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;

const app = require("../src/app");
const PaymentEvent = require("../src/models/PaymentEvent");
const DeliveryAttempt = require("../src/models/DeliveryAttempt");

function signedRawPost(rawBody) {
  const signature =
    "sha256=" +
    crypto
      .createHmac("sha256", TEST_WEBHOOK_SECRET)
      .update(rawBody)
      .digest("hex");

  return request(app)
    .post("/webhooks/payment")
    .set("Content-Type", "application/json")
    .set("x-webhook-signature", signature)
    .send(rawBody);
}

function signedPost(body) {
  return signedRawPost(JSON.stringify(body));
}

let mongoServer;
let consoleErrorSpy;

beforeEach(() => {
  consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  consoleErrorSpy.mockRestore();
});

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  await PaymentEvent.init();
});

beforeEach(async () => {
  await PaymentEvent.deleteMany({});
  await DeliveryAttempt.deleteMany({});
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
});

describe("POST /webhooks/payment", () => {
  test("accepts a valid first-time event", async () => {
    const response = await signedPost({
      id: "evt_1001",
      type: "payment.succeeded",
      data: { amount: 2500 }
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      received: true,
      duplicate: false,
      eventId: "evt_1001"
    });
    expect(await PaymentEvent.countDocuments()).toBe(1);
  });

  test("rejects a request missing the event id", async () => {
    const response = await signedPost({
      type: "payment.succeeded"
    });

    expect(response.status).toBe(400);
    expect(await PaymentEvent.countDocuments()).toBe(0);
  });

  test("rejects a request with a missing signature", async () => {
    const response = await request(app)
      .post("/webhooks/payment")
      .send({
        id: "evt_no_signature",
        type: "payment.succeeded"
      });

    expect(response.status).toBe(401);
    expect(await PaymentEvent.countDocuments()).toBe(0);
    expect(await DeliveryAttempt.countDocuments()).toBe(0);
  });

  test("rejects a request with an invalid signature", async () => {
    const response = await request(app)
      .post("/webhooks/payment")
      .set("x-webhook-signature", "sha256=invalid")
      .send({
        id: "evt_invalid_signature",
        type: "payment.succeeded"
      });

    expect(response.status).toBe(401);
    expect(await PaymentEvent.countDocuments()).toBe(0);
    expect(await DeliveryAttempt.countDocuments()).toBe(0);
  });

  test("records an identical repeated delivery as a duplicate", async () => {
    const event = {
      id: "evt_duplicate",
      type: "payment.succeeded",
      data: { amount: 2500 }
    };

    const first = await signedPost(event);
    const second = await signedPost(event);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    expect(await PaymentEvent.countDocuments()).toBe(1);
  });

  test("rejects a non-object request body", async () => {
    const response = await signedRawPost(
      JSON.stringify(["invalid"])
    );

    expect(response.status).toBe(400);
    expect(await PaymentEvent.countDocuments()).toBe(0);
    expect(await DeliveryAttempt.countDocuments()).toBe(0);
  });

  test.each([
    ["numeric event ID", { id: 123, type: "payment.succeeded" }],
    ["empty event ID", { id: "   ", type: "payment.succeeded" }],
    ["numeric event type", { id: "evt_invalid", type: 123 }],
    ["empty event type", { id: "evt_invalid", type: "   " }],
    ["null payload", {
      id: "evt_invalid",
      type: "payment.succeeded",
      data: null
    }],
    ["array payload", {
      id: "evt_invalid",
      type: "payment.succeeded",
      data: []
    }],
    ["string payload", {
      id: "evt_invalid",
      type: "payment.succeeded",
      data: "invalid"
    }],
    ["numeric payload", {
      id: "evt_invalid",
      type: "payment.succeeded",
      data: 2500
    }]
  ])("rejects malformed request: %s", async (scenario, event) => {
    const response = await signedPost(event);

    expect(response.status).toBe(400);
    expect(await PaymentEvent.countDocuments()).toBe(0);
    expect(await DeliveryAttempt.countDocuments()).toBe(0);
  });

  test("preserves the original event and records a conflicting delivery", async () => {
    const originalEvent = {
      id: "evt_conflict",
      type: "payment.succeeded",
      data: { amount: 2500 }
    };

    const conflictingEvent = {
      id: "evt_conflict",
      type: "payment.succeeded",
      data: { amount: 3000 }
    };

    const firstResponse = await signedPost(originalEvent);
    const conflictResponse = await signedPost(conflictingEvent);

    expect(firstResponse.status).toBe(200);
    expect(conflictResponse.status).toBe(409);
    expect(conflictResponse.body).toMatchObject({
      received: false,
      conflict: true,
      eventId: "evt_conflict"
    });

    const storedEvent = await PaymentEvent.findOne({
      providerEventId: "evt_conflict"
    });

    expect(storedEvent).not.toBeNull();
    expect(storedEvent.eventType).toBe("payment.succeeded");
    expect(storedEvent.payload).toEqual({ amount: 2500 });
    expect(await PaymentEvent.countDocuments()).toBe(1);

    const conflictAttempt = await DeliveryAttempt.findOne({
      providerEventId: "evt_conflict",
      outcome: "conflict"
    });

    expect(conflictAttempt).not.toBeNull();
    expect(conflictAttempt.payload).toEqual({ amount: 3000 });
  });

  test("retains accepted, duplicate, and conflict delivery history", async () => {
    const originalEvent = {
      id: "evt_history",
      type: "payment.succeeded",
      data: { amount: 2500 }
    };

    const duplicateEvent = {
      id: "evt_history",
      type: "payment.succeeded",
      data: { amount: 2500 }
    };

    const conflictingEvent = {
      id: "evt_history",
      type: "payment.succeeded",
      data: { amount: 3000 }
    };

    const acceptedResponse = await signedPost(originalEvent);
    const duplicateResponse = await signedPost(duplicateEvent);
    const conflictResponse = await signedPost(conflictingEvent);

    expect(acceptedResponse.status).toBe(200);
    expect(duplicateResponse.status).toBe(200);
    expect(conflictResponse.status).toBe(409);

    const attempts = await DeliveryAttempt.find({
      providerEventId: "evt_history"
    }).sort({ createdAt: 1 });

    expect(attempts).toHaveLength(3);
    expect(attempts.map((attempt) => attempt.outcome)).toEqual([
      "accepted",
      "duplicate",
      "conflict"
    ]);

    expect(attempts[0].payload).toEqual({ amount: 2500 });
    expect(attempts[1].payload).toEqual({ amount: 2500 });
    expect(attempts[2].payload).toEqual({ amount: 3000 });

    expect(await PaymentEvent.countDocuments({
      providerEventId: "evt_history"
    })).toBe(1);
  });

  test("handles simultaneous identical deliveries without creating duplicate events", async () => {
    const event = {
      id: "evt_concurrent",
      type: "payment.succeeded",
      data: { amount: 4500 }
    };

    const responses = await Promise.all([
      signedPost(event),
      signedPost(event)
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([
      200,
      200
    ]);

    expect(await PaymentEvent.countDocuments({
      providerEventId: "evt_concurrent"
    })).toBe(1);

    const attempts = await DeliveryAttempt.find({
      providerEventId: "evt_concurrent"
    });

    expect(attempts).toHaveLength(2);
    expect(attempts.map((attempt) => attempt.outcome).sort()).toEqual([
      "accepted",
      "duplicate"
    ]);
  });

  test("returns 500 when delivery history cannot be saved", async () => {
    const createSpy = jest
      .spyOn(DeliveryAttempt, "create")
      .mockRejectedValue(new Error("Delivery history database failure"));

    let response;

    try {
      response = await signedPost({
        id: "evt_attempt_failure",
        type: "payment.succeeded",
        data: { amount: 5000 }
      });
    } finally {
      createSpy.mockRestore();
    }

    expect(response.status).toBe(500);

    const storedEvent = await PaymentEvent.findOne({
      providerEventId: "evt_attempt_failure"
    });

    expect(storedEvent).not.toBeNull();
    expect(storedEvent.payload).toEqual({ amount: 5000 });

    expect(await DeliveryAttempt.countDocuments({
      providerEventId: "evt_attempt_failure"
    })).toBe(0);
  });

test("records a failed delivery and its successful duplicate retry", async () => {
  const createSpy = jest
    .spyOn(DeliveryAttempt, "create")
    .mockRejectedValueOnce(new Error("Delivery history database failure"));

  const event = {
    id: "evt_retry_recovery",
    type: "payment.succeeded",
    data: { amount: 6000 }
  };

  try {
    const firstResponse = await signedPost(event);
    expect(firstResponse.status).toBe(500);
  } finally {
    createSpy.mockRestore();
  }

  const retryResponse = await signedPost(event);

  expect(retryResponse.status).toBe(200);
  expect(retryResponse.body.duplicate).toBe(true);

  expect(await PaymentEvent.countDocuments({
    providerEventId: "evt_retry_recovery"
  })).toBe(1);

  const attempts = await DeliveryAttempt.find({
    providerEventId: "evt_retry_recovery"
  }).sort({ createdAt: 1 });

  expect(attempts).toHaveLength(2);

  expect(attempts.map((attempt) => attempt.outcome)).toEqual([
    "failed",
    "duplicate"
  ]);

  expect(attempts[0].failureStage).toBe("accepted_history");
  expect(attempts[0].errorMessage).toBe(
    "Delivery history database failure"
  );

  expect(attempts[1].detail).toBe(
    "Identical event delivery received again"
  );
});


  });
