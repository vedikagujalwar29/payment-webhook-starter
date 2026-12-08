const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const request = require("supertest");
const app = require("../src/app");
const PaymentEvent = require("../src/models/PaymentEvent");
const DeliveryAttempt = require("../src/models/DeliveryAttempt");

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
  await PaymentEvent.init(); // Ensure the unique index exists before duplicate tests.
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
    const response = await request(app)
      .post("/webhooks/payment")
      .send({ id: "evt_1001", type: "payment.succeeded", data: { amount: 2500 } });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      received: true,
      duplicate: false,
      eventId: "evt_1001"
    });
    expect(await PaymentEvent.countDocuments()).toBe(1);
  });

  test("rejects a request missing the event id", async () => {
    const response = await request(app)
      .post("/webhooks/payment")
      .send({ type: "payment.succeeded" });

    expect(response.status).toBe(400);
    expect(await PaymentEvent.countDocuments()).toBe(0);
  });

  test("records an identical repeated delivery as a duplicate", async () => {
    const event = {
      id: "evt_duplicate",
      type: "payment.succeeded",
      data: { amount: 2500 }
    };
    

    const first = await request(app).post("/webhooks/payment").send(event);
    const second = await request(app).post("/webhooks/payment").send(event);

    expect(first.status).toBe(200);

    // This assertion describes the intended behaviour and will fail initially.
    // Fix the controller so duplicate deliveries return 200 with duplicate:true.
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    expect(await PaymentEvent.countDocuments()).toBe(1);
  });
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

  const firstResponse = await request(app)
    .post("/webhooks/payment")
    .send(originalEvent);

  const conflictResponse = await request(app)
    .post("/webhooks/payment")
    .send(conflictingEvent);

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

  const acceptedResponse = await request(app)
    .post("/webhooks/payment")
    .send(originalEvent);

  const duplicateResponse = await request(app)
    .post("/webhooks/payment")
    .send(duplicateEvent);

  const conflictResponse = await request(app)
    .post("/webhooks/payment")
    .send(conflictingEvent);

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
    request(app).post("/webhooks/payment").send(event),
    request(app).post("/webhooks/payment").send(event)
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
    response = await request(app)
      .post("/webhooks/payment")
      .send({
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

test("records a retry as duplicate after the first delivery history write fails", async () => {
  const createSpy = jest
    .spyOn(DeliveryAttempt, "create")
    .mockRejectedValueOnce(new Error("Delivery history database failure"));

  const event = {
    id: "evt_retry_recovery",
    type: "payment.succeeded",
    data: { amount: 6000 }
  };

  try {
    const firstResponse = await request(app)
      .post("/webhooks/payment")
      .send(event);

    expect(firstResponse.status).toBe(500);
  } finally {
    createSpy.mockRestore();
  }

  const retryResponse = await request(app)
    .post("/webhooks/payment")
    .send(event);

  expect(retryResponse.status).toBe(200);
  expect(retryResponse.body.duplicate).toBe(true);

  expect(await PaymentEvent.countDocuments({
    providerEventId: "evt_retry_recovery"
  })).toBe(1);

  const attempts = await DeliveryAttempt.find({
    providerEventId: "evt_retry_recovery"
  });

  expect(attempts).toHaveLength(1);
  expect(attempts[0].outcome).toBe("duplicate");
});